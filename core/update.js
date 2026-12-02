import { DEFAULT_SETTINGS, EMOTION_BANDS, EMOTION_BY_ID } from './constants.js';
import { clamp, clone, createCharacterState, createEmotionState, ensureChatState, round } from './state.js';
import { applyDesireUpdates } from './desire.js';

export function getEmotionBand(value) {
    const normalized = clamp(value, 0, 100);
    return EMOTION_BANDS.find((band) => normalized <= band.max) || EMOTION_BANDS.at(-1);
}

export function stimulate(value, stimulus, aftershockMultiplier = 1) {
    const current = clamp(value, 0, 100);
    if (current >= 100) return 100;
    return round(clamp(current + clamp(stimulus, 0, 100) * getEmotionBand(current).growth * aftershockMultiplier, 0, 100));
}

export function repair(value, repairValue) {
    const current = clamp(value, 0, 100);
    return round(clamp(current - clamp(repairValue, 0, 100) * getEmotionBand(current).repair, 0, 100));
}

export function decayEmotion(value, minutes, floor = 0) {
    const current = clamp(value, 0, 100);
    const resolvedFloor = clamp(floor, 0, current);
    const elapsed = Math.max(0, Number(minutes) || 0);
    if (!elapsed || current <= resolvedFloor) return round(current);
    const halfLife = getEmotionBand(current).halfLifeMinutes;
    return round(resolvedFloor + (current - resolvedFloor) * 2 ** (-elapsed / halfLife));
}

export function decayPad(pad, minutes, halfLifeMinutes = DEFAULT_SETTINGS.padHalfLifeMinutes) {
    const elapsed = Math.max(0, Number(minutes) || 0);
    if (!elapsed) return { P: round(pad.P), A: round(pad.A), D: round(pad.D) };
    const safeHalfLife = Math.max(1, Number(halfLifeMinutes) || DEFAULT_SETTINGS.padHalfLifeMinutes);
    const factor = 2 ** (-elapsed / safeHalfLife);
    return {
        P: round(clamp(pad.P, -1, 1) * factor),
        A: round(clamp(pad.A, -1, 1) * factor),
        D: round(clamp(pad.D, -1, 1) * factor),
    };
}

export function settleRelease(resolution, importantUnresolved) {
    const Q = clamp(resolution, 0, 100);
    if (Q >= 100) return { value: 0, floor: 0, aftershock: false };
    const floor = importantUnresolved ? 20 : 0;
    const value = round(Math.max(floor, 60 - 0.6 * Q));
    return { value, floor, aftershock: value > 0 };
}

function applyDelta(target, key, delta, min, max) {
    target[key] = round(clamp(target[key] + (Number(delta) || 0), min, max));
}

export function applyAppraisal(currentState, appraisal, options = {}) {
    const next = ensureChatState(clone(currentState));
    const turnId = String(appraisal.turnId);
    if (next.processedTurns.includes(turnId)) {
        return { state: next, applied: false, reason: 'duplicate-turn', changedCharacterIds: [] };
    }

    const settings = {
        aftershockMultiplier: options.aftershockMultiplier ?? DEFAULT_SETTINGS.aftershockMultiplier,
        maxSnapshots: options.maxSnapshots ?? 10,
        maxEventLog: options.maxEventLog ?? 100,
        appliedAt: options.appliedAt || new Date().toISOString(),
    };
    const minutes = Math.max(0, Number(appraisal.storyTimeAdvanceMinutes) || 0);
    const changedCharacterIds = [];
    const appliedCharacterIds = [];
    const logEntries = [];
    const pendingCharacters = (appraisal.characters || []).filter((character) => {
        const existing = next.characters[character.characterId];
        return !existing?.processedEvents.includes(character.eventId);
    });

    if (pendingCharacters.length) {
        next.snapshots.push({
            turnId,
            createdAt: settings.appliedAt,
            characters: clone(next.characters),
        });
        next.snapshots = next.snapshots.slice(-settings.maxSnapshots);
    }

    for (const update of pendingCharacters) {
        const previous = next.characters[update.characterId];
        const character = previous
            ? ensureChatState({ characters: { [update.characterId]: previous } }).characters[update.characterId]
            : createCharacterState(update.characterId, update.characterName, update.characterKind);
        character.characterName = update.characterName || character.characterName;
        character.characterKind = ['npc', 'user'].includes(update.characterKind) ? update.characterKind : 'card';
        if (!previous && character.characterKind === 'npc') character.profileSource = 'narrative';
        const before = JSON.stringify(character);
        const changes = [];
        const pendingAtStart = new Set(
            Object.values(character.emotions)
                .filter((emotion) => emotion.pendingRelease)
                .map((emotion) => emotion.id),
        );

        if (minutes > 0 || appraisal.sceneTransition) {
            for (const emotion of Object.values(character.emotions)) emotion.aftershock = false;
        }
        if (minutes > 0) {
            character.pad = decayPad(character.pad, minutes, options.padHalfLifeMinutes);
            for (const emotion of Object.values(character.emotions)) {
                if (!emotion.pendingRelease) {
                    const beforeDecay = emotion.value;
                    emotion.value = decayEmotion(emotion.value, minutes, emotion.unresolvedFloor);
                    if (beforeDecay !== emotion.value) {
                        changes.push({
                            emotionId: emotion.id,
                            label: emotion.label,
                            type: 'decay',
                            before: beforeDecay,
                            after: emotion.value,
                            delta: round(emotion.value - beforeDecay),
                            cause: `剧情时间推进 ${minutes} 分钟`,
                        });
                    }
                }
            }
        }

        for (const release of update.releaseUpdates || []) {
            if (!pendingAtStart.has(release.emotionId)) continue;
            const definition = EMOTION_BY_ID[release.emotionId];
            if (!definition) continue;
            const emotion = character.emotions[release.emotionId] || createEmotionState(definition);
            const beforeRelease = emotion.value;
            const settled = settleRelease(release.Q, release.importantUnresolved);
            emotion.value = settled.value;
            emotion.unresolvedFloor = settled.floor;
            emotion.aftershock = settled.aftershock;
            emotion.pendingRelease = false;
            emotion.lastEventId = update.eventId;
            if (release.note) emotion.cause = release.note;
            character.emotions[release.emotionId] = emotion;
            changes.push({
                emotionId: release.emotionId,
                label: definition.label,
                type: 'release',
                before: beforeRelease,
                after: emotion.value,
                delta: round(emotion.value - beforeRelease),
                cause: release.note || '处理临界释放',
                Q: release.Q,
            });
        }

        for (const axis of ['P', 'A', 'D']) {
            character.pad[axis] = round(clamp(character.pad[axis] + (Number(update.padDelta?.[axis]) || 0), -1, 1));
        }
        applyDelta(character, 'stress', update.stressDelta, 0, 100);
        applyDelta(character, 'fatigue', update.fatigueDelta, 0, 100);

        for (const emotionUpdate of update.emotionUpdates || []) {
            const definition = EMOTION_BY_ID[emotionUpdate.emotionId];
            if (!definition) continue;
            const emotion = character.emotions[emotionUpdate.emotionId] || createEmotionState(definition);
            if (emotion.pendingRelease) continue;

            emotion.rootId = emotionUpdate.rootId || emotion.rootId;
            emotion.cause = emotionUpdate.cause || emotion.cause;
            emotion.unresolvedFloor = emotionUpdate.importantUnresolved ? 20 : 0;
            const multiplier = emotion.aftershock ? settings.aftershockMultiplier : 1;
            const previousValue = emotion.value;
            const afterStimulus = stimulate(previousValue, emotionUpdate.S, multiplier);
            const afterRepair = repair(afterStimulus, emotionUpdate.R);
            emotion.value = previousValue === 0 && afterRepair === 0
                ? 0
                : round(clamp(afterRepair, emotion.unresolvedFloor, 100));
            emotion.lastEventId = update.eventId;
            if (emotion.value >= 100 && definition.criticalType === 'release') {
                emotion.pendingRelease = true;
                emotion.aftershock = false;
            }
            character.emotions[emotionUpdate.emotionId] = emotion;
            if (emotionUpdate.S || emotionUpdate.R || previousValue !== emotion.value) {
                changes.push({
                    emotionId: emotionUpdate.emotionId,
                    label: definition.label,
                    type: 'emotion',
                    before: previousValue,
                    after: emotion.value,
                    delta: round(emotion.value - previousValue),
                    cause: emotionUpdate.cause,
                    S: emotionUpdate.S,
                    R: emotionUpdate.R,
                });
            }
        }

        const desireResult = applyDesireUpdates(character, update.desireUpdates || [], {
            turnId,
            eventId: update.eventId,
        });
        const desireChanges = desireResult.changes;

        character.processedEvents.push(update.eventId);
        character.processedEvents = character.processedEvents.slice(-300);
        if (JSON.stringify(character) !== before) {
            character.lastChangedTurn = turnId;
            changedCharacterIds.push(update.characterId);
        }
        next.characters[update.characterId] = character;
        appliedCharacterIds.push(update.characterId);
        logEntries.push({
            turnId,
            eventId: update.eventId,
            characterId: update.characterId,
            characterName: character.characterName,
            storyTimeAdvanceMinutes: minutes,
            emotionIds: (update.emotionUpdates || []).map((item) => item.emotionId),
            releaseIds: (update.releaseUpdates || []).map((item) => item.emotionId),
            desireIds: desireResult.desireIds,
            desireChanges,
            changes,
            padDelta: clone(update.padDelta),
            stressDelta: update.stressDelta,
            fatigueDelta: update.fatigueDelta,
            appliedAt: settings.appliedAt,
        });
    }

    next.processedTurns.push(turnId);
    next.processedTurns = next.processedTurns.slice(-100);
    next.eventLog.push(...logEntries);
    next.eventLog = next.eventLog.slice(-settings.maxEventLog);
    next.revision += 1;
    return { state: next, applied: true, changedCharacterIds, appliedCharacterIds };
}

export function restoreLatestSnapshot(currentState) {
    const next = ensureChatState(clone(currentState));
    const snapshot = next.snapshots.at(-1);
    if (!snapshot) return { state: next, restored: false };
    next.characters = clone(snapshot.characters);
    next.snapshots = next.snapshots.slice(0, -1);
    next.processedTurns = next.processedTurns.filter((id) => id !== snapshot.turnId);
    next.eventLog = next.eventLog.filter((entry) => entry.turnId !== snapshot.turnId);
    next.injectionLog = next.injectionLog.filter((entry) => entry.turnId !== snapshot.turnId);
    next.generationInjectionLog = next.generationInjectionLog.filter((entry) => entry.turnId !== snapshot.turnId);
    next.judgeInputLog = next.judgeInputLog.filter((entry) => entry.turnId !== snapshot.turnId);
    next.revision += 1;
    return { state: next, restored: true, restoredTurnId: snapshot.turnId };
}
