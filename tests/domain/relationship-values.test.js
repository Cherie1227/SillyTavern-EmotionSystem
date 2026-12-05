import assert from 'node:assert/strict';
import test from 'node:test';
import { p } from '../../src/domain/params/index.js';
import {
    initialRelationshipFields, limitRelationshipCrossing, relationshipDecay, relationshipDelta, relationshipInjectionBand,
    relationshipNovelty, relationshipSpeed, relationshipSpeedAnchors, relationshipStrengthBand, validRelationshipStage,
} from '../../src/domain/relationship/values.js';

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);
const event = { field: 'liking', grade: 'meaningful', value: 60, strength: 50, speed: 1, novelty: 1, direction: 1 };

test('T-REL-01/02/13/14 stage samples at both endpoints, signed liking and zero resentment', () => {
    for (let stage = 0; stage <= 4; stage++) {
        for (const position of [0, 1]) {
            const fields = initialRelationshipFields(stage, position);
            assert.equal(Object.keys(fields).length, 6);
            for (const field of ['liking', 'trust', 'respect']) assert.equal(fields[field], p('P-REL-01a')[stage][position]);
            for (const field of ['attachment', 'tension']) assert.equal(fields[field], p('P-REL-01b')[stage][position]);
            assert.equal(fields.resentment, 0);
        }
    }
    assert.equal(initialRelationshipFields(0, 1 / 6).liking, -15);
    assert.equal(initialRelationshipFields(1, 0.2).liking, 15);
    for (const args of [[null, 0], [0, null], [1, '0.5'], [5, 0.5], [3, -1], [0, Infinity]]) {
        assert.equal(validRelationshipStage(...args), false);
        assert.throws(() => initialRelationshipFields(...args));
    }
});

test('T-REL-03/04/05/11/22b shape and cap use independent parameters, daily respects available room', () => {
    const result = relationshipDelta(event);
    near(result.rawDelta, 40 * (1 - Math.exp(-11.5 / 100)));
    assert.equal(result.cap, 1.85);
    assert.equal(event.value + result.delta, 61.85);
    assert.equal(result.suppressedByCap, true);
    for (const [strength, b] of [[20, 2.6], [80, 4.4]]) {
        const light = relationshipDelta({ ...event, grade: 'light', strength });
        near(light.rawDelta, 40 * (1 - Math.exp(-b / 100)));
        assert.ok(light.cap < 5);
    }
    assert.ok(relationshipDelta({ ...event, strength: 100 }).cap < 5);
    assert.equal(relationshipDelta({ ...event, value: 100 }).delta, 0);
    assert.equal(relationshipDelta({ ...event, value: -100, direction: -1 }).delta, 0);
    assert.equal(relationshipDelta({ ...event, field: 'attachment', value: 0, direction: -1 }).delta, 0);
    const daily = relationshipDelta({ ...event, grade: 'daily', value: 99.9, strength: 100 });
    near(daily.delta, 0.1);
    assert.equal(daily.cap, 0.6);
    assert.equal(relationshipDelta({ ...event, direction: 0 }).delta, 0);
    assert.equal(relationshipDelta({ ...event, value: 99.9, novelty: 0.4 }).suppressedByNovelty, true);
    assert.equal(relationshipDelta({ ...event, novelty: 0.9 }).suppressedByNovelty, false);
});

test('T-REL-06/07 same matter uses elapsed minutes with conservative unknown clock', () => {
    for (const [elapsedMinutes, expected] of [
        [null, 0.375], [0, 0.375], [180, 0.375], [181, 0.625], [4320, 0.625],
        [4321, 0.875], [10080, 0.875], [10081, 1], [11520, 1],
    ]) {
        assert.equal(relationshipNovelty({ hasPrevious: true, elapsedMinutes, strength: 50 }), expected);
    }
    assert.equal(relationshipNovelty({ hasPrevious: false, elapsedMinutes: null, strength: 50 }), 1);
});

test('T-REL-08/09/10/15/16 epoch halves distance to a stage-specific floor, never lifts a low field', () => {
    const separation = { value: 50, stage: 2, position: 0.5, spanTier: 'epoch', deltaMinutes: 14 * 1440 };
    for (const field of ['attachment', 'tension']) assert.equal(relationshipDecay({ ...separation, field }), 30);
    assert.equal(relationshipDecay({ ...separation, field: 'resentment' }), 25);
    for (const spanTier of ['continuous', 'gap']) assert.equal(relationshipDecay({ ...separation, field: 'tension', spanTier }), 50);
    assert.equal(relationshipDecay({ ...separation, field: 'trust', value: -15 }), -15);
    for (const [field, stage, floor] of [['attachment', 4, 40], ['resentment', 4, 0], ['tension', 0, 0]]) {
        let value = 70;
        for (let epoch = 0; epoch < 100; epoch++) {
            const next = relationshipDecay({ ...separation, stage, field, value, position: 1, deltaMinutes: 220 * 1440 });
            assert.ok(next <= value && next >= floor);
            value = next;
        }
        near(value, floor);
    }
});

test('T-REL-17/18 native boundaries are distinct from injection bands and two high axes coexist', () => {
    const high = initialRelationshipFields(4, 0.5);
    high.resentment = 85;
    assert.deepEqual([high.attachment, high.resentment], [90, 85]);
    for (const field of ['attachment', 'tension', 'resentment']) {
        assert.deepEqual([0, 20, 50, 80, 90].map(value => relationshipInjectionBand(field, value).tier), [1, 2, 3, 4, 5]);
        assert.deepEqual([0, 20, 40, 60, 80].map(value => relationshipStrengthBand(field, value)), [0, 1, 2, 3, 4]);
    }
    for (const field of ['trust', 'liking', 'respect']) {
        assert.deepEqual([-100, 10, 35, 60, 85].map(value => relationshipStrengthBand(field, value)), [0, 1, 2, 3, 4]);
        for (const [from, to, boundary] of [[95, 0, 85], [80, 0, 60], [55, -10, 35]]) {
            const adjusted = limitRelationshipCrossing(field, from, to);
            assert.ok(adjusted < boundary);
            near(adjusted, boundary);
            assert.equal(relationshipStrengthBand(field, adjusted), relationshipStrengthBand(field, from) - 1);
        }
        assert.equal(limitRelationshipCrossing(field, 8, 90), 10);
        assert.equal(limitRelationshipCrossing(field, 60, 61.85), 61.85);
    }
});

const facet = (code, baseline = 90, options = {}) => ({
    code, baseline, current: baseline, stability: 'general', baselineSource: 'card', ...options,
});
const speed = (field, list, options = {}) => relationshipSpeed({
    field, direction: 1, anchors: relationshipSpeedAnchors(Object.fromEntries(list.map(item => [item.code, item]))), ...options,
}).speed;

test('T-REL-19/20/21/22 field whitelist, global signs and event direction are applied before single clamp', () => {
    assert.equal(speed('liking', [facet('11', 100), facet('13', 100)]), 1.35);
    assert.equal(speed('liking', [facet('11', 0), facet('13', 0)]), 0.65);
    assert.equal(speed('trust', [facet('01')]), 1.25);
    assert.equal(speed('trust', [facet('01')], { direction: -1 }), 0.75);
    for (const code of ['47', '48', '52', '56', '29', '60', '03', '09', '37']) assert.equal(speed('trust', [facet(code)]), 1);
    for (const [field, code] of Object.entries({ liking: '11', trust: '01', respect: '04', tension: '43', attachment: '07', resentment: '45' })) {
        assert.equal(speed(field, [facet(code)]), 1.25);
    }
    assert.equal(speed('respect', [facet('28')]), 0.75);
    assert.equal(speed('tension', [facet('45')]), 1.25);
    assert.equal(speed('tension', [facet('26')]), 0.75);
    assert.equal(speed('respect', [facet('04'), facet('10'), facet('28')]), 1.25);
    assert.equal(speed('resentment', [facet('13')]), 0.75);
});

test('R-PER-09 previous core/general, non-story anchors project separate bias and capped drift', () => {
    const general = facet('01', 50, { current: 63, baselineSource: 'unknown' });
    assert.deepEqual(relationshipSpeedAnchors({ '01': general }), { '01': { baseline: 50, stability: 'general', offset: 13 } });
    assert.equal(speed('trust', [general]), 1.15);
    assert.equal(speed('trust', [{ ...general, current: 90 }]), 1.15);
    for (const patch of [{ stability: 'core' }, { stability: 'local' }, { baselineSource: 'story' }, { scope: 'conditional' }]) {
        assert.equal(speed('trust', [{ ...general, ...patch }]), 1);
    }
});

test('card-only matching target precedes context and generic contributions, conflicts at winning priority contribute zero', () => {
    const generic = [facet('01')];
    const options = { targetId: 'user', contextId: 'work' };
    const profile = (baseline, extra) => ({
        code: '01', baseline, evidenceId: 'card-1', quote: '角色资料中的例外描述', baselineSource: 'card', ...extra,
    });
    const scene = profile(10, { contextId: 'work' });
    const target = profile(50, { targetId: 'user' });
    assert.equal(speed('trust', generic, { ...options, conditionalProfiles: [scene] }), 0.75);
    const both = { ...options, conditionalProfiles: [scene, target] };
    assert.equal(speed('trust', generic, both), 1);
    const { matchedProfiles } = relationshipSpeed({ field: 'trust', direction: 1, ...both });
    assert.deepEqual(matchedProfiles, [{ code: '01', baseline: 50, evidenceId: target.evidenceId, quote: target.quote, targetId: 'user' }]);
    assert.equal(speed('trust', generic, { ...options, conditionalProfiles: [scene, { ...target, baseline: 90 }, target] }), 1);
    assert.equal(speed('trust', generic, { ...options, conditionalProfiles: [scene, { ...target, baselineSource: 'story' }] }), 0.75);
    assert.equal(speed('trust', generic, { ...options, conditionalProfiles: [{ ...scene, targetId: 'other' }] }), 1.25);
});
