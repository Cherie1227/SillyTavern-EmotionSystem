import { DEFAULT_SETTINGS, EMOTION_BANDS, EMOTION_BY_ID } from './constants.js';
import { clamp, clone, createCharacterState, createEmotionState, ensureChatState, refreshEmotionSummary, round } from './state.js';
import { applyDesireUpdates, decayDesireState } from './desire.js';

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

const IMMEDIATE_HALF_LIFE_MINUTES = 30;

function recordChange(changes, emotionId, root, type, before, cause, extra = {}) {
    changes.push({
        type, emotionId, label: EMOTION_BY_ID[emotionId].label, rootId: root.rootId,
        before, after: round(root.value), delta: round(root.value - before), cause, ...extra,
    });
}

function advanceEmotionTime(character, minutes, sceneTransition, options, changes) {
    if (!minutes && !sceneTransition) return;
    if (minutes) {
        character.pad = decayPad(character.pad, minutes, options.padHalfLifeMinutes);
        const factor = 2 ** (-minutes / IMMEDIATE_HALF_LIFE_MINUTES);
        for (const reaction of character.immediateEmotions) {
            const before = reaction.value;
            reaction.value *= factor;
            if (reaction.value < 0.05) reaction.value = 0;
            if (round(before) !== round(reaction.value)) {
                recordChange(changes, reaction.emotionId, reaction, 'immediate-decay', round(before), `剧情时间推进 ${minutes} 分钟`);
            }
        }
        character.immediateEmotions = character.immediateEmotions.filter((item) => item.value > 0);
    }
    for (const emotion of Object.values(character.emotions)) {
        for (const root of emotion.roots) {
            root.aftershock = false;
            if (!minutes || root.pendingRelease) continue;
            const before = root.value;
            root.value = decayEmotion(before, minutes, root.unresolvedFloor);
            if (before !== root.value) recordChange(changes, emotion.id, root, 'decay', before, `剧情时间推进 ${minutes} 分钟`);
        }
        emotion.roots = emotion.roots.filter((root) => root.value > 0);
        refreshEmotionSummary(emotion);
    }
}

function applyImmediateReactions(character, updates, changes) {
    for (const item of updates || []) {
        if (!item?.rootId || !item.cause || !Object.hasOwn(EMOTION_BY_ID, item.emotionId) || !Number.isFinite(item.value)) continue;
        const existing = character.immediateEmotions.find((reaction) => reaction.emotionId === item.emotionId && reaction.rootId === item.rootId);
        const before = existing?.value || 0;
        const value = clamp(item.value, 0, 100);
        if (!existing && !value) continue;
        const reaction = existing || { emotionId: item.emotionId, rootId: item.rootId };
        Object.assign(reaction, { value, cause: item.cause });
        if (!existing) character.immediateEmotions.push(reaction);
        if (value !== before) recordChange(changes, item.emotionId, reaction, 'immediate', round(before), item.cause);
    }
    character.immediateEmotions = character.immediateEmotions.filter((item) => item.value > 0);
}

function applyReleases(character, updates, eventId, changes) {
    if (!updates?.length) return;
    const originallyPending = new Map();
    for (const release of updates) {
        const emotion = character.emotions[release.emotionId];
        if (!emotion?.pendingRelease) continue;
        if (!originallyPending.has(emotion.id)) {
            originallyPending.set(emotion.id, emotion.roots.filter((item) => item.pendingRelease));
        }
        const pending = originallyPending.get(emotion.id);
        const root = release.rootId
            ? pending.find((item) => item.rootId === release.rootId)
            : pending.length === 1 ? pending[0] : null;
        if (!root?.pendingRelease) continue;

        const before = root.value;
        const settled = settleRelease(release.Q, release.importantUnresolved);
        Object.assign(root, {
            value: settled.value, unresolvedFloor: settled.floor, aftershock: settled.aftershock,
            pendingRelease: false, lastEventId: eventId,
        });
        if (release.note) root.cause = release.note;
        recordChange(changes, emotion.id, root, 'release', before, release.note || '处理临界释放', { Q: release.Q });
        emotion.roots = emotion.roots.filter((item) => item.value > 0);
        refreshEmotionSummary(emotion);
    }
}

function applyPersistentEmotions(character, updates, eventId, changes, aftershockMultiplier) {
    const processed = new Set();
    for (const item of updates || []) {
        const definition = Object.hasOwn(EMOTION_BY_ID, item?.emotionId) && EMOTION_BY_ID[item.emotionId];
        if (!definition) continue;
        const emotion = character.emotions[item.emotionId] || createEmotionState(definition);
        // Callers predating root IDs may address an unambiguous cause only.
        if (!item.rootId && emotion.roots.length > 1) continue;
        const rootId = String(item.rootId || emotion.roots[0]?.rootId || 'legacy:' + item.emotionId).trim();
        const key = JSON.stringify([item.emotionId, rootId]);
        if (!rootId || processed.has(key)) continue;
        processed.add(key);

        let root = emotion.roots.find((entry) => entry.rootId === rootId);
        if (!root) {
            if (!(item.S > 0)) continue;
            root = { rootId, value: 0, unresolvedFloor: 0, pendingRelease: false, aftershock: false, cause: '' };
            emotion.roots.push(root);
        }
        if (root.pendingRelease) continue;
        const before = root.value;
        const afterStimulus = stimulate(before, item.S, root.aftershock ? aftershockMultiplier : 1);
        const afterRepair = repair(afterStimulus, item.R);
        root.unresolvedFloor = item.importantUnresolved ? 20 : 0;
        root.value = before === 0 && afterRepair === 0 ? 0 : Math.max(afterRepair, root.unresolvedFloor);
        root.lastEventId = eventId;
        if (item.cause) root.cause = item.cause;
        if (root.value >= 100 && definition.criticalType === 'release') {
            root.pendingRelease = true;
            root.aftershock = false;
        }
        if (item.S || item.R || before !== root.value) {
            recordChange(changes, definition.id, root, 'emotion', before, root.cause, { S: item.S || 0, R: item.R || 0 });
        }
        emotion.roots = emotion.roots.filter((entry) => entry.value > 0);
        refreshEmotionSummary(emotion);
        character.emotions[item.emotionId] = emotion;
    }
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
    // Every settled floor needs its own undo point, even a floor with no new event.
    next.snapshots.push({ turnId, createdAt: settings.appliedAt, characters: clone(next.characters) });
    next.snapshots = next.snapshots.slice(-settings.maxSnapshots);

    const updatesById = new Map((appraisal.characters || []).map((entry) => [entry.characterId, entry]));
    const ids = new Set(updatesById.keys());
    if (minutes || appraisal.sceneTransition) {
        for (const character of Object.values(next.characters)) {
            if (character.trackingEnabled) ids.add(character.characterId);
        }
    }

    for (const characterId of ids) {
        const update = updatesById.get(characterId);
        const existing = Object.hasOwn(next.characters, characterId) ? next.characters[characterId] : null;
        const character = existing || createCharacterState(characterId, update.characterName, update.characterKind);
        const newEvent = Boolean(update) && !character.processedEvents.includes(update.eventId);
        const eventId = update?.eventId || '';
        const before = JSON.stringify(character);
        const changes = [];
        advanceEmotionTime(character, minutes, appraisal.sceneTransition, options, changes);
        const desireChanges = minutes ? decayDesireState(character, minutes) : [];
        if (newEvent) {
            character.characterName = update.characterName || character.characterName;
            character.characterKind = ['npc', 'user'].includes(update.characterKind) ? update.characterKind : 'card';
            if (!existing && character.characterKind === 'npc') character.profileSource = 'narrative';
            applyReleases(character, update.releaseUpdates, eventId, changes);
            for (const axis of ['P', 'A', 'D']) applyDelta(character.pad, axis, update.padDelta?.[axis], -1, 1);
            applyDelta(character, 'stress', update.stressDelta, 0, 100);
            applyDelta(character, 'fatigue', update.fatigueDelta, 0, 100);
            applyPersistentEmotions(character, update.emotionUpdates, eventId, changes, settings.aftershockMultiplier);
            character.processedEvents.push(eventId);
            character.processedEvents = character.processedEvents.slice(-300);
        }

        // A new message can rekindle an immediate reaction to a previously settled event.
        const fastUpdates = update?.immediateEmotionUpdates || [];
        applyImmediateReactions(character, fastUpdates, changes);
        const driveUpdates = newEvent ? update.driveUpdates || [] : (update?.driveUpdates || [])
            .filter((entry) => entry.kind !== 'attraction' && !entry.desireId);
        const desireResult = applyDesireUpdates(character, newEvent ? update.desireUpdates : [], {
            turnId, eventId, driveUpdates, allowGoalDriveUpdates: newEvent,
        });
        desireChanges.push(...desireResult.changes);

        const changed = JSON.stringify(character) !== before;
        if (changed) {
            character.lastChangedTurn = turnId;
            next.characters[characterId] = character;
            changedCharacterIds.push(characterId);
        }
        if (newEvent || (changed && (fastUpdates.length || driveUpdates.length))) appliedCharacterIds.push(characterId);
        if (!changed) continue;
        logEntries.push({
            turnId, eventId, characterId, characterName: character.characterName,
            storyTimeAdvanceMinutes: minutes,
            emotionIds: newEvent ? (update.emotionUpdates || []).map((item) => item.emotionId) : [],
            releaseIds: newEvent ? (update.releaseUpdates || []).map((item) => item.emotionId) : [],
            desireIds: desireResult.desireIds, desireChanges, changes,
            padDelta: newEvent ? clone(update.padDelta) : { P: 0, A: 0, D: 0 },
            stressDelta: newEvent ? update.stressDelta : 0,
            fatigueDelta: newEvent ? update.fatigueDelta : 0,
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
    next.characters = ensureChatState({ characters: snapshot.characters }).characters;
    next.snapshots = next.snapshots.slice(0, -1);
    next.processedTurns = next.processedTurns.filter((id) => id !== snapshot.turnId);
    next.eventLog = next.eventLog.filter((entry) => entry.turnId !== snapshot.turnId);
    next.injectionLog = next.injectionLog.filter((entry) => entry.turnId !== snapshot.turnId);
    next.generationInjectionLog = next.generationInjectionLog.filter((entry) => entry.turnId !== snapshot.turnId);
    next.judgeInputLog = next.judgeInputLog.filter((entry) => entry.turnId !== snapshot.turnId);
    next.revision += 1;
    return { state: next, restored: true, restoredTurnId: snapshot.turnId };
}
