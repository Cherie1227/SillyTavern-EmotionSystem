import assert from 'node:assert/strict';
import test from 'node:test';
import { settleTurn } from '../../src/domain/turn.js';
import { projectTurnCalculation } from '../../src/domain/judgement-preview.js';
import { EMOTION_ROOT_IDS } from '../../src/domain/emotion/index.js';
import { emotionBaselines } from '../../src/domain/emotion/baselines.js';
import { projectCharacterVitals } from '../../src/domain/realtime/index.js';
import { createVitalProjection } from '../../src/platform/turn-vitals.js';
import { CURRENT_RELATIONSHIP_INPUT_VERSION } from '../../src/domain/relationship/values.js';

const actor = 'actor.png';
const player = 'persona:player';
const roles = [{ characterId: actor, modules: ['emotion', 'desire', 'personality', 'state'] }];
const frame = { roles, currentUserId: player, relationshipInputVersion: CURRENT_RELATIONSHIP_INPUT_VERSION,
    current: [{ messageRef: 'm1', text: '他看向窗外。' }] };
const input = { frame, sections: {}, timing: {} };

function expectInitial(row) {
    assert.deepEqual(Object.keys(row.emotion.roots), EMOTION_ROOT_IDS);
    assert.ok(Object.values(row.emotion.roots).every(root => root.value === 0 && root.sources.length === 0));
    const facets = row.personality.facets;
    assert.equal(Object.keys(facets).length, 59);
    assert.equal(facets['30'], undefined);
    for (const [code, facet] of Object.entries(facets)) {
        const expected = ['54', '55'].includes(code) ? null : code === '13' || code > '29' ? 50 : 58;
        assert.equal(facet.current, expected, code);
        assert.deepEqual(facet.pendingEvidence, []);
        assert.equal(facet.baselineSource, 'unknown');
    }
    assert.deepEqual(row.desire.desires, []);
    assert.deepEqual(row.realtime, { pad: { p: 0, a: 0, d: 0 }, motion: 0, load: { stress: 0, fatigue: 0 } });
    const vitals = projectCharacterVitals(row.realtime);
    assert.deepEqual([vitals.heartRate.bpm, vitals.breath, vitals.energy, vitals.complexion, vitals.fingertips],
        [72, 17, 100, '如常', '如常']);
}

test('first opening and first saved turn agree, with no observation or fabricated goal', () => {
    const old = { currentUserId: player, characters: {} };
    expectInitial(projectTurnCalculation(old, 'initial', roles).characters[0]);
    const settled = settleTurn(undefined, input);
    expectInitial(settled.characters[actor]);
    assert.deepEqual(settleTurn(undefined, input), settled);
    assert.deepEqual(old.characters, {});
    const inactive = projectTurnCalculation(old, 'initial', [{ characterId: actor, modules: [] }]).characters[0];
    for (const key of ['emotion', 'realtime', 'personality', 'desire']) assert.equal(inactive[key], undefined);
});

test('old sparse head is completed on read, and settlement preserves measured values and pending evidence', () => {
    const source = { sourceId: '来信', evidenceId: 'e1', quote: '他喜出望外', value: 40,
        relevance: 1, resolved: false, lastTouchedAbsMinutes: null };
    const evidence = { evidenceId: 'trait-e1', turnId: 'old' };
    const legacy = { currentUserId: player, characters: { [actor]: {
        emotion: { roots: { joy: { rootId: 'joy', sources: [source] } } },
        personality: { facets: { '17': { baseline: 74, current: 75, baselineSource: 'card' },
            '60': { current: null, baseline: null, pendingEvidence: [evidence] } } },
        desire: { desires: [{ id: 'goal-1', type: '等信', rootCategory: '求证', drive: 62,
            target: player, motivation: { response: 'acted' } }] },
        realtime: { pad: { a: 21 }, load: { fatigue: 11 } },
    } } };
    const original = structuredClone(legacy);
    for (const row of [projectTurnCalculation(legacy, 'committed', roles).characters[0], settleTurn(legacy, input).characters[actor]]) {
        assert.equal(Object.keys(row.emotion.roots).length, 17);
        assert.equal(row.emotion.roots.joy.value, 40);
        assert.deepEqual(row.emotion.roots.joy.sources, [source]);
        assert.equal(Object.keys(row.personality.facets).length, 59);
        const facet = row.personality.facets['17'];
        assert.deepEqual([facet.baseline, facet.current, facet.level, facet.baselineSource], [74, 75, 3, 'card']);
        assert.deepEqual(row.personality.facets['60'].pendingEvidence, [evidence]);
        assert.equal(row.personality.facets['60'].current, 50);
        const [goal] = row.desire.desires;
        assert.deepEqual([goal.drive, goal.urgency, goal.frustration, goal.motivation.response], [62, 10, 0, 'acted']);
        assert.deepEqual(row.realtime, { pad: { p: 0, a: 21, d: 0 }, motion: 0, load: { stress: 0, fatigue: 11 } });
    }
    assert.deepEqual(legacy, original);
    const summary = [{ characterId: actor, realtime: legacy.characters[actor].realtime }];
    assert.equal(createVitalProjection().apply('old', {}, summary)[actor].energy, 89);
});

test('unconfirmed relationship and optional personality readings contribute no emotion floor', () => {
    const relation = { targetId: player, fields: { trust: 0, tension: 0, attachment: 0, resentment: 0 },
        unobservedFields: ['trust', 'attachment', 'resentment', 'tension'] };
    const character = { relationship: relation, personality: { facets: { '60': { level: null, current: 50 } } } };
    assert.deepEqual(emotionBaselines(character, player, true), { relationBaselines: {}, personalityBaselines: {} });
    const observed = { ...character, relationship: { ...relation, unobservedFields: ['attachment', 'resentment', 'tension'] } };
    assert.ok(emotionBaselines(observed, player).relationBaselines.fear > 0);
});
