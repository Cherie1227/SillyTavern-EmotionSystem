import assert from 'node:assert/strict';
import test from 'node:test';
import {
    EMOTION_ROOT_IDS, emotionProfileFromPersonality, emotionWeight, noisyOr, reduceEmotionTurn,
} from '../../src/domain/emotion/index.js';
import { parseJudgeResponse } from '../../src/judge/response.js';

import { assertNear as near } from '../support/numeric.js';

function existingSource(value, overrides = {}) {
    return {
        sourceId: 'interruption', value, relevance: 1, evidenceId: 'earlier', quote: '村口发生争执',
        resolved: false, lastTouchedAbsMinutes: 100, ...overrides,
    };
}

function stateWith(value, overrides = {}, rootId = 'anger') {
    return { roots: { [rootId]: { rootId, value, sources: [existingSource(value, overrides)] } } };
}

function event(evidenceId, strength, extra = {}) {
    return { sourceId: 'interruption', strength, quote: '他打断了他的话。', messageRef: 'm1', evidenceId, ...extra };
}

function stimulus(observation, rootId = 'anger') {
    return { rootId, stimulus: [observation] };
}

function repair(observation, rootId = 'anger') {
    return { rootId, repair: [observation] };
}

function personalityAt(value, codes = ['47', '48', '49', '52', '56'], baselineSource = 'card') {
    return {
        facets: Object.fromEntries(codes.map(code => [code, { code, baseline: value, current: value, baselineSource }])),
    };
}

test('T-EMO-02–06 · noisy-OR reproduces all aggregation examples and the weighted 100 boundary（R-EMO-09、R-EMO-10、R-EMO-14、R-EMO-15）', () => {
    assert.equal(noisyOr([]), 0);
    assert.equal(noisyOr([{ value: 100 }]), 100);
    near(noisyOr([{ value: 100, relevance: 0.5 }]), 50);
    near(noisyOr([{ value: 50 }, { value: 50 }]), 75);
    near(noisyOr(Array.from({ length: 5 }, () => ({ value: 20 }))), 67.232);
    near(noisyOr(Array.from({ length: 10 }, () => ({ value: 10 }))), 65.13215599);
    near(noisyOr(Array.from({ length: 20 }, () => ({ value: 90 }))), 99.99);
});

test('T-EMO-01/14 · derive root value and read old emotion state without legacy PAD or invalid quotes（R-EMO-01、R-EMO-02、R-EMO-04）', () => {
    const old = stateWith(60, { relevance: 0.5 });
    old.roots.anger.value = 99;
    old.roots.anger.pad = [50, 50, 50];
    old.roots.anger.sources.push(existingSource(99, { sourceId: 'x', quote: '  ' }));
    const { state, events } = reduceEmotionTurn(old, {
        observations: [stimulus(event('a', 100, { quote: '' })), stimulus(event('', 100))],
    });
    assert.deepEqual(events, []);
    near(state.roots.anger.value, 30);
    assert.equal(state.roots.anger.sources.length, 1);
    assert.equal(Object.hasOwn(state.roots.anger, 'pad'), false);
    assert.equal(old.roots.anger.value, 99);
});

test('T-EMO-07/18 · saturated growth uses the current root and 20 starts the second band（R-EMO-05、R-EMO-17）', () => {
    const increasing = prior => reduceEmotionTurn(stateWith(prior), {
        observations: [stimulus(event('now', 10, { sourceId: 'new' }))],
    }).events[0].sourceValue;
    near(increasing(19.9), 14.2);
    near(increasing(20), 11.2);
    near(increasing(85), 5.2);
    const strong = reduceEmotionTurn(undefined, { observations: [stimulus(event('strong', 100))] });
    assert.equal(strong.state.roots.anger.value, 100);
});

test('T-EMO-07b · joint personality growth applies once and excludes story or unknown optional anchors（R-EMO-05、R-X-17）', () => {
    const grow = personality => reduceEmotionTurn(undefined, {
        observations: [stimulus(event('e', 10))], personality,
    }).events[0];
    near(grow(personalityAt(90)).sourceValue, 15.62);
    near(grow(personalityAt(10)).sourceValue, 12.78);
    near(grow(personalityAt(90, ['47'], 'unknown')).sourceValue, 14.91);
    near(grow(personalityAt(90, ['47', '48'], 'story')).sourceValue, 14.2);
    near(grow({ facets: { '47': { baseline: null, current: null, baselineSource: 'unknown' } } }).sourceValue, 14.2);
    assert.deepEqual(grow(personalityAt(90)).causalFacets, ['47', '48']);
});

test('T-EMO-07c · empathic multiplier needs matching evidence and a different identified character（R-EMO-04、R-X-17）', () => {
    const personality = personalityAt(90, ['56']);
    const evaluate = modifier => reduceEmotionTurn(undefined, {
        characterId: 'actor', personality, observations: [stimulus(event('e', 10, { modifier, kind: 'empathic' }))],
    }).events[0];
    const matched = { kind: 'empathic', evidenceId: 'e', otherCharacterId: 'other' };
    near(evaluate(matched).sourceValue, 15.62);
    assert.deepEqual(evaluate(matched).causalFacets, ['56']);
    near(evaluate({ ...matched, evidenceId: 'prior' }).sourceValue, 14.2);
    near(evaluate({ ...matched, otherCharacterId: 'actor' }).sourceValue, 14.2);
    near(evaluate(undefined).sourceValue, 14.2);
});

test('T-EMO-09 · same source folds inside the inclusive story-minute window and for unknown time（R-EMO-06）', () => {
    const evaluate = (storyMinute, previousTouch = 100, sourceId = 'interruption') => reduceEmotionTurn(
        stateWith(10, { lastTouchedAbsMinutes: previousTouch }), {
            observations: [stimulus(event('now', 10, { sourceId }))], storyMinute,
        },
    ).events[0];
    near(evaluate(160).sourceValue, 10 + 14.2 * 0.52);
    near(evaluate(161).sourceValue, 10 + 14.2);
    near(evaluate(null).sourceValue, 10 + 14.2 * 0.52);
    near(evaluate(161, null).sourceValue, 10 + 14.2 * 0.52);
    near(evaluate(101, 100, 'other').sourceValue, 14.2);
    assert.equal(evaluate(98).previousSourceValue, 10);
});

test('T-EMO-08/13/17 · repair slows at high values and resolves only with effective evidence（R-EMO-03、R-EMO-07、R-EMO-16）', () => {
    const weak = reduceEmotionTurn(stateWith(95), { observations: [repair(event('comfort', 1))] });
    assert.equal(weak.state.roots.anger.sources[0].resolved, false);
    const strong = reduceEmotionTurn(stateWith(95), { observations: [repair(event('resolve', 95))] });
    near(strong.state.roots.anger.value, 48.45);
    assert.equal(strong.state.roots.anger.sources[0].resolved, false);
    const next = reduceEmotionTurn(strong.state, { observations: [repair(event('followup', 50))] });
    assert.deepEqual(next.state, reduceEmotionTurn(undefined).state);
    assert.equal(next.events[0].sourceValue, 0);
    const boundary = reduceEmotionTurn(stateWith(29), {
        observations: [repair(event('resolve', 10))],
    });
    assert.equal(boundary.state.roots.anger.sources[0].resolved, false);
    const exactBoundary = reduceEmotionTurn(stateWith(26.7), {
        observations: [repair(event('at-threshold', 10))],
    });
    near(exactBoundary.state.roots.anger.sources[0].value, 15);
    assert.equal(exactBoundary.state.roots.anger.sources[0].resolved, true);
    const reverse = reduceEmotionTurn(stateWith(10), {
        observations: [repair(event('smaller', 1))],
    });
    assert.ok(10 - reverse.state.roots.anger.sources[0].value > 95 - weak.state.roots.anger.sources[0].value);
});

test('T-EMO-08b · a verified reappraisal affects only that repair event（R-EMO-07、R-X-17）', () => {
    const personality = personalityAt(90, ['52']);
    const evaluate = modifier => reduceEmotionTurn(stateWith(50), {
        observations: [repair(event('resolve', 10, { modifier }))], personality,
    });
    const verified = evaluate({ evidenceId: 'resolve', kind: 'reappraisal' });
    near(verified.state.roots.anger.value, 39.88);
    assert.deepEqual(verified.events[0].causalFacets, ['52']);
    near(evaluate(undefined).state.roots.anger.value, 40.8);
    near(reduceEmotionTurn(stateWith(50), { personality }).state.roots.anger.value, 50);
});

test('T-EMO-10/11/12/18b · decay uses source tiers, the max floor and bounded epoch reduction（R-EMO-08、R-X-16、R-NUM-05）', () => {
    const before = stateWith(90, { resolved: true });
    const once = reduceEmotionTurn(before, { deltaMinutes: 1440 }).state;
    const half = reduceEmotionTurn(before, { deltaMinutes: 720 }).state;
    near(once.roots.anger.sources[0].value, 35.6678180806);
    near(reduceEmotionTurn(half, { deltaMinutes: 720 }).state.roots.anger.value, once.roots.anger.value);
    const baselines = { relationBaselines: { anger: 12 }, personalityBaselines: { anger: 15 }, deltaMinutes: 5000 };
    assert.equal(reduceEmotionTurn(stateWith(95), baselines).state.roots.anger.sources[0].value, 15);
    assert.equal(reduceEmotionTurn(stateWith(5), baselines).state.roots.anger.sources[0].value, 5);
    const epoch = reduceEmotionTurn(stateWith(95), { deltaMinutes: 5000 });
    near(epoch.state.roots.anger.sources[0].value, 11.5);
    assert.equal(epoch.state.roots.anger.sources[0].resolved, false);
    assert.deepEqual(reduceEmotionTurn(before, { deltaMinutes: 5000 }).state, reduceEmotionTurn(undefined).state);
    near(reduceEmotionTurn(stateWith(11.5), { deltaMinutes: 100 }).state.roots.anger.sources[0].value, 11.5);
    const unaged = reduceEmotionTurn(before, { deltaMinutes: null }).state;
    assert.deepEqual(unaged.roots.anger, before.roots.anger);
    assert.equal(Object.keys(unaged.roots).length, 17);
});

test('T-EMO-11b · recovery shifts actual half-life without changing the shared span threshold（R-CLK-06、R-X-17）', () => {
    const evaluate = personality => reduceEmotionTurn(stateWith(8, { resolved: true }), { deltaMinutes: 60, personality })
        .state.roots.anger.sources[0].value;
    near(evaluate(personalityAt(90, ['49'])), 8 * 2 ** (-60 / 54));
    near(evaluate(undefined), 4);
    near(evaluate(personalityAt(10, ['49'])), 8 * 2 ** (-60 / 66));
    near(evaluate(personalityAt(90, ['49'], 'story')), 4);
    const profile = emotionProfileFromPersonality(personalityAt(90, ['49']));
    near(profile.halfLife, 0.9);
    assert.ok(reduceEmotionTurn(stateWith(95), {
        deltaMinutes: 4100, personality: personalityAt(90, ['49']),
    }).state.roots.anger.sources[0].value > 11.5);
});

test('T-EMO-15/16 · only squared root weight is passed downstream, without an early cutoff（R-EMO-12、R-EMO-13）', () => {
    near(emotionWeight(50), 0.25);
    near(emotionWeight(40), 0.16);
    near(emotionWeight(50, 0.5), 0.125);
});

test('queued feedback is applied before old-state decay, current observations after it（R-SEQ-04）', () => {
    const previous = stateWith(20);
    const options = {
        characterId: 'actor', storyMinute: 160, deltaMinutes: 60,
        queuedFeedback: [stimulus(event('old-outcome', 9, { sourceId: 'desire', storyMinute: 100 }), 'joy')],
        observations: [stimulus(event('current', 9), 'hope')],
    };
    const outcome = reduceEmotionTurn(previous, options);
    assert.deepEqual(outcome.events.map(row => [row.phase, row.characterId]), [
        ['queuedFeedback', 'actor'], ['currentObservation', 'actor'],
    ]);
    assert.ok(outcome.state.roots.joy.value < outcome.state.roots.hope.value);
    near(outcome.events[0].sourceValue, outcome.events[1].sourceValue);
    assert.equal(outcome.state.roots.joy.sources[0].lastTouchedAbsMinutes, 100);
    assert.equal(outcome.state.roots.hope.sources[0].lastTouchedAbsMinutes, 160);
    assert.deepEqual(reduceEmotionTurn(previous, options), outcome);
});

test('consumed keys survive source deletion and only qualified feedback creates relief（R-X-09、R-ACT-17）', () => {
    const original = stimulus(event('react', 9, { sourceId: 'desire' }));
    const first = reduceEmotionTurn(undefined, { queuedFeedback: [original, original] });
    assert.equal(first.events.length, 1);
    const closed = reduceEmotionTurn(first.state, {
        observations: [repair(event('repair', 100, { sourceId: 'desire' }))],
        consumedKeys: first.consumedKeys,
    });
    assert.deepEqual(closed.state, reduceEmotionTurn(undefined).state);
    const qualified = stimulus(event('qualified', 9, { reliefQualified: true }), 'relief');
    const retry = reduceEmotionTurn(closed.state, {
        queuedFeedback: [original, stimulus(event('invalid', 99), 'relief'), qualified],
        observations: [qualified, stimulus(event('unknown', 100), 'surprise')],
        consumedKeys: closed.consumedKeys,
    });
    assert.deepEqual(Object.values(retry.state.roots).filter(root => root.value > 0).map(root => root.rootId), ['relief']);
    assert.deepEqual(retry.events.map(x => x.evidenceId), ['qualified']);
    assert.equal(EMOTION_ROOT_IDS.length, 17);
});

test('D3→D4 · consume checked quotes, preserve event-level targets and never alter the prior state（R-EMO-04、R-INJ-09、R-SEQ-01）', () => {
    const quote = '他愤怒地质问了玩家。';
    const parsed = parseJudgeResponse(JSON.stringify({
        emotion: { characters: [{ characterId: 'actor', roots: [{
            rootId: 'anger',
            stimulus: [{ strength: 25, sourceId: 'interruption', quote, messageRef: 'current' }],
        }] }] },
    }), {
        roles: [{ characterId: 'actor', modules: ['emotion'] }],
        current: [{ messageRef: 'current', text: quote }],
    });
    assert.equal(parsed.ok, true);
    const prior = stateWith(10, { targetId: 'a' });
    Object.freeze(prior.roots.anger.sources[0]);
    Object.freeze(prior.roots.anger.sources);
    Object.freeze(prior.roots.anger);
    Object.freeze(prior.roots);
    Object.freeze(prior);
    const input = parsed.sections.emotion.characters[0].roots;
    input[0].stimulus[0].targetId = 'b';
    const next = reduceEmotionTurn(prior, { observations: input });
    assert.equal(prior.roots.anger.sources[0].targetId, 'a');
    assert.equal(next.events[0].targetId, 'b');
    assert.equal(next.events[0].priorEvidenceId, 'earlier');
    assert.equal(next.events[0].quote, quote);
    near(next.events[0].deltaValue, next.events[0].rootValue - next.events[0].previousRootValue);
});
