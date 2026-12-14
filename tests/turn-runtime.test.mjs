import assert from 'node:assert/strict';
import { assertNear } from './support/numeric.js';
import test from 'node:test';
import { createChatArchive } from '../src/platform/chat-archive.js';
import { createTurnRuntime, mergeJudgedTurn } from '../src/platform/turn-runtime.js';
import { collectBootstrapHistory } from '../src/platform/bootstrap-history.js';
import { turnEventHandlers } from '../src/platform/events.js';
import { createRoleSwitch } from '../src/domain/roles/index.js';
import { settleTurn } from '../src/domain/turn.js';
import { readArchiveRecord } from '../src/domain/history/archive.js';
import { sha256 } from '../src/domain/history/digest.js';
import { st } from '../src/st.js';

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

test('从原始接入楼扩大范围，保留当时动作，按冻结的后续楼逐个重放且不再调用模型', async () => {
    const { runtime, ctx, archive, calls, setPayload } = setup();
    const actor = roster[0], selectedIds = new Set([actor]);
    ctx.chat.unshift({ name:'许秋',original_avatar:actor,mes:'许秋昨晚赶工，心里一直惦记着未交付的任务。' });
    await runtime.initialize('fromNow',[actor]);
    const base = await archive.open({ currentUserId:player });
    const mark = { quote:body,messageRef:base.turnId };
    const load = (amount, evidence) => ({ characterId:actor, stressDelta:{ amount, cause:'核对备料清单', ...evidence } });
    setPayload({state:{characters:[load(5,mark)]}});
    assert.equal((await runtime.run({trigger:'manual', selectedIds})).status,'accepted');
    const initial = await archive.open({ currentUserId: player });
    assert.equal(initial.storedInput.frame.desireTimingVersion, 1);
    const oldInput = structuredClone(initial.storedInput);
    delete oldInput.frame.desireTimingVersion;
    oldInput.evaluatedRoles = [{ characterId: actor, modules: ['state'] }];
    await archive.commit(initial, { input: oldInput });
    ctx.chat.push({name:'许秋',original_avatar:actor,mes:'许秋又回到工位，按照备料清单逐张核对尚未处理完的订单。'});
    const second = await archive.open({ currentUserId:player });
    setPayload({state:{characters:[load(3,{quote:ctx.chat.at(-1).mes,messageRef:second.turnId})]}});
    assert.equal((await runtime.run({trigger:'manual',selectedIds})).status,'accepted');
    const head = await archive.open({currentUserId:player});
    assert.equal(head.state.characters[actor].realtime.load.stress,8);
    const history = {messageRef:head.resolveMessageId(ctx.chat[0],0),quote:ctx.chat[0].mes};
    setPayload({state:{characters:[load(20,mark)]},desire:{characters:[{characterId:actor,desires:[]}]},opening:{characters:[{characterId:actor,
        state:[{field:'stress',value:40,basis:history,still:history}]}]}});
    const beforeCalls = calls.length;
    const result = await runtime.run({trigger:'manual',selectedIds,bootstrapOverride:{mode:'full',rebuild:true}});
    assert.equal(result.status,'rebuilt');
    assert.equal(result.replayedFloors,1);
    assert.equal(calls.length,beforeCalls+1);
    const rebuilt = await archive.open({currentUserId:player});
    assert.equal(rebuilt.state.characters[actor].realtime.load.stress,48);
    assert.deepEqual(rebuilt.storedInput.sections,head.storedInput.sections);
    assert.equal(rebuilt.storedInput.frame.desireTimingVersion, 1);
    const original = await archive.expansionOrigin(rebuilt, {roleIds: [actor]});
    assert.equal(original.input.frame.desireTimingVersion, 0);
    assert.deepEqual(original.input.frame.desireTimingOverrides, {});
    assert.ok(!original.input.evaluatedRoles[0].modules.includes('desire'));
    const restored = await runtime.refresh();
    assert.deepEqual(restored.state,rebuilt.state);
    assert.equal(calls.length,beforeCalls+1);
});

test('快速建档后普通新楼继承起点，仅结算当楼变化，不再次读取 Anima 历史', async () => {
    const actor = roster[0];
    const reads = [];
    const earlier = '许秋昨晚赶工，心里一直惦记着未交付的任务。';
    const slice = {id:'1_1',text:earlier};
    const { runtime, ctx, archive, setPayload } = setup({ readHistory(options) {
        reads.push([options.mode, options.useAnima]);
        return collectBootstrapHistory(options, {status:'available', items:[slice]});
    } });
    ctx.chatMetadata.anima_last_summarized_id = 0;
    ctx.chat.unshift({name:'许秋', original_avatar: actor, is_hidden:true, mes:'原楼已隐藏，这段文字不会参与建档。'});
    await runtime.initialize('quick', [actor], { useAnima: true });
    const view = await archive.open({ currentUserId: player });
    const basis = { messageRef: 'anima_' + sha256(JSON.stringify([ctx.chatId,'chat:'+ctx.chatId,slice.id,null,earlier])), quote: earlier };
    const opening = { characters: [{ characterId: actor, state: [{ field: 'stress', value: 40, basis, still: basis }] }] };
    const stress = (amount, messageRef, quote) => ({ characters: [{ characterId: actor,
        stressDelta: { amount, cause: '核对备料清单', messageRef, quote } }] });
    setPayload({ opening, state: stress(5, view.turnId, body) });
    assert.equal((await runtime.run({ trigger: 'manual', selectedIds: new Set([actor]) })).status, 'accepted');
    const saved = () => archive.open({ currentUserId: player });
    assert.equal((await saved()).state.characters[actor].realtime.load.stress, 45);

    const next = '许秋又回到工位，按照备料清单逐张核对尚未处理完的订单。';
    ctx.chat.push({ name: '许秋', original_avatar: actor, mes: next });
    setPayload({ opening, state: stress(3, (await saved()).turnId, next) });
    assert.equal((await runtime.run()).status, 'accepted');
    assert.deepEqual(reads, [['quick', true]]);
    assert.equal((await saved()).state.characters[actor].realtime.load.stress, 48);
});

test('已有判定后首次打开关系，从 Anima 切片建档并将本楼变化只结算一次', async () => {
    const actor = roster[0];
    const hidden = '旧正文检索标记，仅用于验证这段原文没有出站。';
    const quote = '许秋一向信任林澄，多次把自己的工作交给她经手。';
    const reads = [];
    let available = true;
    const { runtime, ctx, archive, roles, calls, setPayload } = setup({
        readHistory(options) {
            const history = collectBootstrapHistory(options, available
                ? { status: 'available', items: [{ id: 'opening', text: quote }] } : { status: 'unavailable', items: [] });
            reads.push(history);
            return history;
        },
    });
    ctx.chat.unshift({ name: '许秋', original_avatar: actor, is_hidden: true, mes: hidden });
    ctx.chatMetadata.anima_last_summarized_id = 0;
    roles[0].modules.relation.analyze = false;
    await runtime.initialize('quick', [actor], { useAnima: true });
    const saved = () => archive.open({ currentUserId: player });
    const initialTurn = await saved();
    const stress = (amount, messageRef, text) => ({ characters: [{ characterId: actor,
        stressDelta: { amount, cause: '核对订单', messageRef, quote: text } }] });
    setPayload({ state: stress(5, initialTurn.turnId, body) });
    assert.equal((await runtime.run()).status, 'accepted');
    assert.equal((await saved()).state.characters[actor].realtime.load.stress, 5);
    assert.equal((await saved()).state.characters[actor].openedModules.includes('relationship'), false);
    assert.equal(reads.length, 1);

    roles[0].modules.relation.analyze = true;
    const next = '许秋又把尚未来得及清点的新订单逐张放到桌上。';
    ctx.chat.push({ name: '许秋', original_avatar: actor, mes: next });
    const turn = await saved();
    const source = reads[0].history[0];
    setPayload({
        relationship: { characters: [{ characterId: actor, targetId: player, effects: [],
            baselines: [{ field: 'trust', value: 55, source: 'history', messageRef: source.messageRef, quote }] }] },
        state: stress(3, turn.turnId, next),
    });
    available = false;
    const partial = await runtime.run();
    assert.equal(partial.status, 'accepted');
    assert.equal(partial.bootstrapIssue, 'missingAnimaSlices');
    assert.equal((await saved()).state.characters[actor].openedModules.includes('relationship'), false);
    assert.equal((await saved()).state.characters[actor].realtime.load.stress, 8);
    available = true;
    const manual = { trigger: 'manual', selectedIds: new Set([actor]) };
    assert.equal((await runtime.run(manual)).status, 'accepted');
    const opened = await saved();
    assert.equal(reads.length, 3);
    assert.equal(opened.storedInput.frame.bootstrapCoverage.mode, 'anima');
    assert.equal(opened.state.characters[actor].relationship.fields.trust, 55);
    assert.equal(opened.state.characters[actor].realtime.load.stress, 8);
    assert.ok(JSON.stringify(calls.at(-1)).includes(quote));
    assert.ok(!JSON.stringify(calls.at(-1)).includes(hidden));

    assert.equal((await runtime.run(manual)).status, 'accepted');
    assert.equal(reads.length, 3);
    assert.equal((await saved()).state.characters[actor].realtime.load.stress, 8);
});

test('正式判定为“一周后”单独推进时钟，无新观察、无模型调用，旧状态能正常回放', async () => {
    const { runtime, ctx, cfg, archive, calls, setPayload } = setup();
    const actor = roster[0];
    const saved = () => archive.open({ currentUserId: player });
    ctx.chat[1].mes = '时间：2026年1月2日 12:00\n' + body;
    await runtime.initialize('fromNow', [actor]);
    const current = await saved();
    setPayload({
        emotion: { characters: [{ characterId: actor, roots: [{ rootId: 'joy', stimulus: [
            { sourceId: '整理工作台', strength: 55, messageRef: current.turnId, quote: body },
        ] }] }] },
    });
    assert.equal((await runtime.run({ trigger: 'manual', selectedIds: new Set([actor]) })).status, 'accepted');
    const first = (await saved()).state;
    assert.ok(Number.isFinite(first.clock.end));
    assert.ok(first.characters[actor].emotion.roots.joy.value > 0);
    const count = calls.length;

    ctx.chat.push({ name: '许秋', original_avatar: actor, mes: '一周后再来。' });
    assert.equal((await runtime.run()).reason, 'shortBody');
    ctx.chat.at(-1).mes = '一周后。';
    cfg.apiKey = '';
    assert.equal((await runtime.run()).status, 'no-change');
    const after = await saved();
    assert.equal(calls.length, count);
    assert.equal(after.state.clock.end - first.clock.end, 7 * 24 * 60);
    assert.deepEqual(after.storedInput.evaluatedRoles, []);
    assert.deepEqual(after.state.characters[actor].relationshipState.fields, first.characters[actor].relationshipState.fields);
    assert.ok(after.state.characters[actor].emotion.roots.joy.value < first.characters[actor].emotion.roots.joy.value);
    assert.deepEqual((await runtime.refresh()).state, after.state);
});

test('判定实际开始、保存结束和取消时报告最新忙碌状态，旧回复不会清掉新判定状态', async () => {
    const activity = [];
    const requests = [];
    const { runtime, archive } = setup({
        onActivityChange: () => activity.push(Boolean(runtime.pending())),
        call: () => new Promise(resolve => requests.push(resolve)),
    });
    const selectedIds = new Set([roster[0]]);
    const begin = () => runtime.run({ trigger: 'manual', selectedIds });
    const completed = { content: JSON.stringify({}) };
    const first = begin();
    assert.deepEqual(activity, [true]);
    while (!requests.length) await new Promise(resolve => setImmediate(resolve));
    runtime.cancel();
    assert.deepEqual(activity, [true, false]);

    const next = begin();
    requests[0](completed);
    assert.equal((await first).status, 'stale');
    assert.equal(runtime.pending(), next);
    assert.deepEqual(activity, [true, false, true]);
    while (requests.length < 2) await new Promise(resolve => setImmediate(resolve));
    requests[1](completed);
    assert.equal((await next).status, 'accepted');
    assert.equal((await archive.open({ currentUserId: player })).known, true);
    assert.deepEqual(activity, [true, false, true, false]);
});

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

test('多人旧楼手动重判只升级已接纳的欲望，下一楼正常采用新规则', async () => {
    const { runtime, ctx, archive, setPayload } = setup();
    const view = () => archive.open({ currentUserId: player });
    const manual = () => runtime.run({ trigger: 'manual', selectedIds: new Set(roster) });
    const desires = characterId => ({ characterId, desires: [] });
    await runtime.initialize('fromNow', roster);
    setPayload({ desire: { characters: roster.map(desires) } });
    assert.equal((await manual()).status, 'accepted');
    const saved = await view();
    const old = structuredClone(saved.storedInput);
    delete old.frame.desireTimingVersion;
    await archive.commit(saved, { input: old });

    setPayload({ desire: { characters: [desires(roster[0]), { characterId: roster[1], motion: 30 }] } });
    const corrected = await manual();
    assert.equal(corrected.status, 'accepted');
    assert.ok(corrected.diagnostics.some(issue => issue.code === 'misplaced-character-payload'));
    const mixed = (await view()).storedInput.frame;
    assert.equal(mixed.desireTimingVersion, 0);
    assert.deepEqual(mixed.desireTimingOverrides, { [roster[0]]: 1 });

    ctx.chat.push({name: '许秋', original_avatar: roster[0], mes: '许秋和陈澄已经走到楼下，两人在长廊里耐心等着开门。'});
    setPayload({ desire: { characters: roster.map(desires) } });
    assert.equal((await runtime.run()).status, 'accepted');
    const next = (await view()).storedInput.frame;
    assert.equal(next.desireTimingVersion, 1);
    assert.equal(next.desireTimingOverrides, undefined);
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

test('手动重判错向保留原关系，正确玩家的空事件清除本轮变化并保留仍可验证的起点（R-REL-01、R-X-20）', async () => {
    const { runtime, ctx, archive, setPayload } = setup();
    const id = roster[0];
    const quote = '许秋与林澄是熟人。';
    const shift = '许秋对林澄多了一分好感。';
    ctx.chat[1].mes = quote + shift + body;
    await runtime.initialize('fromNow', [id]);
    const options = { currentUserId: player };
    const { turnId: messageRef } = await archive.open(options);
    const judge = async row => {
        setPayload({ relationship: { characters: [row] } });
        return runtime.run({ trigger: 'manual', selectedIds: new Set([id]) });
    };
    await judge({ characterId: id, targetId: player, initialization: { source: 'current', stage: 2,
        position: 0.5, quote, messageRef }, effects: [{ field: 'liking', direction: 1, strength: 18, grade: 'light',
            matter: '好感增加', quote: shift, messageRef }] });
    const old = (await archive.open(options)).storedInput.sections.relationship;
    assert.equal(old.characters[0].initialization.stage, 2);
    assert.equal(old.characters[0].effects.length, 1);
    for (const target of [{}, { targetId: 'other-npc' }]) {
        const attempt = await judge({ characterId: id, ...target, effects: [] });
        assert.deepEqual(attempt.diagnostics.find(row => row.code === 'wrong-relationship-target'),
            { code: 'wrong-relationship-target', section: 'relationship', characterId: id, index: 0, fields: ['targetId'] });
        assert.deepEqual((await archive.open(options)).storedInput.sections.relationship, old);
    }
    await judge({ characterId: id, targetId: player, effects: [] });
    assert.deepEqual((await archive.open(options)).storedInput.sections.relationship.characters,
        [{ characterId: id, targetId: player, effects: [], initialization: old.characters[0].initialization }]);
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
    const archivedState = structuredClone(restored.state);
    cold.cfg.injectionTotalChars = 0;
    await cold.runtime.refresh({ forGeneration: true });
    assert.doesNotMatch(cold.injections.at(-1), /<character(?:s)?[\s/>]/u);
    cold.cfg.injectionTotalChars = 2400;
    const expanded = await cold.runtime.refresh({ forGeneration: true });
    assert.match(cold.injections.at(-1), /<desire type="送林澄回家"/u);
    assert.deepEqual(expanded.state, archivedState);
    assert.equal(cold.calls.length, 0);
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

test('同楼重判保留证据全部失效角色的生理读数，接纳其他角色并可冷恢复（R-X-20）', async () => {
    let readings;
    const callbacks = { onView: (_view, vitals) => { readings = vitals; },
        onResult: (_result, _turn, details) => { readings = details.vitals; } };
    const { runtime, ctx, archive, setPayload, injections } = setup(callbacks);
    await runtime.initialize('fromNow', roster);
    const { turnId: messageRef } = await archive.open({ currentUserId: player });
    const actor = (characterId, p, d, quote = body) => {
        const axis = value => ({ value, messageRef, quote });
        return { characterId, pad: { p: axis(p), a: axis(40), d: axis(d) } };
    };
    const judge = async rows => {
        setPayload({ state: { characters: rows } });
        const result = await runtime.run({ trigger: 'manual', selectedIds: new Set(roster) });
        assert.equal(result.status, 'accepted');
    };
    const signs = id => [readings[id].complexion, readings[id].fingertips];
    await judge([actor(roster[0], 30, 30), actor(roster[1], -35, -30)]);
    assert.deepEqual(signs(roster[0]), ['泛红', '温热']);
    assert.deepEqual(signs(roster[1]), ['苍白', '发凉']);
    await judge([actor(roster[0], -30, -30, '未出现在本楼'), actor(roster[1], 50, -30)]);
    assert.deepEqual(signs(roster[0]), ['泛红', '温热']);
    assert.deepEqual(signs(roster[1]), ['泛红', '发凉']);
    const restored = setup(callbacks);
    Object.assign(restored.ctx, structuredClone({ chat: ctx.chat, chatMetadata: ctx.chatMetadata }));
    await restored.runtime.refresh();
    assert.deepEqual(signs(roster[0]), ['泛红', '温热']);
    assert.deepEqual(signs(roster[1]), ['泛红', '发凉']);
    assert.doesNotMatch(JSON.stringify(ctx.chatMetadata), /"fingertips"|"complexion"/u);
    assert.doesNotMatch(injections.join(''), /苍白|泛红|温热|发凉/u);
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

test('同楼重判逐维保留仍有卡片依据的人格，替换新判定并撤销旧的当轮观察', async () => {
    const { runtime, archive, roles, setPayload } = setup();
    const characterId = roster[0];
    const honest = '许秋待人真诚。', ordered = '他喜欢按顺序整理工具。', influence = '他喜欢影响他人的决定。';
    const condition = '只对林澄，他才会透露自己的心事。';
    roles[0].materials = [honest + ordered, influence, condition];
    await runtime.initialize('fromNow', [characterId]);
    const view = () => archive.open({ currentUserId: player });
    const manual = () => runtime.run({ trigger: 'manual', selectedIds: new Set([characterId]) });
    const anchor = (code, materialIndex, quote, level = 4) => ({ code, materialIndex, quote, level, stability: 'general' });
    const update = rows => setPayload({ personality: { characters: rows } });
    const { turnId: messageRef } = await view();
    update([{ characterId, anchors: [anchor('01', 0, '待人真诚'), anchor('17', 0, ordered), anchor('35', 1, influence),
        { ...anchor('60', 2, condition), scope: 'conditional', targetId: player }],
        observations: [{ code: '17', direction: 1, sourceType: 'present', contextId: '办公室', messageRef, quote: body }] }]);
    await manual();
    const initial = (await view()).state.characters[characterId].personality;
    assert.equal(initial.facets['17'].pendingEvidence.length, 1);
    assert.equal(initial.relationshipProfiles.length, 1);
    roles[0].materials = [influence, honest + ordered + '他住在河边。', condition];
    update([{ characterId, anchors: [anchor('17', 1, ordered, 2)] }]);
    await manual();
    const after = await view();
    const profile = after.state.characters[characterId].personality;
    assert.equal(Object.keys(profile.facets).length, 59);
    assert.equal(profile.facets['01'].current, 82);
    assert.equal(profile.facets['35'].anchorEvidence.materialIndex, 0);
    assert.equal(profile.facets['17'].current, 66);
    assert.deepEqual(profile.facets['17'].pendingEvidence, []);
    assert.equal(profile.relationshipProfiles[0].targetId, player);
    update([]);
    await manual();
    const repeated = (await view()).state.characters[characterId].personality;
    assert.deepEqual(repeated, profile);
    roles[0].materials = ['许秋从不待人真诚。' + ordered, '只对外人，他才会透露自己的心事。'];
    await manual();
    const edited = (await view()).state.characters[characterId].personality;
    assert.equal(edited.facets['01'].baselineSource, 'unknown');
    assert.equal(edited.facets['35'].current, 50);
    assert.equal(edited.facets['35'].level, null);
    assert.equal(edited.relationshipProfiles, undefined);
    assert.equal(edited.facets['17'].current, 66);
});

test('同楼重判与存档重开保留独立领域的人格分，卡片改变后旧范围失效', async () => {
    const { runtime, archive, roles, setPayload } = setup();
    const characterId = roster[0];
    const contextId = '演出之外的事务';
    const quote = '对演出之外的事务缺乏耐心';
    roles[0].materials = ['平时为人耐心。', quote];
    await runtime.initialize('fromNow', [characterId]);
    const score = { code:'16', materialIndex:0, quote:roles[0].materials[0], stability:'general', level:2 };
    const scoped = { ...score, scope:'conditional', level:-3, quote, materialIndex:1, contextId };
    const judge = async anchors => {
        setPayload({ personality:{ characters:[{ characterId, anchors }] } });
        await runtime.run({ trigger:'manual', selectedIds:new Set([characterId]) });
        return (await archive.open({ currentUserId:player })).state.characters[characterId].personality;
    };
    const initial = await judge([score, scoped, scoped]);
    assert.equal(initial.facets['16'].current,66);
    assert.deepEqual(initial.relationshipProfiles.map(row => [row.contextId,row.baseline,row.quote]),[[contextId,26,quote]]);
    assert.deepEqual(await judge([]),initial);
    roles[0].materials = [roles[0].materials[0], '对演出事务充满热情。'];
    const edited = await judge([]);
    assert.equal(edited.facets['16'].current,66);
    assert.equal(edited.relationshipProfiles,undefined);
});

test('已有通用人格可补另一条条件原文，后续楼的重复提名不重写同条条件读数', async () => {
    const { runtime, archive, ctx, roles, setPayload } = setup();
    const characterId = roster[0];
    const contextId = '排演之外的工作', quote = '对排演之外的工作缺乏耐心';
    roles[0].materials = ['平日里待人很有耐心。', quote];
    await runtime.initialize('fromNow', [characterId]);
    const generic = { code:'16', materialIndex:0, quote:roles[0].materials[0], level:2, stability:'general' };
    const local = { ...generic, materialIndex:1, quote, contextId, scope:'conditional', level:-3 };
    const check = async anchors => {
        setPayload({ personality:{ characters:[{ characterId, anchors }] } });
        await runtime.run();
        return (await archive.open({currentUserId:player})).state.characters[characterId].personality;
    };
    const initial = await check([generic]);
    assert.equal(initial.facets['16'].current,66);
    const append = text => ctx.chat.push({ name:'许秋', original_avatar:characterId, mes:text });
    append('他翻开了排练记录。');
    const after = await check([{...generic,level:0},local]);
    assert.equal(after.facets['16'].current,66);
    assert.equal(after.relationshipProfiles[0].baseline,26);
    append('他把排练记录收起来。');
    const repeated = await check([{...local,level:-4}]);
    assert.deepEqual(repeated.relationshipProfiles,after.relationshipProfiles);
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

test('直连手动重判收到完整 JSON 片段后断流，保留原已确认楼且不重发（R-CALL-04、R-X-20）', async t => {
    const { runtime, archive, ctx, cfg } = setup({ call: undefined });
    const previousHeaders = st.getRequestHeaders;
    st.getRequestHeaders = () => ({ 'Content-Type': 'application/json' });
    t.after(() => { st.getRequestHeaders = previousHeaders; });
    const view = await runtime.initialize('fromNow', roster);
    const messageRef = view.resolveMessageId(ctx.chat[1], 1);
    const responses = [];
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
        const sent = JSON.parse(init.body);
        responses.push(sent.stream);
        const value = sent.stream ? -12 : 15;
        const content = JSON.stringify({ state: { characters: [
            { characterId: 'xu.png', pad: { p: { value, messageRef, quote: body } } },
        ] } });
        if (!sent.stream) return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
        const chunk = JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: null }] });
        return new Response('data: ' + chunk + '\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
    });
    const run = () => runtime.run({ trigger: 'manual', selectedIds: new Set(['xu.png']) });
    assert.equal((await run()).status, 'accepted');
    const saved = structuredClone(ctx.chatMetadata.emotion_system_v2.archive);
    cfg.stream = true;
    assert.equal((await run()).status, 'failed');
    assert.deepEqual(responses, [false, true]);
    assert.deepEqual(ctx.chatMetadata.emotion_system_v2.archive, saved);
    const reopened = await archive.open({ currentUserId: player });
    assert.equal(reopened.storedInput.sections.state.characters[0].pad.p, 15);
});

test('latest-floor manual replacement preserves a different character and creates no second floor record（R-X-20）', async () => {
    let now = Date.UTC(2026, 11, 2, 1, 26);
    const { runtime, archive, calls, ctx, setPayload } = setup({}, { now: () => now });
    const view = await runtime.initialize('fromNow', roster);
    const messageRef = view.resolveMessageId(ctx.chat[1], 1);
    const row = (characterId, value) => ({ characterId, pad: { p: { value, messageRef, quote: body } } });
    setPayload({ state: { characters: [row('xu.png', 15), row('chen.png', 30)] } });
    await runtime.run();
    const first = await (await archive.open({ currentUserId: player })).activeReadings();
    assert.equal(first[0].judgedAt, now);
    now += 60000;
    setPayload({ state: { characters: [row('xu.png', -10)] } });
    await runtime.run({ trigger: 'manual', selectedIds: new Set(['xu.png']) });
    assert.equal(calls.length, 2);
    const reviewed = await archive.open({ currentUserId: player });
    assert.deepEqual(reviewed.storedInput.sections.state.characters.map(({ characterId, pad }) => [characterId, pad.p]).sort(),
        [['chen.png', 30], ['xu.png', -10]]);
    assert.equal(ctx.chatMetadata.emotion_system_v2.archive.records.length, 1);
    assert.equal((await reviewed.activeReadings())[0].judgedAt, now);
});

test('同楼重判按实时字段保留无效观察的原值和引句，同时接受有效更正及明确的零', async () => {
    const { runtime, archive, ctx, setPayload } = setup();
    const actor = roster[0];
    const selectedIds = new Set([actor]);
    const view = await runtime.initialize('fromNow', [actor]);
    const messageRef = view.resolveMessageId(ctx.chat[1], 1);
    const originalQuote = '各自回到办公室';
    const newQuote = '把散在桌上的工具整理好';
    const evidence = quote => ({ messageRef, quote });
    const axis = (value, quote) => ({ value, ...evidence(quote) });
    async function rejudge(fields) {
        setPayload({ state: { characters: [{ characterId: actor, ...fields }] } });
        assert.equal((await runtime.run({ trigger: 'manual', selectedIds })).status, 'accepted');
        return archive.open({ currentUserId: player });
    }
    const original = await rejudge({
        pad: { p: axis(-18, originalQuote), a: axis(37, originalQuote), d: axis(15, originalQuote) },
        motion: 8, motionEvidence: evidence(originalQuote),
        stressDelta: { amount: 5, cause: '赶工', ...evidence(originalQuote) },
        fatigueDelta: { amount: 2, cause: '收拾', ...evidence(originalQuote) },
    });
    const mixed = await rejudge({
        pad: { p: axis(-112, newQuote), a: axis(41, newQuote) },
        motion: 12, motionEvidence: evidence('这不是原文'),
        stressDelta: { amount: 20, ...evidence(newQuote) },
        fatigueDelta: { amount: 0, cause: '收拾', ...evidence(newQuote) },
    });
    assert.deepEqual(mixed.state.characters[actor].realtime,
        { pad: { p: -18, a: 41, d: 0 }, motion: 8, load: { stress: 5, fatigue: 0 } });
    const old = original.storedInput.sections.state.characters[0];
    const current = mixed.storedInput.sections.state.characters[0];
    assert.deepEqual(current.pad.evidenceByAxis.p, old.pad.evidenceByAxis.p);
    assert.deepEqual(current.motionEvidence, old.motionEvidence);
    assert.deepEqual(current.stressDelta, old.stressDelta);
    assert.equal(current.pad.evidenceByAxis.a.quote, newQuote);
    assert.equal(current.pad.d, undefined);
    assert.equal(current.fatigueDelta.amount, 0);
    const corrected = await rejudge({ pad: { p: axis(0, newQuote) }, motion: 0, motionEvidence: evidence(newQuote) });
    assert.deepEqual(corrected.state.characters[actor].realtime,
        { pad: { p: 0, a: 0, d: 0 }, motion: 0, load: { stress: 0, fatigue: 0 } });
    assert.equal(ctx.chatMetadata.emotion_system_v2.archive.records.length, 1);
});

test('同楼旧式 PAD 的共用原句只供对应旧轴复核；来源变更后不能再用', () => {
    const characterId = roster[0];
    const roles = [{ characterId, name: '许秋', modules: ['state'] }];
    const ref = 'm2', quote = '各自回到办公室';
    const source = { messageRef: ref, speakerId: characterId, text: body };
    const saved = { sections: { state: { characters: [{ characterId, pad: { p: '偏低', a: '偏高', messageRef: ref, quote } }] } },
        evaluatedRoles: roles, frame: { roles, current: [source] } };
    const fields = [{ characterId, field: 'p' }];
    const row = { characterId, motion: 6, motionEvidence: { messageRef: ref, quote: '散在桌上的工具' } };
    function replace(message) {
        const fresh = { ...saved, frame: { roles, current: [message] }, sections: { state: { characters: [row] } } };
        return mergeJudgedTurn(saved, fresh, fields).sections.state.characters[0];
    }
    const kept = replace(source);
    assert.equal(kept.pad.p, '偏低');
    assert.equal(kept.pad.evidenceByAxis.p.quote, quote);
    assert.equal(kept.pad.a, undefined);
    assert.deepEqual(replace({ ...source, speakerId: roster[1] }), row);
    assert.deepEqual(replace({ ...source, text: body + '屋里又来了一个人。' }), row);
    assert.deepEqual(replace({ ...source, excerpts: ['散在桌上的工具'] }), row);
    assert.deepEqual(saved.sections.state.characters[0].pad, { p: '偏低', a: '偏高', messageRef: ref, quote });
});

test('正常发布和存档重开沿用该楼的同名人物称呼，其他楼的别名不改写当时的归属', async () => {
    const {runtime,ctx,archive,roles,injections,setPayload,calls} = setup();
    roles[0].characterName = roles[1].characterName = '双星';
    roles[0].aliases = ['许秋'];
    roles[1].aliases = ['陈澄'];
    const good = '许秋听到好消息，开心地笑出声。', bad = '陈澄收到了朋友的噩耗，感到十分难过。';
    ctx.chat[1].mes = good + bad;
    const view = await runtime.initialize('fromNow',roster);
    const messageRef = view.resolveMessageId(ctx.chat[1],1);
    setPayload({state:{characters:[{characterId:roster[0],pad:{p:{value:40,messageRef,quote:good}}},
        {characterId:roster[1],pad:{p:{value:-40,messageRef,quote:bad}}}]}});
    assert.equal((await runtime.run()).status,'accepted');
    const frozen = (await archive.open({currentUserId:player})).storedInput.injectionRoles;
    assert.deepEqual(frozen.map(role => role.aliases),[['许秋'],['陈澄']]);
    const sent = injections.at(-1);
    assert.match(sent,/<character name="双星（许秋）" role="char"><mood p="偏高"/u);
    assert.match(sent,/<character name="双星（陈澄）" role="char"><mood p="偏低"/u);
    roles[0].aliases = ['后来改名'];
    await runtime.refresh();
    assert.equal(injections.at(-1),sent);
    assert.equal(calls.length,1);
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

test('同一用户同一楼同一范围的在途重判复用请求，完成后再次重判独立执行', async () => {
    let count = 0;
    const {runtime} = setup({call:async () => { count++; return {content:'{}'}; }});
    const begin=()=>runtime.run({trigger:'manual',selectedIds:new Set([roster[0]])});
    const first=begin(), same=begin();
    const results=await Promise.all([first,same]);
    assert.equal(first,same);
    assert.equal(results[0].status,'accepted');
    assert.equal(count,1);
    await begin();
    assert.equal(count,2);
});
test('同一文本换回复对象或改变所选人物、配置，不能复用在途判定',async()=>{
    const {runtime,ctx,cfg}=setup();
    const begin=id=>runtime.run({trigger:'manual',selectedIds:new Set([roster[id]])});
    const first=begin(0);
    const second=begin(1);
    cfg.model='other';
    const third=begin(1);
    ctx.chat[1]={...ctx.chat[1]};
    const fourth=begin(1);
    const results=await Promise.all([first,second,third,fourth]);
    assert.deepEqual(results.map(r=>r.status),['stale','stale','stale','accepted']);
});

test('重开单楼已选择但未写入的聊天不自动重试，明确重判、新开场和新楼仍判定', async () => {
    for (const next of ['manual', 'new-greeting', 'next-turn']) {
        const { runtime, ctx, cfg, calls, archive, setPayload } = setup();
        ctx.chat.shift();
        await runtime.initialize('quick', roster);
        setPayload({ emotion: { characters: [] } });
        const events = turnEventHandlers({ runtime, getContext: () => ctx, getConfig: () => cfg,
            resetChat: () => runtime.refresh(), report: assert.fail });
        await events.CHAT_CHANGED();
        events.MESSAGE_RECEIVED(0, 'first_message');
        assert.equal((await events.CHARACTER_MESSAGE_RENDERED()).reason, 'greeting-reopened');
        assert.equal(calls.length, 0);
        assert.equal((await archive.open({ currentUserId: player })).setup.canReplace, true);
        if (next === 'manual') {
            await runtime.run({ trigger: 'manual', selectedIds: new Set(roster) });
        } else {
            if (next === 'new-greeting') ctx.chat[0].mes += '今天也有新的安排。';
            else ctx.chat.push({ name: '林澄', is_user: true, mes: '进展怎么样？' },
                { name: '许秋', original_avatar: roster[0], mes: body + '今天还要盘点全部文件。' });
            events.MESSAGE_RECEIVED(ctx.chat.length - 1, next === 'new-greeting' ? 'first_message' : 'normal');
            await events.CHARACTER_MESSAGE_RENDERED();
        }
        assert.equal(calls.length, 1, next);
    }
});

test('首次自动判定遇到技术失败不写空档，已有存档依旧按自动失败规则推进', async () => {
    let fail=true;
    const { runtime, archive, ctx } = setup({ call:async () => {
        if (fail) throw Object.assign(new Error('no content'),{ kind:'parse' });
        return { content:'{"emotion":{"characters":[]}}', finishReason:'stop' };
    } });
    await runtime.initialize('quick',roster);
    assert.equal((await runtime.run()).status, 'failed');
    assert.equal((await archive.open({currentUserId:player})).setup.canReplace, true);
    fail=false;
    assert.equal((await runtime.run()).status,'accepted');
    ctx.chat.push({name:'许秋',original_avatar:roster[0],mes:'许秋今天还是很早就赶到了工位，整理工作台上的材料。'});
    fail=true;
    await runtime.run();
    const view=await archive.open({currentUserId:player});
    assert.equal(view.setup.locked,true);
    assert.equal(view.storedInput.judgementFailure,'parse');
});

test('补判期间只结束补判可保存主判，整轮取消和换楼不写入，过期按钮无效', {timeout:5000}, async () => {
    for (const action of ['stop','cancel','changed','failure','success']) {
        let start;
        const seen = new Promise(resolve=>{ start=resolve; });
        const stages=[];
        const {runtime,archive,roles,ctx}=setup({personalityAnchorValueVersion:3,personalityEvidenceVersion:1,
            personalityConditionVersion:1,personalityAdmissionVersion:1,call:async (_cfg,_messages,{stage,signal,trace})=>{
            stages.push(stage);
            if(stage==='detail')return {content:'{"relationship":{"characters":[]}}', finishReason:'stop'};
            if(stage==='baseline-repair'){
                if(action==='failure')throw Object.assign(new Error('empty'),{kind:'parse'});
                if(action!=='success'){
                    start(trace.context());
                    await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
                }
            }
            return {content:'{"relationship":{"characters":[]}}', finishReason:'stop'};
        }});
        roles[0].materials=['许秋一直喜欢林澄。许秋向来性情温和。'];
        await runtime.initialize('quick',[roster[0]]);
        const promise=runtime.run({trigger:'manual',selectedIds:new Set([roster[0]])});
        if(!['failure','success'].includes(action)){
            const {runId,canEndSupplement}=await seen;
            assert.ok(canEndSupplement);
            assert.equal(runtime.stopSupplement('old','baseline-repair'),false);
            assert.equal(runtime.stopSupplement(runId,'personality-audit'),false);
            if(action==='changed')ctx.chat.push({...ctx.chat[1],mes:'此时又有人来了。'});
            if(action==='stop')assert.ok(runtime.stopSupplement(runId,'baseline-repair'));
            else runtime.cancel();
            assert.equal(runtime.stopSupplement(runId,'baseline-repair'),false);
        }
        const result=await promise;
        assert.equal(runtime.pending(),undefined);
        const saved=await archive.open({currentUserId:player});
        if(['cancel','changed'].includes(action))assert.equal(saved.setup.records,0);
        else {
            assert.equal(result.status,'accepted');
            assert.equal(saved.setup.records,1);
            if(action==='success')assert.ok(stages.includes('personality-audit'));
            else {
                assert.deepEqual(stages,['detail','baseline-repair']);
                assert.equal(result.stoppedSupplement.reason, action==='stop' ? 'abort' : 'parse');
            }
        }
    }
});
