import assert from 'node:assert/strict';
import test from 'node:test';
import { relationshipCardKey } from '../core/relationship-analysis.js';
import { applyRelationship, getRelationshipView } from '../core/relationship.js';
import { runRelationshipAnalysis } from '../core/relationship-workflow.js';
import { createTurnId } from '../core/prompt.js';
import { createCharacterState, createChatState } from '../core/state.js';

const actor = 'lin', player = { key: 'yao', name: '阿遥', aliases: ['阿遥'] };
const valueQuote = '林澄对阿遥的信任值是42。';
const weakQuote = '林澄对阿遥的信任有所上升。';
const card = [valueQuote, weakQuote].join('\n');
const world = 'world:["手记","190"]';
const context = { playerKey: player.key, actorName: '林澄', actorNames: [actor, '林澄'], playerName: player.name,
    playerNames: [player.name], cardKey: 'contract', requireMetricSubject: true };
const metric = (quote, value, source = 'description') => ({ actor, target: player.key, field: 'trust', subjectSide: 'actor',
    scale: 'signed', owner: 'generic', source, quote, value, direction: 1, estimated: false });
const baselines = (previous, rows, fields, extra = {}) => applyRelationship(previous, { baselines: rows },
    { ...context, profileFields: fields, ...extra });
const view = model => getRelationshipView(model, player.key);
const score = model => view(model).fields.find(row => row.field === 'trust' && !row.scope && row.subjectSide !== 'user');

test('部分建档的弱方向和漏项均不替换同源已证实定值，原文被替换才失效', () => {
    const stable = baselines(null, [metric(valueQuote, 42)], { description: card });
    const weak = baselines(stable, [metric(weakQuote, null)], { description: card });
    assert.equal(score(weak).value, 42);
    assert.equal(score(weak).quote, valueQuote);
    const omitted = baselines(weak, [], { description: card });
    assert.equal(score(omitted).value, 42);
    const changed = baselines(omitted, [metric(weakQuote, null)], { description: weakQuote }, { cardKey: 'edited' });
    assert.equal(score(changed).initialDefault, true);
});

test('世界书本楼未激活只保留可追溯读数，已知改动、删除和停用会取消旧证据', () => {
    const clause = '只有得到许可才可以查阅旧账本。';
    const recorded = applyRelationship(null, { baselines: [metric(valueQuote, 42, world)],
        rules: [{ id: 'ledger', action: '查阅旧账本', source: world, quote: clause, kind: 'gate' }] },
    { ...context, worldKey: 'active', profileFields: { [world]: valueQuote + clause } });
    assert.equal(view(recorded).rules.length, 1);
    const inactive = baselines(recorded, [], {}, { worldKey: '' });
    assert.equal(score(inactive).value, 42);
    assert.equal(score(inactive).worldArchived, true);
    assert.deepEqual(view(inactive).rules, []);
    const known = baselines(inactive, [], {}, { knownWorldSources: { [world]: valueQuote + clause } });
    assert.equal(score(known).value, 42);
    const edited = baselines(known, [], {}, { knownWorldSources: { [world]: valueQuote.replace('42', '64') + clause } });
    assert.equal(score(edited).initialDefault, true);
    assert.equal(score(baselines(inactive, [], {}, { knownWorldSources: { [world]: null } })).initialDefault, true);
    assert.equal(score(baselines(inactive, [], {}, { revokedWorldSources: [world] })).initialDefault, true);
});

test('同名绑定换方向、范围或来源会失效，尚无新读数的外部值保持未知', () => {
    const original = { key: '信任变量', field: 'trust', scope: '账本', scale: 'signed', locator: 'local:old', subjectSide: 'actor' };
    const configured = baselines(null, [], {}, { bindings: [original] });
    const settled = applyRelationship(configured, {}, { ...context, turnId: 'm4-s0-binding', order: 4,
        externalValues: [{ ...original, playerKey: player.key, value: 72, phase: 'end' }] });
    assert.equal(view(settled).fields.find(row => row.scope === '账本')?.value, 72);
    for (const next of [
        { ...original, scope: '新账本' },
        { ...original, locator: 'local:new' },
        { ...original, subjectSide: 'user' },
    ]) {
        const changed = baselines(settled, [], {}, { bindings: [next] });
        const rows = view(changed).fields.filter(row => row.binding === next.key);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].scope, next.scope);
        assert.equal(rows[0].subjectSide || 'actor', next.subjectSide);
        assert.equal(rows[0].owner, 'external');
        assert.equal(rows[0].value, null);
        assert.ok(!view(changed).facts.some(row => row.key === next.key));
    }
});

test('拒绝表白和模型的未交往标签均不会建立身份或清除已确认的身份', () => {
    const agreed = '林澄和阿遥确认，他们正式开始交往。';
    const refusal = '阿遥拒绝了这次表白，称自己还没有做好准备。';
    const identity = (quote, value) => ({ key: 'identity', value, quote, currentQuote: quote,
        sourceType: 'present', current: true, eventId: 'pair-identity' });
    const add = (model, order, bodyText, value) => applyRelationship(model, { facts: [identity(bodyText, value)] },
        { ...context, turnId: `m${order}-s0-identity`, order, bodyText });
    assert.ok(!view(add(null, 1, refusal, '未交往')).facts.some(row => row.key === 'identity'));
    const known = add(null, 1, agreed, '交往中');
    assert.equal(view(known).facts.find(row => row.key === 'identity')?.value, '交往中');
    assert.equal(view(add(known, 2, refusal, 'not_dating')).facts.find(row => row.key === 'identity')?.value, '交往中');
});

function fixture() {
    const state = createChatState();
    state.characters[actor] = createCharacterState(actor, '林澄');
    const messages = [];
    const requests = [];
    const live = { profileFields: { description: card }, bindings: [] };
    const recorded = new Map();
    const worldTurns = new Map();
    let worldCatalog;
    const tracked = state.characters[actor];
    function add(mes, isUser = false) {
        const message = { mes, name: isUser ? player.name : '林澄', is_user: isUser };
        const index = messages.push(message) - 1;
        const turnId = createTurnId(index, message);
        state.personalityTimeline.push({ turnId, playerKey: player.key, relationshipCharacterIds: isUser ? [] : [actor] });
        return turnId;
    }
    const host = {
        getState: () => state, getPlayer: () => player, chat: () => messages,
        getEntry: () => ({ characterId: actor, characterName: '林澄', characterKind: 'card', profileFields: live.profileFields }),
        input: index => ({ targetMessage: { text: messages[index].mes, name: messages[index].name }, contextMessages: [] }),
        relationshipSourcesForTurn: turnId => recorded.get(turnId) || live,
        worldInfoForTurn: turnId => worldTurns.get(turnId),
        readRelationshipWorldSources: async () => worldCatalog,
        save: async () => {},
        request: async (messages, _schema, meta) => {
            const payload = JSON.parse(messages.at(-1).content);
            requests.push({ kind: meta.kind, payload });
            if (meta.kind === 'relationship-baseline') {
                return { characterId: actor, cardKey: payload.cardKey, baselines: [], facts: [], stages: [], stageDefinitions: [], rules: [] };
            }
            return { characterId: actor, turnId: payload.turnId, effects: [], facts: [], stages: [], commitments: [] };
        },
    };
    return { host, tracked, live, recorded, worldTurns, add, requests, catalog: value => { worldCatalog = value; } };
}

test('手动分析重新核对建档并保留已处理楼，模型只收到有证依据的数值', async () => {
    const f = fixture();
    const cutoffTurnId = f.add('阿遥进门。', true);
    const processed = f.add('林澄收起账本。');
    const next = f.add('两人走到门边。');
    f.tracked.relationship = baselines(null, [metric(valueQuote, 42)], f.live.profileFields,
        { cardKey: relationshipCardKey(f.live.profileFields, player), cutoffTurnId });
    f.tracked.relationship = applyRelationship(f.tracked.relationship, {}, { ...context, turnId: processed, order: 1, bodyText: '林澄收起账本。' });
    await runRelationshipAnalysis(actor, f.host, () => true, { refreshBaseline: true });
    assert.deepEqual(f.requests.map(row => row.kind), ['relationship-observation', 'relationship-baseline']);
    const observed = f.requests[0].payload.currentRelationship.fields;
    assert.equal(observed.find(row => row.field === 'trust')?.value, 42);
    assert.equal(observed.find(row => row.field === 'care')?.value, null);
    assert.equal(observed.find(row => row.field === 'care')?.rawValue, null);
    assert.deepEqual(view(f.tracked.relationship).processedTurns, [processed, next]);
    assert.equal(view(f.tracked.relationship).cutoffTurnId, cutoffTurnId);
    assert.equal(score(f.tracked.relationship).value, 42);
    f.requests.length = 0;
    await runRelationshipAnalysis(actor, f.host, () => true, { observationTurnId: next, refreshBaseline: true });
    assert.deepEqual(f.requests.map(row => row.kind), ['relationship-observation']);
});

test('手动核对时，已改写条目不能继续借旧楼激活生效', async () => {
    const f = fixture();
    const last = f.add('帘子垂在门边。', true);
    f.worldTurns.set(last, { turnId: last, status: 'captured',
        entries: [{ entryId: '["手记","190"]', sourceType: 'world', content: valueQuote }] });
    f.catalog({ [world]: valueQuote.replace('42', '64') });
    f.tracked.relationship = baselines(null, [metric(valueQuote, 42, world)], { ...f.live.profileFields, [world]: valueQuote },
        { cardKey: relationshipCardKey(f.live.profileFields, player), cutoffTurnId: last });
    await runRelationshipAnalysis(actor, f.host, () => true, { refreshBaseline: true });
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].kind, 'relationship-baseline');
    assert.equal(Object.hasOwn(f.requests[0].payload.profileFields, world), false);
    assert.equal(score(f.tracked.relationship).initialDefault, true);
});
