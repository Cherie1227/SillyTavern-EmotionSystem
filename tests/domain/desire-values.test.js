import assert from 'node:assert/strict';
import { assertNear } from '../support/numeric.js';
import test from 'node:test';

import {
    ageDesire, baseUrgencyFor, composeUrgency, computeImpulse, decideWindow, responded,
    updateDrive, updateUrgency, urgencyFloor,
} from '../../src/domain/desire/values.js';

const activeDesire = (overrides = {}) => ({
    lifecycle: 'active', drive: 58, urgency: 50, frustration: 30, urgencyCue: 'steady',
    motivation: { response: 'unmet' }, ...overrides,
});

test('T-DES-01/02｜紧迫度按区间插值，情绪最多推过剩余空间的一半（R-DES-03、R-DES-05）', () => {
    const points = [[0, 0], [10, 7.5], [20, 15], [30, 25], [40, 35], [58, 50], [70, 60], [85, 72.5], [100, 85]];
    for (const [drive, base] of points) assertNear(baseUrgencyFor(drive), base);

    assert.equal(urgencyFloor(), 10);
    assert.equal(updateUrgency(0, 0, 0), 10);
    assertNear(updateUrgency(0, 58, 1), 75);
    assertNear(updateUrgency(0, 100, 1), 92.5);
    for (let base = 0; base <= 100; base++) {
        for (let percent = 0; percent <= 100; percent++) {
            assert.ok(composeUrgency(0, base, percent / 100) <= base + (100 - base) * 0.5);
        }
    }
});

test('T-DES-20/21b｜净激活从 0.25 起参与，合成保留更高的原紧迫度（R-DES-05、R-EMO-13）', () => {
    assertNear(updateUrgency(10, 58, 0.249), 50);
    assertNear(updateUrgency(10, 58, 0.25), 56.25);
    assert.equal(updateUrgency(95, 58, 0.249), 95);
    assert.equal(updateUrgency(95, 58, 0.25), 95);
});

test('执着按当前值到对应边界的比例变化（R-NUM-06、R-DES-03）', () => {
    assertNear(updateDrive(40, 50, 1), 52);
    assertNear(updateDrive(40, 50, -1), 32);
    assert.equal(updateDrive(40, 100, 0), 40);
    assert.equal(updateDrive(40, 0, 1), 40);
    assert.equal(updateDrive(100, 100, 1), 100);
    assert.equal(updateDrive(0, 100, -1), 0);
});

test('T-DES-03/04/05｜只有已确认的沉默产生 fading，时间不改变执着和挫败（R-DES-04、R-DES-07、R-DES-08）', () => {
    const options = { deltaMinutes: 90 };
    const unobserved = Object.freeze(activeDesire({ urgencyCue: 'rising' }));
    assert.deepEqual(ageDesire(unobserved, options), unobserved);
    assert.deepEqual(ageDesire(unobserved, { ...options, observationComplete: false }), unobserved);
    assert.deepEqual(ageDesire(unobserved, { ...options, observationComplete: true, relatedEvidence: true }), unobserved);

    for (const aged of [ageDesire(unobserved, { ...options, observationComplete: true }),
        ageDesire(activeDesire({ urgencyCue: 'fading' }), options)]) {
        const { urgency, ...rest } = aged;
        assertNear(urgency, 30);
        assert.deepEqual({ ...rest, urgency: unobserved.urgency }, { ...unobserved, urgencyCue: 'fading' });
    }
    assert.deepEqual(ageDesire(unobserved, { observationComplete: true }), { ...unobserved, urgencyCue: 'fading' });
    assert.deepEqual(ageDesire(unobserved, { deltaMinutes: -1 }), unobserved);
});

test('T-DES-05/06/08｜衰减分档使用右闭边界，长跨度独立结算存量（R-DES-08、R-DES-13）', () => {
    const decayOneMinute = [[20, 45], [21, 90], [50, 90], [51, 180], [80, 180], [81, 360], [90, 360]];
    for (const [urgency, halfLife] of decayOneMinute) {
        const aged = ageDesire(activeDesire({ urgency, urgencyCue: 'fading' }), { deltaMinutes: 1 });
        assertNear(aged.urgency, 10 + (urgency - 10) * 2 ** (-1 / halfLife));
    }

    const fading = activeDesire({ urgency: 90, urgencyCue: 'fading' });
    const aged = ageDesire(fading, { deltaMinutes: 4320 });
    assert.ok(aged.urgency >= 10 && aged.urgency < 90);
    assert.deepEqual(ageDesire(fading, { deltaMinutes: 4321 }), { ...fading, urgency: 10 });
    const renewing = activeDesire({ urgency: 90, urgencyCue: 'rising' });
    const newEvidence = { observationComplete: true, relatedEvidence: true };
    assert.deepEqual(ageDesire(renewing, { ...newEvidence, deltaMinutes: 4320 }), renewing);
    const prior = ageDesire(renewing, { ...newEvidence, deltaMinutes: 4321 });
    assert.deepEqual(prior, { ...renewing, urgency: 10 });
    assertNear(updateUrgency(prior.urgency, prior.drive, 1), 75);

    const dormant = activeDesire({ lifecycle: 'dormant' });
    assert.deepEqual(ageDesire(dormant, { deltaMinutes: 4321, observationComplete: true }), dormant);
});

test('T-DES-15｜冲动只取净激活与机会就绪度的乘积（R-DES-03、R-DES-06）', () => {
    assert.equal(computeImpulse(1), 0);
    assertNear(computeImpulse(0.5, 0.5), 25);
    assert.equal(computeImpulse(1, 1), 100);
    const impulse = computeImpulse(0, 1);
    assert.equal(impulse, 0);
    assert.equal(decideWindow(activeDesire({ drive: 80, urgency: 10 }), impulse), 'background');
});

test('T-ACT-01/03/06/07｜满值已决策等待回应，满值未决策要求行动（R-ACT-02、R-ACT-03、R-ACT-06）', () => {
    const decided = activeDesire({ drive: 0, urgency: 100, motivation: { response: 'acted' } });
    assert.equal(decideWindow(decided, 0), 'waiting');
    assert.equal(decideWindow({ ...decided, urgency: 10 }, 100), 'waiting');
    assert.equal(decideWindow({ ...decided, motivation: { response: 'none' } }, 0), 'forced');
    assert.equal(decideWindow({ ...decided, lifecycle: 'dormant' }, 100), 'inactive');
    assert.equal(decideWindow({ ...decided, lifecycle: 'abandoned' }, 100), 'inactive');
    assert.equal(decideWindow({ ...decided, urgency: 90 }, 99), 'inactive');
    for (const response of ['acted', 'restrained', 'deferred']) {
        assert.equal(responded(response), true);
        assert.equal(decideWindow(activeDesire({ drive: 10, urgency: 90, motivation: { response } }), 99), 'waiting');
    }
    assert.equal(responded('unmet'), false);
    assert.equal(decideWindow(activeDesire({ drive: 10, urgency: 90 }), 99), 'impulse');
});

test('T-ACT-02｜数值扫描覆盖每个决策档位的严格边界（R-ACT-02、R-ACT-04）', () => {
    const tiers = ['background', 'next', 'scene', 'now', 'forced'];
    const counts = { background: 0, next: 0, scene: 0, now: 0, forced: 0 };
    let previous = 0;
    for (let urgency = 0; urgency <= 100; urgency++) {
        const window = decideWindow(activeDesire({ urgency }), 80);
        const tier = tiers.indexOf(window);
        assert.ok(tier >= previous);
        counts[window]++;
        previous = tier;
    }
    assert.deepEqual(counts, { background: 31, next: 30, scene: 20, now: 19, forced: 1 });
    assert.equal(decideWindow(activeDesire({ drive: 9.999 }), 80.001), 'inactive');
    assert.equal(decideWindow(activeDesire({ drive: 10 }), 80), 'next');
    assert.equal(decideWindow(activeDesire({ drive: 10 }), 80.001), 'impulse');
});
