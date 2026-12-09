import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatArchive } from '../src/platform/chat-archive.js';
import { ROOT_KEY } from '../src/platform/context.js';
import { settleTurn } from '../src/domain/turn.js';
import { parseJudgeResponse } from '../src/judge/response.js';
import { readDashboardTimeline } from '../src/panel/dashboard-snapshot.js';

const options = { currentUserId: 'persona:lin' };
const chat = (chatId = 'parent') => ({ chatId, characterId: 1, chat: [], chatMetadata: {} });
const message = (text, id) => ({ name: '许秋', mes: text, ...(id && { message_id: id }) });
const data = (gain, actor = 'xu', scale = 1) => ({
    frame: { currentUserId: options.currentUserId }, observations: { [actor]: gain }, config: { scale },
});
function create(hotLimit = 100) {
    let context = chat();
    let shouldFail = false;
    const api = createChatArchive({
        getContext: () => context, rulesVersion: 'test-rules', hotLimit, now: () => 12345,
        save: async () => { if (shouldFail) throw new Error('save failed'); },
        reduce(previous, input) {
            const state = { ...previous };
            for (const [actor, gain] of Object.entries(input.observations)) {
                state[actor] = (state[actor] ?? 0) + gain * input.config.scale;
            }
            return state;
        },
    });
    async function add(text, n = 1) {
        context.chat.push(message(text));
        const view = await api.open(options);
        const { state } = await api.commit(view, { input: data(n), summary: { text, gain: n } });
        return state;
    }
    return { api, add, ctx: () => context, switchTo(c) { context = c; }, fail(v) { shouldFail = v; } };
}

test('T-STOR-01/02/06 delete, hide, reorder and edit keep independent historical identity (R-STOR-01/02/03/06)', async () => {
    const { api, add, ctx } = create();
    await add('A'); await add('B'); await add('C');
    let view = await api.open(options);
    const last = view.turnId;
    ctx().chat[1].is_system = true;
    view = await api.sync(options);
    assert.equal(view.turnId, last);
    assert.deepEqual(view.state, { xu: 3 });
    ctx().chat[1].is_system = false;
    await api.sync(options);
    const [deleted] = ctx().chat.splice(1, 1);
    view = await api.sync(options);
    assert.deepEqual(view.state, { xu: 1 });
    assert.equal(view.known, false);
    assert.deepEqual(await view.historicalReadings(), [
        { position: 1, status: 'check', messageId: 'local:3', turnId: last, judgedAt: 12345, summary: { text: 'C', gain: 1 } },
    ]);
    assert.ok(!ctx().chatMetadata[ROOT_KEY].archive.records.some(row => row.messageId === deleted.extra.emotion_system_message_id));
    await add('D', 7);
    assert.deepEqual((await api.open(options)).state, { xu: 8 });
    ctx().chat.reverse();
    assert.equal((await api.sync(options)).state, undefined);
    ctx().chat.reverse();
    ctx().chat[0].mes = 'edited A';
    assert.equal((await api.sync(options)).state, undefined);
});

test('T-STOR-03/04 stored swipe restores original inputs and latest replacement uses before image (R-STOR-02/04/05)', async () => {
    const { api, add, ctx } = create();
    await add('baseline', 4);
    await add('A', 3);
    ctx().chat[1].swipes = ['A', 'B'];
    ctx().chat[1].swipe_id = 1;
    let view = await api.sync(options);
    assert.equal(view.known, false);
    assert.deepEqual(view.beforeState, { xu: 4 });
    await api.commit(view, { input: data(3, 'xu', 10) });
    assert.deepEqual((await api.open(options)).state, { xu: 34 });
    ctx().chat[1].swipe_id = 0;
    view = await api.sync(options);
    assert.equal(view.known, true);
    assert.deepEqual(view.state, { xu: 7 });
    assert.deepEqual(view.storedInput, data(3));
    const changed = data(2, 'lin', 2);
    changed.observations.xu = view.storedInput.observations.xu;
    await api.commit(view, { input: changed });
    assert.deepEqual((await api.open(options)).state, { xu: 10, lin: 4 });
    assert.equal(ctx().chatMetadata[ROOT_KEY].archive.records.length, 3);
});

test('T-STOR-05 compressed 120-floor archive restores tenth floor and isolates branch writes (R-STOR-05/07)', async () => {
    const kit = create();
    for (let i = 1; i <= 120; i++) await kit.add('归档复核'.repeat(12) + i);
    const parent = kit.ctx();
    const serialized = JSON.stringify(parent.chatMetadata);
    assert.equal(parent.chatMetadata[ROOT_KEY].archive.records.filter(row => row.packed).length, 20);
    assert.equal(parent.chatMetadata[ROOT_KEY].archive.records.filter(row => row.payload).length, 100);
    const child = { ...structuredClone(parent), chatId: 'child' };
    child.chat.length = 10;
    kit.switchTo(child);
    const display = await kit.api.readCurrent(options);
    assert.deepEqual(display.state, { xu: 10 });
    assert.deepEqual(display.activeHeadInput, data(1));
    assert.equal(JSON.stringify(child.chatMetadata), serialized);
    let view = await kit.api.sync(options);
    assert.deepEqual(view.state, { xu: 10 });
    assert.deepEqual(view.beforeState, { xu: 9 });
    assert.equal(child.chatMetadata[ROOT_KEY].archive.records.length, 10);
    await kit.api.commit(view, { input: data(5) });
    assert.deepEqual((await kit.api.open(options)).state, { xu: 14 });
    kit.switchTo(parent);
    assert.equal(JSON.stringify(parent.chatMetadata), serialized);
    assert.deepEqual((await kit.api.open(options)).state, { xu: 120 });
    kit.switchTo({ ...child, chatMetadata: {} });
    view = await kit.api.open(options);
    assert.equal(view.state, undefined);
    assert.ok(view.diagnostics.some(item => item.code === 'archive-no-analysis-history'));
});

test('旧 PAD 共用引句和运动档名压缩后仍可重放，新楼只替换有独立证据的数值（R-STOR-04）', async () => {
    const context = chat();
    const openArchive = source => createChatArchive({
        getContext: () => source, rulesVersion: 'test-rules', hotLimit: 1, reduce: settleTurn, save: async () => {},
    });
    const archive = openArchive(context);
    const characterId = 'xu';
    const firstQuote = '许秋在屋里来回走动，眉头一直紧锁。';
    const nextQuote = '听到好消息后，许秋终于松了口气。';
    const frame = (view, index, text) => ({
        ...options, roles: [{ characterId, modules: ['state'] }],
        current: [{ messageRef: view.turnId, messageIndex: index, speakerId: characterId, isUser: false, text }],
    });
    context.chat.push(message(firstQuote, 'old'));
    const oldView = await archive.open(options);
    const oldEvidence = { messageRef: oldView.turnId, quote: firstQuote };
    const oldInput = { frame: frame(oldView, 0, firstQuote), sections: { state: { characters: [{
        characterId, pad: { p: '偏低', a: '偏高', ...oldEvidence }, motion: '背景', motionEvidence: oldEvidence,
    }] } } };
    await archive.commit(oldView, { input: oldInput });

    context.chat.push(message(nextQuote, 'new'));
    const newView = await archive.open(options);
    const nextFrame = frame(newView, 1, nextQuote);
    const response = { state: { characters: [{ characterId,
        pad: { p: { value: 13, messageRef: newView.turnId, quote: nextQuote } },
    }] } };
    const decoded = parseJudgeResponse(JSON.stringify(response), nextFrame);
    assert.deepEqual(decoded.diagnostics, []);
    await archive.commit(newView, { input: { frame: nextFrame, sections: decoded.sections } });
    assert.ok(context.chatMetadata[ROOT_KEY].archive.records[0].packed);

    const restoredContext = JSON.parse(JSON.stringify(context));
    const restored = openArchive(restoredContext);
    const latest = await restored.open(options);
    assert.deepEqual(latest.state.characters.xu.realtime.pad, { p: 13, a: 40, d: 0 });
    assert.equal(latest.state.characters.xu.realtime.motion, 20);
    restoredContext.chat.pop();
    const older = await restored.open(options);
    assert.deepEqual(older.state.characters.xu.realtime.pad, { p: -40, a: 40, d: 0 });
    assert.equal(older.state.characters.xu.realtime.motion, 20);
    assert.deepEqual(older.storedInput, oldInput);
});

test('D9 fails closed on duplicate identities, changed player, stale jobs, failed saves and credentials（R-STOR-06）', async () => {
    const kit = create();
    const { api } = kit;
    await kit.add('first');
    let view = await api.open(options);
    const copied = structuredClone(kit.ctx().chat[0]);
    kit.ctx().chat.push(copied);
    await assert.rejects(api.commit(view, { input: data(9) }), /stale/);
    let ambiguous = await api.open(options);
    assert.ok(ambiguous.diagnostics.some(item => item.code === 'archive-ambiguous-message'));
    await assert.rejects(api.commit(ambiguous, { input: data(9) }), /ambiguous/);
    kit.ctx().chat.pop();
    assert.equal((await api.open({ currentUserId: 'persona:other' })).state, undefined);
    view = await api.open(options);
    const prior = JSON.stringify(kit.ctx());
    await assert.rejects(api.commit(view, { input: { ...data(4), config: { apiKey: 'fake' } } }), /credentials/);
    kit.fail(true);
    await assert.rejects(api.commit(view, { input: data(4) }), /save failed/);
    assert.equal(JSON.stringify(kit.ctx()), prior);
    kit.fail(false);
    const jobs = await Promise.allSettled([api.commit(view, { input: data(4) }), api.commit(view, { input: data(8) })]);
    assert.deepEqual(jobs.map(j => j.status), ['fulfilled', 'rejected']);
    assert.match(jobs[1].reason.message, /stale/);
    assert.deepEqual((await api.open(options)).state, { xu: 4 });
});

test('D9 persists old-chat initial choice, detects invalid cold bytes, and preserves unrelated metadata（R-STOR-05）', async () => {
    const kit = create(1);
    kit.ctx().chatMetadata[ROOT_KEY] = { worldbookRoles: [1] };
    kit.ctx().chat.push(message('old'));
    kit.ctx().chat.push(message('new'));
    let view = await kit.api.open(options);
    assert.equal(view.requiresInitChoice, true);
    const originalRoles = ['xu', 'xu'];
    view = await kit.api.chooseInit(view, 'backfill', originalRoles);
    originalRoles.push('unexpected');
    assert.deepEqual(view.init, { mode: 'backfill', at: 12345, roleIds: ['xu'] });
    view = await kit.api.setRoster(view, ['lin'], { lin: { emotion: true } });
    assert.deepEqual(view.roster, { roleIds: ['lin'], moduleSwitches: { lin: { emotion: true } } });
    assert.deepEqual(view.init.roleIds, ['xu']);
    assert.equal(view.requiresInitChoice, false);
    await kit.api.commit(view, { input: data(1) });
    await kit.add('later');
    assert.deepEqual(kit.ctx().chatMetadata[ROOT_KEY].worldbookRoles, [1]);
    kit.ctx().chatMetadata[ROOT_KEY].archive.records[0].packed.digest = 'broken';
    kit.ctx().chat.pop();
    await assert.rejects(kit.api.readCurrent(options), /archive-corrupt/);
    await assert.rejects(kit.api.sync(options), /archive-corrupt/);
});

test('dashboard head read skips prior settlements; returns owned data and replays checked inputs if the saved head is invalid', async () => {
    const kit = create();
    let calls = 0;
    const api = createChatArchive({ getContext: kit.ctx, rulesVersion: 'test-rules', reduce(previous, input) {
        calls++;
        return { xu: (previous?.xu ?? 0) + input.observations.xu };
    } });
    assert.equal((await api.readCurrent(options)).state, undefined);
    await kit.api.setRoster(await kit.api.open(options), ['xu'], { xu: { relation: true } });
    await kit.add('first', 2);
    await kit.add('second', 3);
    const full = await api.open(options);
    assert.equal(calls, 1);
    calls = 0;
    const read = await api.readCurrent(options);
    for (const key of ['state', 'activeHeadInput', 'storedInput', 'roster']) assert.deepEqual(read[key], full[key]);
    assert.equal(calls, 0);
    await assert.rejects(api.commit(read, { input: data(6) }), /invalid-view/);
    read.state.xu = -1;
    read.roster.roleIds.length = 0;
    read.activeHeadInput.observations.xu = -1;
    const owned = await api.readCurrent(options);
    assert.deepEqual(owned.state, { xu: 5 });
    assert.deepEqual(owned.roster.roleIds, ['xu']);
    assert.deepEqual(owned.activeHeadInput, data(3));
    assert.equal((await api.readCurrent({ currentUserId: 'another' })).state, undefined);
    const previous = kit.ctx().chatMetadata[ROOT_KEY].archive.head;
    previous.state.xu = 999;
    assert.deepEqual((await api.readCurrent(options)).state, { xu: 5 });
    assert.equal(calls, 2);
    assert.equal(previous.state.xu, 999);
    kit.ctx().chat.push({ name: 'user', is_user: true, mes: 'after second' });
    const unjudged = await api.readCurrent(options);
    assert.equal(unjudged.storedInput, undefined);
    assert.deepEqual(unjudged.activeHeadInput, data(3));
});

test('dashboard read waits for a save and its queued successor; a failed write never leaks provisional state', async () => {
    const kit = create();
    await kit.add('first', 2);
    let resolveStarted, release, fail = true;
    const started = new Promise(resolve => { resolveStarted = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const api = createChatArchive({ getContext: kit.ctx, rulesVersion: 'test-rules',
        reduce: (_, input) => ({ xu: input.observations.xu }), async save() {
            resolveStarted();
            await gate;
            if (fail) { fail = false; throw new Error('save failed'); }
        } });
    const prior = await api.open(options);
    const first = api.commit(prior, { input: data(99) });
    await started;
    let settled = false;
    const reading = api.readCurrent(options).then(view => { settled = true; return view; });
    const second = api.commit(prior, { input: data(7) });
    await Promise.resolve();
    assert.equal(settled, false);
    release();
    await assert.rejects(first, /save failed/);
    await second;
    const head = await reading;
    assert.deepEqual(head.state, { xu: 7 });
    assert.deepEqual(head.activeHeadInput, data(7));
});

test('switching chats during a dashboard read discards the old result', async () => {
    const kit = create();
    await kit.add('original', 4);
    const pending = kit.api.readCurrent(options);
    kit.switchTo(chat('different'));
    await assert.rejects(pending, /archive-stale/);
    assert.equal((await kit.api.readCurrent(options)).state, undefined);
});

test('active readings retain their verified floor and timestamp across gaps, duplicate IDs, edits and deletions', async () => {
    const kit = create();
    const { api } = kit;
    const messages = kit.ctx().chat;
    async function addJudged(id, time) {
        messages.push({ ...message(id, id), send_date: time });
        await api.commit(await api.open(options), { input: data(1), summary: { text: id } });
    }
    messages.push(message('开场', 'start'));
    await addJudged('A', 101);
    messages.push(message('中间楼', 'gap'));
    await addJudged('B', 103);
    const shape = readings => readings.map(row => [row.summary.text, row.position, row.sentAt]);
    let view = await api.open(options);
    const first = view.activeReadingIds[0];
    assert.equal(view.activeHeadPosition, 3);
    assert.deepEqual(shape(await view.activeReadings()), [['A', 1, 101], ['B', 3, 103]]);
    assert.deepEqual(shape(await view.activeReadings(first)), [['B', 3, 103]]);
    assert.deepEqual(shape(await view.activeReadings(undefined, { beforeHead: true })), [['A', 1, 101]]);
    messages.push(structuredClone(messages[3]));
    view = await api.open(options);
    assert.ok(view.diagnostics.some(item => item.code === 'archive-ambiguous-message'));
    assert.deepEqual(shape(await view.activeReadings()), [['A', 1, 101]]);
    messages.pop();
    messages[3].mes = '重新编辑';
    view = await api.open(options);
    assert.equal(view.activeHeadPosition, 1);
    assert.deepEqual(shape(await view.activeReadings()), [['A', 1, 101]]);
    messages.splice(1, 1);
    view = await api.open(options);
    assert.equal(view.activeHeadPosition, -1);
    assert.deepEqual(await view.activeReadings(), []);
});

test('same-floor rejudgement updates the time on one record even when its emotion score is unchanged', async () => {
    const sentAt = Date.parse('2026-12-01T17:26:14Z');
    const ctx = { ...chat(), chat: [{ ...message('同一楼正文'), send_date: sentAt }] };
    let now = Date.parse('2026-12-09T05:20:43Z');
    const api = createChatArchive({ getContext: () => ctx, rulesVersion: 'test', now: () => now,
        reduce: () => ({ xu: 42 }), save: async () => {} });
    const summary = { characters: [{ characterId: 'xu', emotions: { anger: 42 } }] };
    const people = [{ key: 'xu', name: '许秋' }];
    const first = await api.commit(await api.open(options), { input: { ...data(42), reason: '第一次判断' }, summary });
    const initial = await readDashboardTimeline(await api.open(options), people);

    now = Date.parse('2026-12-09T06:29:38Z');
    const second = await api.commit(await api.open(options), { input: { ...data(42), reason: '本次判断' }, summary });
    const updated = await readDashboardTimeline(await api.open(options), people);

    assert.equal(second.revision, first.revision + 1);
    assert.notEqual(second.recordId, first.recordId);
    assert.equal(ctx.chat[0].send_date, sentAt);
    assert.equal(updated.records.length, 1);
    assert.equal(updated.latest.id, initial.latest.id);
    assert.equal(updated.latest.time, new Date(now).toLocaleString('zh-CN', { hour12: false }));
    assert.notEqual(updated.latest.time, initial.latest.time);
    assert.deepEqual(updated.emotionHistory, initial.emotionHistory);
});

test('the role setup reader returns owned chat and branch configuration without decoding a turn', async () => {
    const kit = create(1);
    await kit.api.chooseInit(await kit.api.open(options), 'quick', ['xu']);
    await kit.api.setRoster(await kit.api.open(options), ['xu'], { xu: { emotion: true } });
    await kit.add('first'); await kit.add('second');
    const full = await kit.api.open(options);
    const expected = { init: full.init, roster: full.roster };
    const parent = kit.ctx();
    const branch = { ...structuredClone(parent), chatId: 'branch' };
    branch.chat.pop();
    // A role-only read never decodes the cold turn or invokes its reducer.
    branch.chatMetadata[ROOT_KEY].archive.records[0].packed.digest = 'invalid';
    kit.switchTo(branch);
    const display = await kit.api.readRoleSetup(options);
    assert.deepEqual(display, expected);
    display.roster.roleIds.length = 0;
    assert.deepEqual(await kit.api.readRoleSetup(options), expected);
    await assert.rejects(kit.api.readCurrent(options), /archive-corrupt/);
    const stale = kit.api.readRoleSetup(options);
    kit.switchTo(parent);
    await assert.rejects(stale, /archive-stale/);
    kit.switchTo(chat('fresh'));
    assert.deepEqual(await kit.api.readRoleSetup(options), { init: undefined, roster: undefined });
});

test('role setup waits for queued roster writes and only returns the saved roster', async () => {
    const context = chat();
    let release, start, fail = true;
    const started = new Promise(resolve => { start = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const api = createChatArchive({ getContext: () => context, rulesVersion: 'test-rules', async save() {
        start();
        await gate;
        if (fail) { fail = false; throw new Error('save failed'); }
    } });
    const prior = await api.open(options);
    const failed = api.setRoster(prior, ['unconfirmed']);
    await started;
    let settled = false;
    const read = api.readRoleSetup(options).then(value => { settled = true; return value; });
    const saved = api.setRoster(prior, ['confirmed']);
    await Promise.resolve();
    assert.equal(settled, false);
    release();
    await assert.rejects(failed, /save failed/);
    await saved;
    assert.deepEqual((await read).roster, { roleIds: ['confirmed'] });
});

test('restoring readings checks the hot summary and can read earlier rows without a summary digest (R-STOR-04/05)', async () => {
    const kit = create();
    await kit.add('first', 2);
    const row = kit.ctx().chatMetadata[ROOT_KEY].archive.records[0];
    const view = await kit.api.open(options);
    assert.equal((await view.activeReadings())[0].summary.gain, 2);
    row.payload.summary.gain = 99;
    await assert.rejects(async () => (await kit.api.open(options)).activeReadings(), /archive-corrupt/);
    row.payload.summary.gain = 2;
    delete row.summaryDigest;
    assert.equal((await (await kit.api.open(options)).activeReadings())[0].summary.gain, 2);
});

test('D9 fork may select a saved alternate swipe at its final floor (R-STOR-07)', async () => {
    const kit = create();
    await kit.add('A', 2);
    const parent = kit.ctx();
    parent.chat[0].swipes = ['A', 'B'];
    parent.chat[0].swipe_id = 1;
    await kit.api.commit(await kit.api.open(options), { input: data(5) });
    const branch = structuredClone(parent);
    branch.chatId = 'branch on A';
    branch.chat[0].swipe_id = 0;
    kit.switchTo(branch);
    const view = await kit.api.sync(options);
    assert.equal(view.known, true);
    assert.deepEqual(view.state, { xu: 2 });
    kit.switchTo(parent);
    assert.deepEqual((await kit.api.open(options)).state, { xu: 5 });
});

test('D9 verifies the persisted metadata and local identities when the host swallows a write error（R-STOR-02）', async t => {
    let persisted = [];
    let drop = true;
    const ctx = { ...chat(), characters: [null, { name: '许秋', avatar: 'xu.png' }],
        getRequestHeaders: () => ({}), async saveMetadata() {
            if (!drop) persisted = structuredClone([{ chat_metadata: this.chatMetadata }, ...this.chat]);
        } };
    t.mock.method(globalThis, 'fetch', async (path, request) => {
        assert.equal(path, '/api/chats/get');
        assert.equal(JSON.parse(request.body).file_name, ctx.chatId);
        return Response.json(persisted);
    });
    ctx.chat.push(message('A'));
    const api = createChatArchive({ getContext: () => ctx, rulesVersion: 'test', reduce: () => ({ x: 1 }) });
    const view = await api.open(options);
    await assert.rejects(api.commit(view, { input: data(1) }), /write-unconfirmed/);
    assert.deepEqual(ctx.chatMetadata, {});
    drop = false;
    assert.deepEqual((await api.commit(view, { input: data(1) })).state, { x: 1 });
    assert.equal(persisted[1].extra.emotion_system_message_id, 'local:1');
});

test('an in-flight host save completes before a judgement stages metadata or message IDs', async () => {
    const ctx = { ...chat(), chat: [message('A')] };
    let notifyWaiting;
    const waiting = new Promise(resolve => { notifyWaiting = resolve; });
    let busy = true;
    let saves = 0;
    const api = createChatArchive({ getContext: () => ctx, rulesVersion: 'test', reduce: () => ({ x: 1 }),
        isHostSaving() { if (busy) notifyWaiting(); return busy; },
        async save(current, updated) {
            assert.equal(busy, false);
            assert.equal(current.chatMetadata[ROOT_KEY].archive, updated);
            assert.equal(current.chat[0].extra.emotion_system_message_id, 'local:1');
            saves++;
        },
    });
    const pending = api.commit(await api.open(options), { input: data(1) });
    await waiting;
    assert.equal(saves, 0);
    assert.deepEqual(ctx.chatMetadata, {});
    assert.equal(ctx.chat[0].extra, undefined);
    busy = false;
    assert.deepEqual((await pending).state, { x: 1 });
    assert.equal(saves, 1);
});

test('a reply changed while waiting for a host save is checked again before writing', async () => {
    const ctx = { ...chat(), chat: [message('A')] };
    let notifyWaiting;
    const waiting = new Promise(resolve => { notifyWaiting = resolve; });
    let busy = true;
    const api = createChatArchive({ getContext: () => ctx, rulesVersion: 'test', reduce: () => ({ x: 1 }),
        isHostSaving() { if (busy) notifyWaiting(); return busy; },
        save: () => assert.fail('a result for the old reply must not be saved'),
    });
    const pending = api.commit(await api.open(options), { input: data(1) });
    await waiting;
    ctx.chat[0].mes = 'edited';
    busy = false;
    await assert.rejects(pending, /archive-stale/);
    assert.deepEqual(ctx.chatMetadata, {});
    assert.equal(ctx.chat[0].extra, undefined);
});
