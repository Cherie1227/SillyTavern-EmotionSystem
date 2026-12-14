import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatArchive } from '../src/platform/chat-archive.js';
import { buildDashboardRoleStore } from '../src/panel/dashboard-snapshot.js';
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

const setupView = kit => kit.api.readRoleSetup({ ...player, includeSetup: true });
const asReplacement = view => ({ setupToken: view.setup.token, replaceChoice: true });

test('未判定的旧快速建档可显式改选，三个范围、Anima、旧备份及名单互不污染', async () => {
    const kit = fixture(async () => {});
    await kit.seed();
    await kit.api.changeReset('reset', (await kit.api.inspectReset()).token);
    const backup = structuredClone(kit.ctx().chatMetadata[ROOT_KEY].resetBackup);
    const roster = backup.archive.roster;
    const people = [{ key: 'actor', name: '甲', kind: 'char' }];
    const runtime = createTurnRuntime({ archive: kit.api, getContext: kit.ctx, getConfig: () => ({ enabled: true }), getRoles: () => [],
        getGuard: () => ({ isValid: () => true }), getCurrentUserId: async () => player.currentUserId,
        call: () => assert.fail('保存范围不能请求模型') });
    const getRoleStore = async () => buildDashboardRoleStore({ people, ...player, view: await setupView(kit) });
    const { handle } = createDashboardCommands({ getRoleStore, runtime, getPeople: () => people });
    const pending = await getRoleStore();
    assert.equal(pending.setup.awaitingResetSetup, true);
    assert.equal(pending.initialization, undefined);
    assert.deepEqual(await runtime.run({ trigger: 'manual', selectedIds: new Set(['actor']) }), { status: 'skipped', reason: 'resetNeedsInit' });
    // Same on-disk state as an older version's cancelled initial judgement.
    let view = await kit.api.chooseInit(await kit.api.open(player), 'quick', ['actor']);
    assert.equal(view.setup.canReplace, true);
    assert.deepEqual(view.setup, (await getRoleStore()).setup);
    const plain = { roleIds: ['actor'], mode: 'full', setupToken: view.setup.token };
    await assert.rejects(handle('role-init', plain), /重新确认/);
    await assert.rejects(kit.api.chooseInit(view, 'full', ['actor']), /archive-init-complete/);
    await assert.rejects(kit.api.chooseInit(view, 'full', ['actor'], { replaceChoice: true }), /archive-init-complete/);
    for (const mode of ['full', 'quick', 'fromNow', 'quick']) {
        const change = { mode, roleIds: ['actor'], ...asReplacement(view), ...(mode === 'quick' && {
            useAnima: true, animaSliceRefs: ['anima_' + 'a'.repeat(64)],
        }) };
        const { roleStore } = await handle('role-init', change);
        assert.equal(roleStore.initialization.mode, mode);
        assert.equal(roleStore.initialization.useAnima, mode === 'quick');
        assert.equal(roleStore.initialization.animaBackgroundCount, mode === 'quick' ? 1 : undefined);
        assert.equal(roleStore.setup.records, 0);
        assert.notEqual(roleStore.setup.token, view.setup.token);
        assert.deepEqual((await kit.connect().open(player)).roster, roster);
        assert.deepEqual(kit.ctx().chatMetadata[ROOT_KEY].resetBackup, backup);
        await assert.rejects(handle('role-init', change), /已变化/);
        view = await kit.api.open(player);
    }
    await kit.api.changeReset('restore', (await kit.api.inspectReset()).token);
    assert.deepEqual((await kit.api.open(player)).init, backup.archive.init);
    assert.equal((await kit.api.open(player)).state.gain, 98);
});

test('非活动记录、其他玩家和只有存档头的聊天均不能改选', async () => {
    const kit = fixture(async () => {});
    await kit.seed();
    kit.ctx().chat[0].mes = '另一分支回复';
    for (const testPlayer of [player, { currentUserId: 'other' }]) {
        const view = await kit.api.open(testPlayer);
        assert.equal(view.activeReadingIds.length, 0);
        assert.equal(view.setup.locked, true);
        assert.equal(view.setup.canReplace, false);
        await assert.rejects(kit.api.chooseInit(view, 'fromNow', ['actor'], asReplacement(view)), /archive-init-complete/);
    }
    kit.ctx().chatMetadata[ROOT_KEY].archive.records = [];
    const headOnly = await kit.api.open(player);
    assert.equal(headOnly.setup.locked, true);
    await assert.rejects(kit.api.chooseInit(headOnly, 'full', ['actor'], asReplacement(headOnly)), /archive-init-complete/);
});

test('换聊天、换玩家或已判定时，旧表单不能跨档覆盖，切换名单不误锁', async () => {
    const kit = fixture(async () => {});
    const first = await kit.api.chooseInit(await kit.api.open(player), 'quick', ['actor']);
    const roster = await kit.api.setRoster(first, ['actor']);
    assert.equal(roster.setup.token, first.setup.token);
    const other = await kit.api.open({ currentUserId: 'another' });
    await assert.rejects(kit.api.chooseInit(other, 'full', ['actor'], asReplacement(first)), /已变化/);
    const parent = kit.ctx();
    kit.switchTo({ ...parent, chatMetadata: structuredClone(parent.chatMetadata), chatId: 'other' });
    const child = await kit.api.open(player);
    await assert.rejects(kit.api.chooseInit(child, 'full', ['actor'], asReplacement(first)), /已变化/);
    kit.switchTo(parent);
    const before = await kit.api.open(player);
    await kit.api.commit(before, { input: { gain: 3 } });
    await assert.rejects(kit.api.chooseInit(before, 'full', ['actor'], asReplacement(before)), /stale|已变化/);
    assert.equal((await kit.api.open(player)).state.gain, 3);
});

test('重选写入失败不丢原设置、关系背景和旧备份，可重试且不沿用原背景', async () => {
    let fail = false;
    const kit = fixture(async () => { if (fail) throw new Error('模拟写入失败'); });
    await kit.seed();
    await kit.api.changeReset('reset', (await kit.api.inspectReset()).token);
    const first = await kit.api.chooseInit(await kit.api.open(player), 'quick', ['actor'], { backgroundFact: '旧背景' });
    const old = structuredClone(kit.ctx().chatMetadata);
    fail = true;
    await assert.rejects(kit.api.chooseInit(first, 'fromNow', ['actor'], asReplacement(first)), /模拟写入失败/);
    assert.deepEqual(kit.ctx().chatMetadata, old);
    fail = false;
    const next = await kit.api.chooseInit(await kit.api.open(player), 'fromNow', ['actor'], asReplacement(first));
    assert.equal(next.init.confirmedBackground, undefined);
    assert.equal(next.init.mode, 'fromNow');
    assert.deepEqual(kit.ctx().chatMetadata[ROOT_KEY].resetBackup, old[ROOT_KEY].resetBackup);
});
