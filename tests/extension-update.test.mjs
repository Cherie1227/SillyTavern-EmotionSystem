import test from 'node:test';
import assert from 'node:assert/strict';
import { createExtensionUpdater } from '../src/platform/extension-update.js';

const name = '心迹 mobile';
const moduleDir = new URL('http://localhost:8000/scripts/extensions/third-party/' + encodeURIComponent(name) + '/');
const hash = 'a'.repeat(40);
const nextHash = 'b'.repeat(40);
const installed = (type = 'local') => [{ name: 'third-party/' + name, type }];
const version = (isUpToDate, currentCommitHash = hash) => ({ isUpToDate, currentCommitHash, currentBranchName: 'main', remoteUrl: 'test' });
const pulled = (isUpToDate, commit) => ({ isUpToDate, shortCommitHash: commit.slice(0, 7) });
const json = data => Response.json(data);

function fixture(responses, url = moduleDir) {
    const calls = [];
    const updater = createExtensionUpdater({
        moduleDir: url,
        getRequestHeaders: () => ({ 'Content-Type': 'application/json', 'X-CSRF-Token': 'fixture' }),
        async fetchImpl(path, options) {
            calls.push({ path, ...options });
            assert.ok(responses.length, 'Unexpected request: ' + path);
            const reply = responses.shift();
            if (reply instanceof Error) throw reply;
            return reply;
        },
    });
    return { updater, calls };
}

for (const scope of ['local', 'global']) {
    test('check is read-only and manual update targets the discovered ' + scope + ' installation', async () => {
        const { updater, calls } = fixture([
            json(installed(scope)), json(version(false)),
            json(installed(scope)), json(pulled(false, nextHash)),
        ]);
        assert.equal(await updater.check(), 'available');
        assert.equal(await updater.update(), 'updated');
        assert.deepEqual(calls.map(row => row.path), [
            '/api/extensions/discover', '/api/extensions/version', '/api/extensions/discover', '/api/extensions/update',
        ]);
        for (const request of [calls[1], calls[3]]) {
            assert.equal(request.method, 'POST');
            assert.equal(request.headers['X-CSRF-Token'], 'fixture');
            assert.deepEqual(JSON.parse(request.body), { extensionName: name, global: scope === 'global' });
        }
    });
}

test('a current extension stays current and a manual check never changes the installed branch', async () => {
    const { updater, calls } = fixture([json(installed()), json({ ...version(true), currentBranchName: 'custom' }),
        json(installed()), json(pulled(true, hash))]);
    assert.equal(await updater.check(), 'current');
    assert.equal(await updater.update(), 'current');
    assert.ok(calls.every(call => !call.path.includes('switch')));
});

test('an update that completed after a lost reply is recognized on retry and on a second check', async () => {
    const { updater } = fixture([
        json(installed()), json(version(false)),
        json(installed()), new TypeError('sample transport message'),
        json(installed()), json(pulled(true, nextHash)),
        json(installed()), json(version(true, nextHash)),
    ]);
    assert.equal(await updater.check(), 'available');
    await assert.rejects(updater.update(), /连接中断/);
    assert.equal(await updater.update(), 'updated');
    assert.equal(await updater.check(), 'updated');
});

test('a non-git installation, an incomplete response and an HTML login page are not reported as current', async () => {
    for (const reply of [json({ currentCommitHash: '', remoteUrl: '', isUpToDate: true }), json({ isUpToDate: 'true' }),
        json({ isUpToDate: true }), new Response('<html>login</html>')]) {
        const { updater } = fixture([json(installed()), reply]);
        await assert.rejects(updater.check(), /Git 记录|信息不完整/);
    }
});

test('scope is re-resolved on each click and an ambiguous, missing or renamed installation cannot update another folder', async () => {
    for (const listing of [[], [{ name: 'third-party/alias' + name, type: 'local' }], installed('system'),
        [...installed(), ...installed('global')], {}]) {
        const { updater, calls } = fixture([json(installed()), json(version(false)), json(listing)]);
        assert.equal(await updater.check(), 'available');
        await assert.rejects(updater.update(), /安装位置|信息不完整/);
        assert.equal(calls.length, 3);
    }
});

test('a global update denied by the host can be retried without selecting a personal installation', async () => {
    const { updater, calls } = fixture([
        json(installed('global')), new Response('private server path', { status: 403 }),
        json(installed('global')), json(pulled(false, nextHash)),
    ]);
    await assert.rejects(updater.update(), /全局扩展管理权限/);
    assert.equal(await updater.update(), 'updated');
    assert.ok(calls.filter(row => row.method === 'POST').every(row => JSON.parse(row.body).global));
});

test('moving the active installation to another scope requires a fresh page before updating', async () => {
    for (const [before, after] of [['local', 'global'], ['global', 'local']]) {
        const responses = [json(installed(before)), json(version(false)), json(installed(after)), json(installed(after))];
        const { updater, calls } = fixture(responses);
        assert.equal(await updater.check(), 'available');
        await assert.rejects(updater.update(), /安装位置已改变.*刷新/);
        await assert.rejects(updater.check(), /安装位置已改变.*刷新/);
        assert.deepEqual(calls.map(row => row.path.split('/').pop()), ['discover', 'version', 'discover', 'discover']);

        const fresh = fixture([json(installed(after)), json(version(false)), json(installed(after)), json(pulled(false, nextHash))]);
        assert.equal(await fresh.updater.check(), 'available');
        assert.equal(await fresh.updater.update(), 'updated');
        assert.equal(JSON.parse(fresh.calls.at(-1).body).global, after === 'global');
    }
});

test('the standalone preview and an invalid folder have no update target', async () => {
    for (const url of ['http://localhost/preview/', new URL('%2F/', moduleDir)]) {
        const { updater, calls } = fixture([], url);
        await assert.rejects(updater.update(), /已安装扩展/);
        assert.equal(calls.length, 0);
    }
});
