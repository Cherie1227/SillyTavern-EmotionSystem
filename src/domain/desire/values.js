import { p } from '../params/index.js';
import { bandOf } from '../bands/index.js';
import { atStrict, clamp, decay, ratio } from '../primitives/index.js';
import { spanTierFor } from '../time/index.js';
import { hasPendingDeadline, opportunityClosed } from './opportunity.js';
import { CURRENT_DESIRE_TIMING_VERSION } from './deadline-timing.js';
import { pendingOpportunityPlan } from './opportunity-plan.js';

const baseUrgencyBands = p('P-DES-04');
const urgencyDecayBands = p('P-DES-07').map(({ max, band }) => ({
    max, halfLife: atStrict(band, 0.5),
}));
const decidedResponses = new Set(['acted', 'restrained', 'deferred']);

/** Keep the per-turn injection decision without storing the instantaneous impulse. */
export function desirePresentation(desire, projection) {
    if (!projection || !Object.hasOwn(projection, 'impulse')) return projection;
    const intensity = Math.max(desire?.urgency, projection.impulse);
    const { id, window, rankScore, desireTimingVersion } = projection;
    const presentation = { id, window, rankScore, ...(desireTimingVersion === CURRENT_DESIRE_TIMING_VERSION && { desireTimingVersion }) };
    if (!Number.isFinite(intensity)) return presentation;
    const qualifying = window === 'background' ? Math.max(desire.drive, intensity) : intensity;
    return { ...presentation, intensityLabel: intensity === 100 ? '满值' : bandOf('seven', intensity).text,
        meetsThreshold: qualifying >= p('P-INJ-11') };
}

export function urgencyFloor() {
    return atStrict(p('P-DES-06'), 0.5);
}

export function updateDrive(drive, strength, direction) {
    const amount = clamp(strength, 0, 100);
    return ratio(drive, atStrict(p('P-DES-03'), amount / 100), amount, direction);
}

// P-DES-04 interpolates across the drive interval of the selected right-closed band.
export function baseUrgencyFor(drive) {
    const value = clamp(drive, 0, 100);
    let lower = 0;
    for (const { max, band } of baseUrgencyBands) {
        if (value <= max) return atStrict(band, (value - lower) / (max - lower));
        lower = max;
    }
    throw new RangeError('基础紧迫度分档未覆盖欲望值域');
}

export function composeUrgency(urgency, base, activation) {
    const current = clamp(urgency, 0, 100);
    const baseline = clamp(base, 0, 100);
    const net = clamp(activation, 0, 1);
    const target = net >= p('P-DES-02') ? baseline + (100 - baseline) * 0.5 * net : baseline;
    return Math.max(current, target);
}

/** Apply once when a new drive event or paired emotion event was accepted. */
export function updateUrgency(urgency, drive, activation) {
    return composeUrgency(urgency, Math.max(urgencyFloor(), baseUrgencyFor(drive)), activation);
}

export function computeImpulse(activation, readiness = p('P-DES-05')) {
    return 100 * clamp(activation, 0, 1) * clamp(readiness, 0, 1);
}

/** Age the previous active record once. A failed or missing observation never supplies silence. */
export function ageDesire(desire, { deltaMinutes, observationComplete = false, relatedEvidence = false } = {}) {
    if (desire.lifecycle !== 'active') return { ...desire };
    const urgencyCue = observationComplete && !relatedEvidence ? 'fading' : desire.urgencyCue;
    const tier = spanTierFor(deltaMinutes ?? 0);
    if (tier === 'none') return { ...desire, urgencyCue };

    const floor = urgencyFloor();
    let urgency = desire.urgency;
    if (tier === 'epoch') {
        urgency = Math.min(urgency, floor);
    } else if (urgencyCue === 'fading') {
        urgency = decay(urgency, floor, urgencyDecayBands, deltaMinutes, p('P-DES-08'));
    }
    return { ...desire, urgency, urgencyCue };
}

export function responded(response) {
    return decidedResponses.has(response);
}

/** Older snapshots can retain an outcome in response even though a decision was recorded. */
export function waitingForOpening(motivation) {
    return responded(motivation?.response) || (motivation?.response === 'unmet'
        && Boolean(motivation.lastActionEvidence) && Boolean(motivation.lastOutcomeEvidence));
}

export function decideWindow(desire, impulse, desireTimingVersion) {
    if (desire.lifecycle !== 'active') return 'inactive';
    const timedRules = desireTimingVersion === CURRENT_DESIRE_TIMING_VERSION;
    const decided = timedRules ? waitingForOpening(desire.motivation) : responded(desire.motivation?.response);
    if (opportunityClosed(desire.motivation) || (decided && desire.motivation?.lastOutcomeScope === 'step')
        || (timedRules && (hasPendingDeadline(desire) || pendingOpportunityPlan(desire.motivation)))) return 'waiting';
    const urgency = clamp(desire.urgency, 0, 100);
    const immediate = clamp(impulse, 0, 100);
    if (urgency === 100 || immediate === 100) return decided ? 'waiting' : 'forced';
    if (desire.drive < p('P-ACT-03')) return 'inactive';
    if (decided) return 'waiting';
    if (immediate > p('P-ACT-02')) return 'impulse';
    if (urgency > p('P-ACT-01a')) return 'now';
    if (urgency > p('P-ACT-01b')) return 'scene';
    if (urgency > p('P-ACT-01c')) return 'next';
    return 'background';
}
