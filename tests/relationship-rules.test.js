import test from 'node:test';
import assert from 'node:assert/strict';
import { STORAGE_KEY } from '../core/constants.js';
import { buildInjectionPlan } from '../core/injection.js';
import { createTurnId } from '../core/prompt.js';
import { readRelationshipResponse } from '../core/relationship-analysis.js';
import { relationshipDecision } from '../core/relationship-decision.js';
import { applyRelationship, getRelationshipView } from '../core/relationship.js';
import { createCharacterState, createChatState } from '../core/state.js';
import { worldEntryId } from '../core/worldbooks.js';

const actor = 'lin.png';
const player = 'yao.png';
const stageKey = 'author-stage';
const source = 'description';
const atStage = value => ({ kind: 'stage', key: stageKey, op: 'eq', value });
const sceneFact = (scope, turnId) => ({
    record: 'fact', key: '场景:' + scope, label: scope, value: true, lifetime: 'scene',
    eventId: '场合-' + turnId, turnId, source: 'story',
});
const inScene = scope => ({ kind: 'fact', key: '场景:' + scope, op: 'eq', value: 'true' });

function fixture(rules, stage = '第三阶段', events = [], more = {}) {
    const state = createChatState();
    const character = createCharacterState(actor, '林澄');
    character.relationship = { resentmentScaleVersion: 2, profiles: [{
        playerKey: player, rules, stages: [{ id: stageKey, label: '作者阶段', value: stage }], events,
        processedTurns: [...new Set(events.map(event => event.turnId))], ...more,
    }] };
    state.characters[actor] = character;
    return state;
}

function injection(state, options = {}) {
    return buildInjectionPlan(state, { nextSpeakerId: actor, playerKey: player, playerName: '阿遥', playerPresent: true, ...options });
}

test('同一称呼槽位先核对阶段，跨阶段后旧称呼连限制文字也不进入实际 XML', () => {
    const oldStyle = { id: 'old-style', slot: '称呼', source, kind: 'style', action: '称呼阿遥',
        text: '称呼阿遥为小月', quote: '第二阶段称呼阿遥为小月。', conditions: [atStage('第二阶段')] };
    const newStyle = { ...oldStyle, id: 'new-style', text: '称呼阿遥为同伴',
        quote: '第三阶段称呼阿遥为同伴。', conditions: [atStage('第三阶段')] };
    const oldGate = { id: 'old-gate', source, kind: 'gate', action: '叫小月',
        quote: '第二阶段只可以叫小月。', conditions: [atStage('第二阶段')] };
    const rules = [oldStyle, newStyle, oldGate];
    assert.match(injection(fixture(rules, '第二阶段')).text, /称呼阿遥为小月/);
    const plan = injection(fixture(rules));
    assert.match(plan.text, /第三阶段称呼阿遥为同伴/);
    assert.doesNotMatch(plan.text, /小月|第二阶段/);
    assert.ok(plan.includedCharacters[0].relationshipDiagnostics.some(row => row.ruleId === oldGate.id && row.status === 'inactive'));
});

test('新可见楼层使旧私下条件失效，经本楼确认的公开条款仍可用', () => {
    const previous = 'm12-s0-private';
    const current = 'm13-s0-public-user';
    const observed = 'm14-s0-public-confirmed';
    const rules = [
        { id: 'private', slot: '称呼', source, kind: 'style', action: '称阿遥为月亮',
            quote: '第三阶段私下可称阿遥为月亮。', conditions: [atStage('第三阶段'), inScene('私下')] },
        { id: 'public', slot: '称呼', source, kind: 'style', action: '称阿遥为向导',
            quote: '第三阶段在外人面前称阿遥为向导。', conditions: [atStage('第三阶段'), inScene('公开')] },
        { id: 'public-ban', slot: '私名称呼限制', source, kind: 'gate', action: '称阿遥为月亮', prohibit: true,
            quote: '第三阶段在公开场合禁止称阿遥为月亮。', conditions: [atStage('第三阶段'), inScene('公开')] },
    ];
    const state = fixture(rules, '第三阶段', [sceneFact('私下', previous)]);
    assert.match(injection(state, { latestNarrativeTurnId: previous, relationshipSceneTurnId: previous }).text, /称阿遥为月亮/);
    const beforeObservation = injection(state, { latestNarrativeTurnId: previous, relationshipSceneTurnId: current });
    assert.doesNotMatch(beforeObservation.text, /月亮|向导/);
    const newState = fixture(rules, '第三阶段', [sceneFact('私下', previous), sceneFact('公开', observed)]);
    const publicPlan = injection(newState, { latestNarrativeTurnId: observed, relationshipSceneTurnId: observed });
    assert.match(publicPlan.text, /称阿遥为向导/);
    assert.doesNotMatch(publicPlan.text, /月亮/);
    assert.ok(publicPlan.includedCharacters[0].relationshipDiagnostics.some(row => row.ruleId === 'public-ban' && row.status === 'inactive'));
});

test('真实生成入口按最新可见楼确定场合，与习惯注入设置无关', async () => {
    const before = { name: '阿遥', original_avatar: player, is_user: true, mes: '我们到里间聊。' };
    const privateReply = { name: '林澄', original_avatar: actor, is_user: false, mes: '房间里只剩两人。' };
    const prior = createTurnId(1, privateReply);
    const clause = '第三阶段私下可称阿遥为月亮。';
    const privateRule = { id: 'private', slot: '称呼', source, kind: 'style', action: '称阿遥为月亮', quote: clause,
        conditions: [atStage('第三阶段'), inScene('私下')] };
    const handlers = new Map(), registered = [];
    const ctx = {
        name1: '阿遥', userAvatar: player, characterId: 0, characters: [{ avatar: actor, name: '林澄', data: { description: clause } }],
        chat: [before, privateReply], chatMetadata: { [STORAGE_KEY]: fixture([privateRule], '第三阶段', [sceneFact('私下', prior)]) },
        extensionSettings: { [STORAGE_KEY]: { enabled: false, injectionEnabled: true, injectHabits: false } },
        event_types: { APP_READY: 'APP_READY', GENERATION_AFTER_COMMANDS: 'GENERATION_AFTER_COMMANDS' },
        eventSource: { on: (name, handler) => handlers.set(name, handler) },
        setExtensionPrompt: (_key, body) => registered.push(body), saveMetadata: async () => {}, saveSettingsDebounced() {},
    };
    const oldHost = globalThis.SillyTavern, oldDocument = globalThis.document;
    try {
        globalThis.SillyTavern = undefined;
        const { onActivate } = await import('../index.js?relationship-scene-rule-test');
        globalThis.SillyTavern = { getContext: () => ctx };
        globalThis.document = { getElementById: () => null };
        onActivate();
        handlers.get('GENERATION_AFTER_COMMANDS')();
        assert.match(registered.at(-1), /称阿遥为月亮/);
        ctx.chat.push({ ...before, mes: '我们回到大厅，大家都在这里。' });
        handlers.get('GENERATION_AFTER_COMMANDS')();
        assert.match(registered.at(-1), /第三阶段/);
        assert.doesNotMatch(registered.at(-1), /月亮|私下/);
    } finally {
        globalThis.SillyTavern = oldHost;
        globalThis.document = oldDocument;
    }
});

test('真实生成入口让世界书保管原文，规则判定和手动配置仍可生效', async () => {
    const book = '作者世界书';
    const worldSource = 'world:' + worldEntryId(book, 190);
    const active = '第三阶段称呼阿遥为同伴。';
    const inactive = '第一阶段称呼阿遥为客人。';
    const gateQuote = '必须获得批准才可以查阅总账。';
    const manual = '第三阶段称呼阿遥为研究伙伴。';
    const style = (id, source, quote, action, stage) => ({ id, source, quote, action, kind: 'style', conditions: [atStage(stage)] });
    const rules = [
        style('live', worldSource, active, '称呼阿遥为同伴', '第三阶段'),
        style('old', worldSource, inactive, '称呼阿遥为客人', '第一阶段'),
        { id: 'gate', source: worldSource, quote: gateQuote, action: '查阅总账', kind: 'gate',
            conditions: [{ kind: 'field', key: 'trust', op: 'gte', value: '70' }] },
        style('manual', 'preset:manual', manual, '称呼阿遥为研究伙伴', '第三阶段'),
    ];
    const state = fixture(rules, '第三阶段', [], { baselines: [{ field: 'trust', owner: 'generic', scale: 'signed', value: 43 }] });
    state.relationshipPreferences.push({ characterId: actor, playerKey: player, settings: { relationshipRuleText: manual } });
    const world = { world: book, uid: 190, comment: '称呼和总账', key: ['招呼'], content: [inactive, active, gateQuote].join('\n') };
    const handlers = new Map(), registered = [];
    const ctx = {
        name1: '阿遥', userAvatar: player, characterId: 0, characters: [{ avatar: actor, name: '林澄', data: { description: '住在印刷作坊附近。' } }],
        chat: [{ name: '阿遥', original_avatar: player, is_user: true, mes: '见面打个招呼。' }],
        chatMetadata: { [STORAGE_KEY]: state },
        extensionSettings: { [STORAGE_KEY]: { enabled: false, injectionEnabled: true } },
        event_types: { APP_READY: 'APP_READY', GENERATION_AFTER_COMMANDS: 'GENERATION_AFTER_COMMANDS', WORLD_INFO_ACTIVATED: 'WORLD_INFO_ACTIVATED' },
        eventSource: { on: (name, handler) => handlers.set(name, handler) },
        setExtensionPrompt: (_key, body) => registered.push(body), saveMetadata: async () => {}, saveSettingsDebounced() {},
        loadWorldInfo: async () => ({ entries: [{ ...world }] }),
    };
    const oldHost = globalThis.SillyTavern, oldDocument = globalThis.document;
    try {
        globalThis.SillyTavern = undefined;
        const { onActivate } = await import('../index.js?relationship-world-duplicate-test');
        globalThis.SillyTavern = { getContext: () => ctx };
        globalThis.document = { getElementById: () => null };
        onActivate();
        const generate = () => handlers.get('GENERATION_AFTER_COMMANDS')('normal', {}, false);
        const activate = entries => handlers.get('WORLD_INFO_ACTIVATED')(entries);
        const text = () => registered.at(-1);

        await generate();
        assert.ok(text().includes(manual));
        await activate([world]);
        assert.equal([world.content, text()].join('\n').split(active).length - 1, 1);
        assert.ok(!text().includes(inactive) && !text().includes(gateQuote));
        assert.ok(text().includes(manual));
        assert.match(text(), /<作者玩法阶段[^>]*>第三阶段/);
        assert.match(text(), /<行动限制[^>]*做法="查阅总账"[^>]*>当前条件不允许采用这项做法/);

        await generate();
        await activate([]);
        assert.doesNotMatch(text(), /查阅总账|称呼阿遥为同伴|称呼阿遥为客人/);

        ctx.chatMetadata[STORAGE_KEY].worldbookPreferences.pins = [{ book, uid: '190' }];
        await generate();
        await activate([]);
        assert.ok(text().includes(manual));
        assert.ok(!text().includes(active) && !text().includes(inactive));
        assert.match(text(), /<行动限制[^>]*做法="查阅总账"/);
    } finally {
        globalThis.SillyTavern = oldHost;
        globalThis.document = oldDocument;
    }
});

test('世界书的时机和当楼机会只发送程序算出的状态', () => {
    const source = 'world:' + worldEntryId('作者世界书', 190);
    const rules = [
        { id: 'handoff-window', kind: 'timing', source, window: 'next', action: '交接总账', targetGoal: '交接总账',
            quote: '等下次双方碰面才可以交接总账。' },
        { id: 'paper-check', kind: 'required', source, action: '核对页码', opportunityKey: 'handoff',
            quote: '交接时必须核对页码。' },
    ];
    const slot = { id: 'handoff', item: { label: '交接总账' }, view: { rule: 'now' } };
    const result = relationshipDecision({ rules, facts: [{ id: 'handoff', value: true, eventId: 'current-handoff' }], stages: [] },
        { characterId: actor, characterName: '林澄' }, [slot], { playerKey: player, playerName: '阿遥' });
    assert.equal(slot.view.decisionWindow, '下次相关机会');
    assert.deepEqual(result.entries.map(row => [row.action, row.text]), [['核对页码', '当前机会已成立']]);
    assert.equal(result.diagnostics.find(row => row.ruleId === 'paper-check').status, 'available');
});

test('范围与引用条件互不支持或当前范围冲突时不向正文发送选出的条款', () => {
    const turnId = 'm4-s0-current';
    const wrongStage = { id: 'wrong-stage', kind: 'style', source, action: '叫小月',
        quote: '第二阶段叫小月。', conditions: [atStage('第三阶段')] };
    const wrongScene = { id: 'wrong-scene', kind: 'style', source, action: '叫小月',
        quote: '第三阶段私下叫小月。', conditions: [atStage('第三阶段'), inScene('公开')] };
    const mixed = { id: 'mixed', kind: 'style', source, action: '称呼阿遥为同伴',
        quote: '第三阶段称呼阿遥为同伴，不再叫小月。', conditions: [atStage('第三阶段')] };
    const left = { id: 'left', slot: '称呼', kind: 'style', source, action: '称阿遥为舟',
        quote: '第三阶段称阿遥为舟。', conditions: [atStage('第三阶段')] };
    const right = { ...left, id: 'right', action: '称阿遥为晴', quote: '第三阶段称阿遥为晴。' };
    const plan = injection(fixture([wrongStage, wrongScene, mixed, left, right], '第三阶段', [sceneFact('公开', turnId)]), { relationshipSceneTurnId: turnId });
    assert.doesNotMatch(plan.text, /小月|为舟|为晴/);
    assert.ok(plan.includedCharacters[0].relationshipDiagnostics.some(row => row.status === 'conflict'));
});

test('知道当前人设或稳定动作的限制仍有用，其他人设不继承本对的行为', () => {
    const gate = { id: 'ordinary-gate', source, kind: 'gate', action: '查阅总账',
        quote: '必须获得批准才可以查阅总账。', conditions: [{ kind: 'field', key: 'trust', op: 'gte', value: '70' }] };
    const baselines = [{ field: 'trust', value: 43, owner: 'generic', scale: 'signed' }];
    const state = fixture([gate], '第三阶段', [], { baselines });
    assert.match(injection(state).text, /行动限制[^>]*做法="查阅总账"/);
    assert.doesNotMatch(injection(state, { playerKey: 'other.png', playerName: '小平' }).text, /查阅总账|第三阶段/);
});

test('正确的引文不能把许可变成强制、把被否定的行为截成命令或虚构动作', () => {
    const allowed = '遇到交接机会时可以递还耳机。';
    const notRequired = '交接时并不是必须公开旧昵称。';
    const required = '交接时必须核对页码。';
    const record = { actor, target: player, source, kind: 'required', opportunityKey: '交接', fulfillmentKey: '已交接', conditions: [] };
    const bad = [
        { ...record, id: 'invented-action', quote: allowed, action: '公开旧昵称', text: '必须公开旧昵称' },
        { ...record, id: 'strengthened', quote: allowed, action: '递还耳机', text: '必须递还耳机' },
        { ...record, id: 'clipped', quote: '必须公开旧昵称', action: '公开旧昵称', text: '必须公开旧昵称' },
        { ...record, id: 'negated', quote: notRequired, action: '公开旧昵称', text: '必须公开旧昵称' },
    ];
    const good = { ...record, id: 'confirmed', quote: required, action: '核对页码', text: '必须核对全部原件' };
    const profileFields = { [source]: [allowed, notRequired, required].join('\n') };
    const response = { characterId: actor, cardKey: 'source', baselines: [], facts: [], stages: [], stageDefinitions: [], rules: [...bad, good] };
    const payload = { characterId: actor, cardKey: 'source', player: { key: player }, profileFields };
    assert.deepEqual(readRelationshipResponse(response, payload, true).rules.map(rule => rule.id), ['confirmed']);

    const turnId = 'm6-s0-handoff';
    const state = fixture([...bad, good], '第三阶段', [{ record: 'fact', key: '交接', value: true, turnId, eventId: 'handoff', lifetime: 'scene' }]);
    const plan = injection(state, { relationshipSceneTurnId: turnId, relationshipSources: () => ({ actor, playerKey: player,
        phase: 'pre', profileFields, bindings: [] }) });
    assert.match(plan.text, /作者触发[^>]*>交接时必须核对页码。/);
    assert.doesNotMatch(plan.text, /公开旧昵称|递还耳机|全部原件/);
});

test('一次剧情触发生效后跨楼保留原始依据，只有作者条件成立才换段', () => {
    const departureRule = '第一阶段：阿遥离开别墅后，林澄进入远行阶段，保持至交接。';
    const handoverRule = '第二阶段：林澄和阿遥正式交接路线账本后，进入归档阶段。';
    const definition = (id, value, quote, factKey, extra = {}) => ({ id, slot: stageKey, label: value, value,
        source, quote, latched: true, conditions: [{ kind: 'fact', key: factKey, source: 'story', value: true }], ...extra });
    let model = applyRelationship(null, { baselines: [], stageDefinitions: [
        definition('travel', '远行', departureRule, 'departed'),
        definition('archive', '归档', handoverRule, 'handed-over', { overrides: 'travel' }),
    ] }, { playerKey: player, cardKey: 'travel-card', actorNames: ['林澄', actor], playerNames: ['阿遥'],
        profileFields: { [source]: departureRule + '\n' + handoverRule } });
    const observed = (key, quote, lifetime = 'persistent') => ({ id: key, key, label: key, value: true, quote, currentQuote: quote,
        current: true, sourceType: 'present', eventId: key, lifetime });
    const floor = (order, bodyText, rows, stageClaims = [], replaceObservation = false) => {
        const turnId = createTurnId(order, { name: '林澄', original_avatar: actor, mes: bodyText });
        model = applyRelationship(model, { facts: rows, stages: stageClaims }, { playerKey: player, turnId, order, bodyText, replaceObservation });
        return turnId;
    };
    const show = () => getRelationshipView(model, player);
    const departure = '阿遥拿着行李走出别墅，林澄目送她离开。';
    const start = floor(4, departure, [observed('departed', departure, 'scene')]);
    const assertStage = (value, entryTurn, quote) => {
        assert.deepEqual(show().stages.map(row => row.value), [value]);
        const [stage] = show().stages;
        assert.equal(stage.activeSinceTurnId, entryTurn);
        assert.ok(stage.activeSinceEvidence.some(evidence => evidence.turnId === entryTurn && evidence.quote === quote));
    };
    assertStage('远行', start, departure);
    const intervening = [
        '林澄在车站向店主买了一张地图。',
        '路旁的墙上贴着一张名为「归档」的海报。',
        '进城后，林澄找了临街的旅店休息。',
    ];
    for (const [index, quote] of intervening.entries()) {
        // A grounded report about the wrong thing cannot directly award a configured next phase.
        const claims = index === 1 ? [{ ...observed(stageKey, quote), value: '归档' }] : [];
        floor(5 + index, quote, [observed('aside-' + index, quote)], claims);
        assertStage('远行', start, departure);
    }
    assert.equal(show().facts.some(row => row.key === 'departed'), false);

    const handover = '林澄和阿遥签完回执，将路线账本正式完成交接。';
    const reception = '旅店前台的台灯还亮着。';
    const completed = floor(8, handover + reception, [observed('handed-over', handover), observed('lamp', reception)]);
    assertStage('归档', completed, handover);
    floor(8, handover + reception, [{ ...observed('lamp', reception), label: '柜台台灯仍亮着' },
        { ...observed('handed-over', '两人还没有交接。'), value: false }], [], true);
    assertStage('归档', completed, handover);
    assert.equal(show().facts.find(row => row.key === 'lamp')?.label, '柜台台灯仍亮着');
});
