import assert from 'node:assert/strict';
import { assertNear } from '../support/numeric.js';
import test from 'node:test';
import {
    applyDesireFeedback, describeDesireEmotionFeedback,
} from '../../src/domain/desire/feedback.js';
import { activationFor } from '../../src/domain/desire/emotion-links.js';
import { updateDrive, urgencyFloor } from '../../src/domain/desire/values.js';
import { reduceEmotionTurn } from '../../src/domain/emotion/index.js';

function desire(overrides = {}) {
    return {
        id: 'desire-1', rootCategory: '被需要', lifecycle: 'active',
        drive: 63, urgency: 80, frustration: 20, urgencyCue: 'steady',
        motivation: {
            response: 'none', lastActionEvidence: 'previous-action', lastOutcomeEvidence: 'previous-outcome',
        },
        ...overrides,
    };
}

function action(response, strength = 50, evidenceId = 'current-action') {
    return { kind: 'action', response, strength, evidenceId };
}

function outcome(status, strength = 50, evidenceId = 'current-outcome') {
    return { kind: 'outcome', outcome: { status, strength, evidenceId } };
}

function reply(kind, overrides = {}) {
    return { kind: 'reply', signal: { kind, evidenceId: 'current-reply', ...overrides } };
}

test('T-ACT-07–10 · actions use each strength band, retain drive, and respect the urgency floor（R-ACT-06、R-ACT-07、R-ACT-08）', () => {
    const prior = desire();
    Object.freeze(prior.motivation);
    Object.freeze(prior);
    for (const [response, urgency, frustration] of [
        ['acted', 67, 20],
        ['restrained', 74.5, 28.5],
        ['deferred', 71.5, 23.5],
    ]) {
        const event = Object.freeze(action(response));
        const result = applyDesireFeedback(prior, [event]);
        assertNear(result.desire.urgency, urgency);
        assertNear(result.desire.frustration, frustration);
        assert.equal(result.desire.drive, 63);
        assert.deepEqual(result.desire.motivation, {
            response, lastActionEvidence: 'current-action', lastOutcomeEvidence: 'previous-outcome',
        });
        assert.deepEqual(result.appliedEvents, [event]);
        assert.equal(applyDesireFeedback(desire({ urgency: urgencyFloor() }), [event]).desire.urgency, urgencyFloor());
    }
    assert.equal(applyDesireFeedback(desire({ frustration: 98 }), [action('restrained', 100)]).desire.frustration, 100);
});

test('T-ACT-11/12/22 · outcome is separate from action and absence makes no outcome write（R-ACT-09、R-ACT-14）', () => {
    const prior = desire();
    const actionOnly = applyDesireFeedback(prior, [action('acted', 100)]).desire;
    assertNear(actionOnly.urgency, 62);
    assert.equal(actionOnly.frustration, 20);
    assert.equal(actionOnly.motivation.lastOutcomeEvidence, 'previous-outcome');

    const failure = applyDesireFeedback(prior, [action('acted', 100), outcome('failure', 0)]).desire;
    assertNear(failure.urgency, 67);
    assertNear(failure.frustration, 30);
    assert.equal(failure.drive, 63);
    assert.equal(failure.motivation.response, 'unmet');
    assert.equal(failure.motivation.lastOutcomeEvidence, 'current-outcome');
    const capped = applyDesireFeedback(desire({ urgency: 98, frustration: 99 }), [outcome('failure', 100)]).desire;
    assert.equal(capped.urgency, 100);
    assert.equal(capped.frustration, 100);

    const success = applyDesireFeedback(prior, [outcome('success')]).desire;
    assert.equal(success.urgency, urgencyFloor());
    assert.equal(success.frustration, 0);
    assertNear(success.drive, updateDrive(63, 50, -1));
    assert.ok(success.drive < 63);
    assert.equal(success.motivation.response, 'acted');

    for (const status of ['partial', 'unknown']) {
        const unmet = applyDesireFeedback(prior, [outcome(status)]).desire;
        assertNear(unmet.frustration, 25.5);
        assert.equal(unmet.urgency, 80);
        assert.equal(unmet.drive, 63);
        assert.equal(unmet.motivation.response, 'unmet');
    }
    assert.deepEqual(applyDesireFeedback(prior, []).desire, prior);
});

test('T-ACT-13–16 · a verified reply restarts decisions and preserves numerical state and prior evidence（R-ACT-10、R-ACT-11）', () => {
    const prior = applyDesireFeedback(desire(), [action('acted')]).desire;
    for (const signal of [
        reply('newRoot', { rootId: 'shame' }),
        reply('rootDelta', { rootId: 'anger', deltaValue: -22.5 }),
        reply('opportunityChange', { before: 'blocked', after: 'available' }),
    ]) {
        const result = applyDesireFeedback(prior, [signal]);
        assert.deepEqual(result.desire, {
            ...prior, urgencyCue: 'rising', motivation: { ...prior.motivation, response: 'none' },
        });
        assert.deepEqual(result.appliedEvents, [signal]);
        const later = applyDesireFeedback(
            { ...result.desire, motivation: { ...result.desire.motivation, response: 'acted' } },
            [signal], { consumedKeys: result.consumedKeys },
        );
        assert.equal(later.desire.motivation.response, 'acted');
        assert.deepEqual(later.appliedEvents, []);
    }
    for (const signal of [
        reply('none'),
        reply('newRoot', { rootId: 'surprise' }),
        reply('rootDelta', { rootId: 'anger', deltaValue: 22.49 }),
        reply('rootDelta', { rootId: 'anger', deltaValue: Infinity }),
        reply('opportunityChange', { before: 'available', after: 'blocked' }),
        reply('opportunityChange', { before: 'blocked' }),
    ]) {
        const result = applyDesireFeedback(prior, [signal]);
        assert.deepEqual(result.desire, prior);
        assert.deepEqual(result.consumedKeys, []);
    }
});

test('T-ACT-17–21 · evidence dedup survives replay and keeps action, outcome and desire identities distinct（R-ACT-12、R-ACT-14）', () => {
    const shared = 'shared-evidence';
    const commonAction = action('acted', 50, shared);
    const firstOutcome = outcome('success', 50, shared);
    const secondOutcome = outcome('failure', 50, shared);
    const first = applyDesireFeedback(desire(), [commonAction, commonAction, firstOutcome, firstOutcome]);
    assert.deepEqual(first.appliedEvents, [commonAction, firstOutcome]);
    assert.equal(first.desire.frustration, 0);
    assert.equal(first.desire.urgency, urgencyFloor());
    assert.deepEqual(first.consumedKeys.map(key => JSON.parse(key)), [
        [shared, 'desire-1', 'action'], [shared, 'desire-1', 'outcome'],
    ]);

    const second = applyDesireFeedback(
        desire({ id: 'desire-2' }), [commonAction, secondOutcome], { consumedKeys: Object.freeze(first.consumedKeys) },
    );
    assertNear(second.desire.frustration, 35);
    assertNear(second.desire.urgency, 77);
    assert.deepEqual(second.appliedEvents, [commonAction, secondOutcome]);
    assert.deepEqual(second.consumedKeys.map(key => JSON.parse(key)), [
        [shared, 'desire-1', 'action'], [shared, 'desire-1', 'outcome'],
        [shared, 'desire-2', 'action'], [shared, 'desire-2', 'outcome'],
    ]);
    const replay = applyDesireFeedback(
        second.desire, [commonAction, secondOutcome], { consumedKeys: second.consumedKeys },
    );
    assert.deepEqual(replay, { desire: second.desire, consumedKeys: second.consumedKeys, appliedEvents: [] });
});

test('T-ACT-23/24 · diagnostics, missing strength, invalid evidence and inactive records do not consume feedback（R-ACT-12、R-ACT-15、R-ACT-16）', () => {
    const prior = desire();
    const inputs = [
        action('ignored'),
        { ...action('restrained'), strength: undefined },
        action('acted', '50'),
        action('acted', 101),
        action('acted', 50.1),
        action('acted', 50, ' '),
        outcome('invalid'),
        { kind: 'outcome' },
    ];
    assert.deepEqual(applyDesireFeedback(prior, inputs), { desire: prior, consumedKeys: [], appliedEvents: [] });
    for (const lifecycle of ['dormant', 'abandoned']) {
        const inactive = desire({ lifecycle });
        const result = applyDesireFeedback(inactive, [action('restrained'), outcome('success')]);
        assert.deepEqual(result, { desire: inactive, consumedKeys: [], appliedEvents: [] });
    }
});

test('B.15 · five families, four overrides, explicit zero rows and distinct action/outcome bands（R-ACT-13、附录 B.15 欲望反馈配对）', () => {
    const events = [
        action('acted', 50, 'e1'), action('restrained', 50, 'e2'), action('deferred', 50, 'e3'),
        outcome('success', 50, 'e4'), outcome('failure', 50, 'e5'),
        outcome('partial', 50, 'e6'), outcome('unknown', 50, 'e7'), reply('newRoot', { rootId: 'shame' }),
    ];
    const emotionEvents = [{ phase: 'currentObservation', rootId: 'fear', characterId: 'actor', deltaValue: -5 }];
    for (const [rootCategory, roots] of [
        ['被需要', ['hope', 'anger', 'joy', 'disappointment']],
        ['支配／控制', ['hope', 'anger', 'pride', 'anger']],
        ['报复／惩罚', ['hope', 'anger', 'joy', 'anger']],
        ['逃避', ['hope', 'anxiety', 'relief', 'anxiety']],
        ['施虐／以痛为乐', ['hope', 'anger', 'joy', 'anger']],
        ['被认可', ['hope', 'anger', 'pride', 'disappointment']],
        ['保护', ['hope', 'anger', 'joy', 'anger']],
        ['求证', ['hope', 'anxiety', 'disappointment', 'anxiety']],
        ['自我惩罚', ['hope', 'anger', 'guilt', 'anger']],
    ]) {
        const prior = desire({ rootCategory });
        const { appliedEvents } = applyDesireFeedback(prior, events);
        const descriptors = describeDesireEmotionFeedback(prior, appliedEvents, { emotionEvents, characterId: 'actor' });
        assert.deepEqual(descriptors.map(event => event.rootId), roots);
        assert.deepEqual(descriptors.map(event => event.event), ['acted', 'restrained', 'success', 'failure']);
        assert.deepEqual(descriptors.map(event => event.strength), [2, 2, 9, 9]);
        assert.deepEqual(descriptors.map(event => event.evidenceId), ['e1', 'e2', 'e4', 'e5']);
        for (const event of descriptors) {
            assert.equal(event.characterId, 'actor');
            assert.equal(event.sourceId, prior.id);
            assert.equal(event.operation, event.rootId === 'guilt' ? 'repair' : 'stimulus');
            assert.equal(event.reliefQualified, event.rootId === 'relief' ? true : undefined);
        }
    }
});

test('B.15 relief needs a net decline tied to an accepted observation of the same character（R-ACT-17）', () => {
    const prior = desire({ rootCategory: '逃避' });
    const { appliedEvents } = applyDesireFeedback(prior, [outcome('success')]);
    const accepted = { phase: 'currentObservation', rootId: 'anxiety', characterId: 'actor', deltaValue: -10 };
    const describe = emotionEvents => describeDesireEmotionFeedback(prior, appliedEvents, {
        emotionEvents, characterId: 'actor',
    });
    assert.deepEqual(describe([]), []);
    assert.deepEqual(describe([{ ...accepted, phase: 'queuedFeedback' }]), []);
    assert.deepEqual(describe([{ ...accepted, characterId: 'other' }]), []);
    assert.deepEqual(describe([{ ...accepted, rootId: 'anger' }]), []);
    assert.deepEqual(describe([accepted, { ...accepted, deltaValue: 10 }]), []);
    assert.equal(describe([accepted, { ...accepted, deltaValue: 9 }])[0].rootId, 'relief');
});

test('settled action can drive a later emotion event and that emotion can activate a desire（R-ACT-13）', () => {
    const prior = desire();
    const initialEmotion = reduceEmotionTurn(undefined);
    const { desire: next, appliedEvents } = applyDesireFeedback(prior, [action('acted')]);
    const [feedback] = describeDesireEmotionFeedback(next, appliedEvents, { characterId: 'actor' });
    assert.deepEqual(initialEmotion.state.roots.hope, { rootId: 'hope', value: 0, sources: [] });
    assert.ok(next.urgency < prior.urgency);
    const nextEmotion = reduceEmotionTurn(initialEmotion.state, {
        characterId: 'actor',
        queuedFeedback: [{ rootId: feedback.rootId, stimulus: [{ ...feedback, quote: '他伸手递出了礼物。' }] }],
    });
    assert.equal(nextEmotion.events[0].phase, 'queuedFeedback');
    assert.ok(nextEmotion.state.roots.hope.value > 0);
    assert.ok(activationFor(next.rootCategory, [{ rootId: 'hope', strength: nextEmotion.state.roots.hope.value }]).activation > 0);
});

test('T-ACT-31 · repeated and independent successes follow the published 200-event trajectories（R-ACT-13、R-ACT-18、附录 B.15.7）', () => {
    function replay(interval, unique) {
        let record = desire();
        let desireKeys = [];
        let emotion = reduceEmotionTurn(undefined);
        const instant = [];
        const final = [];
        for (let index = 0; index < 200; index++) {
            const evidenceId = unique ? 'success-' + index : 'same-success';
            const result = applyDesireFeedback(record, [outcome('success', 50, evidenceId)], { consumedKeys: desireKeys });
            record = result.desire;
            desireKeys = result.consumedKeys;
            const queuedFeedback = describeDesireEmotionFeedback(record, result.appliedEvents, { characterId: 'actor' })
                .map(event => ({
                    rootId: event.rootId,
                    stimulus: [{ ...event, storyMinute: index * interval, quote: '目标已达成' }],
                }));
            emotion = reduceEmotionTurn(emotion.state, {
                characterId: 'actor', consumedKeys: emotion.consumedKeys, queuedFeedback,
                storyMinute: (index + 1) * interval, deltaMinutes: interval,
            });
            for (const event of emotion.events) instant.push(event.rootValue);
            final.push(emotion.state.roots.joy.value);
        }
        return { instant, final, desireKeys };
    }
    const same = replay(0, false);
    assert.equal(same.desireKeys.length, 1);
    assert.equal(same.instant.length, 1);
    assert.equal(new Set(same.final).size, 1);

    const first = (numbers, threshold) => {
        const index = numbers.findIndex(value => value >= threshold);
        return index === -1 ? null : index + 1;
    };
    for (const [interval, thresholds, finalValue] of [
        [0, [8, 24, 8, 24], 100], [15, [9, 28, 10, null], 99.7872577602],
    ]) {
        const { instant, final, desireKeys } = replay(interval, true);
        assert.equal(desireKeys.length, 200);
        assert.equal(instant.length, 200);
        assert.deepEqual([first(instant, 50), first(instant, 100), first(final, 50), first(final, 100)], thresholds);
        assertNear(final.at(-1), finalValue);
    }
});

test('T-ACT-32 · a distinct desire contributing to joy counts as a fresh source（R-ACT-18、R-EMO-06）', () => {
    function consume(previous, id, evidenceId) {
        const record = desire({ id });
        const applied = applyDesireFeedback(record, [outcome('success', 50, evidenceId)]);
        const [event] = describeDesireEmotionFeedback(record, applied.appliedEvents, { characterId: 'actor' });
        const source = { ...event, quote: '目标已达成', storyMinute: 5 };
        return reduceEmotionTurn(previous?.state, {
            characterId: 'actor', consumedKeys: previous?.consumedKeys,
            queuedFeedback: [{ rootId: event.rootId, stimulus: [source] }],
        });
    }
    const first = consume(undefined, 'd-1', 's1');
    const repeat = consume(first, 'd-1', 's2').events[0];
    const separate = consume(first, 'd-2', 's2').events[0];
    const increment = event => event.sourceValue - event.previousSourceValue;
    assert.equal(separate.previousSourceValue, 0);
    assert.ok(Math.abs(increment(repeat) / increment(separate) - 0.518) < 1e-9);
});
