import { findLast } from './array-search.js';
import { messageBelongsToPlayer } from './profiles.js';
import { createTurnId } from './prompt.js';
import { captureRelationshipSources, readRelationshipBindings } from './relationship-sources.js';
import { relationshipConfig } from './relationship-context.js';

function recordedStatus(binding, actor, playerKey) {
    if (binding?.kind !== 'status' || typeof binding.locator !== 'string') return null;
    try {
        const spec = JSON.parse(binding.locator);
        if (!Array.isArray(spec) || spec[0] !== 'status') return null;
        const [, tag, , label, , opportunityLabel, , initiatorLabel, , recipientLabel] = spec;
        return readRelationshipBindings([{ ...binding, kind: 'status', tag, label, actor, playerKey,
            opportunityLabel, initiatorLabel, recipientLabel }])[0];
    } catch { return null; }
}

function priorSources(frame, actor, playerKey) {
    const find = phase => frame?.[phase]?.find(row => row?.actor === actor && row.playerKey === playerKey &&
        row.phase === phase && (!row.turnId || row.turnId === frame.turnId));
    return find('end') || find('pre');
}

// An already-written variant cannot be given a new before-generation snapshot.
// Only the selected text can supply replacement end readings. Numeric variables
// in the running chat may have changed several turns after this message.
export function recoverVariantRelationshipSources({ context, state, previousFrame, turnId, messageIndex,
    playerKey, characters = [], allowCurrentBindings = false }) {
    const chat = context?.chat || [];
    const message = chat[messageIndex];
    if (!playerKey || !Number.isInteger(messageIndex) || !message || message.is_user || message.is_system ||
        !message.mes || createTurnId(messageIndex, message) !== turnId) return [];
    // Never transfer definitions or an unlabelled signal between player personas.
    if (previousFrame && (previousFrame.playerKey !== playerKey ||
        !previousFrame.turnId?.startsWith('m' + messageIndex + '-s'))) return [];
    const newest = allowCurrentBindings && !chat.slice(messageIndex + 1).some(m => m && !m.is_user && !m.is_system);
    const roster = characters.filter(c => c?.characterId && c.characterKind !== 'user' && c.trackingEnabled !== false);
    const avatar = message.original_avatar || message.avatar;
    const names = roster.filter(c => c.characterName === message.name);
    const messageActorId = avatar || (names.length === 1 ? names[0].characterId : '');
    const lastUser = findLast(chat.slice(0, messageIndex), m => m?.is_user && !m.is_system);
    const namesakes = Object.keys(context.powerUserSettings?.personas || {}).filter(key =>
        context.powerUserSettings.personas[key] === context.name1);
    const knownPlayer = messageBelongsToPlayer(lastUser,{ key:playerKey, name:context.name1,
        uniqueNames:namesakes.length === 1 && namesakes[0] === playerKey ? [context.name1] : [] });
    const sources = [];
    for (const character of roster) {
        const actor = character.characterId;
        const prior = priorSources(previousFrame, actor, playerKey);
        if (!prior && (!newest || previousFrame)) continue;
        const declared = prior
            ? (prior.bindings || []).map(row => recordedStatus(row, actor, playerKey)).filter(Boolean)
            : relationshipConfig(state, actor, playerKey).relationshipBindings.filter(row => row.kind === 'status');
        const end = captureRelationshipSources({}, { relationshipBindings: declared, relationshipAutoRules: false }, {
            phase: 'end', turnId, characterId: actor, characterName: character.characterName, playerKey,
            playerName: context.name1, messageActorId, rawMessage: message.mes,
            requireStatusPlayer: !prior && !knownPlayer,
        });
        // Lore activation can differ between swipes; only the replacement's own
        // subsequent activation snapshot can restore lore-specific definitions.
        end.profileFields = Object.fromEntries(Object.entries(prior?.profileFields || {}).filter(([key]) => !key.startsWith('world:')));
        end.definitions = { ...(prior?.definitions || {}) };
        if (prior || end.readings.length) sources.push(end);
    }
    return sources;
}
