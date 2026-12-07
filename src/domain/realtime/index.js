import { p } from '../params/index.js';
import { atStrict, clamp, decay } from '../primitives/index.js';
import { spanTierFor } from '../time/index.js';
import { CLEAR_PAD_MAGNITUDE, motionReadingLabel, motionReadingValue, padReadingValue } from './scales.js';

const PAD_FIELDS = ['p', 'a', 'd'];
const LOAD_FIELDS = ['stress', 'fatigue'];

export const INITIAL_REALTIME_STATE = Object.freeze({
    pad: Object.freeze({ p: 0, a: 0, d: 0 }),
    motion: 0,
    load: Object.freeze({ stress: 0, fatigue: 0 }),
});

/** Verified readings at the start of the scene, before any new load is applied. */
export function restoreRealtimeOpening(readings) {
    const values = Object.fromEntries(readings.map(({ field, value }) => [field, value]));
    const initial = INITIAL_REALTIME_STATE;
    return { pad: Object.fromEntries(PAD_FIELDS.map(key => [key, clamp(values[key] ?? initial.pad[key], -100, 100)])),
        motion: clamp(values.motion ?? initial.motion, 0, 100),
        load: Object.fromEntries(LOAD_FIELDS.map(key => [key, clamp(values[key] ?? initial.load[key], 0, 100)])) };
}

const padLadder = p('P-VITAL-12').map(({ max, band }) => ({ max, halfLife: atStrict(band, 0.5) }));

export function acceptedLoadAmount(delta) {
    const cause = typeof delta?.cause === 'string' ? delta.cause.trim() : '';
    if (!cause || [...cause].length > 20 || !Number.isFinite(delta.amount)) return undefined;
    return clamp(Math.trunc(delta.amount), -100, 100);
}

function resolvedRecoveryAmount(amount) {
    if (amount === undefined) return 0;
    if (!Number.isFinite(amount) || amount < 0) throw new TypeError('已核实的负荷回落量必须是非负有限数');
    return amount;
}

function agePad(value, elapsed, tier) {
    if (tier === 'epoch') return 0;
    if (tier === 'none' || value === 0) return value;
    return Math.sign(value) * decay(Math.abs(value), 0, padLadder, elapsed, padLadder.length);
}

/**
 * Apply an accepted D3 state observation to a single actor's stored state.
 * elapsed time comes from the story clock. Recovery amounts, when supplied,
 * are already resolved as points at a verified scene or sleep boundary.
 */
export function reduceRealtimeTurn(previous, {
    observation, deltaMinutes = 0, loadEnabled = p('P-LOAD-10'), recovery,
} = {}) {
    const elapsed = deltaMinutes ?? 0;
    const tier = spanTierFor(elapsed);
    const incomingPad = PAD_FIELDS.map(field => padReadingValue(observation?.pad?.[field]));
    const incomingMotion = motionReadingValue(observation?.motion);
    const loadAmounts = LOAD_FIELDS.map(field => loadEnabled
        ? acceptedLoadAmount(observation?.[`${field}Delta`]) : undefined);
    const pad = Object.fromEntries(PAD_FIELDS.map((field, index) => [
        field, incomingPad[index] ?? agePad(clamp(previous?.pad?.[field] ?? INITIAL_REALTIME_STATE.pad[field], -100, 100), elapsed, tier),
    ]));
    const motion = incomingMotion ?? clamp(previous?.motion ?? INITIAL_REALTIME_STATE.motion, 0, 100);
    const load = Object.fromEntries(LOAD_FIELDS.map((field, index) => {
        const oldValue = clamp(previous?.load?.[field] ?? INITIAL_REALTIME_STATE.load[field], 0, 100);
        if (!loadEnabled) return [field, oldValue];
        const recoveryAmount = resolvedRecoveryAmount(recovery?.[field]);
        const aged = clamp(oldValue - recoveryAmount, 0, 100);
        return [field, clamp(aged + (loadAmounts[index] ?? 0), 0, 100)];
    }));
    return { pad, motion, load };
}

// 《实时状态模块》§4.3. These display parameters are independent of persisted state.
export const RESTING_HEART_RATE = 72;
// Mobile calibration selected for the fictional character dashboard.
export function projectCharacterVitals(state = INITIAL_REALTIME_STATE, previousHeartRate) {
    return deriveRealtimeReadings(reduceRealtimeTurn(state), { previousHeartRate, heartRateAlpha: 0.35,
        breathCoefficients: { base: 11, arousal: 0.06, motion: 0.16 } });
}
const heartRange = [42, 180];
// Preserve the seven calibrated targets and interpolate the increase between adjacent readings.
const motionHeartCurve = [[0, 0], [5, 5], [20, 12.5], [45, 21.5], [70, 40], [90, 70], [100, 95]];

function motionHeartDelta(value) {
    const motion = clamp(value, 0, 100);
    const right = motionHeartCurve.findIndex(([anchor]) => motion <= anchor);
    if (right === 0) return 0;
    const [low, lowDelta] = motionHeartCurve[right - 1];
    const [high, highDelta] = motionHeartCurve[right];
    return lowDelta + (highDelta - lowDelta) * ((motion - low) / (high - low));
}

export function heartRateFactors(state) {
    return {
        baseline: RESTING_HEART_RATE,
        arousal: 40 * state.pad.a / 100,
        motion: motionHeartDelta(state.motion),
        load: 15 * state.load.stress / 100,
    };
}

function calculateHeartRate(state, previousHeartRate, alpha) {
    if (!Number.isFinite(alpha) || alpha < 0.25 || alpha > 0.45) {
        throw new RangeError('心率平滑系数超出 P-VITAL-09 的范围');
    }
    const breakdown = heartRateFactors(state);
    const target = Object.values(breakdown).reduce((sum, next) => sum + next, 0);
    const previous = clamp(previousHeartRate ?? RESTING_HEART_RATE, ...heartRange);
    return { bpm: clamp(previous + (target - previous) * alpha, ...heartRange), breakdown };
}

/**
 * Panel-only projection. Callers supply selected calibration values and a
 * preceding session reading; none of these display values belong in storage.
 */
export function deriveRealtimeReadings(state, {
    previousHeartRate, heartRateAlpha, breathCoefficients,
} = {}) {
    if (state == null) return null;
    const { p: pleasure, a: arousal, d: control } = state.pad;
    let complexion = '如常';
    let fingertips = '如常';
    if (arousal >= CLEAR_PAD_MAGNITUDE) {
        if (pleasure >= CLEAR_PAD_MAGNITUDE) complexion = '泛红';
        if (pleasure <= -CLEAR_PAD_MAGNITUDE) complexion = '苍白';
        if (control <= -CLEAR_PAD_MAGNITUDE) fingertips = '发凉';
        else if (control >= CLEAR_PAD_MAGNITUDE && pleasure >= CLEAR_PAD_MAGNITUDE) fingertips = '温热';
    }
    const readings = { energy: 100 - state.load.fatigue, motion: motionReadingLabel(state.motion), complexion, fingertips };
    if (heartRateAlpha !== undefined) {
        readings.heartRate = calculateHeartRate(state, previousHeartRate, heartRateAlpha);
    }
    if (breathCoefficients !== undefined) {
        const { base, arousal, motion } = breathCoefficients;
        if (![base, arousal, motion].every(value => Number.isFinite(value) && value >= 0)) {
            throw new TypeError('呼吸折算参数须为非负有限数');
        }
        readings.breath = base + arousal * (state.pad.a + 100) + motion * state.motion;
    }
    return readings;
}
