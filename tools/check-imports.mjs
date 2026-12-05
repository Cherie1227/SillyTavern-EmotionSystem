/*
 * import 路径检查
 *
 * 做法：把扩展目录整体复制到真实酒馆的 third-party 位置，然后逐个解析 import，
 * 检查目标文件是否真的存在。这与浏览器加载模块时的解析规则一致。
 * 相对路径错一层，浏览器只会给出"扩展加载失败: [object Event]"，肉眼极难定位。
 *
 * 用法：
 *   node tools/check-imports.mjs "C:/.../SillyTavern/public"
 */

import { cpSync, readdirSync, statSync, existsSync, rmSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const stPublic = process.argv[2];
if (!stPublic || !existsSync(stPublic)) {
    console.error('用法：node tools/check-imports.mjs "<酒馆 public 目录>"');
    process.exit(1);
}

// 必须用 fileURLToPath：.pathname 会把中文目录名编成 %E7%B3%BB…，之后所有路径都解析失败
const SRC = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DEST = join(stPublic, 'scripts', 'extensions', 'third-party', 'emov2');

// 1. 铺到真实位置
rmSync(DEST, { recursive: true, force: true });
mkdirSync(DEST, { recursive: true });
cpSync(SRC, DEST, {
    recursive: true,
    filter: (src) => !src.includes(`${sep}.git${sep}`) && !src.endsWith(`${sep}.git`),
});
console.log(`已铺到：${DEST}`);

// 2. 收集待检查文件（排除测试与工具脚本，它们不跑在浏览器里）
const SKIP_DIRS = new Set(['.git', 'tests', 'tools', 'node_modules']);
const files = [];
(function walk(dir) {
    for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
            if (SKIP_DIRS.has(entry)) continue;
            walk(full);
        } else if (extname(entry) === '.js') {
            files.push(full);
        }
    }
})(DEST);

const { readFileSync: readFile } = await import('node:fs');
const SPECIFIER = /(?:^\s*import\s[^'"]*?from\s*|import\s*\(\s*|^\s*export\s[^'"]*?from\s*)['"]([^'"]+)['"]/gm;

let checked = 0;
const problems = [];

for (const file of files) {
    const code = readFile(file, 'utf8');
    const relativeFile = file.slice(DEST.length + 1);
    for (const match of code.matchAll(SPECIFIER)) {
        const spec = match[1];
        if (!spec.startsWith('.')) continue; // bare specifier 不用查
        checked += 1;
        const target = resolve(dirname(file), spec);
        if (!existsSync(target)) {
            problems.push(`${relativeFile}  →  ${spec}  （解析为 ${target.slice(DEST.length + 1) || target}，不存在）`);
        }
    }
}

// 3. 额外检查：入口必须能定位到酒馆的真实文件
const entry = join(DEST, 'index.js');
const entryCode = readFile(entry, 'utf8');
const external = [...entryCode.matchAll(SPECIFIER)].map((m) => m[1]).filter((s) => s.startsWith('.'));
for (const spec of external) {
    const target = resolve(dirname(entry), spec);
    const exists = existsSync(target);
    console.log(`${exists ? '✓' : '✗'} 入口外部依赖 ${spec} → ${target.replace(stPublic.replace(/\\/g, '/'), '<public>')}`);
    if (!exists) problems.push(`index.js 的外部依赖不存在：${spec}`);
}

console.log('');
console.log(`检查了 ${files.length} 个文件、${checked} 条相对 import`);
if (problems.length === 0) {
    console.log('✓ 全部指向真实存在的文件');
} else {
    console.log(`✗ 发现 ${problems.length} 个问题：`);
    for (const p of problems) console.log(`  - ${p}`);
    process.exitCode = 1;
}
