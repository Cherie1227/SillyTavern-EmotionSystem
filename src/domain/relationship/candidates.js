import { sha256 } from '../history/digest.js';

const text = value => typeof value === 'string' && value.trim().length > 0;
const band = n => Number.isInteger(n) && n >= 0 && n <= 4;

/** B.12 is a closed list of upward edges, including edges crossed by an author-defined jump. */
export function relationshipCandidateCodes(field, beforeBand, afterBand) {
    if (!band(beforeBand) || !band(afterBand) || afterBand <= beforeBand) return [];
    if (field === 'liking' && beforeBand <= 2 && afterBand >= 3) return ['41', '07'];
    if (field === 'resentment' && afterBand >= 3) return ['13'];
    return [];
}

export function relationshipPersonalityCandidates(events, { currentUserId, turnId, storyMinute }) {
    const candidates = new Map();
    for (const event of events) {
        const { characterId, targetId, field, beforeBand, afterBand, primary, lineage = [] } = event;
        if (!text(currentUserId) || !text(characterId) || characterId === targetId || targetId !== currentUserId
            || !text(turnId) || event.turnId !== turnId || !text(primary?.evidenceId) || !text(primary.messageRef)
            || !text(primary.quote) || !text(primary.factKey) || !Array.isArray(lineage)) continue;
        if (event.kind !== 'mapped' && (event.kind !== 'event' || !(event.delta > 0))) continue;
        for (const code of relationshipCandidateCodes(field, beforeBand, afterBand)) {
            if (lineage.some(item => item?.characterId === characterId && (item.code ?? item.dimension) === code)) continue;
            const candidateId = sha256(JSON.stringify(['T2', characterId, targetId, turnId, primary.factKey, code]));
            candidates.set(candidateId, {
                kind: 'relationship', candidateId, characterId, targetId, field, beforeBand, afterBand, code,
                ...(field === 'resentment' && { direction: -1 }), turnId,
                storyMinute: Number.isFinite(storyMinute) ? storyMinute : null,
                ...(text(primary.sceneId) && { contextId: primary.sceneId }),
                evidenceId: primary.evidenceId, messageRef: primary.messageRef, quote: primary.quote, lineage,
            });
        }
    }
    return [...candidates.values()];
}

/** Bind model choices to the immutable originals; two different choices for one fact cancel. */
export function relationshipReviewVotes(candidates, reviews) {
    const sources = new Map(candidates.map(row => [row.candidateId, row]));
    const byFact = new Map();
    for (const review of reviews) {
        const source = sources.get(review.candidateRef);
        if (!source || source.kind !== 'relationship' || source.code !== review.code || ![-1, 1].includes(review.direction)
            || (source.field === 'resentment' && review.direction !== -1) || !text(review.contextId)
            || (source.contextId ? review.contextId !== source.contextId : !source.quote.includes(review.contextId))) continue;
        const id = JSON.stringify([source.characterId, source.evidenceId]);
        const prior = byFact.get(id);
        if (prior === null) continue;
        if (prior && (prior.code !== review.code || prior.direction !== review.direction || prior.contextId !== review.contextId)) {
            byFact.set(id, null);
        } else if (!prior) {
            byFact.set(id, { ...source, candidateRef: source.candidateId, direction: review.direction, contextId: review.contextId,
                sourceType: 'candidate', sourceTag: 'user', absMinutes: source.storyMinute });
        }
    }
    return [...byFact.values()].filter(Boolean);
}
