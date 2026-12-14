import { settleTurn } from './turn.js';
import { CURRENT_RELATIONSHIP_INPUT_VERSION } from './relationship/values.js';
import { projectEmotionReadings } from './emotion/index.js';
import { reduceRealtimeTurn } from './realtime/index.js';
import { restorePersonality } from './personality/index.js';
import { restoreDesire } from './desire/records.js';
import { currentPlayerRelationships, nativeRelationshipSource, readNativeRelationshipFields,
    unobservedRelationshipFields, withMappedRelationshipFields } from './relationship/index.js';

export function projectedUnobservedFields(character, characterId, targetId) {
    const marked = character?.relationship?.unobservedFields;
    if (Array.isArray(marked)) return marked;
    const source = nativeRelationshipSource(character, characterId, targetId);
    return unobservedRelationshipFields(source, character?.authorRelationship);
}

export function projectTurnCalculation(state, baseline = 'committed', roles = []) {
    const saved = currentPlayerRelationships(state, state.currentUserId)?.characters ?? {};
    const modulesByActor = new Map(roles.map(role => [role.characterId, role.modules]));
    const characters = [...new Set([...Object.keys(saved), ...modulesByActor.keys()])].map(characterId => {
        const character = saved[characterId] ?? {};
        const modules = modulesByActor.get(characterId) ?? [];
        const row = { characterId, pendingEmotionFeedback: character.pendingEmotionFeedback };
        if (character.emotion || modules.includes('emotion')) row.emotion = projectEmotionReadings(character.emotion);
        if (character.realtime || modules.includes('state')) row.realtime = reduceRealtimeTurn(character.realtime);
        if (character.personality || modules.includes('personality')) row.personality = restorePersonality(character.personality);
        if (character.desire || modules.includes('desire')) row.desire = { desires: (character.desire?.desires ?? []).map(restoreDesire) };
        if (character.relationship || character.relationshipState || modules.includes('relationship')) {
            const fields = readNativeRelationshipFields(character, characterId, state.currentUserId);
            if (fields) {
                row.relationship = { targetId: state.currentUserId, stage: character.relationshipState?.stage,
                    changes: [], ...character.relationship, fields: withMappedRelationshipFields(fields, character.authorRelationship) };
                // Missing markers can mean either a fully measured pair or an older snapshot.
                // Reconstruct from its own ledger, never from the displayed neutral values.
                if (!Array.isArray(row.relationship.unobservedFields)) {
                    const unknown = projectedUnobservedFields(character, characterId, state.currentUserId);
                    if (unknown.length) row.relationship.unobservedFields = unknown;
                }
            }
        }
        return row;
    });
    return characters.length ? { baseline, storyMinute: state.storyMinute, characters } : undefined;
}

/** The preview uses the same reducers as a commit but never writes the work copy. */
export function calculateJudgementPreview(input) {
    const state = settleTurn(undefined, { ...input, frame: { relationshipInputVersion: CURRENT_RELATIONSHIP_INPUT_VERSION, ...input.frame } });
    return { calculation: projectTurnCalculation(state, 'initial', input.frame.roles), issues: state.diagnostics };
}
