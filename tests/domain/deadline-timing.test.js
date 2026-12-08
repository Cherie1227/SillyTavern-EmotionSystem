import assert from 'node:assert/strict';
import test from 'node:test';
import { createDeadlineTiming, deadlineUrgencyAt } from '../../src/domain/desire/deadline-timing.js';

test('an appointment uses its original clock, remains bounded, and gains more in the last hour than the first', () => {
    const timing = createDeadlineTiming(720, 1020, 10, 70);
    const checkpoints = [720, 780, 840, 900, 960, 1020].map(minute => deadlineUrgencyAt(timing, minute));
    assert.equal(checkpoints[0], 10);
    assert.equal(checkpoints.at(-1), 70);
    let lastIncrease = 0;
    for (let i = 1; i < checkpoints.length; i++) {
        const increase = checkpoints[i] - checkpoints[i - 1];
        assert.ok(increase > lastIncrease);
        lastIncrease = increase;
    }
    assert.equal(deadlineUrgencyAt(timing, 870), 25);
    for (let minute = 720; minute < 870; minute++) deadlineUrgencyAt(timing, minute);
    assert.equal(deadlineUrgencyAt(JSON.parse(JSON.stringify(timing)), 870), 25);
    assert.equal(deadlineUrgencyAt(timing, 1100), 70);
});

test('an unknown, earlier or invalid clock supplies no deadline reading', () => {
    const timing = createDeadlineTiming(720, 1020, 87, 70);
    assert.equal(deadlineUrgencyAt(timing, 990), 87);
    assert.equal(deadlineUrgencyAt(timing, null), null);
    assert.equal(deadlineUrgencyAt(timing, 719), null);
    assert.equal(deadlineUrgencyAt({}, 720), null);
    assert.equal(createDeadlineTiming(null, 1020, 10, 70), null);
    assert.equal(createDeadlineTiming(1020, 1020, 10, 70), null);
});
