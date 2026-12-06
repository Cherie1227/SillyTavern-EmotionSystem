import { relationshipCandidateCodes } from '../domain/relationship/candidates.js';
import { emotionCandidateTargets } from '../domain/emotion/candidates.js';
import { isRecord, nonempty } from './response-evidence.js';

// The host supplies envelopes from the committed prefix. The request and decoder
// must select exactly the same subset of that frozen frame.
export function personalityCandidatesFor(frame, roles) {
    const candidates = new Map();
    if (!Array.isArray(frame.personalityCandidates)) return candidates;
    const actors = new Set(roles.filter(role => role.modules?.includes('personality'))
        .map(role => role.characterId));
    const seen = new Set();
    for (const item of frame.personalityCandidates) {
        if (!isRecord(item) || !nonempty(item.candidateId)) continue;
        if (seen.has(item.candidateId)) {
            candidates.delete(item.candidateId);
            continue;
        }
        seen.add(item.candidateId);
        if (!actors.has(item.characterId) || item.characterId === '__user__'
            || !nonempty(item.turnId) || !nonempty(item.evidenceId)
            || !nonempty(item.messageRef) || !nonempty(item.quote) || !Array.isArray(item.lineage)
            || item.lineage.some(link => link?.characterId === item.characterId && (link.code ?? link.dimension) === item.code)) continue;
        if (item.kind === 'emotion') {
            if (!nonempty(item.contextId) || !Array.isArray(item.evidenceRefs) || !item.evidenceRefs.length
                || !emotionCandidateTargets(item.payload?.rootId).some(([code, direction]) =>
                    item.code === code && item.direction === direction)) continue;
        } else if (!nonempty(frame.currentUserId) || frame.currentUserId === '__user__'
            || item.characterId === frame.currentUserId || item.targetId !== frame.currentUserId
            || !relationshipCandidateCodes(item.field, item.beforeBand, item.afterBand).includes(item.code)) continue;
        candidates.set(item.candidateId, item);
    }
    return candidates;
}

export function readPersonalityReview(record, characterId, context) {
    const candidate = context.personalityCandidates.get(record?.candidateRef);
    if (!candidate || candidate.characterId !== characterId || record.code !== candidate.code
        || (record.direction !== 1 && record.direction !== -1)
        || (candidate.field === 'resentment' && record.direction !== -1)
        || record.targetSpecific === true) return context.report('unverified-personality-candidate');
    if (candidate.kind === 'emotion') {
        if (record.direction !== candidate.direction || (record.contextId !== undefined && record.contextId !== candidate.contextId)
            || !candidate.evidenceRefs.some(fact => fact.evidenceId === record.evidenceRef)
            || ['quote', 'messageRef', 'turnId', 'targetId'].some(key => Object.hasOwn(record, key))) {
            return context.report('unverified-personality-candidate');
        }
        return { candidateRef: candidate.candidateId, code: candidate.code, direction: record.direction,
            contextId: candidate.contextId, evidenceRef: record.evidenceRef };
    }
    // Tolerate echoes of the delivered fact. A current-floor citation or another
    // event's ID cannot be substituted. No model-supplied provenance is copied.
    if (['quote', 'messageRef', 'evidenceId', 'turnId', 'storyMinute', 'targetId']
        .some(key => Object.hasOwn(record, key) && record[key] !== candidate[key])
        || (record.evidenceRefs !== undefined && (!Array.isArray(record.evidenceRefs) || !record.evidenceRefs.length
            || record.evidenceRefs.some(id => id !== candidate.evidenceId)))) return context.report('unverified-personality-candidate');
    let contextId = candidate.contextId;
    if (nonempty(contextId)) {
        if (record.contextId !== undefined && record.contextId !== contextId) return context.report('unverified-personality-candidate');
    } else {
        contextId = record.contextId;
        if (!nonempty(contextId) || !candidate.quote.includes(contextId)) return context.report('unverified-personality-candidate');
    }
    return { candidateRef: candidate.candidateId, code: candidate.code, direction: record.direction, contextId };
}
