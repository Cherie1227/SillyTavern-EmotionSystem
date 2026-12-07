/*
 * id 交叉检查。
 *
 * index.js 里 getElementById 拼错一个字母，界面上什么都不发生、控制台也不报错，
 * 排查起来只能靠肉眼比对。这个脚本把两边对一遍。
 *
 * 用法：node tools/check-ids.mjs
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.dirname(fileURLToPath(new URL('../index.js', import.meta.url)));

/** 不由 settings.html 提供的 id：一个是酒馆的宿主容器，一个是我们运行时自己建的 */
const RUNTIME_IDS = new Set([
    'emov2_panel',
    'emov2_enabled',
    'extensions_settings2',
    'extensions_settings',
    'extensionsMenu',
    'extensionsMenuButton',
]);

async function read(rel) {
    return readFile(path.join(ROOT, rel), 'utf8');
}

/**
 * 收集 JS 里用到的 id。
 * 三种写法都要认：
 *   1. getElementById('emov2_x')
 *   2. BINDINGS 数组里的 ['emov2_x', 'field', 'bool']
 *   3. bindProfileBlock('emov2_x') —— 按钮 id 是拼出来的，要按后缀展开
 */
function collectUsedIds(sources) {
    const used = new Map(); // id -> 首次出现的文件
    const add = (id, file) => {
        if (!used.has(id)) used.set(id, file);
    };

    for (const [file, text] of sources) {
        for (const match of text.matchAll(/getElementById\(\s*['"`]([\w-]+)['"`]\s*\)/g)) {
            add(match[1], file);
        }
        for (const match of text.matchAll(/querySelector\(\s*['"`]#([\w-]+)['"`]\s*\)/g)) {
            add(match[1], file);
        }
        // 只认带 emov2_ 前缀的字面量，避免把普通字符串当 id
        for (const match of text.matchAll(/['"`](emov2_[\w-]+)['"`]/g)) {
            add(match[1], file);
        }
        for (const match of text.matchAll(/bindProfileBlock\(\s*['"`]([\w-]+)['"`]/g)) {
            for (const suffix of ['', '_save', '_saveas', '_remove']) add(`${match[1]}${suffix}`, file);
        }
    }
    return used;
}

/** settings.html 里声明的 id */
function collectDeclaredIds(html) {
    const declared = new Set();
    for (const match of html.matchAll(/\sid="([\w-]+)"/g)) declared.add(match[1]);
    return declared;
}

const [entry, roster, pickers, intake, worldbook, judgement, judgeResult, surface, guides, diagnostics, judgePrompt, updater, html] = await Promise.all([
    read('index.js'),
    read('src/panel/roster.js'),
    read('src/panel/pickers.js'),
    read('src/panel/intake.js'),
    read('src/panel/worldbook-roles.js'),
    read('src/panel/judgement.js'),
    read('src/panel/judgement-result.js'),
    read('src/panel/surface.js'),
    read('src/panel/injection-settings.js'),
    read('src/panel/diagnostics.js'),
    read('src/panel/judge-prompt.js'),
    read('src/panel/extension-update.js'),
    read('settings.html'),
]);

const used = collectUsedIds([
    ['index.js', entry], ['src/panel/roster.js', roster], ['src/panel/pickers.js', pickers],
    ['src/panel/intake.js', intake], ['src/panel/worldbook-roles.js', worldbook],
    ['src/panel/judgement.js', judgement], ['src/panel/judgement-result.js', judgeResult], ['src/panel/surface.js', surface],
    ['src/panel/injection-settings.js', guides], ['src/panel/diagnostics.js', diagnostics],
    ['src/panel/judge-prompt.js', judgePrompt], ['src/panel/extension-update.js', updater],
]);
const declared = collectDeclaredIds(html);
for (const [, ids] of html.matchAll(/\saria-describedby="([\w\s-]+)"/g)) {
    for (const id of ids.trim().split(/\s+/)) if (id && !used.has(id)) used.set(id, 'settings.html');
}

const missing = [...used].filter(([id]) => !declared.has(id) && !RUNTIME_IDS.has(id));
const unused = [...declared].filter((id) => !used.has(id));

if (missing.length) {
    console.error('✗ index.js 引用了 settings.html 里不存在的 id：');
    for (const [id, file] of missing) console.error(`    ${id}  （${file}）`);
}
if (unused.length) {
    console.warn('· settings.html 里有 id 没有被引用（可能只在 CSS 里用，也可能是漏接线）：');
    for (const id of unused) console.warn(`    ${id}`);
}

console.log(`\n检查了 ${used.size} 个被引用的 id、${declared.size} 个声明的 id`);
if (missing.length) {
    process.exit(1);
}
console.log('✓ 引用的 id 全部有声明');
