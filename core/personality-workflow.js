import { applyPersonality, getHabitRecords, getPersonalityView, readPersonality } from './personality.js';
import { pendingPersonalityTurns, personalityBackgroundTexts, personalityCardKey, personalitySourceVersions, personalityRequest, readPersonalityResponse } from './personality-analysis.js';
import { createTurnId } from './prompt.js';
import { createCharacterState } from './state.js';

export function personalityFields(entry) {
    if (!entry || entry.trackingEnabled === false || entry.characterKind === 'user') return null;
    if (entry.profileFields) return Object.keys(entry.profileFields).length ? entry.profileFields : null;
    if (entry.profile && ['manual', 'world'].includes(entry.profileSource)) return { [entry.profileSource]: entry.profile };
    return null;
}

// Derive the effective readings from evidence that existed before this floor.
// Retrying an older turn must not use a later realization to judge the past.
function previousProfile(model, positions, turnId, playerKey, names) {
    const eligible = row => (row.audience === 'shared' || row.audienceKey === playerKey)
        && (!row.turnId || positions.get(row.turnId) < positions.get(turnId));
    const baselines = model.baselines.filter(eligible);
    const history = model.observations.filter(eligible);
    const notes = model.notes.filter(eligible);
    const active = { ...model, baselines, observations: history, notes, playerKey };
    function compact({ current, direction, trend, tier, stability }) {
        return { current, direction, trend, tier, stability };
    }
    function readings(lens) {
        return getPersonalityView(active, lens).facets
            .filter(row => row.current != null || row.direction != null || row.trend || row.local.length)
            .map(row => ({ facet: row.id, ...compact(row), local: row.local.map(local => ({
                audience: local.audience, target: local.target, scope: local.scope, scopeKey: local.scopeKey,
                condition: local.condition, domain: local.domain, mode: local.mode, ...compact(local),
            })) }));
    }
    return { baselines, notes: notes.filter(row => row.type !== 'habit'),
        habits: getHabitRecords(active, playerKey, names).filter(row => row.status !== 'observed' && row.audience !== 'unknown'), history, currentProfile: { user: readings('user'), others: readings('others') } };
}

function applyReport(character, report, source, positions) {
    let previous = character.personality;
    if (source.replaceObservation) {
        previous = readPersonality(previous);
        const retain = row => row.turnId !== source.turnId || (row.audience !== 'shared' && row.audienceKey && row.audienceKey !== source.playerKey);
        previous.observations = previous.observations.filter(retain);
        previous.notes = previous.notes.filter(retain);
    }
    character.personality = applyPersonality(previous, report, source);
    if (source.turnId) {
        const chronological = (a, b) => (positions.get(a.turnId) ?? -1) - (positions.get(b.turnId) ?? -1);
        character.personality.observations.sort(chronological);
        character.personality.notes.sort(chronological);
    }
    if (source.turnId && !character.personalityProcessedTurns?.includes(source.turnId)) {
        character.personalityProcessedTurns = [...(character.personalityProcessedTurns || []), source.turnId];
    }
}

export async function runPersonalityAnalysis(characterId, host, current, { observationTurnId = '' } = {}) {
    const entry = host.getEntry(characterId);
    const profileFields = personalityFields(entry);
    if (!profileFields) throw new Error('这名角色缺少可用的卡片设定，或尚未开启追踪。');
    const player = host.getPlayer();
    const cardKey = personalityCardKey(profileFields, player);
    const actor = { characterId, characterName: entry.characterName, player };
    const result = { baseline: false, observed: false };
    const stillCurrent = () => {
        if (!current()) return false;
        const latest = personalityFields(host.getEntry(characterId));
        return latest && personalityCardKey(latest, host.getPlayer()) === cardKey;
    };
    const snapshot = () => host.getState().characters[characterId] || createCharacterState(characterId, entry.characterName, entry.characterKind);
    async function requestAndSave(payload, source, isBaseline) {
        const trace = {};
        const req = personalityRequest(payload, isBaseline);
        try {
            const raw = await host.request(req.messages, req.schema, {
                kind: isBaseline ? 'personality-baseline' : 'personality-observation', characterId, turnId: source.turnId || '', trace,
            });
            if (!stillCurrent()) return false;
            if (source.turnId) {
                const active = host.chat()[source.messageIndex];
                if (!active || createTurnId(source.messageIndex, active) !== source.turnId) return false;
            }
            const state = host.getState();
            const character = state.characters[characterId] || createCharacterState(characterId, entry.characterName, entry.characterKind);
            if (source.turnId && (!state.personalityTimeline.some((row) => row.turnId === source.turnId)
                || (!observationTurnId && character.personalityProcessedTurns?.includes(source.turnId)))) return false;
            const report = readPersonalityResponse(raw, payload, isBaseline);
            source.userAliases = player.aliases;
            source.playerKey = player.key;
            const positions = new Map(state.personalityTimeline.map((row, i) => [row.turnId, i]));
            applyReport(character, report, source, positions);
            state.characters[characterId] = character;
            // A retry can resolve an older floor after later emotion snapshots
            // exist. All later snapshots must retain the recovered evidence.
            const position = positions.get(source.turnId);
            for (const snap of state.snapshots) {
                if (!snap?.characters || typeof snap.characters !== 'object') continue;
                if (!isBaseline && !(positions.get(snap.turnId) > position)) continue;
                if (!Object.hasOwn(snap.characters, characterId) && isBaseline && entry.characterKind === 'card') {
                    // An authored card also existed before the first settled turn.
                    snap.characters[characterId] = createCharacterState(characterId, entry.characterName, entry.characterKind);
                }
                if (Object.hasOwn(snap.characters, characterId)) applyReport(snap.characters[characterId], report, source, positions);
            }
            state.revision++;
            await host.save(state);
            return true;
        } catch (error) {
            trace.fail?.(error);
            throw error;
        }
    }
    if (!stillCurrent()) return result;
    const previous = readPersonality(snapshot().personality);
    const previousCardKey = previous.cardKey;
    const sourceVersions = personalitySourceVersions(profileFields);
    const hasViewerBaseline = previous.cardKey && previous.playerKey === player.key || previous.cardViews.includes(cardKey);
    if ((!observationTurnId || !hasViewerBaseline) && previousCardKey !== cardKey && !previous.cardViews.includes(cardKey)) {
        const playerOnly = JSON.stringify(previous.sourceVersions) === JSON.stringify(sourceVersions);
        const isCatalogUpgrade = Boolean(previousCardKey && cardKey === `v2.1:${previousCardKey}`);
        result.baseline = await requestAndSave({ ...actor, cardKey, profileFields, playerOnly },
            { cardKey, profileFields, sourceVersions, previousCardKey, isCatalogUpgrade }, true);
    }
    if (!stillCurrent()) return result;
    // Returning to a cached viewer only switches the active pointer. The card
    // and its personality evidence have already been extracted for both.
    if (!observationTurnId && previous.cardViews.includes(cardKey) && (previous.playerKey !== player.key || previous.cardKey !== cardKey)) {
        const state = host.getState();
        const model = state.characters[characterId].personality;
        model.playerKey = player.key;
        model.cardKey = cardKey;
        state.revision++;
        await host.save(state);
    }
    if (!stillCurrent()) return result;
    const timeline = host.getState().personalityTimeline;
    const positions = new Map(timeline.map((row, index) => [row.turnId, index]));
    const character = snapshot();
    const pending = pendingPersonalityTurns(timeline, host.chat(), observationTurnId ? { ...character, personalityProcessedTurns:[] } : character,
        createTurnId, player.key).filter(turn => !observationTurnId || observationTurnId === turn.turnId);
    for (const turn of pending) {
        if (!stillCurrent()) break;
        const { targetMessage, contextMessages } = host.input(turn.messageIndex);
        if (!targetMessage.text) continue;
        const before = observationTurnId && host.getState().snapshots.find(snap => snap.turnId === observationTurnId)?.characters?.[characterId];
        const model = readPersonality(before?.personality?.cardKey ? before.personality : snapshot().personality);
        const { turnId, storyMinutes, storyStartMinutes } = turn;
        const accepted = () => {
            const msg = host.chat()[turn.messageIndex];
            return msg && createTurnId(turn.messageIndex, msg) === turnId;
        };
        const worldInfo = host.worldInfoForTurn?.(turnId) ?? { turnId, status: 'missing', entries: [] };
        const payload = { ...actor, turnId, targetMessage, contextMessages, profileFields,
            worldInfo: worldInfo.turnId === turnId ? { turnId, status: worldInfo.status, entries: worldInfo.entries || [] }
                : { turnId, status: 'missing', entries: [] },
            elapsedStoryMinutes: storyMinutes - storyStartMinutes,
            ...previousProfile(model, positions, turnId, player.key, [player.name, ...(player.aliases || [])]) };
        const source = { turnId, replaceObservation:Boolean(observationTurnId), messageIndex: turn.messageIndex, bodyText: targetMessage.text, storyMinutes, storyStartMinutes,
            backgroundTexts: personalityBackgroundTexts(payload),
            reservedEvidenceIds: payload.worldInfo.entries.flatMap(row => [row.entryId, row.uid, row.title]) };
        if (accepted() && await requestAndSave(payload, source, false)) result.observed = true;
    }
    return result;
}
