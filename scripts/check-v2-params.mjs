import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { PARAM_IDS, meta } from '../src/domain/params/index.js';

if (process.argv.length !== 3) {
    console.error('用法：node scripts/check-v2-params.mjs <四模块实现规范-v2.md>');
    process.exit(2);
}

const specPath = resolve(process.argv[2]);
const read = path => readFileSync(path, 'utf8').replace(/\r\n/gu, '\n');
const spec = read(specPath);
const failures = [];
const rows = new Map();
const statusNames = {
    '🟢': 'prototyped', '🟡': 'decided', '🔴': 'uncalibrated', '⚫': 'repealed',
};

const section = spec.match(/^### A\.1\s[^\n]*\n([\s\S]+?)^### A\.11\s/mu);
if (!section) throw new Error('未找到 v2 附录 A.1–A.10');

function addRow(id, status, expected) {
    if (rows.has(id)) failures.push(`${id} 重复登记`);
    rows.set(id, { status, expected });
}

function numbers(text) {
    return Array.from(text.matchAll(/-?\d+(?:\.\d+)?/gu), match => Number(match[0]));
}

function appendixValue(id, value, status) {
    if (status === 'repealed') return null;
    if (id === 'P-PER-01') return undefined; // §8.3 的码位与方向由独立测试核验。
    const text = value.replace(/\x60/gu, '').trim();
    if (text === 'true' || text === '开') return true;
    if (text === 'false' || text === '关') return false;
    if (id === 'P-CALL-02') return text;
    if (id === 'P-REL-06') return numbers(text.replace(/(?:^|、)[^:]+:/gu, ''));
    if (id === 'P-SPAN-01') return numbers(text).slice(0, 1);
    return numbers(text);
}

for (const line of section[1].split('\n')) {
    if (!line.startsWith('|')) continue;
    const [, key, , value, statusText] = line.split(/(?<!\\)\|/u).map(cell => cell.trim());
    const match = key?.match(/^(~~)?\x60(P-[A-Z]+-\d{2}[a-z]?)\x60(?:~~)?$/u);
    if (!match) continue;
    const [, struck, id] = match;
    const status = Object.entries(statusNames).find(([icon]) => statusText.includes(icon))?.[1]
        ?? (struck && value.includes('作废') ? 'repealed' : undefined);
    addRow(id, status, appendixValue(id, value, status));
}

const appendixCount = rows.size;
const readCompanion = name => read(join(dirname(specPath), name));
const input = readCompanion('输入层规范-v1.md');
const call = readCompanion('判定调用契约-v1.md');
const vitals = readCompanion('实时状态模块-维度与计算规则-v1.md');
const load = readCompanion('生理与负荷层-补回方案-v1.md');
const legacy = readCompanion('四模块实现规范-v1.md');

function companionValue(id, source, pattern, parse = value => [Number(value)]) {
    const value = source.match(pattern)?.[1];
    if (value === undefined) {
        failures.push(`${id} 未在专题文档定位到定义`);
        return undefined;
    }
    return parse(value);
}

for (const id of ['P-INP-01', 'P-INP-02']) {
    const heading = input.split('\n').find(line => line.startsWith('### §七.') && line.includes(id));
    const value = companionValue(id, heading ?? '', /=\s*\x60(\d+)\x60/u);
    if (value && JSON.stringify(value) !== JSON.stringify(rows.get(id)?.expected)) {
        failures.push(`${id} 的附录索引与输入层规则不一致`);
    }
}

addRow('P-CALL-04', 'decided', companionValue('P-CALL-04', call,
    /^\| \x60P-CALL-04\x60 \|[^|]+\| \x60(\d+)\x60/mu));
addRow('P-VITAL-13', 'decided', companionValue('P-VITAL-13', vitals,
    /^\| \x60P-VITAL-13\x60 \|[^|]+\|[^|]*值 \x60(\d+(?:\.\d+)?)\x60/mu));
if (!/^\| \x60P-VITAL-12\x60 \|[^|]+\|[^|]*迁自 \x60P-EMO-04\x60/mu.test(vitals)) {
    failures.push('P-VITAL-12 未定位到实时状态专规的沿用声明');
}
addRow('P-VITAL-12', 'prototyped', companionValue('P-VITAL-12', legacy,
    /^\| \x60P-EMO-04\x60 \|[^|]+\|([^|]+)/mu, numbers));
addRow('P-LOAD-07', 'decided', companionValue('P-LOAD-07', load,
    /门控（\x60P-LOAD-07 = (\d+)\x60）/u));
addRow('P-LOAD-10', 'decided', companionValue('P-LOAD-10', load,
    /^\| \x60P-LOAD-10\x60 [^|]+\| \x60(true|false)\x60/mu, value => value === 'true'));

function flatten(value) {
    if (value && typeof value === 'object') return Object.values(value).flatMap(flatten);
    return [value];
}

let compared = 0;
for (const [id, { status, expected }] of rows) {
    if (!PARAM_IDS.includes(id)) {
        failures.push(`${id} 缺少实现`);
        continue;
    }
    const actual = meta(id);
    if (status && status !== actual.status) failures.push(`${id} 状态应为 ${status}，实际 ${actual.status}`);
    if (expected === undefined) continue;
    const comparableValue = Array.isArray(expected) ? flatten(actual.value) : actual.value;
    if (JSON.stringify(expected) !== JSON.stringify(comparableValue)) {
        failures.push(`${id} 默认值应为 ${JSON.stringify(expected)}，实际 ${JSON.stringify(comparableValue)}`);
    }
    compared++;
}
for (const id of PARAM_IDS) {
    if (!rows.has(id)) failures.push(`${id} 未定位到附录或专题定义`);
}

console.log(`附录正式参数 ${appendixCount} 项，含专题定义共 ${rows.size} 项，注册表 ${PARAM_IDS.length} 项`);
console.log(`比较 ${compared} 项值及适用的状态。P-PER-01 码位及数值由参数单测覆盖。`);
for (const failure of failures) console.error(failure);
console.log(`差异 ${failures.length} 项`);
if (failures.length) process.exitCode = 1;
