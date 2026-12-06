import assert from 'node:assert/strict';
import { assertNear } from './support/numeric.js';
import test from 'node:test';
import { createChatArchive } from '../src/platform/chat-archive.js';
import { createTurnRuntime } from '../src/platform/turn-runtime.js';
import { turnEventHandlers } from '../src/platform/events.js';
import { createRoleSwitch } from '../src/domain/roles/index.js';
import { settleTurn } from '../src/domain/turn.js';
import { readArchiveRecord } from '../src/domain/history/archive.js';
import { sha256 } from '../src/domain/history/digest.js';

const player = 'persona:p.png';
const roster = ['xu.png', 'chen.png'];
const body = '许秋与陈澄各自回到办公室，把散在桌上的工具整理好之后准备开工。';
function setup(runtimeOptions = {}, archiveOptions = {}) {
    const ctx = { chatId: 'main', characterId: 0, chatMetadata: {}, name1: '林澄', chat: [
        { name: '林澄', is_user: true, mes: '午饭后再来吧。' },
        { name: '许秋', original_avatar: 'xu.png', mes: body }], saveMetadata: async () => {} };
    const cfg = { enabled: true, judgeEnabled: true, apiMode: 'direct', apiUrl: 'https://example.invalid', apiKey: 'secret-sentinel',
        model: 'fixture', contextWindow: 12, maxCharactersPerCall: 3, maxTokens: 2048, injectEnabled: true };
    const roles = ['许秋', '陈澄'].map((name, index) => ({ ...createRoleSwitch({ characterId: index ? 'chen.png' : 'xu.png',
        role: 'char' }).characterSwitch, characterName: name }));
    const archive = createChatArchive({ getContext: () => ctx, rulesVersion: 'test', reduce: settleTurn, save: async () => {}, ...archiveOptions });
    const calls = [], injections = [];
    let payload = {}, response;
    const runtime = createTurnRuntime({ archive, getContext: () => ctx, getConfig: () => cfg, getRoles: () => roles,
        getCurrentUserId: async () => player, getGuard: () => ({ isValid: () => true }),
        call: async (_cfg, messages) => { calls.push(messages); return response ?? { content: JSON.stringify(payload) }; },
        publish: xml => injections.push(xml), ...runtimeOptions });
    return { runtime, ctx, cfg, roles, archive, calls, injections, setPayload(value) { payload = value; },
        setResponse(value) { response = value; } };
}

test('手动重判中一名角色的错分区不能覆盖已有读数，同区其他角色照常更新（R-X-20）', async () => {
    const { runtime, archive, setPayload } = setup();
    await runtime.initialize('fromNow', roster);
    const { turnId: messageRef } = await archive.open({ currentUserId: player });
    const evidence = { messageRef, quote: body };
    const reading = (characterId, motion) => ({ characterId, motion, motionEvidence: evidence });
    const manual = () => runtime.run({ trigger: 'manual', selectedIds: new Set(roster) });
    setPayload({ state: { characters: [reading(roster[0], 18), reading(roster[1], 21)] } });
    await manual();
    setPayload({ state: { characters: [{ characterId: roster[0], desires: [{}] }, reading(roster[1], 30)] } });
    const rerun = await manual();
    assert.equal(rerun.status, 'accepted');
    const retained = (await archive.open({ currentUserId: player })).storedInput.sections.state.characters;
    assert.deepEqual(retained.map(({ characterId, motion }) => [characterId, motion]), [[roster[0], 18], [roster[1], 30]]);
    setPayload({ state: { characters: [{ motion: 94, motionEvidence: evidence }, reading(roster[1], 31)] } });
    const missing = await manual();
    assert.deepEqual(missing.diagnostics.find(row => row.code === 'missing-character-id')?.fields, ['characterId']);
    const preserved = (await archive.open({ currentUserId: player })).storedInput.sections.state.characters;
    assert.deepEqual(preserved.map(({ characterId, motion }) => [characterId, motion]), [[roster[0], 18], [roster[1], 31]]);
    setPayload({ state: { characters: [] } });
    await manual();
    assert.deepEqual((await archive.open({ currentUserId: player })).storedInput.sections.state.characters, []);
});

test('自填判定提示只进入正式调用，清空即恢复默认，档案和正文注入不带自填文字（R-CALL-01）', async () => {
    const { runtime, ctx, cfg, calls, injections } = setup();
    const selectedIds = new Set([roster[0]]);
    const prefix = '项目提示词测试，只用于判定调用。';
    await runtime.initialize('fromNow', [...selectedIds]);
    const judge = () => runtime.run({ trigger: 'manual', selectedIds });
    await judge();
    cfg.judgePromptPrefix = prefix;
    await judge();
    cfg.judgePromptPrefix = '';
    await judge();
    assert.equal(calls.length, 3);
    assert.deepEqual(calls[1][0], { role: 'system', content: prefix });
    assert.deepEqual(calls[1].slice(1), calls[0]);
    assert.deepEqual(calls[2], calls[0]);
    assert.ok(!JSON.stringify(ctx.chatMetadata).includes(prefix));
    assert.ok(injections.length > 0 && injections.every(xml => !xml.includes(prefix)));
});

test('手动重判缺目标或指向第三人保留原关系，正确 user 的显式空观察可替换（R-REL-01、R-X-20）', async () => {
    const { runtime, ctx, archive, setPayload } = setup();
    const id = roster[0];
    const quote = '许秋与林澄是熟人。';
    ctx.chat[1].mes = quote + body;
    await runtime.initialize('fromNow', [id]);
    const options = { currentUserId: player };
    const { turnId: messageRef } = await archive.open(options);
    const judge = async row => {
        setPayload({ relationship: { characters: [row] } });
        return runtime.run({ trigger: 'manual', selectedIds: new Set([id]) });
    };
    await judge({ characterId: id, targetId: player, initialization: { source: 'current', stage: 2,
        position: 0.5, quote, messageRef }, effects: [] });
    const old = (await archive.open(options)).storedInput.sections.relationship;
    assert.equal(old.characters[0].initialization.stage, 2);
    for (const target of [{}, { targetId: 'other-npc' }]) {
        const attempt = await judge({ characterId: id, ...target, effects: [] });
        assert.deepEqual(attempt.diagnostics.find(row => row.code === 'wrong-relationship-target'),
            { code: 'wrong-relationship-target', section: 'relationship', characterId: id, index: 0, fields: ['targetId'] });
        assert.deepEqual((await archive.open(options)).storedInput.sections.relationship, old);
    }
    await judge({ characterId: id, targetId: player, effects: [] });
    assert.deepEqual((await archive.open(options)).storedInput.sections.relationship.characters,
        [{ characterId: id, targetId: player, effects: [] }]);
});

test('T-DES-11 live desire injection survives head/checkpoint JSON restore without persisting impulse（R-DES-06）', async () => {
    const id = 'xu.png';
    const { runtime, ctx, archive, setPayload, injections } = setup({}, { hotLimit: 1 });
    const quote = '许秋终于下定决心，必须亲自送林澄回家，今晚就要动身。';
    ctx.chat[1].mes = quote;
    await runtime.initialize('fromNow', [id]);
    const { turnId: messageRef } = await archive.open({ currentUserId: player });
    setPayload({ desire: { characters: [{ characterId: id, desires: [{ type: '送林澄回家', rootCategory: '保护',
        polarity: 0, target: player, quote, messageRef, readiness: 1, readinessEvidence: { quote, messageRef },
        driveDelta: { direction: 1, strength: 97, quote, messageRef } }] }] } });
    await runtime.run();
    const xml = injections.at(-1);
    assert.match(xml, /<desire type="送林澄回家"/u);
    const saved = JSON.parse(JSON.stringify(ctx.chatMetadata.emotion_system_v2.archive));
    const projection = saved.head.state.characters[id].desireProjections[0];
    assert.ok(projection.window && projection.intensityLabel);
    const checkpoint = (await readArchiveRecord(saved.records[0])).checkpoint;
    assert.deepEqual(checkpoint, saved.head.state);
    assert.doesNotMatch(JSON.stringify(saved), /"impulse"\s*:/u);
    const cold = setup();
    Object.assign(cold.ctx, structuredClone({ chat: ctx.chat, chatMetadata: ctx.chatMetadata }));
    delete cold.ctx.chatMetadata.emotion_system_v2.archive.head;
    await cold.runtime.refresh();
    assert.equal(cold.injections.at(-1), xml);
    assert.equal(cold.calls.length, 0);
    // Older head values are verified against their own digest before conversion.
    const legacy = saved.head.state.characters[id].desireProjections[0];
    saved.head.state.characters[id].desireProjections[0] = {
        id: legacy.id, rankScore: legacy.rankScore, window: legacy.window, impulse: 0,
    };
    saved.head.digest = sha256(JSON.stringify(saved.head.state));
    cold.ctx.chatMetadata.emotion_system_v2.archive = saved;
    const restored = await cold.runtime.refresh();
    assert.equal(cold.injections.at(-1), xml);
    assert.doesNotMatch(JSON.stringify(restored.state), /"impulse"\s*:/u);
});

test('display-only vitals follow the accepted reply sequence on refresh, rejudge, cold restore, deletion and swipe（R-STOR-04）', async () => {
    const id = 'xu.png';
    let readings;
    const callbacks = { onView: (_view, values) => { readings = values; },
        onResult: (_result, _turn, details) => { readings = details.vitals; } };
    const { runtime, ctx, archive, setPayload, calls } = setup(callbacks);
    const hot = '许秋沿着长长的楼梯一路快跑，冲到天台的时候还在迈步。';
    const stop = '许秋停下脚步，坐到藤椅上一动不动，抬头看着窗外的树。';
    ctx.chat[1].mes = hot;
    await runtime.initialize('fromNow', [id]);
    async function judge(text, intensity, trigger = 'automatic') {
        const view = await archive.open({ currentUserId: player });
        setPayload({ state: { characters: [{ characterId: id, motion: intensity,
            motionEvidence: { messageRef: view.turnId, quote: text } }] } });
        const result = await runtime.run({ trigger, selectedIds: new Set([id]) });
        assert.equal(result.status, 'accepted');
        return readings[id];
    }
    const first = await judge(hot, 90);
    assertNear(first.heartRate.bpm, 72 + 0.35 * 70);
    assertNear(first.breath, 17 + 0.16 * 90);
    ctx.chat.push({ name: '许秋', original_avatar: id, mes: stop, swipes: [stop, hot], swipe_id: 0 });
    const second = await judge(stop, 0);
    assertNear(second.heartRate.bpm, first.heartRate.bpm + 0.35 * (72 - first.heartRate.bpm));
    assertNear(second.breath, 17);
    const beforeRefresh = calls.length;
    await runtime.refresh();
    await runtime.refresh();
    assert.deepEqual(readings[id], second);
    assert.equal(calls.length, beforeRefresh);
    assert.deepEqual(await judge(stop, 0, 'manual'), second);
    const restored = setup(callbacks);
    Object.assign(restored.ctx, structuredClone({ chat: ctx.chat, chatMetadata: ctx.chatMetadata }));
    await restored.runtime.refresh();
    assert.deepEqual(readings[id], second);
    ctx.chat.at(-1).swipe_id = 1;
    ctx.chat.at(-1).mes = hot;
    const other = await judge(hot, 90);
    assertNear(other.heartRate.bpm, first.heartRate.bpm + 0.35 * (142 - first.heartRate.bpm));
    ctx.chat.at(-1).swipe_id = 0;
    ctx.chat.at(-1).mes = stop;
    await runtime.refresh();
    assert.deepEqual(readings[id], second);
    ctx.chat.pop();
    await runtime.refresh();
    assert.deepEqual(readings[id], first);
    assert.doesNotMatch(JSON.stringify(ctx.chatMetadata), /"heartRate"|"breath"|"bpm"/u);
});

test('host event sequence restores silently, judges a rendered reply once, and persists only safe per-turn inputs（R-X-09）', async () => {
    const { runtime, archive, calls, ctx, cfg, injections } = setup();
    const sync = () => { runtime.cancel(); return runtime.refresh(); };
    const events = turnEventHandlers({ runtime, getContext: () => ctx, getConfig: () => cfg, resetChat: sync,
        onHistoryChanged: sync, onGeneration: sync, report: assert.fail });
    const fresh = await events.CHAT_CHANGED();
    assert.equal(fresh.requiresInitChoice, true);
    assert.equal(calls.length, 0);
    assert.equal((await runtime.run()).reason, 'unconfirmed-roster');
    assert.equal(calls.length, 0);
    await runtime.initialize('fromNow', roster);
    await events.MESSAGE_SENT();
    await events.GENERATION_STARTED('normal', {}, false);
    events.MESSAGE_RECEIVED(1, 'normal');
    events.MESSAGE_RECEIVED(1, 'normal');
    await events.CHARACTER_MESSAGE_RENDERED();
    assert.equal(calls.length, 1);
    events.MESSAGE_RECEIVED(1, 'normal');
    await events.CHARACTER_MESSAGE_RENDERED();
    await events.CHAT_LOADED();
    await events.MESSAGE_SWIPED();
    await events.MESSAGE_RECEIVED(1, 'regenerate');
    await events.GENERATION_STARTED('quiet', {}, false);
    assert.equal(calls.length, 1);
    const state = await archive.open({ currentUserId: player });
    assert.equal(state.known, true);
    assert.ok(injections.some(xml => xml.includes('<emotion_system>')));
    assert.equal(JSON.stringify(ctx.chatMetadata).includes('secret-sentinel'), false);
    ctx.chat.pop();
    await events.MESSAGE_DELETED();
    assert.equal(calls.length, 1);
    assert.equal(injections.at(-1), '');
});

test('host backfill offers only story anchors and prefers card evidence for the same facet（R-PER-03）', async () => {
    const { runtime, ctx, roles, archive, calls, setPayload } = setup();
    const previous = '许秋承认自己之前抄错了日期，当众说明了自己的失误。';
    const card = '许秋为人真诚，在工作中喜欢整理资料。';
    roles[0].materials = [card];
    ctx.chat.unshift({ name: '许秋', original_avatar: 'xu.png', mes: previous });
    await runtime.initialize('backfill', roster);
    setPayload({ personality: { characters: [{ characterId: 'xu.png',
        anchors: [{ code: '01', source: 'story', level: 2, stability: 'general', messageIndex: 0, quote: previous },
            { code: '17', source: 'story', level: 4, stability: 'general', messageIndex: 0, quote: previous },
            { code: '17', source: 'card', level: 1, stability: 'general', materialIndex: 0, quote: card }],
        observations: [{ code: '01', direction: 1, sourceType: 'present', contextId: '曾经', messageRef: 'old', quote: previous }] }] } });
    await runtime.run();
    const view = await archive.open({ currentUserId: player });
    const facet = view.state.characters['xu.png'].personality.facets['01'];
    assert.equal(facet.baselineSource, 'story');
    assert.equal(facet.pendingEvidence.length, 0);
    assert.equal(view.state.characters['xu.png'].personality.facets['17'].baselineSource, 'card');
    assert.equal(view.state.characters['xu.png'].personality.facets['17'].level, 1);
    assert.equal(ctx.chatMetadata.emotion_system_v2.archive.records.length, 1);
    assert.ok(JSON.parse(calls[0][3].content).storyInitialization);
    ctx.chat.push({ name: '许秋', original_avatar: 'xu.png', mes: body + '随后便离开了。' });
    setPayload({ personality: { characters: [{ characterId: 'xu.png',
        anchors: [{ code: '17', level: 5, stability: 'core', materialIndex: 0, quote: card }] }] } });
    await runtime.run();
    const next = await archive.open({ currentUserId: player });
    assert.equal(next.state.characters['xu.png'].personality.facets['17'].level, 1);
    assert.equal(JSON.parse(calls[1][3].content).storyInitialization, undefined);
});

test('automatic total failure commits zero observations; failed manual replacement preserves the prior accepted turn（R-X-20）', async () => {
    const { runtime, archive, calls, setResponse } = setup();
    await runtime.initialize('fromNow', roster);
    setResponse({ content: 'bad-json' });
    await runtime.run();
    let saved = await archive.open({ currentUserId: player });
    assert.equal(saved.known, true);
    assert.equal(saved.storedInput.judgementFailure, 'invalid-detail');
    assert.deepEqual(saved.storedInput.evaluatedRoles, []);
    const revision = saved.revision;
    await runtime.run({ trigger: 'manual', selectedIds: new Set(['xu.png']) });
    saved = await archive.open({ currentUserId: player });
    assert.equal(saved.revision, revision);
    assert.equal(calls.length, 2);
});

test('latest-floor manual replacement preserves a different character and creates no second floor record（R-X-20）', async () => {
    const { runtime, archive, calls, ctx, setPayload } = setup();
    const view = await runtime.initialize('fromNow', roster);
    const messageRef = view.resolveMessageId(ctx.chat[1], 1);
    const row = (characterId, value) => ({ characterId, pad: { p: { value, messageRef, quote: body } } });
    setPayload({ state: { characters: [row('xu.png', 15), row('chen.png', 30)] } });
    await runtime.run();
    setPayload({ state: { characters: [row('xu.png', -10)] } });
    await runtime.run({ trigger: 'manual', selectedIds: new Set(['xu.png']) });
    assert.equal(calls.length, 2);
    const reviewed = await archive.open({ currentUserId: player });
    assert.deepEqual(reviewed.storedInput.sections.state.characters.map(({ characterId, pad }) => [characterId, pad.p]).sort(),
        [['chen.png', 30], ['xu.png', -10]]);
    assert.equal(ctx.chatMetadata.emotion_system_v2.archive.records.length, 1);
});

test('saved per-chat roster and separate module overrides control the model call; empty roster advances only the turn（R-ROLE-03）', async () => {
    const { runtime, ctx, archive, calls } = setup();
    await runtime.initialize('fromNow', roster);
    const none = { emotion: false, desire: false, relation: false, personality: false, state: false };
    await runtime.setRoster(['chen.png'], { 'chen.png': { ...none, state: true } });
    await runtime.run();
    const scope = JSON.parse(calls[0][3].content);
    assert.deepEqual(scope.roles.map(({ characterId, modules }) => [characterId, modules]), [['chen.png', ['state']]]);
    ctx.chat.push({ name: '陈澄', original_avatar: 'chen.png', mes: body + '她随即检查了时间。' });
    await runtime.setRoster(['chen.png'], { 'chen.png': none });
    const tick = await runtime.run();
    assert.equal(tick.status, 'no-change');
    assert.equal(calls.length, 1);
    const view = await archive.open({ currentUserId: player });
    assert.equal(view.known, true);
    assert.deepEqual(view.storedInput.frame.roles, []);
    const manual = await runtime.run({ trigger: 'manual', selectedIds: new Set(['chen.png']) });
    assert.equal(manual.reason, 'noEligibleRoles');
    assert.equal(calls.length, 1);
});

test('switch or disable cancels an in-flight response and silent restoration never creates a second API call（R-CALL-05）', async () => {
    const { runtime, archive, cfg, calls, setResponse, injections } = setup();
    await runtime.initialize('fromNow', roster);
    let complete, started;
    const inCall = new Promise(resolve => { started = resolve; });
    setResponse({ then(resolve) { complete = resolve; started(); } });
    const op = runtime.run();
    await inCall;
    runtime.cancel();
    cfg.enabled = false;
    await runtime.refresh();
    complete({ content: '{}' });
    assert.equal((await op).status, 'stale');
    assert.equal((await archive.open({ currentUserId: player })).known, false);
    assert.equal(injections.at(-1), '');
    cfg.enabled = true;
    await runtime.refresh();
    assert.equal(calls.length, 1);
});

test('global guide switches change the live prompt independently of numeric replay, retaining the host generation receipt (R-INJ-24)', async () => {
    const make = async off => {
        const host = setup();
        if (off) for (const field of ['injectEmotion', 'injectDesire', 'injectRelationship', 'injectPersonality']) host.cfg[field] = false;
        await host.runtime.initialize('fromNow', roster);
        await host.runtime.run();
        return host;
    };
    const shown = await make(false), hidden = await make(true);
    const inspect = host => host.ctx.chatMetadata.emotion_system_v2.archive;
    const on = inspect(shown), off = inspect(hidden);
    assert.equal(on.records[0].id, off.records[0].id);
    assert.equal(on.head.digest, off.head.digest);
    assert.deepEqual(on.head.state, off.head.state);
    assert.notEqual(on.records[0].presentationDigest, off.records[0].presentationDigest);
    assert.doesNotMatch(JSON.stringify(on.records[0].payload.input), /injectEmotion|injectDesire|injectRelationship|injectPersonality/);
    const original = on.records[0].payload.presentation.xml;
    assert.match(original, /<read_desire>/);
    const before = JSON.stringify(on);
    shown.cfg.injectDesire = false;
    await shown.runtime.refresh({ forGeneration: true });
    const delivered = shown.injections.at(-1);
    assert.doesNotMatch(delivered, /<read_desire>/);
    assert.equal(JSON.stringify(inspect(shown)), before);
    assert.equal(shown.calls.length, 1);
    shown.ctx.chat.push({ name: '许秋', original_avatar: 'xu.png', mes: body + '换上一盒新的零件。' });
    shown.cfg.injectDesire = true;
    await shown.runtime.run();
    const next = await shown.archive.open({ currentUserId: player });
    assert.equal(next.activeHeadPresentation.consumed.xml, delivered);
    assert.equal(next.activeHeadPresentation.consumed.sourceTurnId, next.beforeState.turnId);
    assert.match(next.activeHeadPresentation.xml, /<read_desire>/);
    assert.equal(inspect(shown).records[0].payload.presentation.xml, original);
    await shown.runtime.run({ trigger: 'manual', selectedIds: new Set(['xu.png']) });
    const replaced = await shown.archive.open({ currentUserId: player });
    assert.deepEqual(replaced.activeHeadPresentation.consumed, next.activeHeadPresentation.consumed);
    const disk = JSON.parse(JSON.stringify(shown.ctx.chatMetadata));
    delete disk.emotion_system_v2.archive.head;
    shown.ctx.chatMetadata = disk;
    const reloaded = await shown.archive.open({ currentUserId: player });
    assert.deepEqual(reloaded.state, replaced.state);
    assert.deepEqual(reloaded.activeHeadPresentation, replaced.activeHeadPresentation);
    disk.emotion_system_v2.archive.records.at(-1).payload.presentation.xml = 'corrupt';
    await assert.rejects(() => shown.archive.open({ currentUserId: player }), /archive-corrupt/);
});
