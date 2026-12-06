import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 架构守卫 —— 用扫描代替人读代码。
 *
 * 锁的规则：
 *   A1 / R-NUM-03    数值变化只走五种原语
 *   T-NEG-18         模块自带数学 = 缺陷（状态数值赋值只出现在原语内）
 *   T-DET-01/02/04   无随机源、时钟必须注入、纯函数优先
 *   A2               数值单向流，domain 不得反向依赖适配层
 *
 * 这些检查是**启发式**的：正则能抓到"写了什么"，抓不到"为什么这么写"。
 * 它的价值在于把"不小心多写一行"变成红灯，而不是替代代码评审。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const DOMAIN_ROOT = resolve(HERE, '../../src/domain');
const PRIMITIVES = join(DOMAIN_ROOT, 'primitives', 'index.js');

function listJs(dir) {
    const out = [];
    for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) out.push(...listJs(full));
        else if (entry.endsWith('.js')) out.push(full);
    }
    return out;
}

/** 去掉注释与字符串字面量，避免把说明文字里提到的关键词当成违规。 */
function stripCommentsAndStrings(source) {
    return source
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1 ')
        .replace(/`(?:\\[\s\S]|[^`\\])*`/g, '``')
        .replace(/'(?:\\[\s\S]|[^'\\\n])*'/g, "''")
        .replace(/"(?:\\[\s\S]|[^"\\\n])*"/g, '""');
}

const FILES = listJs(DOMAIN_ROOT);
const code = new Map(FILES.map((f) => [f, stripCommentsAndStrings(readFileSync(f, 'utf8'))]));
const rel = (f) => relative(DOMAIN_ROOT, f).split(sep).join('/');

test('domain 层文件清单非空（守卫本身不能空转）（T-DET-01/02 静态守卫须覆盖实际领域代码）', () => {
    assert.ok(FILES.length >= 2, `实际扫到 ${FILES.length} 个文件`);
    assert.ok(code.has(PRIMITIVES), '必须扫到原语文件，否则下面的白名单会失效');
});

test('T-DET-01｜domain 内不得有随机源（R-TST-01）', () => {
    const banned = [/\bMath\.random\b/, /\bcrypto\.(randomUUID|randomBytes|getRandomValues)\b/, /\brandomUUID\b/];
    const offenders = [];
    for (const [file, src] of code) {
        for (const re of banned) {
            if (re.test(src)) offenders.push(`${rel(file)} 命中 ${re}`);
        }
    }
    assert.deepEqual(offenders, [], '随机源会让测试不可重放；需要随机必须由入参注入');
});

test('T-DET-02｜domain 内不得读系统时钟（R-TST-02）', () => {
    const banned = [/\bDate\.now\b/, /\bnew Date\b/, /\bperformance\.now\b/, /\bprocess\.hrtime\b/];
    const offenders = [];
    for (const [file, src] of code) {
        for (const re of banned) {
            if (re.test(src)) offenders.push(`${rel(file)} 命中 ${re}`);
        }
    }
    assert.deepEqual(offenders, [], '时间必须通过 minutes / nowAbsMinutes 注入');
});

test('domain 内不得触碰宿主环境（DOM / 存储 / 网络）（R-TST-04）', () => {
    const banned = [
        /\bwindow\./, /\bdocument\./, /\blocalStorage\b/, /\bsessionStorage\b/,
        /\bfetch\s*\(/, /\bXMLHttpRequest\b/, /\bSillyTavern\b/i, /\bchatMetadata\b/, /\bextensionSettings\b/
    ];
    const offenders = [];
    for (const [file, src] of code) {
        for (const re of banned) {
            if (re.test(src)) offenders.push(`${rel(file)} 命中 ${re}`);
        }
    }
    assert.deepEqual(offenders, [], 'domain 必须能在没有酒馆、没有浏览器的情况下跑 L1');
});

test('domain 不得反向依赖适配层或旧 core（A2 单向流）（A2 单向依赖、R-TST-04）', () => {
    const importRe = /(?:^|[\n;])\s*import\s[^;]*?from\s+['"]([^'"]+)['"]/g;
    const offenders = [];
    for (const [file, src] of code) {
        for (const m of readFileSync(file, 'utf8').matchAll(importRe)) {
            const spec = m[1];
            if (spec.startsWith('node:')) {
                offenders.push(`${rel(file)} 引入了 node: 内置模块 ${spec}`);
                continue;
            }
            if (!spec.startsWith('.')) {
                offenders.push(`${rel(file)} 引入了外部依赖 ${spec}`);
                continue;
            }
            const target = resolve(dirname(file), spec);
            if (!target.startsWith(DOMAIN_ROOT)) {
                offenders.push(`${rel(file)} 越界引用了 ${spec}`);
            }
        }
    }
    assert.deepEqual(offenders, [], 'domain 只能引用 domain 内部');
});

test('T-NEG-18｜状态数值赋值只出现在原语内（A1 / R-NUM-03）', () => {
    // 抓形如 `obj.field += x` 的复合赋值 —— 这是"模块自带数学"最典型的写法。
    // 局部循环计数器（i += 1）没有接收者点号，不会命中。
    const mutation = /(?:^|[^\w$.])([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)\s*(?:\+=|-=|\*=|\/=)/g;
    const offenders = [];
    for (const [file, src] of code) {
        if (file === PRIMITIVES) continue; // 原语是唯一合法处
        for (const m of src.matchAll(mutation)) {
            offenders.push(`${rel(file)} 直接修改了 ${m[1]}`);
        }
    }
    assert.deepEqual(offenders, [], '数值变化必须走 pulse / boundedStep / approach / decay / ratio');
});

test('原语文件本身必须提供五种原语（防止被改名或漏实现）（R-NUM-03）', async () => {
    const primitives = await import('../../src/domain/primitives/index.js');
    for (const name of ['pulse', 'boundedStep', 'approach', 'decay', 'ratio']) {
        assert.equal(typeof primitives[name], 'function', `缺少原语 ${name}`);
    }
    assert.equal(typeof primitives.at, 'function');
    assert.equal(typeof primitives.clamp, 'function');
    // T-NEG-01 的结构性保证：pulse 的形参里不得出现 maxDelta 这类封顶参数
    const src = readFileSync(PRIMITIVES, 'utf8');
    const pulseSig = src.match(/export function pulse\(([^)]*)\)/);
    assert.ok(pulseSig, '找不到 pulse 的签名');
    assert.ok(!/maxDelta|cap|limit/i.test(pulseSig[1]), 'pulse 不得带单次上限（T-NEG-01）');
});
