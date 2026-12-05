/*
 * 通用推送脚本：把本地仓库推到任意支持 HTTPS 的 git 主机。
 *
 * token 从 D:/系统/.git-token 读一行，绝不打印、绝不写进 .git/config。
 *
 * 用法：
 *   node tools/push.mjs https://gitee.com/用户名/仓库名.git
 *   node tools/push.mjs https://github.com/用户名/仓库名.git
 *
 * 分支：gitee / gitcode 默认推 master，其余推 main。可用第三参数显式指定。
 */

import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const TOKEN_FILE = 'D:/系统/.git-token';
// 必须用 fileURLToPath：.pathname 会把中文目录名编成 %E7%B3%BB…，作为 cwd 会直接 ENOENT
const cwd = fileURLToPath(new URL('..', import.meta.url));

const rawUrl = (process.argv[2] ?? '').trim();
if (!rawUrl) {
    console.error('用法：node tools/push.mjs <https 远程仓库地址> [分支名]');
    process.exit(1);
}

let parsed;
try {
    parsed = new URL(rawUrl);
} catch {
    console.error(`✗ 地址格式不对：${rawUrl}`);
    process.exit(1);
}
if (parsed.protocol !== 'https:') {
    console.error('✗ 只支持 https 地址（ssh 需要另配密钥）');
    process.exit(1);
}

const host = parsed.hostname;
const defaultBranch = /gitee\.com|gitcode\.com/.test(host) ? 'master' : 'main';
const branch = (process.argv[3] ?? defaultBranch).trim();

if (!existsSync(TOKEN_FILE)) {
    console.error(`✗ 找不到 ${TOKEN_FILE}，里面要放一行访问令牌`);
    process.exit(1);
}
const token = readFileSync(TOKEN_FILE, 'utf8').trim();
if (!token) { console.error('✗ 令牌文件是空的'); process.exit(1); }
if (/\s/.test(token)) { console.error('✗ 令牌里含空白，可能粘成了多行'); process.exit(1); }

// 用户名优先从 URL 里取（https://host/用户名/仓库.git）
const owner = parsed.pathname.split('/').filter(Boolean)[0] ?? '';
if (!owner) {
    console.error('✗ 地址里没有用户名这一段，形如 https://gitee.com/用户名/仓库名.git');
    process.exit(1);
}

const cleanUrl = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
const authUrl = `${parsed.protocol}//${owner}:${token}@${parsed.host}${parsed.pathname}`;

const git = (args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

try {
    const remotes = git(['remote']).split('\n').map((x) => x.trim());
    if (!remotes.includes('origin')) git(['remote', 'add', 'origin', cleanUrl]);
    else git(['remote', 'set-url', 'origin', cleanUrl]);
    console.log(`✓ origin → ${cleanUrl}`);
} catch (error) {
    console.error(`✗ 配置远程失败：${error.stderr ?? error.message}`);
    process.exit(1);
}

console.log(`→ 推送到 ${host} 的 ${branch} 分支…`);
try {
    // 首次推送带 force：新仓库常有"初始化 README"，否则会 non-fast-forward
    const output = git(['push', '-f', authUrl, `HEAD:${branch}`]);
    console.log(`✓ 推送成功 ${output.trim().split('\n').pop() ?? ''}`);
} catch (error) {
    const message = (error.stderr ?? error.message).toString().replaceAll(token, '***');
    const hint = /Authentication|403|401/.test(message) ? '\n  提示：令牌权限不足或已过期，需要 projects（写）权限' : '';
    const hint404 = /not found|404/i.test(message) ? '\n  提示：仓库不存在——先在网页上把仓库建出来（空仓库即可）' : '';
    console.error(`✗ 推送失败：${message.slice(0, 400)}${hint}${hint404}`);
    process.exit(1);
}

try {
    git(['branch', `--set-upstream-to=origin/${branch}`, branch]);
} catch { /* 首次推送时远端分支刚建立，设不上不影响 */ }

console.log('');
console.log('手机端：酒馆 → 扩展 → 安装扩展，粘贴这个地址');
console.log(`  ${cleanUrl}`);
