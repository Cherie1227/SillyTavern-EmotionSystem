import { applyPersonality, readPersonality } from './personality.js';
import { pendingPersonalityTurns, personalityCardKey, personalityRequest, readPersonalityResponse } from './personality-analysis.js';
import { createTurnId } from './prompt.js';
import { createCharacterState } from './state.js';

export function personalityFields(entry) {
    if (!entry || entry.trackingEnabled === false || entry.characterKind === 'user') return null;
    if (entry.profileFields) return Object.keys(entry.profileFields).length ? entry.profileFields : null;
    if (entry.profile && ['manual', 'world'].includes(entry.profileSource)) return { [entry.profileSource]: entry.profile };
    return null;
}

function applyReport(character, report, source, positions) {
    character.personality = applyPersonality(character.personality, report, source);
    if (source.turnId) {
        character.personality.observations.sort((a, b) => (positions.get(a.turnId) ?? -1) - (positions.get(b.turnId) ?? -1));
    }
    if (source.turnId && !character.personalityProcessedTurns?.includes(source.turnId)) {
        character.personalityProcessedTurns = [...(character.personalityProcessedTurns || []), source.turnId];
    }
}

export async function runPersonalityAnalysis(characterId, host, current) {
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
                || character.personalityProcessedTurns?.includes(source.turnId))) return false;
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
    if (snapshot().personality?.cardKey !== cardKey) {
        result.baseline = await requestAndSave({ ...actor, cardKey, profileFields }, { cardKey, profileFields }, true);
    }
    if (!stillCurrent()) return result;
    const timeline = host.getState().personalityTimeline;
    const positions = new Map(timeline.map((row, index) => [row.turnId, index]));
    const pending = pendingPersonalityTurns(timeline, host.chat(), snapshot(), createTurnId, player.key);
    for (const turn of pending) {
        if (!stillCurrent()) break;
        const { targetMessage, contextMessages } = host.input(turn.messageIndex);
        if (!targetMessage.text) continue;
        const model = readPersonality(snapshot().personality);
        const { turnId, storyMinutes, storyStartMinutes } = turn;
        const accepted = () => {
            const msg = host.chat()[turn.messageIndex];
            return msg && createTurnId(turn.messageIndex, msg) === turnId;
        };
        const payload = { ...actor, turnId, targetMessage, contextMessages, elapsedStoryMinutes: storyMinutes - storyStartMinutes,
            baselines: model.baselines, history: model.observations.filter((row) => (row.audience === 'shared' || row.audienceKey === player.key)
                && positions.get(row.turnId) < positions.get(turnId)) };
        const source = { turnId, messageIndex: turn.messageIndex, bodyText: targetMessage.text, storyMinutes, storyStartMinutes };
        if (accepted() && await requestAndSave(payload, source, false)) result.observed = true;
    }
    return result;
}
