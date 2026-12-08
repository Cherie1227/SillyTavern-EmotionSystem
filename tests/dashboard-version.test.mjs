import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { useDashboardVersion } from '../dashboard/dashboard-version.js';

function setup(t, embedded) {
    const state = [];
    const parent = {};
    const win = Object.assign(new EventTarget(), {
        parent, location: new URL('https://host.invalid/extensions/test/dashboard/index.html'),
    });
    const oldWindow = globalThis.window;
    globalThis.window = win;
    let cleanup;
    const value = useDashboardVersion({
        useState: initial => [initial, updated => state.push(updated)],
        useEffect: run => { cleanup = run(); },
    }, embedded);
    t.after(() => {
        cleanup();
        if (oldWindow === undefined) delete globalThis.window;
        else globalThis.window = oldWindow;
    });
    return { value, win, state };
}

test('嵌入版本独立于聊天快照，只采纳当前父窗口的同源安装版本', t => {
    const { win, state, value } = setup(t, true);
    assert.equal(value, '');
    function post(source, origin) {
        win.dispatchEvent(Object.assign(new Event('message'), {
            data: { source: 'emotion-system-dashboard', type: 'version', version: ' 1.2.3 ' }, source, origin,
        }));
    }
    post({}, win.location.origin);
    post(win.parent, 'https://other.invalid');
    assert.deepEqual(state, []);
    post(win.parent, win.location.origin);
    assert.deepEqual(state, ['1.2.3']);
});

test('直接打开看板从当前扩展安装目录读取清单', async t => {
    const original = globalThis.fetch;
    const requests = [];
    t.after(() => { globalThis.fetch = original; });
    globalThis.fetch = async (url, options) => {
        requests.push([url.href, options.cache]);
        return { ok: true, json: async () => ({ version: '4.5.6' }) };
    };
    const { value, state } = setup(t, false);
    assert.equal(value, '');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(requests, [['https://host.invalid/extensions/test/manifest.json', 'no-store']]);
    assert.deepEqual(state, ['4.5.6']);
});

test('发布入口引用的看板构建加载安装版本模块', async () => {
    const dashboard = new URL('../dashboard/', import.meta.url);
    const html = await readFile(new URL('index.html', dashboard), 'utf8');
    const entry = html.match(/<script\b[^>]*\bsrc="([^"]+)"/u);
    assert.ok(entry);
    const bundle = await readFile(new URL(entry[1], dashboard), 'utf8');
    assert.match(bundle, /from\s*["']\.\.\/dashboard-version\.js["']/u);
});
