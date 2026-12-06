import { band, p } from '../params/index.js';
import { at, clamp, decay, EPS, pulse } from '../primitives/index.js';
import { spanTierFor } from '../time/index.js';

// E-EMO-ROOT (v2 B.7). 'relief' may receive only qualified, derived feedback.
export const EMOTION_ROOT_IDS = Object.freeze([
    'anger', 'disgust', 'contempt', 'envy', 'sadness', 'disappointment', 'loneliness', 'resignation',
    'fear', 'anxiety', 'joy', 'relief', 'pride', 'hope', 'attraction', 'shame', 'guilt',
]);

const allowedRoots = new Set(EMOTION_ROOT_IDS);
const growthBands = p('P-EMO-01');
const repairBands = p('P-EMO-02');
const halfLives = p('P-EMO-03');
const saturationCuts = [20, 40, 60, 80];
const decayCaps = [10, 30, 60, 85, 100];
const unresolvedBand = band('P-EMO-07');
const unresolvedFloor = at(unresolvedBand, 0.5);
const resolvedThreshold = unresolvedBand[1];
const aftershockBand = band('P-EMO-08');
const aftershockWindow = at(band('P-EMO-09'), 0.5);
const defaultRelevance = p('P-EMO-06');
const maxIterations = p('P-EMO-10');
const combinedCap = p('P-EMO-11');

if (growthBands.length !== saturationCuts.length + 1 || repairBands.length !== growthBands.length
    || halfLives.length !== decayCaps.length || unresolvedFloor >= resolvedThreshold) {
    throw new RangeError('情绪参数档位或未解决地板与规范不匹配');
}

function isText(value) {
    return typeof value === 'string' && Boolean(value.trim());
}

function evidenceCopy(source) {
    const { quote, evidenceId, targetId, messageRef, targetEvidence } = source;
    return {
        quote,
        evidenceId,
        ...(Number.isInteger(source.passageStart) && { passageStart: source.passageStart, passageEnd: source.passageEnd }),
        ...(isText(messageRef) ? { messageRef } : {}),
        ...(isText(targetId) ? { targetId } : {}),
        ...(isText(targetId) && isText(targetEvidence?.quote) && isText(targetEvidence?.messageRef)
            ? { targetEvidence: {
                messageRef: targetEvidence.messageRef,
                quote: targetEvidence.quote,
                ...(isText(targetEvidence.evidenceId) ? { evidenceId: targetEvidence.evidenceId } : {}),
            } }
            : {}),
    };
}

/** R-EMO-09/10/14/15. The 100 exception applies to the relevance-weighted source. */
export function noisyOr(sources) {
    let unaffected = 1;
    for (const { value, relevance = defaultRelevance } of sources) {
        const weighted = clamp(value, 0, 100) * clamp(relevance, 0, 1);
        if (weighted === 100) return 100;
        unaffected *= 1 - weighted / 100;
    }
    return Math.min(100 - 100 * unaffected, combinedCap);
}

export function emotionWeight(strength, relevance = defaultRelevance) {
    return clamp(relevance, 0, 1) * (clamp(strength, 0, 100) / 100) ** p('P-DES-01');
}

function saturatedBand(value, bands) {
    const firstHigher = saturationCuts.findIndex(cut => value < cut);
    return bands[firstHigher < 0 ? saturationCuts.length : firstHigher];
}

function facetDeviation(personality, code) {
    const facet = personality?.facets?.[code];
    if (facet?.enabled === false || facet?.scope === 'conditional' || !['card', 'unknown'].includes(facet?.baselineSource)
        || !Number.isFinite(facet.baseline)) return 0;
    // current is §8.1's baseline + offset. Baseline-only legacy input has zero offset.
    const current = facet.current === undefined ? facet.baseline : facet.current;
    return Number.isFinite(current) ? clamp((current - 50) / 40, -1, 1) : 0;
}

/** One immutable profile for all events in the turn, derived from committed §8.1 facets. */
export function emotionProfileFromPersonality(personality) {
    const sensitivity = facetDeviation(personality, '47');
    const amplitude = facetDeviation(personality, '48');
    const recovery = facetDeviation(personality, '49');
    const reappraisal = facetDeviation(personality, '52');
    const empathy = facetDeviation(personality, '56');
    const growthDeviation = (sensitivity + amplitude) / 2;
    const growthFacets = growthDeviation === 0 ? [] : [
        ...(sensitivity === 0 ? [] : ['47']),
        ...(amplitude === 0 ? [] : ['48']),
    ];
    return {
        growth: at(band('P-EMO-13'), (1 + growthDeviation) / 2),
        halfLife: at(band('P-EMO-12'), (1 - recovery) / 2),
        repair: at(band('P-EMO-14'), (1 + reappraisal) / 2),
        empathy: at(band('P-EMO-15'), (1 + empathy) / 2),
        growthFacets,
    };
}

function copyRoots(previous) {
    const roots = {};
    for (const rootId of EMOTION_ROOT_IDS) {
        const previousSources = previous?.roots?.[rootId]?.sources;
        const seen = new Set();
        const sources = [];
        for (const source of Array.isArray(previousSources) ? previousSources : []) {
            if (!isText(source?.sourceId) || seen.has(source.sourceId) || !Number.isFinite(source.value)
                || source.value < EPS || !isText(source.quote) || !isText(source.evidenceId)
                || (source.relevance !== undefined && !Number.isFinite(source.relevance))) continue;
            seen.add(source.sourceId);
            sources.push({
                sourceId: source.sourceId,
                value: clamp(source.value, 0, 100),
                relevance: clamp(source.relevance ?? defaultRelevance, 0, 1),
                ...evidenceCopy(source),
                resolved: source.resolved === true,
                lastTouchedAbsMinutes: Number.isFinite(source.lastTouchedAbsMinutes) ? source.lastTouchedAbsMinutes : null,
            });
        }
        roots[rootId] = { rootId, value: noisyOr(sources), sources };
    }
    return roots;
}

/** Old summaries can have an aggregate without sources, or sources without a stored aggregate. */
export function projectEmotionReadings(previous) {
    const roots = copyRoots(previous);
    for (const rootId of EMOTION_ROOT_IDS) {
        const stored = previous?.roots?.[rootId];
        if (Number.isFinite(stored?.value)) roots[rootId] = { ...roots[rootId], value: stored.value };
    }
    return { roots };
}

function emotionKey(evidenceId, rootId, sourceId, operation) {
    return JSON.stringify(operation === 'repair'
        ? [evidenceId, rootId, sourceId, operation]
        : [evidenceId, rootId, sourceId]);
}

function aftershockOf(source, minute, k) {
    if (!source) return 1;
    if (minute === null || source.lastTouchedAbsMinutes === null
        || Math.max(0, minute - source.lastTouchedAbsMinutes) <= aftershockWindow) {
        return at(aftershockBand, k);
    }
    return 1;
}

function synchronize(roots, root) {
    root.value = noisyOr(root.sources);
    roots[root.rootId] = root;
    return root.value;
}

function ageRoots(roots, { deltaMinutes, relationBaselines, personalityBaselines, profile }) {
    if (!(deltaMinutes > 0)) return;
    const epoch = spanTierFor(deltaMinutes) === 'epoch';
    const ladder = halfLives.map((minutes, index) => ({ max: decayCaps[index], halfLife: minutes * profile.halfLife }));
    for (const root of Object.values(roots)) {
        const rel = relationBaselines[root.rootId] ?? 0;
        const per = personalityBaselines[root.rootId] ?? 0;
        root.sources = root.sources.filter(source => {
            const floor = Math.max(source.resolved ? 0 : unresolvedFloor, clamp(rel, 0, 100), clamp(per, 0, 100));
            source.value = epoch
                ? Math.min(source.value, floor)
                : decay(source.value, floor, ladder, deltaMinutes, maxIterations);
            return source.value >= EPS;
        });
        synchronize(roots, root);
    }
}

function applyEvent(roots, rootId, operation, observation, run) {
    if (!isText(observation?.sourceId) || !isText(observation.quote) || !isText(observation.evidenceId)
        || !Number.isFinite(observation.strength)) return;
    const rawStrength = run.queued ? observation.strength : Math.trunc(observation.strength);
    const strength = clamp(rawStrength, 0, 100);
    if (strength === 0) return;
    const stimulus = operation === 'stimulus';
    const relevance = observation.relevance === undefined ? defaultRelevance : observation.relevance;
    if (stimulus && (!Number.isFinite(relevance)
        || (rootId === 'relief' && (!run.queued || observation.reliefQualified !== true)))) return;
    const root = roots[rootId] ?? { rootId, value: 0, sources: [] };
    const index = root.sources.findIndex(source => source.sourceId === observation.sourceId);
    const previous = root.sources[index];
    if (!stimulus && !previous) return;
    const key = emotionKey(observation.evidenceId, rootId, observation.sourceId, operation);
    if (run.consumed.has(key)) return;
    const k = strength / 100;
    const priorRootValue = root.value;
    const priorSourceValue = previous?.value ?? 0;

    // Only trusted input preparation may add a modifier bound to this accepted evidence.
    // Current D3 produces ordinary evidence; queued feedback may never use either modifier.
    const modifier = run.queued ? null : observation.modifier;
    const verified = modifier?.evidenceId === observation.evidenceId;
    const causalFacets = stimulus ? [...run.profile.growthFacets] : [];
    let next;
    if (stimulus) {
        const empathic = verified && modifier.kind === 'empathic' && isText(run.characterId)
            && isText(modifier.otherCharacterId) && modifier.otherCharacterId !== run.characterId;
        const empathy = empathic ? run.profile.empathy : 1;
        if (empathy !== 1) causalFacets.push('56');
        const growth = at(saturatedBand(root.value, growthBands), k) * run.profile.growth * empathy;
        // Feedback was earned on the previous turn, so its touch uses the original minute.
        const minute = run.queued
            ? Number.isFinite(observation.storyMinute) ? observation.storyMinute : null
            : run.storyMinute;
        next = {
            sourceId: observation.sourceId,
            value: pulse(priorSourceValue, strength, growth, aftershockOf(previous, minute, k)),
            relevance: clamp(relevance, 0, 1),
            ...evidenceCopy(observation),
            resolved: false,
            lastTouchedAbsMinutes: minute,
        };
    } else {
        const factor = verified && modifier.kind === 'reappraisal' ? run.profile.repair : 1;
        if (factor !== 1) causalFacets.push('52');
        const value = pulse(previous.value, -strength, at(saturatedBand(root.value, repairBands), k) * factor);
        next = { ...previous, value, resolved: previous.resolved || value <= resolvedThreshold };
    }
    if (index < 0) root.sources.push(next);
    else if (next.value < EPS) root.sources.splice(index, 1);
    else root.sources[index] = next;
    const rootValue = synchronize(roots, root);
    run.consumed.add(key);
    run.events.push({
        phase: run.queued ? 'queuedFeedback' : 'currentObservation',
        operation,
        ...(isText(run.characterId) ? { characterId: run.characterId } : {}),
        rootId,
        sourceId: observation.sourceId,
        ...evidenceCopy(observation),
        ...(previous ? { priorEvidenceId: previous.evidenceId } : {}),
        strength,
        relevance: next.relevance,
        previousSourceValue: priorSourceValue,
        sourceValue: next.value,
        previousRootValue: priorRootValue,
        rootValue,
        deltaValue: rootValue - priorRootValue,
        resolved: next.resolved,
        causalFacets,
    });
}

function applyObservations(roots, observations, run) {
    if (!Array.isArray(observations)) return;
    // Within either phase, take each direction in the supplied order and recompute after each event.
    for (const operation of ['stimulus', 'repair']) {
        for (const entry of observations) {
            if (!allowedRoots.has(entry?.rootId) || !Array.isArray(entry[operation])) continue;
            for (const observation of entry[operation]) applyEvent(roots, entry.rootId, operation, observation, run);
        }
    }
}

/**
 * v2 §5 and §12 steps ④–⑤ for one character. D8 provides the prior committed
 * per-character evidence ledger, authorized E9 events and the prior baselines.
 * Accepted current events are the only event deltas usable as user-reply evidence.
 * Returns the next EmotionState and data to commit alongside it, without writes.
 */
export function reduceEmotionTurn(previous, {
    observations = [], queuedFeedback = [], deltaMinutes = 0, storyMinute = null,
    relationBaselines = {}, personalityBaselines = {}, personality, characterId, consumedKeys = [],
} = {}) {
    if (deltaMinutes !== null && (!Number.isFinite(deltaMinutes) || deltaMinutes < 0)) {
        throw new RangeError('情绪时间差须为非负有限数或 null');
    }
    if (storyMinute !== null && !Number.isFinite(storyMinute)) throw new RangeError('剧情时间须为有限数或 null');
    const roots = copyRoots(previous);
    const run = { consumed: new Set(consumedKeys), events: [], profile: emotionProfileFromPersonality(personality), characterId, storyMinute };
    for (const root of Object.values(roots)) {
        for (const source of root.sources) {
            run.consumed.add(emotionKey(source.evidenceId, root.rootId, source.sourceId, 'stimulus'));
        }
    }
    applyObservations(roots, queuedFeedback, { ...run, queued: true });
    ageRoots(roots, { deltaMinutes, relationBaselines, personalityBaselines, profile: run.profile });
    applyObservations(roots, observations, run);
    return { state: { roots }, events: run.events, consumedKeys: [...run.consumed] };
}
