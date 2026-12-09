import { p } from '../params/index.js';
import { atStrict, boundedStep, boundsFor, clamp } from '../primitives/index.js';
import { evidenceSpanOk } from '../time/evidence.js';
import { spanTierFor } from '../time/index.js';
import { baselineForAnchor, isDescriptiveFacet, isPersonalityLevel as isLevel, readAnchorValue } from './anchor-values.js';
export { isDescriptiveFacet } from './anchor-values.js';

const volatility = p('P-PER-01');
const activeCodes = Object.keys(volatility).sort();
const tiers = new Set(['core', 'general', 'local']);
const baselineSources = new Set(['card', 'story', 'unknown']);
const interpersonal = new Set([
    '13', '14', '15', '16', '18', '20', '24', '25', '26', '27', '28', '29', '56', '59', '60',
]);
const isText = value => typeof value === 'string' && value.trim().length > 0;

/** Card evidence may refine a story anchor. An unchanged story cannot replace it on each later turn. */
export function missingPersonalityAnchorCodes(previous, source = 'card') {
    return activeCodes.filter(code => {
        const facet = previous?.facets?.[code];
        return facet?.baselineSource !== 'card' && (source !== 'story' || facet?.baselineSource !== 'story');
    });
}

export function personalityParameters(code, stability, direction) {
    if (!Object.hasOwn(volatility, code) || !tiers.has(stability) || ![-1, 1].includes(direction)) return null;
    const k = code === '13' ? volatility[code][direction > 0 ? 'pos' : 'neg'] : volatility[code];
    const thresholds = p('P-PER-04')[stability];
    return {
        k, step: atStrict(p('P-PER-02')[stability], k), maxOffset: p('P-PER-03a')[stability],
        windowMinutes: atStrict(thresholds.windowDays, 1 - k) * 1440,
        minNet: Math.ceil(atStrict(thresholds.minNet, 1 - k)),
        minContexts: Math.ceil(atStrict(thresholds.minContexts, 1 - k)),
    };
}

/** Generic personality input for §9.3.2. D7 applies field whitelists and any matching conditional profile. */
export function relationshipPersonalityAnchor(facet) {
    if (!facet || !Object.hasOwn(volatility, facet.code) || isDescriptiveFacet(facet.code) || facet.level === null || facet.scope === 'conditional'
        || !['card', 'unknown'].includes(facet.baselineSource) || !['core', 'general'].includes(facet.stability)
        || !Number.isFinite(facet.baseline) || !Number.isFinite(facet.current)) return null;
    return {
        baseline: facet.baseline, stability: facet.stability,
        offset: facet.stability === 'core' ? 0 : facet.current - facet.baseline,
    };
}

function restoreFacet(code, previous) {
    const priorLevel = Number.isFinite(previous?.baseline) ? (previous.baseline - 50) / p('P-PER-14') : null;
    const fromAnchor = ['card', 'story'].includes(previous?.baselineSource) && isLevel(priorLevel) ? priorLevel : null;
    const level = previous?.level ?? fromAnchor ?? (code > '29' ? null : code === '13' ? 0 : 1);
    const baseline = isDescriptiveFacet(code) ? null : previous?.baseline ?? baselineForAnchor(code, level);
    const current = isDescriptiveFacet(code) ? null : previous?.current ?? baseline;
    return { ...previous, code, level, baseline, current,
        baselineSource: previous?.baselineSource ?? 'unknown', scope: previous?.scope ?? 'shared',
        stability: previous?.stability ?? 'general', pendingEvidence: [...(previous?.pendingEvidence ?? [])] };
}

/** Complete old sparse profiles without voting, changing the clock, or generating anchors. */
export function restorePersonality(previous) {
    const facets = Object.fromEntries(activeCodes.map(code => [code, restoreFacet(code, previous?.facets?.[code])]));
    return { ...previous, facets };
}

function anchorReference(anchor) {
    return { evidenceId: anchor.evidenceId, quote: anchor.quote,
        ...(isText(anchor.messageRef) && { messageRef: anchor.messageRef }),
        ...(Number.isSafeInteger(anchor.materialIndex) && { materialIndex: anchor.materialIndex }) };
}

function collectAnchors(anchors, characterId, diagnostics, keyFor = anchor => anchor.code) {
    const grouped = new Map();
    for (const anchor of anchors) {
        if ((anchor?.characterId !== undefined && anchor.characterId !== characterId)
            || !Object.hasOwn(volatility, anchor?.code) || !baselineSources.has(anchor.baselineSource)
            || (!isLevel(anchor.level) && anchor.level !== null)
            || (anchor.value !== undefined && !readAnchorValue(anchor, 1))
            || (anchor.stability !== undefined && !tiers.has(anchor.stability))
            || (anchor.scope !== undefined && !['shared', 'conditional'].includes(anchor.scope))
            || !isText(anchor.evidenceId) || !isText(anchor.quote)) continue;
        const key = keyFor(anchor);
        const group = grouped.get(key);
        if (group === null) continue;
        const previous = group?.anchor;
        if (previous && (previous.level !== anchor.level || previous.value !== anchor.value || previous.stability !== anchor.stability
            || previous.baselineSource !== anchor.baselineSource || previous.direction !== anchor.direction
            || (previous.scope ?? 'shared') !== (anchor.scope ?? 'shared'))) {
            grouped.set(key, null);
            diagnostics.push({ code: 'conflicting-personality-anchors', facet: anchor.code });
        } else if (group) {
            if (anchor.evidenceId !== previous.evidenceId) group.support.set(anchor.evidenceId, anchorReference(anchor));
        } else grouped.set(key, { anchor, support: new Map() });
    }
    return new Map([...grouped].filter(([, group]) => group).map(([key, { anchor, support }]) => [key,
        support.size ? { ...anchor, supportingEvidence: [...support.values()] } : anchor]));
}

function initialLevel(anchor) {
    if (anchor.level !== null || anchor.code > '29') return anchor.level;
    return anchor.code === '13' ? 0 : anchor.direction === -1 ? -1 : 1;
}

function applyAnchor(facet, anchor) {
    // Incomplete quotes about an optional trait cannot erase a measured anchor.
    if (anchor.level === null && facet.baselineSource !== 'unknown') return facet;
    if (facet.baselineSource === 'card' && anchor.baselineSource === 'story') return facet;
    const level = initialLevel(anchor);
    const stability = anchor.stability ?? facet.stability;
    const baseline = baselineForAnchor(facet.code, level, anchor.value);
    let current = null;
    if (baseline !== null) {
        const offset = Number.isFinite(facet.current) && Number.isFinite(facet.baseline) ? facet.current - facet.baseline : 0;
        const { lower, upper } = boundsFor(baseline, p('P-PER-03a')[stability]);
        current = clamp(baseline + offset, lower, upper);
    }
    return {
        ...facet, level, baseline, current, stability, scope: anchor.scope ?? 'shared',
        baselineSource: anchor.level === null && anchor.baselineSource !== 'story' ? 'unknown' : anchor.baselineSource,
        anchorEvidence: { ...anchorReference(anchor),
            ...(anchor.supportingEvidence?.length && { supportingEvidence: anchor.supportingEvidence }) },
    };
}

function currentObservations(observations, characterId, diagnostics) {
    const byFact = new Map();
    for (const row of observations) {
        if (!row || (row.characterId !== undefined && row.characterId !== characterId)
            || !Object.hasOwn(volatility, row.code) || isDescriptiveFacet(row.code) || row.targetSpecific === true
            || ![-1, 0, 1].includes(row.direction) || !isText(row.contextId) || row.sourceType !== 'present'
            || !isText(row.evidenceId) || !isText(row.messageRef) || !isText(row.quote)) continue;
        const lineage = Array.isArray(row.lineage) ? row.lineage : [];
        if (lineage.some(entry => entry?.characterId === characterId && (entry.code ?? entry.dimension) === row.code)) continue;
        const previous = byFact.get(row.evidenceId);
        if (previous === null) continue;
        if (previous && (previous.code !== row.code || previous.direction !== row.direction)) {
            diagnostics.push({ code: 'conflicting-personality-fact', evidenceId: row.evidenceId });
            byFact.set(row.evidenceId, null);
        } else if (!previous) byFact.set(row.evidenceId, row);
    }
    return [...byFact.values()].filter(Boolean);
}

function settleEvidence(facet, storyMinute, characterId, facetContinuity) {
    let points = facet.pendingEvidence.filter(row => Number.isFinite(row.absMinutes) && row.absMinutes <= storyMinute);
    if (facetContinuity) {
        points.sort((a, b) => a.absMinutes - b.absMinutes);
        let start = 0;
        for (let i = 1; i < points.length; i++) {
            const tier = spanTierFor(points[i].absMinutes - points[i - 1].absMinutes);
            if (tier === 'gap' || tier === 'epoch') start = i;
        }
        if (start) {
            const currentStart = points[start].absMinutes;
            // Earlier facts remain in their committed floors. They are no longer pending votes.
            facet.pendingEvidence = facet.pendingEvidence.filter(row => !Number.isFinite(row.absMinutes) || row.absMinutes >= currentStart);
            points = points.slice(start);
        }
    }
    const votes = new Map();
    for (const point of points) votes.set(JSON.stringify([point.turnId, point.direction]), point.direction);
    const net = [...votes.values()].reduce((total, direction) => total + direction, 0);
    if (!net || facet.level === null || facet.baseline === null) return null;
    const direction = Math.sign(net);
    const parameters = personalityParameters(facet.code, facet.stability, direction);
    if (Math.abs(net) < parameters.minNet || new Set(points.map(row => row.contextId)).size < parameters.minContexts
        || (interpersonal.has(facet.code) && !points.some(row => row.sourceTag === 'nonUser'))
        || !evidenceSpanOk(points.map(row => ({ minutes: row.absMinutes })), parameters.windowMinutes).ok) return null;
    const from = facet.current;
    const to = boundedStep(from, facet.baseline, parameters.step, parameters.maxOffset, direction);
    const lineage = new Map();
    for (const row of points) {
        for (const item of row.lineage ?? []) lineage.set(JSON.stringify(item), item);
    }
    const source = { module: 'personality', characterId, code: facet.code };
    lineage.set(JSON.stringify(source), source);
    return {
        facet: facet.code, from, to, delta: to - from, direction, tier: facet.stability, k: parameters.k,
        evidenceRefs: points.map(row => ({ turnId: row.turnId, messageRef: row.messageRef, evidenceId: row.evidenceId, quote: row.quote })),
        lineage: [...lineage.values()],
    };
}

/**
 * Reduce accepted per-character anchors and current observations. D8 supplies the same
 * character with each global gap/epoch, including turns with no votes for that character.
 */
export function reducePersonalityTurn(previous, {
    characterId, turnId, storyMinute, deltaMinutes, anchors = [], observations = [], consumedKeys = [],
    reviewedEvidence = [], facetContinuity = false,
}) {
    const diagnostics = [];
    const hasSelector = anchor => anchor?.scope === 'conditional' && (isText(anchor.targetId) || isText(anchor.contextId));
    const acceptedAnchors = collectAnchors(anchors.filter(anchor => !hasSelector(anchor)), characterId, diagnostics);
    const profileKey = item => JSON.stringify([item.code, item.targetId, item.contextId]);
    const profiles = new Map((previous?.relationshipProfiles ?? []).map(profile => [profileKey(profile), profile]));
    const scoped = anchors.filter(anchor => hasSelector(anchor) && anchor.baselineSource === 'card'
        && !(isText(anchor.targetId) && isText(anchor.contextId)) && (isLevel(anchor.level)
            || (anchor.level === null && anchor.code <= '29' && [-1, 1].includes(anchor.direction))));
    for (const [key, anchor] of collectAnchors(scoped, characterId, diagnostics, profileKey)) {
        const directional = anchor.level === null;
        const saved = profiles.get(key);
        if (saved) {
            if (directional && isLevel(saved.level)) continue;
            const sameSource = saved.evidenceId === anchor.evidenceId
                || (saved.sentenceDigest && saved.sentenceDigest === anchor.sentenceDigest);
            const clarifiedDegree = saved.level === null && !directional;
            if (sameSource && !clarifiedDegree) continue;
        }
        profiles.set(key, { ...anchor, baseline: baselineForAnchor(anchor.code, initialLevel(anchor), anchor.value) });
    }
    const consumed = new Set(consumedKeys);
    const hasTurn = isText(turnId) && isText(characterId);
    const spanTier = spanTierFor(Number.isFinite(deltaMinutes) ? deltaMinutes : 0);
    const clockKey = JSON.stringify([characterId, turnId, 'personality-segment']);
    const newSegment = hasTurn && (spanTier === 'gap' || spanTier === 'epoch') && !consumed.has(clockKey);
    if (newSegment) consumed.add(clockKey);

    const { facets } = restorePersonality(previous);
    for (const code of activeCodes) {
        const anchor = acceptedAnchors.get(code);
        if (anchor) facets[code] = applyAnchor(facets[code], anchor);
        if (newSegment) facets[code].pendingEvidence = [];
    }

    const touched = new Set();
    if (hasTurn) {
        const direct = currentObservations(observations, characterId, diagnostics);
        const reviewed = newSegment ? [] : reviewedEvidence.filter(row => row.characterId === characterId
            && row.turnId !== turnId && isText(row.turnId) && isText(row.candidateRef) && isText(row.contextId)
            && isText(row.quote) && isText(row.messageRef) && isText(row.evidenceId)
            && Object.hasOwn(volatility, row.code) && !isDescriptiveFacet(row.code) && [-1, 1].includes(row.direction)
            && !row.lineage?.some(item => item?.characterId === characterId && (item.code ?? item.dimension) === row.code));
        for (const row of [...direct, ...reviewed]) {
            const factKey = [characterId, 'personality-fact', row.evidenceId];
            if (row.candidateRef && consumed.has(JSON.stringify(factKey))) continue;
            const key = JSON.stringify(row.kind === 'emotion' ? [...factKey, row.code] : factKey);
            if (consumed.has(key)) continue;
            consumed.add(key);
            const facet = facets[row.code];
            facet.pendingEvidence.push({
                turnId: row.candidateRef ? row.turnId : turnId, direction: row.direction, contextId: row.contextId,
                sourceType: row.candidateRef ? 'candidate' : row.sourceType,
                ...(row.sourceTag === 'user' || row.sourceTag === 'nonUser' ? { sourceTag: row.sourceTag } : {}),
                evidenceId: row.evidenceId, messageRef: row.messageRef, quote: row.quote,
                absMinutes: row.candidateRef ? (Number.isFinite(row.absMinutes) ? row.absMinutes : null)
                    : Number.isFinite(storyMinute) ? storyMinute : null,
                ...(row.candidateRef && { candidateRef: row.candidateRef }),
                ...(Array.isArray(row.lineage) ? { lineage: [...row.lineage] } : {}),
            });
            touched.add(row.code);
        }
    }
    const changes = [];
    if (Number.isFinite(storyMinute) && Number.isFinite(deltaMinutes) && deltaMinutes >= 0) {
        for (const code of touched) {
            const facet = facets[code];
            const change = settleEvidence(facet, storyMinute, characterId, facetContinuity);
            if (!change) continue;
            facet.current = change.to;
            facet.pendingEvidence = [];
            changes.push(change);
        }
    }
    return { state: { facets, ...(profiles.size && { relationshipProfiles: [...profiles.values()] }) },
        changes, diagnostics, consumedKeys: [...consumed] };
}
