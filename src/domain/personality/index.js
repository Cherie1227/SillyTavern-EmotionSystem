import { p } from '../params/index.js';
import { atStrict, boundedStep, boundsFor, clamp } from '../primitives/index.js';
import { evidenceSpanOk } from '../time/evidence.js';
import { spanTierFor } from '../time/index.js';
import { baselineForAnchor, isDescriptiveFacet, isPersonalityLevel as isLevel, personalityScoreRange, readAnchorValue } from './anchor-values.js';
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
        return facet?.precision === 'direction' || facet?.readingReview?.length
            || (facet?.baselineSource !== 'card' && (source !== 'story' || facet?.baselineSource !== 'story'));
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

function restoreFacet(code, previous, referenceVersion) {
    if (!previous && referenceVersion===1 && !isDescriptiveFacet(code)) {
        return { code, level:null, baseline:50, current:50, referenceOnly:true,
            baselineSource:'unknown', scope:'shared', stability:'general',pendingEvidence:[] };
    }
    const priorLevel = Number.isFinite(previous?.baseline) ? (previous.baseline - 50) / p('P-PER-14') : null;
    const fromAnchor = ['card', 'story'].includes(previous?.baselineSource) && isLevel(priorLevel) ? priorLevel : null;
    const level = previous?.referenceOnly || previous?.readingVersion >= 3 ? previous.level
        : previous?.level ?? fromAnchor ?? (code > '29' ? null : code === '13' ? 0 : 1);
    const baseline = isDescriptiveFacet(code) ? null : previous?.baseline ?? baselineForAnchor(code, level);
    const current = isDescriptiveFacet(code) ? null : previous?.current ?? baseline;
    return { ...previous, code, level, baseline, current,
        baselineSource: previous?.baselineSource ?? 'unknown', scope: previous?.scope ?? 'shared',
        stability: previous?.stability ?? 'general', pendingEvidence: [...(previous?.pendingEvidence ?? [])] };
}

/** Complete old sparse profiles without voting, changing the clock, or generating anchors. */
export function restorePersonality(previous, referenceVersion = previous?.referenceVersion) {
    const facets = Object.fromEntries(activeCodes.map(code => [code, restoreFacet(code, previous?.facets?.[code], referenceVersion)]));
    return { ...previous, facets, ...(referenceVersion===1 && {referenceVersion}) };
}

function containsReviewedStoryFact(stored, anchor) {
    if (!stored) return false;
    return [stored, ...(Array.isArray(stored.supportingEvidence) ? stored.supportingEvidence : []),
        ...(Array.isArray(stored.readingReview) ? stored.readingReview : [])].some(item => {
        if (!item || item.baselineSource !== 'story') return false;
        if (isText(item.evidenceId) && item.evidenceId === anchor.evidenceId) return true;
        const oldFact=item.basis?.factQuote, newFact=anchor.basis?.factQuote;
        return isText(item.messageRef) && item.messageRef === anchor.messageRef && item.quote === anchor.quote &&
            isText(oldFact) && isText(newFact) && (oldFact.includes(newFact) || newFact.includes(oldFact));
    });
}

function anchorReference(anchor) {
    return { evidenceId: anchor.evidenceId, quote: anchor.quote,
        ...(anchor.readingVersion >= 3 && { basis: anchor.basis, level: anchor.level, baselineSource: anchor.baselineSource, stability: anchor.stability,
            ...(anchor.direction !== undefined && { direction: anchor.direction }),
            ...(anchor.value !== undefined && { value: anchor.value, scoreReason: anchor.scoreReason, scoreQuote: anchor.scoreQuote }) }),
        ...(isText(anchor.messageRef) && { messageRef: anchor.messageRef }),
        ...(Number.isSafeInteger(anchor.materialIndex) && { materialIndex: anchor.materialIndex }) };
}

function reconcileReadings(rows) {
    const byClaim = new Map();
    for (const row of rows) {
        const claim = [row.evidenceId, row.baselineSource, row.stability, row.level, row.direction, row.value];
        byClaim.set(JSON.stringify(claim), row);
    }
    const unique = [...byClaim].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, row]) => row);
    const card = unique.filter(row => row.baselineSource === 'card');
    const cardSigns = new Set(card.map(row => row.level == null ? row.direction : Math.sign(row.level)));
    const corroboratedStory = card.length && card.every(row => row.precision === 'direction') && cardSigns.size === 1
        ? unique.filter(row => row.baselineSource === 'story' && isLevel(row.level) && cardSigns.has(Math.sign(row.level))) : [];
    const candidates = corroboratedStory.length ? corroboratedStory : card.length ? card : unique;
    const references = unique.map(anchorReference);
    const measured = candidates.filter(row => isLevel(row.level));
    const degrees = measured.map(row => row.level);
    const directions = new Set(candidates.map(row => row.level === null ? row.direction : Math.sign(row.level)));
    const descriptive = isDescriptiveFacet(candidates[0].code);
    if (!descriptive && directions.size > 1) {
        return { ...candidates[0], readingReview: references };
    }
    const strongestCommonDegree = degrees.length ? degrees.reduce((a, b) => Math.abs(a) <= Math.abs(b) ? a : b) : null;
    const primary = candidates.find(row => row.level === strongestCommonDegree) ?? candidates[0];
    const stabilityDisputed = new Set(candidates.map(row => row.stability)).size > 1;
    const result = { ...primary, ...(stabilityDisputed && { stabilityDisputed }), supportingEvidence: unique.filter(row => row !== primary).map(anchorReference) };
    if (descriptive || !measured.length) return result;
    const differentDegrees = new Set(degrees).size > 1;
    if (differentDegrees || new Set(measured.map(row => row.value)).size > 1) {
        delete result.value;
        delete result.scoreReason;
        delete result.scoreQuote;
        const ends = degrees.flatMap(personalityScoreRange);
        return { ...result, precision: differentDegrees ? 'degree-range' : 'band', range: [Math.min(...ends), Math.max(...ends)] };
    }
    return result;
}

function collectAnchors(anchors, characterId, diagnostics, keyFor = anchor => anchor.code) {
    const grouped = new Map();
    const measured = new Map();
    for (const anchor of anchors) {
        if ((anchor?.characterId !== undefined && anchor.characterId !== characterId)
            || !Object.hasOwn(volatility, anchor?.code) || !baselineSources.has(anchor.baselineSource)
            || (!isLevel(anchor.level) && anchor.level !== null)
            || ((anchor.readingVersion >= 3 || anchor.value !== undefined) && !readAnchorValue(anchor, anchor.readingVersion ?? 1))
            || (anchor.stability !== undefined && !tiers.has(anchor.stability))
            || (anchor.scope !== undefined && !['shared', 'conditional'].includes(anchor.scope))
            || !isText(anchor.evidenceId) || !isText(anchor.quote)) continue;
        const key = keyFor(anchor);
        if (anchor.readingVersion >= 3) {
            if (!measured.has(key)) measured.set(key, []);
            measured.get(key).push(anchor);
            continue;
        }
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
    const result = new Map([...grouped].filter(([, group]) => group).map(([key, { anchor, support }]) => [key,
        support.size ? { ...anchor, supportingEvidence: [...support.values()] } : anchor]));
    for (const [key, items] of measured) {
        const anchor = reconcileReadings(items);
        if (anchor.readingReview) diagnostics.push({ code: 'conflicting-personality-anchors', facet: anchor.code });
        result.set(key, anchor);
    }
    return result;
}

function initialLevel(anchor) {
    if (anchor.level !== null || anchor.code > '29') return anchor.level;
    return anchor.code === '13' ? 0 : anchor.direction === -1 ? -1 : 1;
}

function sameEstimate(previous, anchor) {
    if (anchor.readingVersion !== 4 || previous?.readingVersion !== 4
        || previous.precision !== 'estimate' || !['estimate', 'band'].includes(anchor.precision)
        || previous.level !== anchor.level || previous.baselineSource !== anchor.baselineSource
        || previous.stability !== anchor.stability || previous.readingReview || anchor.readingReview
        || previous.stabilityDisputed || anchor.stabilityDisputed) return false;
    const ids = row => new Set([row, ...(row.supportingEvidence ?? [])].map(item => item.evidenceId));
    const oldIds = ids(previous.anchorEvidence ?? previous), newIds = ids(anchor);
    return oldIds.size === newIds.size && [...oldIds].every(id => id && newIds.has(id));
}

function applyAnchor(facet, anchor) {
    if (anchor.readingReview) return { ...facet, readingReview: anchor.readingReview };
    // Incomplete quotes about an optional trait cannot erase a measured anchor.
    if (anchor.level === null && facet.baselineSource !== 'unknown' && facet.precision !== 'direction'
        && !isDescriptiveFacet(facet.code)) return facet;
    if (facet.baselineSource === 'card' && anchor.baselineSource === 'story') return facet;
    if (sameEstimate(facet, anchor)) return facet;
    let level = facet.referenceOnly ? anchor.level : initialLevel(anchor);
    const stability = anchor.stabilityDisputed ? facet.stability : anchor.stability ?? facet.stability;
    let baseline = baselineForAnchor(facet.code, level, anchor.value);
    if (anchor.readingVersion >= 3 && anchor.value === undefined && anchor.range && facet.anchorEvidence
        && facet.precision !== 'direction' && facet.baselineSource === anchor.baselineSource && isLevel(facet.level)
        && facet.baseline >= anchor.range[0] && facet.baseline <= anchor.range[1]) {
        baseline = facet.baseline;
        level = facet.level;
    }
    let current = null;
    if (baseline !== null) {
        const offset = Number.isFinite(facet.current) && Number.isFinite(facet.baseline) ? facet.current - facet.baseline : 0;
        const { lower, upper } = boundsFor(baseline, p('P-PER-03a')[stability]);
        current = clamp(baseline + offset, lower, upper);
    }
    const { readingReview: previousReview, stabilityDisputed: previousStabilityReview, ...prior } = facet;
    return {
        ...prior, level, baseline, current, stability,
        ...(facet.referenceOnly && level!==null && {referenceOnly:false, pendingEvidence:[]}),
        scope: anchor.scope ?? 'shared',
        ...(anchor.readingVersion >= 3 && { readingVersion: anchor.readingVersion, precision: anchor.precision, ...(anchor.stabilityDisputed && {stabilityDisputed:true}),
            range: anchor.range ?? null, direction: anchor.level === null ? anchor.direction ?? null : Math.sign(anchor.level) }),
        baselineSource: anchor.level === null && anchor.baselineSource !== 'story' && !isDescriptiveFacet(anchor.code) ? 'unknown' : anchor.baselineSource,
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

function eligibleEvidence(facet, storyMinute, facetContinuity) {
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
    if (!net || facet.baseline === null) return null;
    const direction = Math.sign(net);
    const parameters = personalityParameters(facet.code, facet.stability, direction);
    if (Math.abs(net) < parameters.minNet || new Set(points.map(row => row.contextId)).size < parameters.minContexts
        || (interpersonal.has(facet.code) && !points.some(row => row.sourceTag === 'nonUser'))
        || !evidenceSpanOk(points.map(row => ({ minutes: row.absMinutes })), parameters.windowMinutes).ok) return null;
    return {direction,parameters,points};
}

// Direction votes trigger a semantic check in the next ordinary request.
// They never supply the initial score themselves. Only the active player's
// verified non-player messages from this actor can be reused.
export function pendingInitials(profile, playerId, minute) {
    if (profile?.referenceVersion!==1 || !playerId) return [];
    const tasks=[];
    for (const facet of Object.values(profile.facets)) {
        if (!facet.referenceOnly || facet.readingReview?.length || facet.code==='44') continue;
        const points=facet.pendingEvidence.filter(p=>p.playerId===playerId && p.sourceType==='present'
            && p.direction && isText(p.quote) && isText(p.messageRef)
            && (!Number.isFinite(minute) || !Number.isFinite(p.absMinutes) || p.absMinutes<=minute));
        if (!points.length) continue;
        // A first estimate needs independent situations, not the time needed to
        // move an established trait. A repeated line cannot create another vote.
        const seen=new Set(), votes=new Map(), unique=[];
        for (const p of points) {
            const key=JSON.stringify([p.quote.trim(),p.direction]);
            if (seen.has(key)) continue;
            seen.add(key);
            unique.push(p);
            votes.set(JSON.stringify([p.turnId,p.direction]),p.direction);
        }
        if (unique.at(-1).evidenceId===facet.reviewedThrough) continue;
        const net=[...votes.values()].reduce((sum,d)=>sum+d,0);
        const direction=Math.sign(net);
        if (!direction || (facet.direction && direction!==facet.direction)) continue;
        const {minNet,minContexts}=personalityParameters(facet.code,facet.stability,direction);
        const supporting=unique.filter(p=>p.direction===direction);
        const minTurns=Math.max(2,minNet);
        const needsNonUser=interpersonal.has(facet.code);
        if (Math.abs(net)<minTurns || new Set(supporting.map(p=>p.contextId)).size<minContexts
            || (needsNonUser && !supporting.some(p=>p.sourceTag==='nonUser'))) continue;
        tasks.push({code:facet.code,direction,minTurns,minContexts,needsNonUser,through:unique.at(-1).evidenceId,
            rows:unique.map(({turnId,evidenceId,messageRef,contextId,quote,direction,sourceTag},i)=>
                ({id:i+1,turnId,evidenceId,messageRef,contextId,quote,direction,sourceTag}))});
    }
    return tasks;
}

function settleEvidence(facet, storyMinute, characterId, facetContinuity) {
    const eligible=eligibleEvidence(facet,storyMinute,facetContinuity);
    if (!eligible || facet.level===null || facet.referenceOnly) return null;
    const {direction,parameters,points}=eligible;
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
    reviewedEvidence = [], facetContinuity = false, cardKey, noEvidenceCodes = [],
    referenceVersion = previous?.referenceVersion, review, playerId, backfill = [],
}) {
    const diagnostics = [];
    const hasSelector = anchor => anchor?.scope === 'conditional' && (isText(anchor.targetId) || isText(anchor.contextId) || isText(anchor.stageQuote));
    const acceptedAnchors = collectAnchors(anchors.filter(anchor => !hasSelector(anchor)), characterId, diagnostics);
    const profileKey = item => JSON.stringify([item.code, item.targetId, item.contextId, item.stageQuote]);
    const profiles = new Map((previous?.relationshipProfiles ?? []).map(profile => [profileKey(profile), profile]));
    const qualified = new Map((previous?.conditionalEvidence ?? []).map(profile => [profileKey(profile), profile]));
    const scoped = anchors.filter(anchor => hasSelector(anchor) && (anchor.readingVersion >= 3 || (anchor.baselineSource === 'card'
        && !(isText(anchor.targetId) && isText(anchor.contextId)) && (isLevel(anchor.level)
            || (anchor.level === null && anchor.code <= '29' && [-1, 1].includes(anchor.direction))))));
    for (const [key, anchor] of collectAnchors(scoped, characterId, diagnostics, profileKey)) {
        if (anchor.readingVersion >= 3 && (anchor.readingReview || anchor.stabilityDisputed || anchor.baselineSource === 'story' || anchor.stageQuote || anchor.conditionEvidence?.qualifierQuotes?.length
            || (anchor.targetId && anchor.contextId) || (anchor.level === null && anchor.code > '29'))) {
            if (anchor.conditionEvidence?.scopeCheck === 'historical-fact') {
                const existing = [...qualified.values(), ...profiles.values()].filter(row => row.code === anchor.code);
                const shared = previous?.facets?.[anchor.code];
                if (qualified.has(key) || profiles.has(key) || containsReviewedStoryFact(shared?.anchorEvidence, anchor) ||
                    (Array.isArray(shared?.readingReview) && shared.readingReview.some(item => containsReviewedStoryFact(item,anchor))) ||
                    containsReviewedStoryFact(acceptedAnchors.get(anchor.code),anchor) ||
                    existing.some(row => containsReviewedStoryFact(row,anchor))) continue;
            }
            if (sameEstimate(qualified.get(key), anchor)) continue;
            qualified.set(key, { ...anchor, baseline: anchor.readingReview ? null : baselineForAnchor(anchor.code, initialLevel(anchor), anchor.value) });
            continue;
        }
        const directional = anchor.level === null;
        const saved = profiles.get(key);
        if (anchor.readingVersion >= 3 && qualified.get(key)?.baselineSource === 'card') qualified.delete(key);
        if (saved) {
            if (sameEstimate(saved, anchor)) continue;
            if (directional && isLevel(saved.level)) continue;
            const sameSource = saved.evidenceId === anchor.evidenceId
                || (saved.sentenceDigest && saved.sentenceDigest === anchor.sentenceDigest);
            const clarifiedDegree = saved.level === null && !directional;
            if (sameSource && !clarifiedDegree && !(anchor.readingVersion >= 3)) continue;
        }
        profiles.set(key, { ...anchor, baseline: baselineForAnchor(anchor.code, initialLevel(anchor), anchor.value) });
    }
    const consumed = new Set(consumedKeys);
    const hasTurn = isText(turnId) && isText(characterId);
    const spanTier = spanTierFor(Number.isFinite(deltaMinutes) ? deltaMinutes : 0);
    const clockKey = JSON.stringify([characterId, turnId, 'personality-segment']);
    const newSegment = hasTurn && (spanTier === 'gap' || spanTier === 'epoch') && !consumed.has(clockKey);
    if (newSegment) consumed.add(clockKey);

    const { facets } = restorePersonality(previous,referenceVersion);
    for (const code of activeCodes) {
        const anchor = acceptedAnchors.get(code);
        if (anchor) facets[code] = applyAnchor(facets[code], anchor);
        if (review?.[code] && referenceVersion===1) facets[code].reviewState=review[code];
        if (newSegment) facets[code].pendingEvidence = [];
    }
    for (const task of backfill) {
        const facet=facets[task.code];
        if (facet?.referenceOnly && task.through && !newSegment
            && facet.pendingEvidence.some(row=>row.playerId===playerId && row.evidenceId===task.through)) {
            facet.reviewedThrough=task.through;
        }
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
                ...(facet.referenceOnly && row.ownedSource && playerId && {playerId}),
                sourceType: row.candidateRef ? 'candidate' : row.sourceType,
                ...(row.sourceTag === 'user' || row.sourceTag === 'nonUser' ? { sourceTag: row.sourceTag } : {}),
                evidenceId: row.evidenceId, messageRef: row.messageRef, quote: row.quote,
                ...(isText(row.factQuote) && { factQuote: row.factQuote }),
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
    let reviewedCard = previous?.reviewedCard;
    if (isText(cardKey)) {
        const reviewed = new Set(reviewedCard?.key === cardKey && Array.isArray(reviewedCard.codes) ? reviewedCard.codes : []);
        for (const code of noEvidenceCodes) if (Object.hasOwn(volatility, code)) reviewed.add(code);
        reviewedCard = reviewed.size ? { key:cardKey,codes:[...reviewed].sort() } : undefined;
    }
    return { state: { facets, ...(referenceVersion===1 && {referenceVersion}), ...(reviewedCard && {reviewedCard}), ...(profiles.size && { relationshipProfiles: [...profiles.values()] }),
        ...(qualified.size && { conditionalEvidence: [...qualified.values()] }) },
        changes, diagnostics, consumedKeys: [...consumed] };
}
