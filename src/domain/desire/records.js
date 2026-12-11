import { sha256 } from '../history/digest.js';
import { p } from '../params/index.js';
import { atStrict } from '../primitives/index.js';
import { DESIRE_ROOT_CATEGORIES, desireFamilyFor, effectiveLink } from './emotion-links.js';
import { urgencyFloor } from './values.js';

const roots = new Set(DESIRE_ROOT_CATEGORIES);
const hasText = value => typeof value === 'string' && value.trim().length > 0;

/** Complete an existing record without creating a goal or replaying an action. */
export function restoreDesire(record) {
    return { ...record, drive: record.drive ?? 0, urgency: record.urgency ?? urgencyFloor(),
        frustration: record.frustration ?? 0, silentTurns: record.silentTurns ?? 0,
        ignoredForcedTurns: record.ignoredForcedTurns ?? 0, urgencyCue: record.urgencyCue ?? 'steady',
        lifecycle: record.lifecycle ?? 'active', inferredFrom: record.inferredFrom ?? [],
        motivation: { ...record.motivation, response: record.motivation?.response ?? 'none' } };
}

export function desireId(characterId, { rootCategory, polarity, target = '', goalOrigin, type, goalAddress } = {}) {
    if (!hasText(characterId) || !roots.has(rootCategory) || typeof target !== 'string') return null;
    if (rootCategory === 'giveTake' ? polarity !== 1 && polarity !== -1 : polarity !== 0) return null;
    const normalizedTarget = target.normalize('NFKC').trim().replace(/\s+/gu, ' ');
    const parts = [characterId, rootCategory, polarity, normalizedTarget];
    // Old archives keep their original ID. New goals also identify the concrete purpose and its first source.
    if (goalOrigin !== undefined) {
        if (!hasText(goalOrigin) || !hasText(type)) return null;
        parts.push(goalOrigin, type.normalize('NFKC').trim());
        if (goalAddress) parts.push(goalAddress);
    }
    return `desire:${sha256(JSON.stringify(parts))}`;
}

/** Create a record from accepted narrative evidence and any proven inference roots. */
export function createDesire(characterId, observation, { inferredFrom = [], activation = 0, verifiedRoot } = {}) {
    if (!observation || !hasText(observation.quote)) return null;
    const id = desireId(characterId, observation);
    if (!id) return null;
    const { rootCategory, polarity, target = '', rootId, quote } = observation;
    const inferred = rootId !== undefined || inferredFrom.length > 0;
    if (inferred && desireFamilyFor(rootCategory) === 'dark') return null;
    const support = [...new Set(inferredFrom)].filter(root => effectiveLink(root, rootCategory) === 1 || root === verifiedRoot);
    if (inferred && (!hasText(target) || !support.length || (rootId !== undefined && !support.includes(rootId))
        || !Number.isFinite(activation) || activation < p('P-DES-02') || activation > 1)) return null;

    const defaultType = rootCategory === 'giveTake' ? (polarity === 1 ? '给予' : '索取') : rootCategory;
    const type = observation.type ?? (inferred ? defaultType : undefined);
    if (!hasText(type) || ([...type].length > p('P-INJ-07') &&
        (!hasText(observation.goalCriterion?.quote) || !quote.includes(observation.goalCriterion.quote)))) return null;
    return {
        id, type, rootCategory, polarity, target, anchorQuote: quote,
        ...(observation.goalOrigin && { goalOrigin: observation.goalOrigin }),
        ...(observation.goalCriterion && { goalCriterion: observation.goalCriterion }),
        ...(observation.identityAddress && {identityAddress:observation.identityAddress}),
        ...(observation.goalAddress && {goalAddress:observation.goalAddress}),
        ...(observation.goalAliases?.length && {goalAliases:observation.goalAliases}),
        drive: inferred ? atStrict(p('P-DES-13'), activation) : 0,
        urgency: urgencyFloor(), frustration: 0, urgencyCue: 'steady',
        lifecycle: 'active', silentTurns: 0, ignoredForcedTurns: 0,
        inferred, inferredFrom: support,
        motivation: { response: 'none' },
    };
}

/** Match accepted emotion events to the same actor, verified target and non-neutral root. */
export function pairedEmotionEvents(desire, characterId, events, { includeQueued = false } = {}) {
    return events.filter(event => {
        if (event.characterId !== characterId || !hasText(event.evidenceId)
            || effectiveLink(event.rootId, desire.rootCategory) === 0) return false;
        const sameTarget = hasText(desire.target) && event.targetId === desire.target;
        if (event.phase === 'currentObservation') return sameTarget && hasText(event.targetEvidence?.evidenceId);
        if (!includeQueued || event.phase !== 'queuedFeedback') return false;
        return hasText(desire.id) && event.sourceId === desire.id;
    });
}
