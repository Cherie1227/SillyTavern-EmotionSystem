import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatArchive } from '../src/platform/chat-archive.js';
import { ROOT_KEY } from '../src/platform/context.js';
import { createTurnRuntime } from '../src/platform/turn-runtime.js';
import { createDashboardCommands } from '../src/panel/dashboard-commands.js';

const player = { currentUserId: 'persona:test' };
function fixture(save) {
    let context = {
        chatId: 'archive-test', characterId: 0, characters: [{ name: '测试', avatar: 'test.png' }],
        chat: [{ name: '测试', mes: '测试存档原文', extra: { emotion_system_anima_recall: { original: true } } }],
        chatMetadata: { world_info: '原世界书', [ROOT_KEY]: { importedRoles: ['配角'] } },
        getRequestHeaders: () => ({}),
    };
    function connect() {
        return createChatArchive({ getContext: () => context, rulesVersion: 'reset-test',
            reduce: (_, input) => ({ gain: input.gain }), ...(save && { save }) });
    }
    const api = connect();
    async function seed() {
        await api.chooseInit(await api.open(player), 'quick', ['actor'], { useAnima: true });
        await api.setRoster(await api.open(player), ['actor'], { actor: { emotion: true } });
        await api.commit(await api.open(player), { input: { gain: 98 }, summary: { label: '旧判定' } });
    }
    return { api, connect, seed, ctx: () => context, switchTo: next => { context = next; } };
}

test('从看板重置整个当前聊天，重新读盘后可建档、可撤销，并保留素材和角色名单', async t => {
    const kit = fixture();
    let disk;
    kit.ctx().saveMetadata = async function () { disk = structuredClone([{ chat_metadata: this.chatMetadata }, ...this.chat]); };
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        assert.equal(url, '/api/chats/get');
        assert.equal(JSON.parse(options.body).file_name, kit.ctx().chatId);
        return Response.json(disk);
    });
    await kit.seed();
    const chatBefore = structuredClone(kit.ctx().chat);
    const old = structuredClone(disk[0].chat_metadata[ROOT_KEY].archive);
    const commands = createDashboardCommands({ inspectArchive: kit.api.inspectReset, changeArchive: kit.api.changeReset });
    const { archive: info } = await commands.handle('archive-inspect');
    assert.equal(info.records, 1);
    await commands.handle('archive-change', { action: 'reset', token: info.token });
    assert.deepEqual(disk[0].chat_metadata[ROOT_KEY].resetBackup.archive, old);
    assert.deepEqual(disk.slice(1), chatBefore);
    assert.equal(disk[0].chat_metadata.world_info, '原世界书');
    assert.deepEqual(disk[0].chat_metadata[ROOT_KEY].importedRoles, ['配角']);
    kit.ctx().chatMetadata = structuredClone(disk[0].chat_metadata);
    const reloaded = kit.connect();
    const empty = await reloaded.open(player);
    assert.deepEqual(empty.roster, old.roster);
    assert.equal(empty.init, undefined);
    assert.equal(empty.state, undefined);
    assert.deepEqual(await empty.activeReadings(), []);
    assert.deepEqual(await empty.historicalReadings(), []);
    assert.equal(empty.awaitingResetSetup, true);
    const runtime = createTurnRuntime({ archive: reloaded, getContext: kit.ctx, getConfig: () => ({ enabled: true, judgeEnabled: true }),
        getGuard: () => ({ isValid: () => true }), getCurrentUserId: async () => player.currentUserId,
        call: () => assert.fail('重置或未选来源的自动判定不能请求模型') });
    assert.deepEqual(await runtime.run(), { status: 'skipped', reason: 'resetNeedsInit' });
    const resetStatus = await reloaded.inspectReset();
    assert.equal(resetStatus.canReset, false);
    assert.equal(resetStatus.canRestore, true);
    await assert.rejects(reloaded.changeReset('reset', resetStatus.token), /待建档/);
    await reloaded.chooseInit(await reloaded.open(player), 'fromNow', ['actor']);
    const newView = await reloaded.open(player);
    assert.equal(newView.awaitingResetSetup, false);
    await reloaded.commit(newView, { input: { gain: 3 } });
    assert.deepEqual((await reloaded.open(player)).state, { gain: 3 });
    await reloaded.changeReset('restore', (await reloaded.inspectReset()).token);
    const restored = await reloaded.open(player);
    assert.deepEqual(restored.state, { gain: 98 });
    assert.deepEqual(restored.init, old.init);
    assert.deepEqual(disk[0].chat_metadata[ROOT_KEY].archive.records, old.records);
    assert.ok(restored.revision > old.revision);
    assert.equal((await reloaded.inspectReset()).canRestore, false);
    assert.equal(disk[0].chat_metadata[ROOT_KEY].resetBackup, undefined);
});

test('读回只有新档而缺少备份，或恢复写入失败时保留原状态和重试能力', async t => {
    const kit = fixture();
    let disk, omitBackup = false, failSave = false;
    kit.ctx().saveMetadata = async function () {
        if (failSave) throw new Error('模拟保存失败');
        disk = structuredClone([{ chat_metadata: this.chatMetadata }, ...this.chat]);
    };
    t.mock.method(globalThis, 'fetch', async () => {
        const result = structuredClone(disk);
        if (omitBackup) delete result[0].chat_metadata[ROOT_KEY].resetBackup;
        return Response.json(result);
    });
    await kit.seed();
    const root = kit.ctx().chatMetadata[ROOT_KEY];
    const old = root.archive;
    omitBackup = true;
    await assert.rejects(kit.api.changeReset('reset', (await kit.api.inspectReset()).token), /unconfirmed/);
    assert.equal(root.archive, old);
    assert.equal(root.resetBackup, undefined);
    omitBackup = false;
    await kit.api.changeReset('reset', (await kit.api.inspectReset()).token);
    const blank = root.archive;
    const backup = root.resetBackup;
    failSave = true;
    await assert.rejects(kit.api.changeReset('restore', (await kit.api.inspectReset()).token), /模拟保存失败/);
    assert.equal(root.archive, blank);
    assert.equal(root.resetBackup, backup);
    assert.equal((await kit.api.inspectReset()).canRestore, true);
});

test('旧格式无需先解码；切聊天、分支复制、旧判定及过期确认不会覆盖当前档', async () => {
    const kit = fixture(async () => {});
    const parent = kit.ctx();
    const root = parent.chatMetadata[ROOT_KEY];
    root.archive = { version: 0, oldState: { value: 98 } };
    await assert.rejects(kit.api.open(player), /unsupported/);
    const preview = await kit.api.inspectReset();
    const other = { ...parent, chatId: 'other', chatMetadata: {} };
    kit.switchTo(other);
    await assert.rejects(kit.api.changeReset('reset', preview.token), /重新确认/);
    assert.deepEqual(other.chatMetadata, {});
    kit.switchTo(parent);
    await kit.api.changeReset('reset', (await kit.api.inspectReset()).token);
    const child = { ...parent, chatId: 'fork', chat: structuredClone(parent.chat), chatMetadata: structuredClone(parent.chatMetadata) };
    kit.switchTo(child);
    const childInfo = await kit.api.inspectReset();
    assert.equal(childInfo.canRestore, false);
    await assert.rejects(kit.api.changeReset('restore', childInfo.token), /没有可恢复/);
    kit.switchTo(parent);
    const staleView = await kit.api.open(player);
    await kit.api.changeReset('restore', (await kit.api.inspectReset()).token);
    assert.deepEqual(root.archive, { version: 0, oldState: { value: 98 } });
    await assert.rejects(kit.api.commit(staleView, { input: { gain: 5 } }), /stale/);
    await assert.rejects(kit.api.changeReset('reset', preview.token), /重新确认/);
});

test('同一确认连点只写一次；等待保存期间换到另一聊天不能误重置', async () => {
    let hold, resolveWrite;
    const kit = fixture(async () => {
        if (hold) { hold(); await new Promise(resolve => { resolveWrite = resolve; }); }
    });
    await kit.seed();
    const info = await kit.api.inspectReset();
    const started = new Promise(resolve => { hold = resolve; });
    const reset = kit.api.changeReset('reset', info.token);
    const duplicate = kit.api.changeReset('reset', info.token);
    await assert.rejects(duplicate, /重新确认/);
    await started;
    const parent = kit.ctx();
    const other = { ...parent, chatId: 'second', chatMetadata: {} };
    const waiting = kit.api.inspectReset();
    kit.switchTo(other);
    resolveWrite();
    await reset;
    await assert.rejects(waiting, /stale/);
    assert.deepEqual(other.chatMetadata, {});
    assert.equal(parent.chatMetadata[ROOT_KEY].resetBackup.archive.head.state.gain, 98);
});
