import { DEFAULT_SETTINGS, EMOTION_BANDS, EMOTION_BY_ID } from './constants.js';
import { clamp, clone, createCharacterState, createEmotionState, ensureChatState, refreshEmotionSummary, round, stableHash } from './state.js';
import { applyMotivationUpdates } from './motivation.js';
import { applyDesireUpdates, decayDesireState } from './desire.js';
import { EVIDENCE_CONTRACT, normalizeEmotionUpdate, normalizeImmediateEmotion, normalizeReleaseUpdate } from './schema.js';

export function getEmotionBand(value) {
    const normalized = clamp(value, 0, 100);
    return EMOTION_BANDS.find((band) => band.exclusive ? normalized < band.max : normalized <= band.max) || EMOTION_BANDS.at(-1);
}

export function stimulate(value, stimulus, aftershockMultiplier = 1) {
    const current = clamp(value, 0, 100);
    if (current >= 100) return 100;
    return round(clamp(current + clamp(stimulus, 0, 100) * getEmotionBand(current).growth * aftershockMultiplier, 0, 100), 10);
}

export function repair(value, repairValue) {
    const current = clamp(value, 0, 100);
    return round(clamp(current - clamp(repairValue, 0, 100) * getEmotionBand(current).repair, 0, 100), 10);
}

export function decayEmotion(value, minutes, floor = 0) {
    let current = clamp(value, 0, 100);
    const resolvedFloor = clamp(floor, 0, current);
    let remaining = Math.max(0, Number(minutes) || 0);
    if (!remaining || current <= resolvedFloor) return current;
    // Carry unused story time into the next band, as if the same interval
    // had been narrated across several messages.
    for (let i = EMOTION_BANDS.indexOf(getEmotionBand(current)); i >= 0; i--) {
        const halfLife = EMOTION_BANDS[i].halfLifeMinutes;
        const lower = Math.max(resolvedFloor, EMOTION_BANDS[i - 1]?.max || 0);
        const untilBoundary = lower === resolvedFloor ? Infinity
            : halfLife * Math.log2((current - resolvedFloor) / (lower - resolvedFloor));
        if (remaining <= untilBoundary) {
            const residual = (current - resolvedFloor) * 2 ** (-remaining / halfLife);
            return residual < 0.005 ? resolvedFloor : resolvedFloor + residual;
        }
        current = lower;
        remaining -= untilBoundary;
    }
    return resolvedFloor;
}

export function decayPad(pad, minutes, halfLifeMinutes = DEFAULT_SETTINGS.padHalfLifeMinutes) {
    const elapsed = Math.max(0, Number(minutes) || 0);
    const safeHalfLife = Math.max(1, Number(halfLifeMinutes) || DEFAULT_SETTINGS.padHalfLifeMinutes);
    const factor = 2 ** (-elapsed / safeHalfLife);
    return {
        P: clamp(pad.P, -1, 1) * factor,
        A: clamp(pad.A, -1, 1) * factor,
        D: clamp(pad.D, -1, 1) * factor,
    };
}

export function settleRelease(resolution, importantUnresolved, currentValue = 100) {
    const Q = clamp(resolution, 0, 100);
    const current = clamp(currentValue, 0, 100);
    if (Q >= 100) return { value: 0, floor: 0, aftershock: false };
    const floor = importantUnresolved ? Math.min(20, current) : 0;
    const value = Math.max(floor, round(current * (1 - Q / 100), 10));
    return { value, floor, aftershock: Q > 0 && value > 0 };
}

function applyDelta(target, key, delta, min, max) {
    if (Number(delta)) target[key] = round(clamp(target[key] + Number(delta), min, max), 10);
}

const IMMEDIATE_HALF_LIFE_MINUTES = 30;

function recordChange(changes, emotionId, root, type, before, cause, extra = {}) {
    changes.push({
        type, emotionId, label: EMOTION_BY_ID[emotionId].label, rootId: root.rootId,
        before: round(before), after: round(root.value), delta: round(root.value - before), cause, ...extra,
    });
}

function advanceImmediateEmotionTime(character, minutes, options, changes) {
    if (!minutes) return;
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

function advancePersistentEmotionTime(character, minutes, sceneTransition, changes) {
    if (!minutes && !sceneTransition) return;
    for (const emotion of Object.values(character.emotions)) {
        for (const root of emotion.roots) {
            root.aftershock = false;
            if (!minutes) continue;
            const before = root.value;
            root.value = decayEmotion(before, minutes, root.unresolvedFloor);
            if (round(before) !== round(root.value)) recordChange(changes, emotion.id, root, 'decay', before, `剧情时间推进 ${minutes} 分钟`);
        }
        emotion.roots = emotion.roots.filter((root) => root.value > 0);
        refreshEmotionSummary(emotion);
    }
}

function applyImmediateReactions(character, updates, changes) {
    const assessed = new Map();
    for (const raw of updates || []) {
        const item = normalizeImmediateEmotion(raw);
        if (!item) continue;
        const existing = character.immediateEmotions.find((reaction) => reaction.emotionId === item.emotionId && reaction.rootId === item.rootId);
        if (EMOTION_BY_ID[item.emotionId].legacy && !existing
            && !character.emotions[item.emotionId]?.roots.some((root) => root.rootId === item.rootId)
            && !changes.some((change) => change.rootResolved && change.emotionId === item.emotionId && change.rootId === item.rootId)) continue;
        assessed.set(JSON.stringify([item.emotionId, item.rootId]), item);
        const before = existing?.value ?? 0;
        const value = item.value;
        if (!existing && !value) continue;
        const reaction = existing || { emotionId: item.emotionId, rootId: item.rootId };
        Object.assign(reaction, { value, cause: item.cause });
        if (!existing) character.immediateEmotions.push(reaction);
        if (value !== before) recordChange(changes, item.emotionId, reaction, 'immediate', before, item.cause);
    }
    const resolved = new Map(changes.filter((entry) => entry.rootResolved)
        .map((entry) => [JSON.stringify([entry.emotionId, entry.rootId]), entry]));
    character.immediateEmotions = character.immediateEmotions.filter((reaction) => {
        if (!reaction.value) return false;
        const key = JSON.stringify([reaction.emotionId, reaction.rootId]);
        if (assessed.has(key) || !resolved.has(key)) return true;
        // The earlier observation expired. Only an explicit report measures a residual.
        const { emotionId, rootId, cause, label } = resolved.get(key);
        changes.push({ type: 'immediate-expired', emotionId, label, rootId, before: round(reaction.value), after: null, delta: null, cause });
        return false;
    });
    return [...assessed.values()];
}

function timedEmotionUpdates(update, minutes) {
    // Stable order for older appraisals and for facts sharing a sequence.
    const steps = [];
    for (const raw of update?.releaseUpdates || []) {
        const release = normalizeReleaseUpdate(raw);
        if (release?.Q) steps.push(release);
    }
    for (const raw of update?.emotionUpdates || []) {
        const item = normalizeEmotionUpdate(raw);
        if (item && (item.S || item.R)) steps.push(item);
    }
    if (!steps.every((item) => item.sequence > 0)) return steps;
    steps.sort((a, b) => a.sequence - b.sequence);

    const anchors = new Map();
    let previous = 0;
    for (const { sequence, elapsedMinutes } of steps) {
        if (elapsedMinutes == null) continue;
        if (elapsedMinutes < previous || elapsedMinutes > minutes
            || (anchors.has(sequence) && anchors.get(sequence) !== elapsedMinutes)) return steps;
        previous = elapsedMinutes;
        anchors.set(sequence, elapsedMinutes);
    }
    // Unlocated facts are deferred to the next stated time or the end of the
    // passage. Do not invent a duration for consecutive paragraphs.
    let nextTime = minutes;
    for (let i = steps.length - 1; i >= 0; i--) {
        const step = steps[i];
        nextTime = anchors.get(step.sequence) ?? nextTime;
        step.time = nextTime;
    }
    return steps;
}

function applyEmotionStep(character, item, eventId, newEvent, processed, changes, aftershockMultiplier) {
    if (!newEvent && !item.evidenceId) return;
    const definition = EMOTION_BY_ID[item.emotionId];
    const emotion = character.emotions[item.emotionId] || createEmotionState(definition);
    if (!item.rootId && (item.Q || emotion.roots.length > 1)) return;
    const rootId = item.rootId || emotion.roots[0]?.rootId || 'legacy:' + item.emotionId;
    const evidenceId = item.evidenceId || eventId;
    const key = JSON.stringify([item.emotionId, rootId, evidenceId]);
    let root = emotion.roots.find((entry) => entry.rootId === rootId);
    if (processed.has(key) || root?.lastEventId === evidenceId) return;
    if (!root) {
        // Only an actual stimulus on an active label can start/reopen a root.
        if (!(item.S > 0) || definition.legacy) return;
        root = { rootId, value: 0, unresolvedFloor: 0, pendingRelease: false, aftershock: false, cause: '' };
        emotion.roots.push(root);
    }
    processed.add(key);
    root.lastEventId = evidenceId;
    const before = root.value;
    const evidence = item.sequence ? { evidenceId, sequence: item.sequence } : { evidenceId };
    if (item.elapsedMinutes != null && item.elapsedMinutes >= 0 && item.elapsedMinutes === item.time) {
        evidence.elapsedMinutes = item.elapsedMinutes;
    }
    if (item.Q) {
        const settled = settleRelease(item.Q, item.importantUnresolved, before);
        Object.assign(root, { value: settled.value, unresolvedFloor: settled.floor, aftershock: settled.aftershock, cause: item.note });
        recordChange(changes, definition.id, root, 'release', before, root.cause, {
            Q: item.Q, rootResolved: item.Q >= 100, ...evidence,
        });
    } else {
        const afterStimulus = stimulate(before, item.S, root.aftershock ? aftershockMultiplier : 1);
        const afterRepair = repair(afterStimulus, item.R);
        root.unresolvedFloor = item.importantUnresolved ? Math.min(20, afterStimulus) : 0;
        root.value = before === 0 && afterRepair === 0 ? 0 : Math.max(afterRepair, root.unresolvedFloor);
        root.cause = item.cause;
        recordChange(changes, definition.id, root, 'emotion', before, root.cause, {
            S: item.S, R: item.R, rootResolved: before > 0 && root.value === 0 && item.R > 0, ...evidence,
        });
    }
    emotion.roots = emotion.roots.filter((entry) => entry.value > 0);
    refreshEmotionSummary(emotion);
    character.emotions[item.emotionId] = emotion;
}

function applyEmotionUpdates(character, update, minutes, sceneTransition, newEvent, changes, aftershockMultiplier) {
    const steps = timedEmotionUpdates(update, minutes);
    let elapsed = steps[0]?.time ?? minutes;
    advancePersistentEmotionTime(character, elapsed, sceneTransition, changes);
    // Resolve legacy shorthand before any event changes the available roots.
    for (const item of steps) {
        if (!item.Q || item.rootId) continue;
        const roots = character.emotions[item.emotionId]?.roots;
        if (roots?.length === 1) item.rootId = roots[0].rootId;
    }
    const processed = new Set(character.processedEmotionEvidence);
    for (const item of steps) {
        const time = item.time ?? minutes;
        advancePersistentEmotionTime(character, time - elapsed, false, changes);
        elapsed = time;
        applyEmotionStep(character, item, update.eventId, newEvent, processed, changes, aftershockMultiplier);
    }
    advancePersistentEmotionTime(character, minutes - elapsed, false, changes);
    character.processedEmotionEvidence = [...processed].slice(-600);
}

const evidenceRows = ['emotionUpdates', 'immediateEmotionUpdates', 'releaseUpdates', 'desireUpdates', 'driveUpdates', 'motivationUpdates'];

function settledFactId(fact) {
    const passage = value => typeof value === 'string' ? value.trim().replace(/\s+/gu, ' ') : '';
    const anchor = passage(fact.anchorQuote);
    if (!anchor) return fact.evidenceId;
    const reaction = passage(fact.reactionQuote);
    const proof = JSON.stringify([anchor, reaction === anchor ? '' : reaction]);
    return `proof:${proof.length}:${stableHash(proof)}:${stableHash([...proof].reverse().join(''))}`;
}

// Reply IDs link facts to proposals only inside one reply. The journal settles
// every effect of the same verified passage under a stable evidence identity.
export function resolveAffectEvidence(appraisal) {
    if (appraisal.contractVersion !== EVIDENCE_CONTRACT) return appraisal;
    return { ...appraisal, characters: (appraisal.characters || []).map(update => {
        const aliases = new Map((update.facts || []).map(fact => [fact.evidenceId, settledFactId(fact)]));
        const remap = id => aliases.get(id) || id;
        const facts = new Map((update.facts || []).map(fact => {
            const evidenceId = remap(fact.evidenceId);
            return [evidenceId, { ...fact, evidenceId }];
        }));
        const result = { ...update, facts: [...facts.values()], stateEvidenceId: remap(update.stateEvidenceId) };
        for (const key of evidenceRows) {
            result[key] = (update[key] || []).map(row => ({ ...row, evidenceId: remap(row.evidenceId) }));
        }
        return result;
    }) };
}

// Older saves retained provider labels. Match those labels only through actual
// settled receipts so a common alias such as f1 cannot block a new occurrence.
export function settledAffectEvidence(character, eventLog) {
    const ids = new Set(character?.processedFactIds || []);
    if (!ids.size) return ids;
    for (const event of eventLog) {
        if (event?.characterId !== character.characterId || !Array.isArray(event.facts)) continue;
        for (const fact of event.facts) {
            if (fact && ids.has(fact.evidenceId)) ids.add(settledFactId(fact));
        }
    }
    return ids;
}

function freshCharacterFacts(update, prior) {
    const facts = update.facts.filter((fact) => !prior.has(fact.evidenceId));
    if (!facts.length) return null;
    if (facts.length === update.facts.length) return update;
    const fresh = new Set(facts.map((fact) => fact.evidenceId));
    const result = { ...update, facts };
    for (const key of evidenceRows) {
        result[key] = update[key].filter((entry) => fresh.has(entry.evidenceId));
    }
    if (!fresh.has(update.stateEvidenceId)) {
        result.stateEvidenceId = '';
        result.stateEvidenceQuote = '';
        result.padDelta = { P: 0, A: 0, D: 0 };
        result.stressDelta = 0;
        result.fatigueDelta = 0;
    }
    return result;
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

    const settledReport = resolveAffectEvidence(appraisal);
    const updatesById = new Map((settledReport.characters || []).map((entry) => [entry.characterId, entry]));
    const ids = new Set(updatesById.keys());
    if (minutes || appraisal.sceneTransition) {
        for (const character of Object.values(next.characters)) {
            if (character.trackingEnabled) ids.add(character.characterId);
        }
    }

    const grounded = appraisal.contractVersion === EVIDENCE_CONTRACT;
    for (const characterId of ids) {
        const proposed = updatesById.get(characterId);
        const existing = Object.hasOwn(next.characters, characterId) ? next.characters[characterId] : null;
        const update = grounded && proposed
            ? freshCharacterFacts(proposed, settledAffectEvidence(existing, options.evidenceEvents || next.eventLog))
            : proposed;
        if (!existing && !update) continue;
        const character = existing || createCharacterState(characterId, update.characterName, update.characterKind);
        const newEvent = Boolean(update) && !character.processedEvents.includes(update.eventId);
        const eventId = update?.eventId || '';
        const before = JSON.stringify(character);
        if (grounded && update) character.processedFactIds.push(...update.facts.map((fact) => fact.evidenceId));
        const applyLoad = grounded ? Boolean(update?.stateEvidenceId) : newEvent;
        const changes = [];
        advanceImmediateEmotionTime(character, minutes, options, changes);
        const desireChanges = minutes ? decayDesireState(character, minutes) : [];
        if (newEvent) {
            character.characterName = update.characterName || character.characterName;
            character.characterKind = ['npc', 'user'].includes(update.characterKind) ? update.characterKind : 'card';
            if (!existing && character.characterKind === 'npc') character.profileSource = 'narrative';
            character.processedEvents.push(eventId);
            character.processedEvents = character.processedEvents.slice(-300);
        }
        if (applyLoad) {
            for (const axis of ['P', 'A', 'D']) applyDelta(character.pad, axis, update.padDelta?.[axis], -1, 1);
            applyDelta(character, 'stress', update.stressDelta, 0, 100);
            applyDelta(character, 'fatigue', update.fatigueDelta, 0, 100);
        }
        applyEmotionUpdates(character, update, minutes, appraisal.sceneTransition, newEvent, changes, settings.aftershockMultiplier);

        // A new message can rekindle an immediate reaction to a previously settled event.
        const fastUpdates = applyImmediateReactions(character, update?.immediateEmotionUpdates, changes);
        const driveUpdates = newEvent ? update.driveUpdates || [] : (update?.driveUpdates || [])
            .filter((entry) => entry && (entry.kind !== 'attraction' || entry.evidenceId));
        const desireUpdates = newEvent ? update.desireUpdates : (update?.desireUpdates || []).filter((entry) => entry?.evidenceId);
        const desireResult = applyDesireUpdates(character, desireUpdates, {
            turnId, eventId, driveUpdates, allowGoalDriveUpdates: newEvent,
            motivationUpdates: update?.motivationUpdates || [], immediateUpdates: fastUpdates,
            facts: grounded ? new Map((update?.facts || []).map(fact => [fact.evidenceId, fact])) : null,
            emotionEvidence: [...(update?.emotionUpdates || []), ...(update?.immediateEmotionUpdates || []), ...(update?.releaseUpdates || [])],
        });
        const motivationChanges = applyMotivationUpdates(character, update?.motivationUpdates || [], {
            turnId, eventId, sceneTransition: appraisal.sceneTransition, immediateUpdates: fastUpdates,
        });
        desireChanges.push(...desireResult.changes, ...motivationChanges);

        const changed = JSON.stringify(character) !== before;
        if (changed) {
            character.lastChangedTurn = turnId;
            next.characters[characterId] = character;
            changedCharacterIds.push(characterId);
        }
        const emotionIds = [...new Set(changes.filter((change) => change.type === 'emotion').map((change) => change.emotionId))];
        const releaseIds = [...new Set(changes.filter((change) => change.type === 'release').map((change) => change.emotionId))];
        if (newEvent || applyLoad || (changed && (emotionIds.length || releaseIds.length || fastUpdates.length || driveUpdates.length || desireResult.desireIds.length || motivationChanges.length))) {
            appliedCharacterIds.push(characterId);
        }
        if (!changed) continue;
        logEntries.push({
            turnId, eventId, characterId, characterName: character.characterName,
            storyTimeAdvanceMinutes: minutes,
            emotionIds,
            releaseIds,
            desireIds: desireResult.desireIds, desireChanges, changes,
            ...(grounded && update ? { facts: clone(update.facts) } : {}),
            padDelta: applyLoad ? clone(update.padDelta) : { P: 0, A: 0, D: 0 },
            stressDelta: applyLoad ? update.stressDelta : 0,
            fatigueDelta: applyLoad ? update.fatigueDelta : 0,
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
    if (next.affectHistory) {
        next.affectHistory.rows = next.affectHistory.rows.filter(row => row.turnId !== snapshot.turnId);
        if (!next.affectHistory.rows.length) delete next.affectHistory;
    }
    next.snapshots = next.snapshots.slice(0, -1);
    next.processedTurns = next.processedTurns.filter((id) => id !== snapshot.turnId);
    next.relationshipSourceSnapshots = next.relationshipSourceSnapshots.filter(row => row.turnId !== snapshot.turnId);
    next.personalityTimeline = next.personalityTimeline.filter((row) => row.turnId !== snapshot.turnId);
    next.eventLog = next.eventLog.filter((entry) => entry.turnId !== snapshot.turnId);
    next.injectionLog = next.injectionLog.filter((entry) => entry.turnId !== snapshot.turnId);
    next.generationInjectionLog = next.generationInjectionLog.filter((entry) => entry.turnId !== snapshot.turnId);
    next.judgeInputLog = next.judgeInputLog.filter((entry) => entry.turnId !== snapshot.turnId);
    next.revision += 1;
    return { state: next, restored: true, restoredTurnId: snapshot.turnId };
}
