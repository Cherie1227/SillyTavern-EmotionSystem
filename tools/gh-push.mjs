/*
 * 一步到位：建仓库（若不存在）→ 配远程 → 推送
 *
 * token 从 D:/系统/.gh-token 读取（纯文本一行），绝不打印、不写进 git config。
 * 用法：node tools/gh-push.mjs [仓库名]
 */

import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const TOKEN_FILE = 'D:/系统/.gh-token';
const DEFAULT_REPO = 'SillyTavern-EmotionSystem-v2';
const repoName = process.argv[2] ?? DEFAULT_REPO;
const cwd = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

function fail(message) {
    console.error(`✗ ${message}`);
    process.exit(1);
}

if (!existsSync(TOKEN_FILE)) {
    fail(`找不到 ${TOKEN_FILE}。需要在这个文件里放一行 GitHub token。`);
}

const token = readFileSync(TOKEN_FILE, 'utf8').trim();
if (!token) fail('token 文件是空的');
if (/\s/.test(token)) fail('token 里含空白字符，可能粘多行了');

const api = async (path, init = {}) => {
    const response = await fetch(`https://api.github.com${path}`, {
        ...init,
        headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'emotion-system-v2-push',
            ...(init.body ? { 'Content-Type': 'application/json' } : {}),
            ...init.headers,
        },
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text.slice(0, 300) }; }
    return { ok: response.ok, status: response.status, data };
};

const me = await api('/user');
if (!me.ok) fail(`token 无效或过期（HTTP ${me.status}）${me.data?.message ? '：' + me.data.message : ''}`);
const login = me.data.login;
const scopes = me.headers?.get?.('x-oauth-scopes') ?? '';
console.log(`✓ token 属于 ${login}`);

const existing = await api(`/repos/${login}/${repoName}`);
let created = false;
if (existing.ok) {
    console.log(`✓ 仓库已存在：${login}/${repoName}`);
} else if (existing.status === 404) {
    const made = await api('/user/repos', {
        method: 'POST',
        body: JSON.stringify({
            name: repoName,
            description: '情绪系统 v2 — SillyTavern 扩展（新框架，与 0.6.x 不共用语义层）',
            private: false,
            has_issues: true,
            has_wiki: false,
            auto_init: false,
        }),
    });
    if (!made.ok) {
        const hint = made.status === 403 ? '（fine-grained token 需要在 Account 权限里勾「Administration: Read and write」才能建仓库）' : '';
        fail(`建仓库失败 HTTP ${made.status}${hint}：${made.data?.message ?? JSON.stringify(made.data)}`);
    }
    created = true;
    console.log(`✓ 已新建仓库：${login}/${repoName}`);
} else {
    fail(`查询仓库失败 HTTP ${existing.status}：${existing.data?.message ?? ''}`);
}

const remoteUrl = `https://github.com/${login}/${repoName}.git`;
const authUrl = `https://x-access-token:${token}@github.com/${login}/${repoName}.git`;

const git = (args, extra = []) => execFileSync('git', [...extra, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

try {
    const remotes = git(['remote']).split('\n').map((x) => x.trim());
    if (!remotes.includes('origin')) git(['remote', 'add', 'origin', remoteUrl]);
    else git(['remote', 'set-url', 'origin', remoteUrl]);
    console.log(`✓ origin → ${remoteUrl}`);
} catch (error) {
    fail(`配置远程失败：${error.stderr ?? error.message}`);
}

try {
    // 用带 token 的 URL 推送，但绝不用 -u：否则 origin 的 upstream 会记下含 token 的地址
    git(['push', authUrl, 'HEAD:main'], ['-c', 'credential.helper=']);
    console.log('✓ 已推送到 main');
} catch (error) {
    fail(`推送失败：${(error.stderr ?? error.message).toString().replaceAll(token, '***').slice(0, 400)}`);
}

// upstream 单独指向不含 token 的地址
try {
    git(['branch', '--set-upstream-to=origin/main', 'main']);
} catch {
    // 首次推送时远端分支可能刚建立，失败不影响后续推送
}

console.log('');
console.log('手机端安装地址（酒馆 → 扩展 → 安装扩展，粘贴这个）：');
console.log(`  https://github.com/${login}/${repoName}`);
if (created) console.log('（新仓库刚建好，GitHub 可能要几秒才对外可见）');
