import { sha256 } from '../history/digest.js';
import { band, p } from '../params/index.js';
import { at } from '../primitives/index.js';
import { EMOTION_ROOT_IDS } from './index.js';

const common = [['08', 1], ['49', -1], ['51', 1]];
const extras = {
    anger: [['13', -1], ['16', -1]], disgust: [['14', -1]], contempt: [['28', 1], ['04', -1]],
    loneliness: [['42', 1]], resignation: [['52', -1]], fear: [['05', 1]], anxiety: [['06', 1]],
    shame: [['60', -1]], guilt: [['46', 1]],
};
const supported = new Set(['04', '05', '06', '08', '13', '14', '16', '28', '42', '46', '49', '51', '52', '60']);
const threshold = p('P-X-02');
const floor = at(band('P-EMO-07'), 0.5);
const text = value => typeof value === 'string' && !!value.trim();
const id = (...parts) => sha256(JSON.stringify(parts));

export function emotionCandidateTargets(rootId) {
    if (!EMOTION_ROOT_IDS.includes(rootId) || rootId === 'relief') return [];
    return [...common.filter(([code]) => rootId !== 'guilt' || code !== '51'), ...(extras[rootId] ?? [])];
}

export function validateEmotionCandidateTargets(rootId, targets) {
    const seen = new Set();
    for (const [code, direction] of targets) {
        if (rootId === 'relief' || !EMOTION_ROOT_IDS.includes(rootId) || !supported.has(code)
            || seen.has(code) || ![-1, 1].includes(direction)) throw new RangeError('无效的情绪候选维度映射');
        seen.add(code);
    }
}
for (const rootId of EMOTION_ROOT_IDS) validateEmotionCandidateTargets(rootId, emotionCandidateTargets(rootId));

function observedScenes(sections, messages, priorScene) {
    const byEvent = new Map();
    const directedRepairs = new Set();
    const starts = [];
    const observations = [];
    const positions = new Map(messages.map((msg, index) => [msg.messageRef, index]));
    for (const actor of sections?.emotion?.characters ?? []) {
        for (const root of actor.roots ?? []) {
            for (const row of root.repair ?? []) {
                if (row.directedTarget) directedRepairs.add(id(actor.characterId, root.rootId, row.sourceId, row.evidenceId, row.targetId));
            }
            for (const row of root.stimulus ?? []) {
                const messageIndex = positions.get(row.messageRef);
                const message = messages[messageIndex];
                if (!message) continue;
                const position = message.text.indexOf(row.quote);
                if (position < 0 || message.text.indexOf(row.quote, position + 1) !== -1) continue;
                observations.push({ row, messageIndex, position,
                    key: id(actor.characterId, root.rootId, row.sourceId, row.evidenceId, row.targetId ?? null) });
                const mark = row.sceneEvidence;
                const markIndex = positions.get(mark?.messageRef);
                const markMessage = messages[markIndex];
                if (mark?.kind !== 'start' || !text(mark.evidenceId) || !markMessage || !text(mark.quote)) continue;
                const offset = markMessage.text.indexOf(mark.quote);
                if (offset >= 0 && markMessage.text.indexOf(mark.quote, offset + 1) === -1
                    && (markIndex < messageIndex || (markIndex === messageIndex && offset <= position))) {
                    starts.push({ messageIndex: markIndex, position: offset, sceneId: mark.evidenceId, quote: mark.quote });
                }
            }
        }
    }
    const chronological = (a, b) => a.messageIndex - b.messageIndex || a.position - b.position;
    starts.sort(chronological);
    observations.sort(chronological);
    let scene = priorScene ?? null;
    let index = 0;
    for (const obs of observations) {
        while (index < starts.length && chronological(starts[index], obs) <= 0) scene = starts[index++];
        if (scene) byEvent.set(obs.key,
            { sceneId: scene.sceneId, quote: scene.quote, sourceTag: obs.row.sourceTag, directedTarget: obs.row.directedTarget });
    }
    return { byEvent, directedRepairs, scene: scene && { sceneId: scene.sceneId, quote: scene.quote } };
}

// Build one group from a committed set of distinct opportunities, retaining all
// cited source facts for rejudgement and branch replay.
function groupCandidate(facts, kind, code, direction) {
    const last = facts.at(-1);
    const { characterId, rootId, targetId } = last;
    const refs = facts.map(fact => fact.evidenceId).sort();
    const sceneIds = [...new Set(facts.map(fact => fact.sceneId))];
    const turnIds = [...new Set(facts.map(fact => fact.turnId))];
    if (sceneIds.length < threshold || turnIds.length < threshold) return null;
    const [first] = facts;
    const minutes = Number.isFinite(last.storyMinute) && Number.isFinite(first.storyMinute)
        ? Math.max(0, last.storyMinute - first.storyMinute) : null;
    const candidateId = id('emotion-candidate', kind, characterId, kind === 'relationship' ? targetId : code, rootId, refs);
    if (kind === 'relationship') return { candidateId, characterId, targetId, rootId, sceneIds, evidenceRefs: facts };
    if (code === '49' && !(minutes > 0)) return null;
    const lineage = facts.flatMap(fact => fact.lineage);
    if (lineage.some(link => link.characterId === characterId && (link.code ?? link.dimension) === code)) return null;
    return { kind: 'emotion', candidateId, characterId, code, direction, turnId: last.turnId,
        storyMinute: last.storyMinute, contextId: last.sceneId, evidenceId: id('emotion-group', characterId, rootId, refs, code),
        messageRef: last.messageRef, quote: last.quote, lineage, evidenceRefs: facts,
        payload: { emotionId: id(characterId, rootId), rootId, 次数: turnIds.length, 场景数: sceneIds.length, 持续剧情分钟: minutes } };
}

function bucket(kind, fact, code) {
    return JSON.stringify([kind, fact.characterId, fact.rootId, kind === 'relationship' ? fact.targetId : code]);
}

/** Advance on the transaction copy. The host persists the result only when the turn commits. */
export function advanceEmotionCandidates(previous, {
    events = [], current = [], sections, currentUserId, turnId, storyMinute, spanTier,
    relationshipReviewsComplete = [], personalityReviewsComplete = [],
}) {
    const old = spanTier === 'epoch' ? {} : previous ?? {};
    const used = new Map((old.used ?? []).map(([key, refs]) => [key, new Set(refs)]));
    for (const [kind, pending, acknowledged] of [
        ['personality', old.personalityCandidates, personalityReviewsComplete],
        ['relationship', old.relationshipCandidates, relationshipReviewsComplete],
    ]) {
        for (const candidate of pending ?? []) {
            if (!acknowledged.includes(candidate.candidateId)) continue;
            const key = bucket(kind, candidate.evidenceRefs[0], candidate.code);
            if (!used.has(key)) used.set(key, new Set());
            for (const fact of candidate.evidenceRefs) used.get(key).add(fact.evidenceId);
        }
    }
    const { byEvent, directedRepairs, scene } = observedScenes(sections, current, old.scene);
    // A narrative gap closes the continuous personality-evidence segment. A still-unrepaired
    // fact about this player can nonetheless join a later evidenced scene for A27.
    let facts = (old.facts ?? []).flatMap(fact => {
        if (spanTier !== 'gap' || fact.turnId === turnId || fact.personalityClosed) return [fact];
        return text(currentUserId) && fact.targetId === currentUserId ? [{ ...fact, personalityClosed: true }] : [];
    });
    for (const event of events) {
        if (event.phase !== 'currentObservation' || event.rootId === 'relief') continue;
        const eventKey = id(event.characterId, event.rootId, event.sourceId, event.evidenceId, event.targetId ?? null);
        if (event.operation === 'repair' && event.resolved) {
            const same = fact => fact.characterId === event.characterId && fact.rootId === event.rootId && fact.sourceId === event.sourceId;
            const targets = new Set(facts.filter(same).map(fact => fact.targetId));
            if (event.targetId && !directedRepairs.has(eventKey)) continue;
            if (!event.targetId && targets.size > 1) continue;
            facts = facts.filter(fact => !same(fact) || (event.targetId && fact.targetId !== event.targetId));
            continue;
        }
        if (event.operation !== 'stimulus' || event.resolved || !(event.sourceValue > floor) || !text(turnId)
            || !text(event.characterId) || !text(event.evidenceId)) continue;
        const message = current.find(msg => msg.messageRef === event.messageRef);
        const location = byEvent.get(eventKey);
        if (!location || !message || !text(event.quote) || !message.text.includes(event.quote)) continue;
        const targetId = location.directedTarget && event.targetEvidence?.evidenceId ? event.targetId ?? null : null;
        if (facts.some(fact => fact.characterId === event.characterId && fact.rootId === event.rootId
            && fact.evidenceId === event.evidenceId && fact.targetId === targetId)) continue;
        facts.push({ characterId: event.characterId, rootId: event.rootId, sourceId: event.sourceId, turnId,
            targetId, storyMinute: storyMinute ?? null,
            evidenceId: event.evidenceId, messageRef: event.messageRef, quote: event.quote, sceneId: location.sceneId,
            ...(Number.isInteger(event.passageStart) && { passageStart: event.passageStart, passageEnd: event.passageEnd }),
            sceneQuote: location.quote, message,
            sourceTag: location.sourceTag === 'nonUser' ? 'nonUser' : event.targetId === currentUserId && text(currentUserId) ? 'user' : null,
            lineage: (event.causalFacets ?? []).map(code => ({ characterId: event.characterId, code })) });
    }
    const personalityCandidates = [], relationshipCandidates = [];
    const groups = new Map();
    function consider(kind, fact, code, direction) {
        const key = bucket(kind, fact, code);
        if (used.get(key)?.has(fact.evidenceId)) return;
        if (!groups.has(key)) groups.set(key, { key, kind, code, direction, facts: [] });
        groups.get(key).facts.push(fact);
    }
    for (const fact of facts) {
        if (!fact.personalityClosed) {
            for (const [code, direction] of emotionCandidateTargets(fact.rootId)) consider('personality', fact, code, direction);
        }
        if (text(currentUserId) && fact.targetId === currentUserId && fact.characterId !== currentUserId
            && fact.characterId !== '__user__' && currentUserId !== '__user__') consider('relationship', fact);
    }
    for (const group of groups.values()) {
        const relation = group.kind === 'relationship';
        const previousCandidates = relation ? old.relationshipCandidates : old.personalityCandidates;
        const eligible = new Set(group.facts.map(fact => fact.evidenceId));
        const pending = previousCandidates?.find(item => bucket(group.kind, item.evidenceRefs[0], item.code) === group.key
            && item.evidenceRefs.every(ref => eligible.has(ref.evidenceId)));
        const next = pending ?? groupCandidate(group.facts, group.kind, group.code, group.direction);
        if (next) (relation ? relationshipCandidates : personalityCandidates).push(next);
    }
    return { scene, facts, used: [...used].map(([key, refs]) => [key, [...refs]]), personalityCandidates, relationshipCandidates };
}

export function emotionReviewVotes(candidates, reviews) {
    const seen = new Set();
    const votes = [];
    for (const review of reviews) {
        const match = candidates.find(candidate => candidate.kind === 'emotion' && candidate.candidateId === review.candidateRef
            && candidate.code === review.code && candidate.direction === review.direction);
        const source = match?.evidenceRefs.find(ref => ref.evidenceId === review.evidenceRef);
        if (!source || seen.has(match.candidateId)) continue;
        seen.add(match.candidateId);
        votes.push({ kind: 'emotion', candidateRef: match.candidateId, characterId: match.characterId, code: match.code,
            direction: match.direction, contextId: source.sceneId, absMinutes: source.storyMinute, turnId: source.turnId,
            messageRef: source.messageRef, quote: source.quote, evidenceId: source.evidenceId, lineage: match.lineage,
            sourceType: 'historical', ...(source.sourceTag && { sourceTag: source.sourceTag }),
            evidenceRefs: match.evidenceRefs.map(ref => ref.evidenceId) });
    }
    return votes;
}
