import assert from 'node:assert/strict';
import test from 'node:test';
import { reducePersonalityTurn, relationshipPersonalityAnchor } from '../../src/domain/personality/index.js';
import { readPersonalityAnchors, reconcilePersonalityAnchors, retainPersonalityAnchors } from '../../src/judge/personality.js';
import { parseJudgeResponse } from '../../src/judge/response.js';
import { calculateJudgementPreview } from '../../src/domain/judgement-preview.js';
import { prepareTurnFrame } from '../../src/domain/turn.js';

const characterId = 'river', peerId = 'ash', player = 'player';
const material = '河很在意摆放整齐，连自己的口袋也会收拾得井井有条。';
const card = { code: '17', value: 73, stability: 'general', scope: 'shared', materialIndex: 0, quote: material };
function frame(text = material, extra = {}) {
    return { roles: [{ characterId, name: '河', materials: [text] }, { characterId: peerId, name: 'Ash', materials: [] }],
        current: [], currentUserId: player, currentUserName: 'Rio', initializePersonality: true, knownTargets: [],
        personalityAnchorValueVersion: 1, ...extra };
}
function read(rows, frozen) {
    const diagnostics = [];
    const anchors = readPersonalityAnchors(rows, characterId,
        { ...frozen, current: new Map(), report: code => diagnostics.push(code) });
    return { anchors, diagnostics };
}
const settle = (anchors, previous) => reducePersonalityTurn(previous, { characterId, anchors }).state;

test('引文只有排版差异时恢复唯一原句，重复范围和新增条件仍要核对', () => {
    const material = '河总是把做工用的工具\n整理得井井有条。';
    const quote = material.replace('\n', '');
    const row = { ...card, quote };
    assert.deepEqual(read([row], frame(material)).anchors.map(anchor => anchor.quote), [material]);
    const duplicate = material + '\n' + material.replace('\n', ' ');
    assert.deepEqual(read([row], frame(duplicate)).anchors, []);
    const ranged = '只有在公开答辩时，河才容易失去耐心。';
    const mislabelled = { ...card, code:'16', value:25, quote:ranged, scope:'shared' };
    const anchored = settle(read([mislabelled], frame(ranged)).anchors);
    assert.equal(anchored.facets['16'].baselineSource, 'unknown');
    assert.equal(anchored.relationshipProfiles[0].contextId, '只有在公开答辩时');
});

test('同一范围的纯方向相反时，返回顺序不能决定人格基线', () => {
    const context = frame(material, { personalityAnchorValueVersion:2 });
    const [positive, negative] = read([1,-1].map(direction => ({ ...card, value:undefined, direction })), context).anchors;
    for (const anchors of [[positive, negative], [negative, positive]]) {
        const diagnostics = [], rows = [{ characterId, anchors }];
        reconcilePersonalityAnchors(rows, code => diagnostics.push(code));
        assert.deepEqual(diagnostics, ['conflicting-personality-anchor']);
        assert.equal(rows[0].anchors, undefined);
    }
});

test('同维同范围可保留两条独立的同档原文，重判漏提时仍核对和保留有效来源', () => {
    const extra = '河每天都会把用过的纸笔归回原处。';
    const context = frame(material, { personalityAnchorValueVersion:2 });
    context.roles[0].materials.push(extra);
    const [first, second] = read([{ ...card, value:74 }, { ...card, value:74, materialIndex:1, quote:extra }], context).anchors;
    const rows = [{ characterId, anchors:[first, second, first] }];
    reconcilePersonalityAnchors(rows, code => assert.fail(code));
    assert.deepEqual(rows[0].anchors, [first, second]);
    const reading = settle(rows[0].anchors).facets['17'];
    assert.equal(reading.baseline, 74);
    assert.deepEqual(reading.anchorEvidence.supportingEvidence.map(item => item.quote), [extra]);
    const selected = new Map([[characterId, ['personality']]]);
    const rebuilt = retainPersonalityAnchors(rows, [{ characterId, anchors:[second] }], context, context, selected);
    assert.deepEqual(new Set(rebuilt[0].anchors.map(item => item.quote)), new Set([material, extra]));
    assert.equal(settle(rebuilt[0].anchors).facets['17'].baseline, 74);
    const changed = structuredClone(context);
    changed.roles[0].materials[0] = '这项习惯已经撤掉。';
    assert.deepEqual(retainPersonalityAnchors(rows, [{ characterId, anchors:[second] }], context, changed, selected)[0].anchors,
        [second]);
});

test('正式建档保留原有 11 档、普通维轻微有向初值、双极中性和两项描述维', () => {
    const active = frame(material, { personalityAnchorValueVersion: 2 });
    function parse(code, rating, quote = material) {
        const item = { ...card, value: undefined, code, quote, ...rating };
        return read([item], active).anchors;
    }
    for (let level = -5; level <= 5; level++) {
        assert.equal(settle(parse('17', { level })).facets['17'].baseline, 50 + 8 * level);
        assert.equal(settle(parse('17', { value: 50 + 8 * level })).facets['17'].baseline, 50 + 8 * level);
    }
    assert.deepEqual(parse('17', {value: 73}), []);
    assert.deepEqual(parse('17', {direction: -1}, '无此句'), []);
    for (const [code, direction, expected] of [['17', -1, 42], ['17', 1, 58], ['13', -1, 50]]) {
        const facet = settle(parse(code, {direction})).facets[code];
        assert.equal(facet.baseline, expected);
        assert.equal(facet.anchorEvidence.quote, material);
    }
    assert.deepEqual(parse('60', {direction: -1}), []);
    assert.equal(settle(parse('54', {level: 3})).facets['54'].current, null);
});

test('all 101 evidence-backed integer scores pass through to the actual baseline and retain their exact values', () => {
    for (let value = 0; value <= 100; value++) {
        const { anchors, diagnostics } = read([{ ...card, value }], frame());
        assert.deepEqual(diagnostics, []);
        const facet = settle(anchors).facets['17'];
        assert.equal(facet.baseline, value);
        assert.equal(facet.current, value);
        assert.equal(relationshipPersonalityAnchor(facet).baseline, value);
        assert.equal(facet.anchorEvidence.quote, material);
    }
    const previous = settle(read([card], frame()).anchors);
    previous.facets['17'].current = 76;
    const refined = settle(read([{ ...card, value: 74 }], frame()).anchors, previous);
    assert.equal(refined.facets['17'].current, 77);
    assert.equal(Object.keys(refined.facets).length, 59);
});

test('new replies cannot turn a level, invalid score, absent quote or conflicting claims into a new point estimate', () => {
    for (const overrides of [{ value: undefined, level: 3 }, { value: 100.1 }, { value: -1 }, { value: 101 },
        { value: '73' }, { value: null }, { value: 73, level: -2 }, { quote: '并非原句' }]) {
        const { anchors, diagnostics } = read([{ ...card, ...overrides }], frame());
        assert.deepEqual(anchors, []);
        assert.ok(diagnostics.length);
        assert.equal(settle(anchors).facets['17'].baselineSource, 'unknown');
    }
    const anchors = read([card, { ...card, value: 74 }], frame()).anchors;
    for (const pair of [anchors, [...anchors].reverse()]) {
        const rows = [{ characterId, anchors: [...pair] }];
        reconcilePersonalityAnchors(rows, () => null);
        assert.equal(rows[0].anchors, undefined);
    }
});

test('old frames and retained verified anchors keep their original scores, descriptive times still have no numeric score', () => {
    const old = frame(material, { personalityAnchorValueVersion: undefined });
    const oldAnchors = read([{ ...card, level: 3 }], old).anchors;
    assert.ok(!Object.hasOwn(oldAnchors[0], 'value'));
    const oldState = settle(oldAnchors);
    assert.equal(oldState.facets['17'].baseline, 74);
    const selected = new Map([[characterId, ['personality']]]);
    for (const [sourceFrame, anchors, expected] of [[old, oldAnchors, 74], [frame(), read([card], frame()).anchors, 73]]) {
        const retained = retainPersonalityAnchors([{ characterId, anchors }], [], sourceFrame, frame(), selected);
        assert.equal(settle(retained[0].anchors).facets['17'].baseline, expected);
    }
    for (const code of ['54', '55']) {
        const descriptive = { ...card, code, value: undefined, level: 2 };
        const facet = settle(read([descriptive], frame()).anchors).facets[code];
        assert.equal(facet.level, 2);
        assert.equal(facet.baseline, null);
        assert.equal(facet.current, null);
        assert.equal(read([{ ...descriptive, value: 78 }], frame()).anchors.length, 0);
    }
});

test('a scoped trait can cite an open-ended construction and exact score without changing the shared trait', () => {
    const conditionQuote = 'a crowd gathers', traitQuote = 'his usual composure vanishes';
    const quote = 'Whenever a crowd gathers, his usual composure vanishes.';
    const candidate = { ...card, code: '06', value: 79, quote, scope: 'conditional', contextId: conditionQuote,
        conditionEvidence: { conditionQuote, traitQuote, reason: 'The clause limits his recurrent reaction to crowds.' } };
    const { anchors, diagnostics } = read([candidate], frame(quote));
    assert.deepEqual(diagnostics, []);
    const state = settle(anchors);
    assert.equal(state.facets['06'].baselineSource, 'unknown');
    assert.equal(state.relationshipProfiles[0].baseline, 79);
    assert.equal(state.relationshipProfiles[0].contextId, conditionQuote);
    for (const overrides of [{ contextId: 'somewhere else' }, { quote: traitQuote }, { conditionEvidence: {
        conditionQuote, traitQuote: 'something else', reason: 'claim' } }]) {
        assert.equal(read([{ ...candidate, ...overrides }], frame(quote)).anchors.length, 0);
    }
    const target = { ...candidate, quote: 'Around Rio, his usual composure vanishes.', contextId: undefined, targetId: player,
        conditionEvidence: { ...candidate.conditionEvidence, conditionQuote: 'Around Rio' } };
    assert.equal(settle(read([target], frame(target.quote)).anchors).relationshipProfiles[0].targetId, player);
    assert.equal(read([{ ...target, targetId: 'someone-else' }], frame(target.quote)).anchors.length, 0);
});

test('条件引句带介词仍能匹配完整范围，无关限定和丢失的排除语不予采用', () => {
    const quote = '对戏台之外的事务缺乏耐心';
    const actorFrame = frame(quote, { personalityAnchorValueVersion: 2 });
    const observed = { code: '16', level: -3, stability: 'general', materialIndex: 0, scope: 'conditional',
        quote, contextId: '戏台之外的事务', conditionEvidence: {
            conditionQuote: '对戏台之外的事务', traitQuote: '缺乏耐心', reason: '此耐心判断仅适用于戏台之外。' } };
    const matched = settle(read([observed], actorFrame).anchors);
    assert.equal(matched.relationshipProfiles[0].contextId, '戏台之外的事务');
    assert.equal(matched.relationshipProfiles[0].baseline, 26);
    const direction = read([{ ...observed, level: undefined, direction: -1 }], actorFrame).anchors;
    const preliminary = settle(direction);
    assert.equal(preliminary.relationshipProfiles[0].baseline, 42);
    assert.equal(preliminary.facets['16'].baselineSource, 'unknown');
    assert.equal(settle(read([observed], actorFrame).anchors, preliminary).relationshipProfiles[0].baseline, 26);
    assert.equal(settle(direction, matched).relationshipProfiles[0].baseline, 26);
    for (const contextId of ['戏台', '戏台之内的事务', '事务']) {
        assert.equal(read([{ ...observed, contextId }], actorFrame).anchors.length, 0);
    }
});

test('history uses the same scored contract and cannot claim another speaker or an absent history excerpt', () => {
    const text = '河一向把信守约定看得极重。';
    const history = frame('', { allowStoryInitialization: true, storyMaterials: [{ characterId, messageIndex: 3, messageRef: 'msg3', text }] });
    const story = { code: '59', value: 87, scope: 'shared', stability: 'general', source: 'story', messageIndex: 3, quote: text };
    const accepted = read([story], history);
    assert.deepEqual(accepted.diagnostics, []);
    assert.equal(settle(accepted.anchors).facets['59'].baseline, 87);
    for (const input of [{ ...story, messageIndex: 11 }, { ...story, quote: '没有这句' }]) {
        assert.equal(read([input], history).anchors.length, 0);
    }
});

test('through the judge and actual relationship calculator, a witnessed scene selects the scored profile across languages', () => {
    const quote = 'Whenever a crowd gathers, River rarely speaks frankly.';
    const candidate = { ...card, code: '01', value: 29, scope: 'conditional', contextId: 'a crowd gathers', quote,
        conditionEvidence: { conditionQuote: 'a crowd gathers', traitQuote: 'rarely speaks frankly',
            reason: 'The crowd limits this recurring behavior.' } };
    const starting = '河与Rio是熟人。';
    const actionQuote = '河更信任Rio';
    const evaluate = (settingQuote, overrides = {}) => {
        const sentence = settingQuote + '，' + actionQuote + '。';
        const input = frame(quote, { current: [{ messageRef: 'm', speakerId: characterId, speaker: '河',
            text: starting + sentence, isUser: false }], allowRelationshipInitialization: true });
        input.roles[0].modules = ['personality', 'relationship'];
        const sceneEvidence = { contextId: candidate.contextId, settingQuote, actionQuote,
            reason: '正在身边聚拢的乘客使角色处于卡里所说的人群之中。', ...overrides };
        const parsed = parseJudgeResponse(JSON.stringify({
            personality: { characters: [{ characterId, anchors: [candidate] }] },
            relationship: { characters: [{ characterId, targetId: player,
                initialization: { source: 'current', stage: 2, position: 0.75, messageRef: 'm', quote: starting },
                effects: [{ field: 'trust', direction: 1, grade: 'light', strength: 45, matter: '获得信任',
                    messageRef: 'm', quote: sentence, sceneEvidence, basis: { observed: true, owner: '河', target: 'Rio',
                        fact: actionQuote, indicator: '更信任', shift: '更信任', reason: '河明确表示自己对 Rio 的信任加深。' } }] }] },
        }), input);
        const preview = calculateJudgementPreview({ frame: input, sections: parsed.sections, timing: {} });
        const result = preview.calculation.characters.find(role => role.characterId === characterId);
        assert.equal(result.personality.relationshipProfiles[0].baseline, 29);
        assert.equal(result.relationship.changes.length, 1);
        return result.relationship.changes[0].matchedProfiles;
    };
    assert.equal(evaluate('站台上的乘客从四面八方围了上来')[0].baseline, 29);
    for (const setting of ['河只提起昨天拥挤的站台', '河想象四面八方的人群围了上来', 'They only discussed the rush-hour crowd']) {
        assert.deepEqual(evaluate(setting), []);
    }
    assert.deepEqual(evaluate('a crowd gathers'), []);
    assert.deepEqual(evaluate('站台上的乘客从四面八方围了上来', { contextId: 'unregistered' }), []);
    assert.deepEqual(evaluate('站台上的乘客从四面八方围了上来', { actionQuote: '原文没有这一句' }), []);
    const saved = settle(read([candidate], frame(quote)).anchors);
    const frozen = frame(quote);
    frozen.roles[0].modules = ['personality', 'relationship'];
    const next = prepareTurnFrame({ currentUserId: player, characters: { [characterId]: { personality: saved } } }, frozen, {});
    assert.deepEqual(next.personalityContexts, { [characterId]: [candidate.contextId] });
});
