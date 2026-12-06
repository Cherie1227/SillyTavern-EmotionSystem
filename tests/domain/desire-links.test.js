import assert from 'node:assert/strict';
import test from 'node:test';
import {
    activationFor, DESIRE_ROOT_CATEGORIES, desireFamilyFor, effectiveLink, inferredActivationFor, UNFILLED_LINK_CELLS,
} from '../../src/domain/desire/emotion-links.js';
import { composeUrgency } from '../../src/domain/desire/values.js';
import { EMOTION_ROOT_IDS } from '../../src/domain/emotion/index.js';
import { p } from '../../src/domain/params/index.js';

function fromWeight(rootId, weight) {
    return { rootId, strength: 100 * Math.sqrt(weight) };
}

function assertNear(actual, expected) {
    assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≈ ${expected}`);
}

test('E-LINK classifies all slots and fills the 25 family cells (T-DES-19)（R-EMO-12、E-LINK 族级矩阵）', () => {
    const slots = {
        approach: ['亲近／融合', '情欲', '被认可', '被需要', '好奇／探知', 'giveTake'],
        power: ['支配／控制', '占有／排他', '保护'],
        conflict: ['报复／惩罚', '自我惩罚'],
        avoidance: ['逃避', '求证'],
        dark: ['施虐／以痛为乐'],
    };
    assert.deepEqual(DESIRE_ROOT_CATEGORIES, Object.values(slots).flat());
    for (const [family, categories] of Object.entries(slots)) {
        for (const category of categories) assert.equal(desireFamilyFor(category), family);
    }
    assert.deepEqual(UNFILLED_LINK_CELLS, []);

    // Use unoverridden representative roots and slots for the family matrix.
    const examples = [
        ['joy', '求证', [1, 0, -1, -1, 0]],
        ['sadness', '求证', [-1, -1, -1, 0, 0]],
        ['fear', '求证', [-1, 1, 0, 1, 0]],
        ['anger', '求证', [-1, 1, 1, 0, 0]],
        ['shame', '逃避', [-1, -1, -1, 1, 0]],
    ];
    for (const [rootId, avoidance, effects] of examples) {
        const categories = ['亲近／融合', '支配／控制', '报复／惩罚', avoidance, '施虐／以痛为乐'];
        assert.deepEqual(categories.map(category => effectiveLink(rootId, category)), effects, rootId);
    }
    for (const rootId of EMOTION_ROOT_IDS) {
        for (const category of DESIRE_ROOT_CATEGORIES) {
            assert.ok([-1, 0, 1].includes(effectiveLink(rootId, category)), `${rootId} × ${category}`);
        }
        assert.equal(effectiveLink(rootId, '施虐／以痛为乐'), 0);
    }
    assert.equal(effectiveLink('surprise', '报复／惩罚'), 0);
    assert.equal(effectiveLink('joy', '__proto__'), 0);
});

test('E-LINK applies all six overrides and keeps other pairings on the family sign（R-EMO-12、E-LINK 槽位覆写）', () => {
    for (const category of ['报复／惩罚', '自我惩罚']) {
        assert.equal(effectiveLink('attraction', category), 0);
        assert.equal(effectiveLink('resignation', category), -1);
        assert.equal(effectiveLink('hope', category), -1);
    }
    for (const category of ['支配／控制', '占有／排他', '保护']) {
        assert.equal(effectiveLink('pride', category), 1);
        assert.equal(effectiveLink('joy', category), 0);
    }
    for (const category of ['逃避', '求证']) {
        assert.equal(effectiveLink('envy', category), 1);
        assert.equal(effectiveLink('disgust', category), 0);
    }
    for (const rootId of ['sadness', 'disappointment', 'loneliness', 'resignation']) {
        assert.equal(effectiveLink(rootId, '逃避'), 1);
        assert.equal(effectiveLink(rootId, '求证'), 0);
    }
    for (const rootId of ['shame', 'guilt']) {
        assert.equal(effectiveLink(rootId, '求证'), -1);
        assert.equal(effectiveLink(rootId, '逃避'), 1);
    }
    assert.equal(effectiveLink('envy', '情欲'), -1);
    assert.equal(effectiveLink('anger', '情欲'), -1);
    assert.equal(effectiveLink('anger', 'giveTake'), -1);
    assert.equal(effectiveLink('joy', 'giveTake'), 1);
});

test('paired push and resistance each take the strongest root (T-DES-16–18, T-DES-21)（R-EMO-12、§5.6.1 推力与阻力）', () => {
    const category = '亲近／融合';
    const gains = ['joy', 'hope', 'relief', 'pride', 'attraction'].map(rootId => fromWeight(rootId, 0.36));
    assertNear(activationFor(category, gains).activation, 0.36);
    const push = fromWeight('joy', 0.30);
    const lowResistance = activationFor(category, [push, fromWeight('anger', 0.20)]);
    const cancelled = activationFor(category, [push, fromWeight('fear', 0.60), fromWeight('anger', 0.20)]);
    assertNear(cancelled.push, 0.30);
    assertNear(cancelled.resist, 0.30);
    assertNear(cancelled.activation, 0);
    assert.ok(cancelled.activation < lowResistance.activation);
    assert.equal(activationFor(category, [push, fromWeight('anger', 0.80)]).activation, 0);
    assert.deepEqual(activationFor('施虐／以痛为乐', gains), { push: 0, resist: 0, activation: 0 });
    const [lower, upper] = p('P-DES-09');
    assert.ok(0 < lower && lower < upper && upper < 1);
    assertNear((lower + upper) / 2, 0.5);
});

test('low individual weights resist activation before the net urgency threshold (T-DES-20)（R-EMO-13、§5.6.1 单根权重）', () => {
    const category = '亲近／融合';
    const push = fromWeight('joy', 0.30);
    const net = activationFor(category, [push, fromWeight('anger', 0.20)]);
    assertNear(net.push, 0.30);
    assertNear(net.resist, 0.10);
    assertNear(net.activation, 0.20);
    assert.equal(composeUrgency(0, 30, net.activation), 30);
    assertNear(composeUrgency(0, 30, activationFor(category, [push]).activation), 40.5);
});

test('pairing relevance defaults to 1 and multiplies squared settled strength once（R-EMO-12、§5.6 情绪权重）', () => {
    const category = '被认可';
    assertNear(activationFor(category, [{ rootId: 'joy', strength: 80 }]).activation, 0.64);
    assertNear(activationFor(category, [{ rootId: 'joy', strength: 80, relevance: null }]).activation, 0.64);
    assertNear(activationFor(category, [{ rootId: 'joy', strength: 80, relevance: 0.5 }]).activation, 0.32);
    assertNear(activationFor(category, [{ rootId: 'anger', strength: 100, relevance: 0.5 }]).resist, 0.25);
});

test('inference uses only the part of each settled root attributable to the named target（R-DES-12、R-EMO-12）', () => {
    const desire = { rootCategory: '被认可', target: 'colleague' };
    const roots = {
        joy: { rootId: 'joy', value: 100, sources: [
            { targetId: 'unrelated', value: 100 }, { targetId: 'colleague', value: 60, relevance: 0.5 },
            { targetId: 'colleague', value: 20, relevance: 1 },
        ] },
        anger: { rootId: 'anger', value: 100, sources: [
            { targetId: 'colleague', value: 20 }, { targetId: 'another', value: 100 },
        ] },
        hope: { rootId: 'hope', value: 100, sources: [{ value: 100 }] },
    };
    const { push, resist, activation } = inferredActivationFor(desire, roots);
    // Same-target joy is 1 - (1-.3)*(1-.2) = .44. Its source relevance is already included.
    assertNear(push, 0.44 ** 2);
    assertNear(resist, 0.5 * 0.2 ** 2);
    assertNear(activation, push - resist);
    assert.ok(activation < p('P-DES-02'));
    assert.equal(inferredActivationFor(desire).activation, 0);
    assert.equal(inferredActivationFor({ ...desire, target: '' }, roots).activation, 0);
});

test('a paired queued event can contribute to the existing inference that emitted it（R-DES-12、R-ACT-18）', () => {
    const desire = { id: 'existing', rootCategory: '被认可', target: 'colleague' };
    const roots = { hope: { rootId: 'hope', sources: [{ sourceId: 'existing', evidenceId: 'e1', value: 60 }] } };
    const event = { phase: 'queuedFeedback', rootId: 'hope', sourceId: 'existing', evidenceId: 'e1' };
    assertNear(inferredActivationFor(desire, roots, [event]).activation, 0.36);
    assert.equal(inferredActivationFor(desire, roots, [{ ...event, evidenceId: 'other' }]).activation, 0);
    assert.equal(inferredActivationFor(desire, roots, [{ ...event, phase: 'currentObservation' }]).activation, 0);
    assert.equal(inferredActivationFor({ ...desire, id: undefined }, roots, [event]).activation, 0);
});
