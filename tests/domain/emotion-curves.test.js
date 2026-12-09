import assert from 'node:assert/strict';
import test from 'node:test';
import { projectEmotionReadings, reduceEmotionTurn } from '../../src/domain/emotion/index.js';
import { assertNear } from '../support/numeric.js';

function observation(evidenceId, strength, sourceId = 'event', extra = {}) {
    return { evidenceId, sourceId, strength, messageRef: 'm', quote: evidenceId, ...extra };
}

function turn(previous, stimulus = [], repair = [], options = {}) {
    return reduceEmotionTurn(previous, {
        emotionCalculationVersion: 1,
        storyMinute: 0,
        observations: [{ rootId: 'fear', stimulus, repair }],
        ...options,
    });
}

const score = result => result.state.roots.fear.value;
const wait = (previous, minutes, extra) => turn(previous, [], [], { deltaMinutes: minutes, ...extra });
const first = (strength, sourceId, extra) => turn(undefined, [observation('first', strength, sourceId, extra)]);

test('raising either input by one cannot lower the reading, including zero, residual decay and source boundaries', () => {
    for (const deltaMinutes of [0, 15]) {
        for (const sameSource of [true, false]) {
            let precedingRow;
            for (let initial = 0; initial <= 100; initial++) {
                const previous = first(initial).state;
                const row = [];
                for (let next = 0; next <= 100; next++) {
                    const source = sameSource ? 'event' : 'independent';
                    const value = score(turn(previous, [observation('next', next, source)], [], {
                        deltaMinutes, storyMinute: deltaMinutes,
                    }));
                    const diagnostic = `prior=${initial}, next=${next}, same=${sameSource}, minutes=${deltaMinutes}`;
                    assert.ok(!precedingRow || value + 1e-9 >= precedingRow[next], diagnostic);
                    assert.ok(next === 0 || value + 1e-9 >= row[next - 1], diagnostic);
                    assert.ok(value >= 0 && value <= 100, diagnostic);
                    row.push(value);
                }
                precedingRow = row;
            }
        }
    }
});

test('relevance only weights this stimulus, including old stored sources and zero-relevance observations', () => {
    const previous = first(65, 'event', { relevance: 0.8 }).state;
    const prior = previous.roots.fear.value;
    const newScore = relevance => turn(previous, [observation('next', 10, 'event', { relevance })]);
    const fullGain = score(newScore(1)) - prior;
    assert.ok(fullGain > 0);
    assertNear(score(newScore(0.1)), prior + 0.1 * fullGain);
    assert.deepEqual(newScore(0).state, previous);
    assert.deepEqual(turn(previous, [observation('zero', 0)]).state, previous);
    const legacy = reduceEmotionTurn(undefined, {
        observations: [{ rootId: 'fear', stimulus: [observation('old', 20, 'event', { relevance: 0.5 })] }],
    });
    const migrated = turn(legacy.state);
    assertNear(score(migrated), score(legacy));
    assertNear(projectEmotionReadings(newScore(0.1).state).roots.fear.value, score(newScore(0.1)));
    assert.equal(newScore(0.1).events[0].relevance, 0.1);
});

test('an extra one-point reminder cannot rearm the aftershock window against a stronger subsequent event', () => {
    for (const initial of [1, 20, 65, 85, 100]) {
        for (const [middleMinute, finalMinute] of [[1, 2], [59, 60], [59, 61], [60, 61], [61, 62], [62, 124]]) {
            const start = first(initial);
            for (const relevance of [0.05, 0.5, 1]) {
                let prior = -1;
                for (const strength of [0, 1, 5, 30, 65, 100]) {
                    const middle = turn(start.state, [observation('middle', strength, 'event', { relevance })], [],
                        { storyMinute: middleMinute, deltaMinutes: middleMinute });
                    const final = turn(middle.state, [observation('next', 30)], [], {
                        storyMinute: finalMinute, deltaMinutes: finalMinute - middleMinute,
                    });
                    assert.ok(score(final) + 1e-9 >= prior,
                        `initial=${initial}, middle=${strength}, minutes=${middleMinute}/${finalMinute}, relevance=${relevance}`);
                    prior = score(final);
                }
            }
        }
    }
});

test('all 24 orderings of four independent facts produce the same readings, sources and event provenance', () => {
    const entries = [5, 15, 38, 65].map((v, i) => observation('line-' + i, v, 'source-' + i));
    const expected = turn(undefined, entries);
    function visit(prefix, rest) {
        if (!rest.length) return assert.deepEqual(turn(undefined, prefix), expected);
        rest.forEach((item, i) => visit([...prefix, item], rest.filter((_, j) => i !== j)));
    }
    visit([], entries);
    assert.ok(score(expected) > score(first(65)));
    assert.ok(score(expected) < 100);
});

test('repair follows the chronology of accepted passages and only reduces the named cause', () => {
    const a = observation('new-event', 65, 'event', { messageRef: 'm8', passageStart: 20 });
    const r = observation('repair-event', 60, 'event', { messageRef: 'm7', passageStart: 50 });
    const other = observation('other', 20, 'another');
    const previous = turn(undefined, [observation('past', 65), other]).state;
    const reopened = turn(previous, [a], [r], { messageOrder: ['m7', 'm8'] });
    const repaired = turn(previous, [a], [r], { messageOrder: ['m8', 'm7'] });
    assert.deepEqual(reopened.events.map(e => e.operation), ['repair', 'stimulus']);
    assert.ok(score(reopened) > score(repaired));
    assert.deepEqual(reopened.state.roots.fear.sources.find(s => s.sourceId === 'another'),
        previous.roots.fear.sources.find(s => s.sourceId === 'another'));
    const earlyRepair = { ...r, messageRef: 'm8', passageStart: 4 };
    assert.deepEqual(turn(previous, [a], [earlyRepair]).events.map(e => e.operation), ['repair', 'stimulus']);
    let prior = Infinity;
    for (let strength = 0; strength <= 100; strength++) {
        const now = score(turn(previous, [], [observation('repair', strength)]));
        assert.ok(now <= prior + 1e-9);
        prior = now;
    }
    const many = turn(undefined, [a, { ...a, evidenceId: 'second-hit' }]);
    const settled = turn(many.state, [], [observation('repair', 100)]);
    const later = turn(settled.state, [observation('mild', 1)], [], { storyMinute: 70, deltaMinutes: 70 });
    assert.ok(score(later) < score(many));
});

test('short lived and repeated incidents fade, a current threat can renew the reaction, rereading it cannot', () => {
    const weak = turn(undefined, Array.from({ length: 20 }, (_, i) => observation('weak-' + i, 5, 's' + i)));
    const threat = first(85);
    assert.ok(score(threat) > score(weak));
    for (const result of [weak, threat]) {
        assert.ok(score(wait(result.state, 1440)) < score(result));
        assert.equal(score(wait(result.state, 365 * 1440)), 0);
    }
    const morning = wait(threat.state, 1440);
    const stillThreatening = observation('the threat has resumed at the door', 60);
    const renewed = turn(morning.state, [stillThreatening], [], { storyMinute: 1440 });
    assert.ok(score(renewed) > score(morning));
    assert.equal(turn(renewed.state, [stillThreatening], [], { storyMinute: 1440 }).events.length, 0);
    assert.ok(score(turn(renewed.state, [], [observation('threat removed', 90)])) < score(renewed));
});

test('time partitions agree across short intervals, epoch boundaries and supported background levels', () => {
    const initial = turn(undefined, Array.from({ length: 20 }, (_, i) => observation('cause-' + i, 5, 's' + i)));
    const strong = first(85);
    for (const prior of [strong, initial]) {
        for (const background of [0, 6]) {
            const opts = { relationBaselines: { fear: background } };
            for (const parts of [[3, 12], [90, 1000, 15], [2000, 100000, 20], [190000, 270000, 65000]]) {
                const once = wait(prior.state, parts.reduce((a, b) => a + b, 0), opts);
                const split = parts.reduce((a, minutes) => wait(a.state, minutes, opts), prior);
                assertNear(score(once), score(split));
            }
            assertNear(score(wait(prior.state, 365 * 1440, opts)), background);
        }
    }
    assert.equal(score(wait(undefined, 365 * 1440, { relationBaselines: { fear: 6 } })), 0);
    const retained = wait(initial.state, 365 * 1440, { relationBaselines: { fear: 6 } });
    assert.equal(score(wait(retained.state, 365 * 1440)), 0);
});

test('elapsed story time without a clock expires the same aftershock window as an explicit clock', () => {
    const stimulus = observation('once', 65);
    const start = clock => turn(undefined, [stimulus], [], { storyMinute: clock });
    const next = (prior, storyMinute, deltaMinutes) => turn(prior.state, [observation('next', 30)], [],
        { storyMinute, deltaMinutes });
    const clock = start(0);
    const relative = start(null);
    for (const minutes of [15, 60, 61, 200]) {
        const explicit = next(clock, minutes, minutes);
        assertNear(score(next(relative, null, minutes)), score(explicit));
        const halfway = wait(relative.state, minutes / 2, { storyMinute: null });
        assertNear(score(next(halfway, null, minutes / 2)), score(explicit));
    }
});

test('prior-turn feedback ages with the original floor, current evidence lands after the elapsed interval', () => {
    const original = observation('original', 65, 'a');
    const current = observation('today', 30, 'b');
    const direct = turn(first(65, 'a').state, [current], [], { storyMinute: 90, deltaMinutes: 90 });
    const fromQueue = turn(undefined, [current], [], { storyMinute: 90, deltaMinutes: 90,
        queuedFeedback: [{ rootId: 'fear', stimulus: [{ ...original, storyMinute: 0 }] }] });
    assertNear(score(direct), score(fromQueue));
    assert.deepEqual(fromQueue.events.map(event => event.phase), ['queuedFeedback', 'currentObservation']);
    assertNear(fromQueue.state.roots.fear.sources.find(source => source.sourceId === 'b').value,
        score(first(30)));
});
