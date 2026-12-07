import { currentPlayerRelationships } from '../domain/relationship/index.js';
import { projectTurnCalculation } from '../domain/judgement-preview.js';
import { CURRENT_RELATIONSHIP_INPUT_VERSION } from '../domain/relationship/values.js';

function relationshipSection(input, characters, currentUserId) {
    const original = input?.sections?.relationship;
    const modern = input?.frame?.relationshipInputVersion === CURRENT_RELATIONSHIP_INPUT_VERSION;
    // The published dashboard reads per-field citations from effects. Only project
    // accepted baselines here; never add them to the judge input or event history.
    const rows = (original?.characters ?? []).filter(row => row.targetId === currentUserId)
        .map(row => modern ? { ...row, initialization: undefined } : { ...row });
    for (const [characterId, character] of Object.entries(characters)) {
        const saved = character.relationshipState;
        if (!currentUserId || saved?.targetId !== currentUserId) continue;
        const citations = (saved.entries ?? []).filter(entry => entry.kind === 'baseline' && entry.quote)
            .map(({ field, quote, messageRef }) => ({ field, quote, messageRef, label: '建档依据' }));
        if (!citations.length) continue;
        const row = rows.find(item => item.characterId === characterId);
        if (row) row.effects = [...(row.effects ?? []), ...citations];
        else rows.push({ characterId, targetId: currentUserId, effects: citations });
    }
    return original || rows.length ? { relationship: { ...original, characters: rows } } : undefined;
}

function relationshipStatuses(input, characters, currentUserId) {
    const rows = [...(input?.relationshipStatuses ?? [])];
    for (const [characterId, character] of Object.entries(characters)) {
        const ledger = character.authorRelationship?.state;
        if (!currentUserId || ledger?.characterId !== characterId || ledger.targetId !== currentUserId) continue;
        const index = rows.findIndex(row => row.characterId === characterId);
        const status = rows[index] ?? { characterId };
        const current = status.author?.readings ?? [];
        const saved = (ledger.entries ?? []).filter(row => (row.rawText || row.rawStageName) && row.lastEvidenceId && row.lastQuote
            && !current.some(reading => reading.key === row.key))
            .map(row => ({ key: row.key, ...(row.rawText ? { rawText: row.rawText } : { stageName: row.rawStageName }),
                ...(row.denominator !== undefined && { denominator: row.denominator }),
                ...(row.unit && { unit: row.unit }), origin: 'snapshot', evidenceId: row.lastEvidenceId,
                messageRef: row.messageRef, quote: row.lastQuote }));
        if (!saved.length) continue;
        const combined = { ...status, author: { characterId, targetId: currentUserId, ...status.author, readings: [...current,...saved] } };
        if (index < 0) rows.push(combined);
        else rows[index] = combined;
    }
    return rows.length ? rows : input?.relationshipStatuses;
}

/** Build a read-only view for the current chat. Opening a panel never creates a turn. */
export function buildDashboardSnapshot({ view, people, currentUserId, currentUserName, busy, version }) {
    const state = currentPlayerRelationships(view?.state, currentUserId) ?? { characters: {} };
    const input = view?.activeHeadInput ?? view?.storedInput;
    const paired = currentUserId && input?.frame?.currentUserId === currentUserId ? input : undefined;
    const roles = people.filter(person => ['char', 'npc'].includes(person.kind));
    const projectionRoles = roles.map(person => ({
        characterId: person.key,
        modules: person.paused ? [] : ['emotion', 'desire', 'state', 'relationship', 'personality']
            .filter(key => {
                const moduleKey = key === 'relationship' ? 'relation' : key;
                const override = view?.roster?.moduleSwitches?.[person.key]?.[moduleKey];
                return typeof override === 'boolean' ? override : person.modules?.[moduleKey]?.analyze !== false;
            }),
    }));
    const calculation = projectTurnCalculation({ ...state, currentUserId }, 'committed', projectionRoles) ?? { characters: [] };
    const characters = Object.create(null);
    for (const { key: id, name } of roles) {
        const saved = state.characters?.[id];
        const relationship = calculation.characters.find(item => item.characterId === id)?.relationship;
        characters[id] = { name, relationship, relationshipState: saved?.relationshipState, authorRelationship: saved?.authorRelationship };
    }
    return {
        version, roles: roles.map(({ key: id, name, kind }) => ({ id, name, kind })), currentUserId, currentUserName,
        state: { characters }, calculation, busy,
        frame: paired && { currentUserId, currentUserName, ledgerEntries: paired.frame.ledgerEntries },
        sections: relationshipSection(paired, characters, currentUserId),
        relationshipStatuses: relationshipStatuses(paired, characters, currentUserId),
    };
}
