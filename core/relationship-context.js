// Preset values are readings at a particular moment in this chat. Keeping
// pre-generation and end-of-turn sources separate prevents backdating an unlock.
import { captureRelationshipSources, normalizeRelationshipSettings } from './relationship-sources.js';
import { personalityFields } from './personality-workflow.js';

export function relationshipConfig(state, characterId, playerKey) {
    const entry = state.relationshipPreferences.find(row => row.characterId === characterId && row.playerKey === playerKey);
    return normalizeRelationshipSettings(entry?.settings || {});
}

export function currentRelationshipSources(context, state, character, playerKey, options = {}) {
    const snapshot = captureRelationshipSources(context, relationshipConfig(state, character.characterId, playerKey), {
        playerName: context.name1, ...options, characterId: character.characterId, characterName: character.characterName, playerKey,
    });
    // Only the activation of this exact generation or its recorded floor can
    // authorize a lore rule. Last floor's activated entry may already be gone.
    const recorded = options.turnId && state.worldInfoSnapshots?.find(row => row.turnId === options.turnId);
    const worldEntries = options.worldEntries ?? recorded?.entries ?? [];
    const prefs = state.worldbookPreferences;
    const worldFields = Object.fromEntries(worldEntries.filter(row => row?.sourceType === 'world' && !row.disabled
        && typeof row.content === 'string' && row.content.trim() && (row.entryId || row.uid != null)
        && (prefs?.mode !== 'manual' || prefs.books?.includes(row.book)))
        .map(row => ['world:' + (row.entryId || row.uid), row.content]));
    return { ...snapshot, profileFields: { ...personalityFields(character), ...worldFields } };
}

export function meaningfulSources(snapshot) {
    return Boolean(snapshot && (Object.hasOwn(snapshot, 'profileFields') || Object.keys(snapshot.definitions || {}).length
        || snapshot.readings?.length || snapshot.bindings?.length));
}

export function sourcesForRecordedTurn(state, turnId, characterId, playerKey) {
    const frame = state.relationshipSourceSnapshots?.find(row => row.turnId === turnId && row.playerKey === playerKey);
    const read = phase => {
        const source = frame?.[phase]?.find(row => row.actor === characterId && row.playerKey === playerKey
            && row.phase === phase && (!row.turnId || row.turnId === turnId));
        return source ? { ...source, turnId, readings: (source.readings || []).filter(row => row.actor === characterId
            && row.playerKey === playerKey && row.phase === phase && (!row.turnId || row.turnId === turnId))
            .map(row => ({ ...row, turnId })) } : null;
    };
    const pre = read('pre'), end = read('end');
    const fields = end?.profileFields ?? pre?.profileFields;
    return { definitions: end?.definitions ?? pre?.definitions ?? {}, bindings: end?.bindings ?? pre?.bindings ?? [],
        ...(fields == null ? {} : { profileFields: fields }),
        readings: end?.readings || [], phase: 'end', actor: characterId, playerKey, pre, turnId };
}
