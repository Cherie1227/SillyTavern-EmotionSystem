import assert from 'node:assert/strict';
import test from 'node:test';
import { buildInjectionPlan } from '../core/injection.js';
import { readRelationshipResponse } from '../core/relationship-analysis.js';
import { currentRelationshipView, evaluateRelationshipCondition } from '../core/relationship-decision.js';
import { relationshipSubject } from '../core/relationship-direction.js';
import { captureRelationshipSources } from '../core/relationship-sources.js';
import { applyRelationship, getRelationshipView, readRelationship } from '../core/relationship.js';
import { createCharacterState, createChatState } from '../core/state.js';

const actor = { characterId: 'lin', characterName: '林澄', player: { key: 'yao', name: '阿遥', aliases: ['阿遥'] } };
const forward = '林澄对阿遥的信任是34。';
const reverse = '阿遥对林澄的信任是80。';
const reverseThreshold = '阿遥对林澄的信任超过70时进入同盟。';

function stageDefinition(quote, key, extras = {}) {
    return { actor: actor.characterId, target: actor.player.key, source: 'description', quote,
        id: 'alliance', slot: 'phase', label: '同盟', value: '同盟', scope: '', conditions: [{
            kind: 'field', key, scope: '', source: '', op: 'gt', value: '70', ...extras,
        }], exitConditions: [], initialActive: false, latched: false, initialQuote: '', overrides: '' };
}

function row(quote, value, extras = {}) {
    return { actor: actor.characterId, target: actor.player.key, source: 'description', quote, field: 'trust',
        label: '信任', value, owner: 'generic', scale: 'signed', scope: '', binding: '', direction: 1, ...extras };
}

function baseline(profileText, rows, { stageDefinitions = [], bindings = [] } = {}) {
    const source = { playerKey: actor.player.key, actorNames: [actor.characterName, actor.characterId],
        playerNames: [actor.player.name, actor.player.key], profileFields: { description: profileText }, cardKey: 'card',
        bindings, requireMetricSubject: true };
    const report = readRelationshipResponse({ characterId: actor.characterId, cardKey: 'card', baselines: rows,
        facts: [], stages: [], stageDefinitions, rules: [] }, { ...actor, cardKey: 'card', profileFields: source.profileFields, bindings }, true);
    return applyRelationship(null, report, source);
}

function score(view, subject, field = 'trust') {
    return view.fields.find(item => item.field === field && relationshipSubject(item) === subject)?.value ?? null;
}

test('the normal parser and settlement keep two same-label values and use the explicitly authored side for a stage', () => {
    const testCondition = { kind: 'field', key: 'trust', scope: '', source: '', op: 'gt', value: '70' };
    const definition = stageDefinition(reverseThreshold, 'trust', { subjectSide: 'user' });
    const state = baseline([forward, reverse, reverseThreshold].join('\n'), [row(forward, 34), row('信任是80', 80)], { stageDefinitions: [definition] });
    const view = getRelationshipView(state, actor.player.key);
    assert.equal(score(view, 'actor'), 34);
    assert.equal(score(view, 'user'), 80);
    assert.equal(evaluateRelationshipCondition(testCondition, view), false);
    assert.equal(evaluateRelationshipCondition({ ...testCondition, subjectSide: 'user' }, view), true);
    assert.equal(evaluateRelationshipCondition({ ...testCondition, initiator: 'user', recipient: 'actor' }, view), true);
    assert.equal(view.stages.find(stage => stage.key === 'phase')?.stageLabel, '同盟');
    const plot = createChatState();
    const character = createCharacterState(actor.characterId, actor.characterName);
    character.relationship = state;
    plot.characters[actor.characterId] = character;
    const plan = buildInjectionPlan(plot, { playerKey: actor.player.key, playerName: actor.player.name, playerPresent: true,
        relevantCharacterIds: [actor.characterId], currentSpeakerNames: [actor.player.name, actor.characterName] });
    assert.equal(plan.includedCharacters[0].includedRelationship.filter(item => item.type === '对玩家关系').length, 1);
    assert.doesNotMatch(plan.text, /深度信任|接近完全信任|高度信任/);
});

test('new bare, self, third-party and mixed author readings do not take the focal actor lane', () => {
    for (const quote of ['信任：80', '林澄对自己的信任是80。', '林澄对小满的信任是80。',
        '小满对林澄的信任是80。', `${forward} ${reverse}`]) {
        const model = baseline(quote, [row(quote, 80)]);
        const view = getRelationshipView(model, actor.player.key);
        assert.equal(score(view, 'actor'), 0, quote);
        assert.equal(view.fields.find(item => item.field === 'trust').initialDefault, true, quote);
        assert.equal(score(view, 'user'), null, quote);
    }
    const named = baseline('试探值初始为100。', [row('试探值初始为100。', 100, { field: 'custom', binding: '试探值', owner: 'card', scale: 'raw' })]);
    const custom = getRelationshipView(named, actor.player.key).fields.find(item => item.field === 'custom');
    assert.equal(custom.rawValue, 100);
    assert.ok(!custom.subjectSide);
});

test('new generic stage thresholds require a direction, while named opaque author mechanics remain usable', () => {
    const threshold = '信任超过70时进入同盟。';
    const exact = '林澄对阿遥的信任是80。';
    const generic = baseline(`${exact}\n${threshold}`, [row(exact, 80)], { stageDefinitions: [stageDefinition(threshold, 'trust', { subjectSide: 'actor' })] });
    assert.equal(score(getRelationshipView(generic, actor.player.key), 'actor'), 80);
    assert.deepEqual(getRelationshipView(generic, actor.player.key).stages, []);
    const raw = '试探值初始为100。';
    const gate = '试探值超过70后进入同盟。';
    const opaque = baseline(`${raw}\n${gate}`, [row(raw, 100, { field: 'custom', binding: '试探值', owner: 'card', scale: 'raw' })],
        { stageDefinitions: [stageDefinition(gate, '试探值')] });
    assert.equal(getRelationshipView(opaque, actor.player.key).stages.find(stage => stage.key === 'phase')?.stageLabel, '同盟');
});

test('reverse heading extraction and explicit legacy source migration are conservative', () => {
    const heading = '阿遥 → 林澄\n信任：80。';
    const fresh = baseline(heading, [row('信任：80', 80)]);
    assert.equal(score(getRelationshipView(fresh, actor.player.key), 'user'), 80);
    const legacy = readRelationship({ profiles: [{ playerKey: actor.player.key, actorNames: [actor.characterName],
        playerNames: [actor.player.name], baselines: [row(reverse, 80), row('恋慕：25', 25, { field: 'romance' })] }] });
    const view = getRelationshipView(legacy, actor.player.key);
    assert.equal(score(view, 'actor'), 0);
    assert.equal(view.fields.find(item => item.field === 'trust' && relationshipSubject(item) === 'actor').initialDefault, true);
    assert.equal(score(view, 'user'), 80);
    assert.equal(score(view, 'actor', 'romance'), 25);
});

test('named qualitative evidence and attributed first-person dialogue can establish a forward baseline', () => {
    const examples = [
        ['林澄非常信任阿遥。', '林澄非常信任阿遥', 'trust', 64],
        ['林澄只爱阿遥。', '林澄只爱阿遥', 'romance', 82, 50],
        ['林澄说：“我一直很信任阿遥。”', '我一直很信任阿遥', 'trust', 64],
        ['林澄低声说，我始终非常信任阿遥。', '我始终非常信任阿遥', 'trust', 64],
    ];
    for (const [original, quote, field, value, expected = value] of examples) {
        const model = baseline(original, [row(quote, value, { field })]);
        assert.equal(score(getRelationshipView(model, actor.player.key), 'actor', field), expected, original);
    }
    const reverseVoice = baseline('阿遥说：“我一直很信任林澄。”', [row('我一直很信任林澄', 64)]);
    assert.equal(score(getRelationshipView(reverseVoice, actor.player.key), 'actor'), 0);
    const hearsay = baseline('小满说：“我一直很信任阿遥。”', [row('我一直很信任阿遥', 64)]);
    assert.equal(score(getRelationshipView(hearsay, actor.player.key), 'actor'), 0);
});

test('an inferred player reaction does not become an actor update, and an exact reverse value updates only reverse', () => {
    const original = baseline(`${forward}\n${reverse}`, [row(forward, 34), row(reverse, 80)]);
    function observe(previous, floor, text, kind, value, extras = {}) {
        const turnId = `m${floor}-s0-current`;
        const effect = row(text, value, { source: 'story', kind, grade: 'major', sourceType: 'present', current: true,
            currentQuote: text, eventId: `e${floor}`, sequence: 0, ...extras });
        const report = readRelationshipResponse({ characterId: actor.characterId, turnId, effects: [effect], facts: [], stages: [] },
            { ...actor, turnId, targetMessage: { text, name: actor.characterName } }, false);
        return applyRelationship(previous, report, { playerKey: actor.player.key, actorName: actor.characterName,
            playerName: actor.player.name, bodyText: text, turnId, order: floor });
    }
    const noUpdate = observe(original, 3, '阿遥现在更信任林澄，愿意把担保交给林澄。', 'inferred', null);
    assert.equal(score(getRelationshipView(noUpdate, actor.player.key), 'actor'), 34);
    assert.equal(score(getRelationshipView(noUpdate, actor.player.key), 'user'), 80);
    const ambiguous = observe(noUpdate, 4, '信任：60。', 'absolute', 60, { field: 'trust', subjectSide: 'actor', estimated: false });
    assert.equal(score(getRelationshipView(ambiguous, actor.player.key), 'actor'), 34);
    const reverseChanged = observe(ambiguous, 5, '阿遥对林澄的信任是65。', 'absolute', 65);
    const view = getRelationshipView(reverseChanged, actor.player.key);
    assert.equal(score(view, 'actor'), 34);
    assert.equal(score(view, 'user'), 65);
    assert.equal(view.changes.at(-1).subjectSide, 'user');
});

test('ordinary firsthand comparative dialogue changes a known baseline, while a separately quoted speaker is no direct source', () => {
    const base = baseline(forward, [row(forward, 34)]);
    const turnId = 'm4-s0-discussion';
    function dialog(quote, text, extras) {
        const candidate = row(quote, null, { source: 'story', kind: 'relative', sourceType: 'present', current: true,
            direction: 1, currentQuote: quote, reason: '角色表达当前态度', eventId: 'new-conversation', grade: 'light', sequence: 0, ...extras });
        const request = { ...actor, turnId, directPair: true, targetMessage: { name: actor.characterName, text } };
        const report = readRelationshipResponse({ characterId: actor.characterId, turnId, effects: [candidate], facts: [], stages: [] }, request, false);
        return getRelationshipView(applyRelationship(base, report, { playerKey: actor.player.key, actorName: actor.characterName,
            playerName: actor.player.name, messageName: actor.characterName, directPair: true, turnId, order: 4, bodyText: text }), actor.player.key);
    }
    const relative = '我比从前更愿意信任你了。';
    assert.ok(score(dialog(relative, relative, {}), 'actor') > 34);
    const namedExact = '我对你的信任是80。';
    assert.equal(score(dialog(namedExact, namedExact, { kind: 'absolute', value: 80, estimated: false }), 'actor'), 80);
    assert.equal(score(dialog(namedExact, `小满说：“${namedExact}”`, { kind: 'absolute', value: 80, estimated: false }), 'actor'), 34);
});

test('named local bindings can use the same display key for opposite directions without collision', () => {
    const config = { relationshipBindings: [
        { key: '双向信任', kind: 'local', actor: actor.characterId, playerKey: actor.player.key, field: 'trust', scale: 'signed', name: 'forward' },
        { key: '双向信任', kind: 'local', actor: actor.characterId, playerKey: actor.player.key, field: 'trust', scale: 'signed', name: 'reverse', subjectSide: 'user' },
    ] };
    const snapshot = captureRelationshipSources({ chatMetadata: { variables: { forward: 25, reverse: 78 } } }, config,
        { characterId: actor.characterId, playerKey: actor.player.key });
    const state = baseline('', [], { bindings: snapshot.bindings });
    const view = currentRelationshipView(getRelationshipView(state, actor.player.key), snapshot, actor.characterId, actor.player.key, null);
    assert.equal(score(view, 'actor'), 25);
    assert.equal(score(view, 'user'), 78);
    const condition = { kind: 'field', key: '双向信任', scope: '', source: '双向信任', op: 'gt', value: '70' };
    assert.equal(evaluateRelationshipCondition(condition, view), false);
    assert.equal(evaluateRelationshipCondition({ ...condition, subjectSide: 'user' }, view), true);
});
