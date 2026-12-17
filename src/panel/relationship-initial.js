import { readNativeRelationshipFields } from '../domain/relationship/index.js';
import { RELATIONSHIP_FIELDS, validRelationshipValue } from '../domain/relationship/values.js';

// Presentation only. A later opening assessment supersedes an earlier empty
// event. Never subtract this value from a current reading to invent a delta.
export function relationshipInitials(actor, characterId, targetId, reading) {
    const journal = actor?.relationshipState;
    if (!targetId || !characterId || targetId === characterId || !reading || reading.targetId !== targetId
        || (journal && (journal.targetId !== targetId || journal.characterId !== characterId))) return {};
    const mapped = actor?.authorRelationship;
    const excluded = new Set(mapped?.state?.targetId === targetId && mapped?.state?.characterId === characterId
        ? mapped.mappedFields : []);
    const unseen = new Set(reading.unobservedFields);
    const origin = {};
    if (Array.isArray(journal?.entries)) {
        // Reuse the domain's legacy stage rule only on a genuine legacy save.
        const { calibrationIndex, ...opening } = journal;
        const fields = readNativeRelationshipFields({relationshipState: {...opening,entries:[]}}, characterId, targetId);
        for (const field of RELATIONSHIP_FIELDS) {
            if (validRelationshipValue(field,fields?.[field])) origin[field]=fields[field];
        }
        for (const item of journal.entries) {
            if (item.kind === 'baseline' && item.targetId === targetId && item.characterId === characterId
                && validRelationshipValue(item.field,item.value)) origin[item.field]=item.value;
        }
    }
    for (const field of RELATIONSHIP_FIELDS) {
        if (excluded.has(field)) delete origin[field];
        else if (unseen.has(field)) origin[field]=0;
    }
    return origin;
}
