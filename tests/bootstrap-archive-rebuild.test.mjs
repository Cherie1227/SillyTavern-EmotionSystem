import assert from 'node:assert/strict';
import test from 'node:test';
import { createChatArchive } from '../src/platform/chat-archive.js';
import { ROOT_KEY } from '../src/platform/context.js';

const options = { currentUserId: 'u' };
function setup() {
    const context = { chatId: 'history', characterId: 1, chat: [], chatMetadata: {} };
    let saves = 0, fail = false;
    const api = createChatArchive({ getContext: () => context, rulesVersion: 'r1', hotLimit: 1,
        reduce: (previous, input) => ({ total: (previous?.total ?? 0) * 2 + input.sections.gain }),
        save: async () => { if (fail) throw Error('disk'); saves++; } });
    const summary = state => ({ total: state.total });
    const present = state => ({ xml: String(state.total) });
    async function add(gain, ids = ['actor']) {
        const index = context.chat.length;
        context.chat.push({ name: '角色', mes: '已记录的原始消息正文' + index, message_id: String(index) });
        const view = await api.open(options);
        const input = { frame: { currentUserId: 'u', roles: ids.map(characterId => ({ characterId, modules: ['relationship'] })),
            current: [{ messageRef: view.turnId, messageIndex: index, text: context.chat.at(-1).mes, isUser: false }] }, sections: { gain } };
        return api.commit(view, { input, summary, present });
    }
    return { api, context, add, summary, present, saves: () => saves, fail: () => { fail = true; } };
}

test('从压缩存档的最早接入点替换输入，原样重放其后每楼且只保存一次', async () => {
    const { api, add, summary, present, saves, context } = setup();
    await add(1); await add(2); await add(3);
    const view = await api.open(options);
    assert.equal(view.state.total, 11);
    assert.ok(context.chatMetadata[ROOT_KEY].archive.records[0].packed);
    const origin = await api.expansionOrigin(view, { roleIds: ['actor'] });
    assert.equal(origin.position, 0);
    assert.equal(origin.recordsToReplay, 2);
    assert.equal(origin.beforeState, undefined);
    const input = { ...origin.input, sections: { gain: 4 } };
    const rebuilt = await api.rebuildFromOrigin(view, { recordId: origin.recordId, input, summary, present, init: { mode: 'full' } });
    assert.equal(saves(), 4);
    assert.equal(rebuilt.state.total, 23);
    assert.equal(rebuilt.replayed, 2);
    const after = await api.open(options);
    assert.equal(after.init.mode, 'full');
    assert.equal(after.state.injection, '23');
    assert.equal(after.beforeState.total, 10);
    assert.deepEqual(after.storedInput, view.storedInput);
    assert.deepEqual((await after.activeReadings()).map(row => row.summary.total), [4,10,23]);
    assert.deepEqual(await after.historicalReadings(), []);
});

test('指定角色的首次加入楼独立定位，拒绝混选不同起点', async () => {
    const { api, add, summary, present } = setup();
    await add(1); await add(2, ['actor','guest']); await add(3);
    const view = await api.open(options);
    const origin = await api.expansionOrigin(view, { roleIds: ['guest'] });
    assert.equal(origin.position, 1);
    assert.equal(origin.beforeState.total, 1);
    await assert.rejects(api.expansionOrigin(view, { roleIds: ['actor','guest'] }), /distinct-origins/);
    assert.equal(await api.expansionOrigin(view, { roleIds: ['new'] }), null);
    assert.equal((await api.rebuildFromOrigin(view, { recordId: origin.recordId, input: { ...origin.input, sections: { gain: 7 } },
        summary, present })).state.total, 21);
});

test('错楼、错玩家、证据损坏、变体切换与落盘中断均不写入半条链', async () => {
    const kit = setup();
    const { api, add, context, summary, present } = kit;
    await add(1); await add(2);
    const view = await api.open(options), original = JSON.stringify(context.chatMetadata);
    const origin = await api.expansionOrigin(view, { roleIds: ['actor'] });
    const run = input => api.rebuildFromOrigin(view, { recordId: origin.recordId, input, summary, present });
    await assert.rejects(run({ ...origin.input, frame: { ...origin.input.frame, roles: [{ characterId: 'actor', modules: ['relationship','state'] }] } }),
        /scope-changed/);
    for (const patch of [{ currentUserId: 'other' }, { current: view.storedInput.frame.current }]) {
        await assert.rejects(run({ ...origin.input, frame: { ...origin.input.frame, ...patch } }), /input-unavailable/);
        assert.equal(JSON.stringify(context.chatMetadata), original);
    }
    await assert.rejects(run({ ...origin.input, frame: { ...origin.input.frame, current: [
        { messageRef: 'missing', messageIndex: 0 }, ...origin.input.frame.current] } }), /source-changed/);
    kit.fail();
    await assert.rejects(run(origin.input), /disk/);
    assert.equal(JSON.stringify(context.chatMetadata), original);
    context.chat[0].mes = '已经编辑过';
    await assert.rejects(run(origin.input), /stale/);
    assert.equal(JSON.stringify(context.chatMetadata), original);
});

test('中段压缩输入校验失败时不留下已重新算过的前半段', async () => {
    const { api, add, context, summary, present, saves } = setup();
    await add(1); await add(2); await add(3);
    const view = await api.open(options);
    const origin = await api.expansionOrigin(view, { roleIds: ['actor'] });
    const archive = context.chatMetadata[ROOT_KEY].archive;
    archive.records[1].packed.digest = 'changed';
    const before = JSON.stringify(archive);
    await assert.rejects(api.rebuildFromOrigin(view, { recordId: origin.recordId, input: { ...origin.input, sections: { gain: 8 } },
        summary, present }), /archive-corrupt/);
    assert.equal(JSON.stringify(context.chatMetadata[ROOT_KEY].archive), before);
    assert.equal(saves(), 3);
});
