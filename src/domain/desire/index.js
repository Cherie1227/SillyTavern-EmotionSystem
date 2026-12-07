import { p } from '../params/index.js';
import { sha256 } from '../history/digest.js';
import { EPS } from '../primitives/index.js';
import { activationFor, effectiveLink, inferredActivationFor } from './emotion-links.js';
import { applyDesireFeedback, describeDesireEmotionFeedback } from './feedback.js';
import { compareDesireEvidencePosition, locateCurrentDesireEvidence, observedDesireFeedback } from './observed-feedback.js';
import { createDesire, desireId, pairedEmotionEvents, restoreDesire } from './records.js';
import { rankWeightFor } from './ranking.js';
import { authorGoalResult, repeatsFulfilledGoal } from './fulfillment.js';
import { ageDesire, computeImpulse, decideWindow, updateDrive, updateUrgency, urgencyFloor } from './values.js';

function supportRoots(desire, roots) {
    return Object.values(roots).filter(root =>
        effectiveLink(root.rootId, desire.rootCategory) === 1
        && root.sources.some(source => source.targetId === desire.target && !source.resolved && source.value > EPS))
        .map(root => root.rootId);
}

function currentSupport(desire, characterId, events) {
    return pairedEmotionEvents(desire, characterId, events).filter(event =>
        event.operation === 'stimulus' && event.deltaValue > EPS
        && effectiveLink(event.rootId, desire.rootCategory) === 1);
}

function groupObservations(characterId, rows, records) {
    const grouped = new Map();
    for (const row of rows) {
        const id = row.id ?? desireId(characterId, row);
        if (!id) continue;
        if (!records.has(id)) {
            if (row.id !== undefined || [...records.values()].some(record => repeatsFulfilledGoal(record, row))) continue;
            const created = createDesire(characterId, row);
            if (!created) continue;
            records.set(id, created);
        }
        const observations = grouped.get(id) ?? [];
        observations.push(row);
        grouped.set(id, observations);
    }
    return grouped;
}

function addInferences(records, frame) {
    for (const candidate of frame.inferredCandidates) {
        const id = desireId(frame.characterId, candidate);
        if (!id || records.has(id) || [...records.values()].some(record => repeatsFulfilledGoal(record, candidate))) continue;
        const supporting = currentSupport(candidate, frame.characterId, frame.emotionEvents);
        if (!supporting.some(event => event.rootId === candidate.rootId)) continue;
        const inferredFrom = supportRoots(candidate, frame.emotionRoots)
            .filter(rootId => supporting.some(event => event.rootId === rootId));
        const { activation } = inferredActivationFor(candidate, frame.emotionRoots);
        const created = createDesire(frame.characterId, candidate, { inferredFrom, activation });
        if (created) records.set(id, created);
    }
}

function newInputs(desire, observations, paired, feedback, consumed, locateEvidence) {
    const feedbackEvidence = new Set(feedback.filter(event => event.kind !== 'reply')
        .map(event => event.outcome?.evidenceId ?? event.evidenceId));
    const driveEvents = observations.flatMap(({ driveDelta }) => {
        const position = locateEvidence(driveDelta);
        return position ? [{ driveDelta, ...position }] : [];
    }).sort(compareDesireEvidencePosition);
    const goals = new Map();
    for (const { driveDelta: event } of driveEvents) {
        if (feedbackEvidence.has(event.evidenceId)) continue;
        const key = JSON.stringify([desire.id, 'goal', event.evidenceId]);
        if (!consumed.has(key) && !goals.has(key)) goals.set(key, event);
    }
    const causeKeys = [...goals.values(), ...paired].map(event =>
        JSON.stringify([desire.id, 'urgency', event.evidenceId])).filter(key => !consumed.has(key));
    return { goals, causeKeys };
}

function currentReadiness(observations, locateEvidence) {
    let latest;
    for (const row of observations) {
        const position = locateEvidence(row.readinessEvidence);
        if (position && (!latest || compareDesireEvidencePosition(position, latest) > 0)) {
            latest = { ...position, readiness: row.readiness };
        }
    }
    return latest?.readiness;
}

function completionKey(characterId, current) {
    const message = current.at(-1);
    if (!message || message.isUser === true || !message.messageRef || !message.text?.trim()) return null;
    return JSON.stringify([characterId, 'desireObservation', message.messageRef,
        message.turnId ?? message.variant?.turnId ?? sha256(message.text)]);
}

function updateOneDesire(desire, observations, frame, roots, consumed, isExisting) {
    if (desire.lifecycle === 'abandoned' || desire.lifecycle === 'fulfilled') return { desire, impulse: 0, feedback: [] };
    const abandon = observations.find(row => row.id === desire.id && frame.locateEvidence(row.abandon))?.abandon;
    if (isExisting && abandon) {
        return {
            desire: { ...desire, drive: 0, lifecycle: 'abandoned', abandonEvidence: { ...abandon } },
            impulse: 0, feedback: [],
        };
    }
    const paired = pairedEmotionEvents(desire, frame.characterId, frame.emotionEvents, {
        includeQueued: isExisting && desire.lifecycle === 'active',
    });
    const events = observedDesireFeedback(desire, observations, frame);
    const lastOutcome = events.filter(event => event.kind === 'outcome').at(-1)?.outcome;
    const narrative = lastOutcome?.status === 'success' && observations.map(row => row.outcome).find(outcome =>
        outcome?.evidenceId === lastOutcome.evidenceId && outcome.scope === 'goal' && desire.goalCriterion?.quote === outcome.criterionQuote);
    const fulfilled = narrative ? { ...narrative, source:'current' } : authorGoalResult(desire, frame);
    const { goals, causeKeys } = newInputs(desire, observations, paired, events, consumed, frame.locateEvidence);
    const mentions = observations.flatMap(row => [row, row.readinessEvidence, row.responseEvidence, row.silenceEvidence])
        .filter(evidence => frame.locateEvidence(evidence))
        .map(evidence => JSON.stringify([desire.id, 'mention', evidence.evidenceId]));
    const relatedEvidence = causeKeys.length > 0 || mentions.some(key => !consumed.has(key))
        || events.some(event => {
            const source = event.outcome ?? event.signal ?? event;
            return !consumed.has(JSON.stringify([source.evidenceId, desire.id, event.kind]));
        });
    for (const key of mentions) consumed.add(key);
    const next = isExisting ? ageDesire(desire, {
        deltaMinutes: frame.deltaMinutes, observationComplete: frame.observationComplete, relatedEvidence,
    }) : { ...desire };
    if (next.inferred && frame.emotionRoots) {
        const newlySupported = currentSupport(next, frame.characterId, frame.emotionEvents).map(event => event.rootId);
        const sourced = new Set([...next.inferredFrom, ...newlySupported]);
        next.inferredFrom = supportRoots(next, frame.emotionRoots).filter(rootId => sourced.has(rootId));
    }
    if ((relatedEvidence || fulfilled) && next.lifecycle === 'dormant') next.lifecycle = 'active';
    if (next.lifecycle !== 'active') return { desire: next, impulse: 0, feedback: [] };

    if (frame.observationComplete || relatedEvidence) {
        next.silentTurns = relatedEvidence ? 0 : (desire.silentTurns ?? 0) + 1;
    }
    const hasAction = observations.some(row =>
        ['acted', 'restrained', 'deferred'].includes(row.response) || row.silenceKind === 'restrained');
    if (frame.observationComplete && !hasAction && observations.some(row => row.silenceKind === 'ignored')) {
        next.ignoredForcedTurns = (desire.ignoredForcedTurns ?? 0) + 1;
    }
    if (relatedEvidence && next.urgencyCue === 'fading') next.urgencyCue = 'steady';
    for (const [key, goal] of goals) {
        next.drive = updateDrive(next.drive, goal.strength, goal.direction);
        consumed.add(key);
    }
    const { activation } = next.inferred ? inferredActivationFor(next, frame.emotionRoots, paired)
        : activationFor(next.rootCategory, roots);
    if (causeKeys.length) {
        next.urgency = updateUrgency(next.urgency, next.drive, activation);
        for (const key of causeKeys) consumed.add(key);
    }
    const impulse = computeImpulse(activation, currentReadiness(observations, frame.locateEvidence));
    const result = applyDesireFeedback(next, events, { consumedKeys: consumed });
    for (const key of result.consumedKeys) consumed.add(key);
    const settled = result.desire;
    if (fulfilled) {
        settled.lifecycle = 'fulfilled';
        settled.drive = 0;
        settled.urgency = 0;
        settled.fulfillmentEvidence = fulfilled;
    } else if (desire.goalCriterion && result.appliedEvents.some(event => event.kind === 'outcome')) {
        if (settled.motivation.lastOutcomeStatus === 'success') settled.motivation.lastOutcomeScope = 'step';
        else delete settled.motivation.lastOutcomeScope;
    }
    if (settled.lifecycle === 'active' && settled.silentTurns >= p('P-ACT-21') && settled.urgency <= urgencyFloor() + EPS) settled.lifecycle = 'dormant';
    const feedback = describeDesireEmotionFeedback(settled, result.appliedEvents, frame);
    return { desire: settled, impulse, feedback };
}

/** Settle an accepted D5 frame against a supplied pre-state and emit next-turn effects. */
export function reduceDesireTurn(previous, {
    characterId, currentUserId, currentUserName, roleMaterials, authorStatus, current = [], desires = [], inferredCandidates = [], goalCorrections = [],
    deltaMinutes, previousMinute, storyMinute, observationComplete = false, emotionRoots, emotionEvents = [], consumedKeys = [], previousPersonality,
}) {
    const existing = new Map((previous?.desires ?? []).map(desire => [desire.id, restoreDesire(desire)]));
    const records = new Map(existing);
    for (const correction of goalCorrections) {
        const prior = records.get(correction.id);
        if (prior && !prior.goalCriterion && prior.type === correction.previousName && prior.anchorQuote === correction.anchorQuote) {
            records.set(correction.id, { ...prior, type: correction.type, goalCriterion: correction.goalCriterion });
        }
    }
    const consumed = new Set(consumedKeys);
    const observedTurn = observationComplete ? completionKey(characterId, current) : null;
    const alreadyObserved = observedTurn !== null && consumed.has(observedTurn);
    const frame = {
        characterId, currentUserId, currentUserName, roleMaterials, authorStatus, locateEvidence: locateCurrentDesireEvidence(current),
        inferredCandidates, deltaMinutes: alreadyObserved ? 0 : deltaMinutes, previousMinute, storyMinute,
        observationComplete: observedTurn !== null && !alreadyObserved, emotionRoots, emotionEvents,
    };
    const roots = Object.values(emotionRoots ?? {}).map(root => ({ rootId: root.rootId, strength: root.value }));
    if (emotionRoots) addInferences(records, frame);
    const grouped = groupObservations(characterId, desires, records);
    const state = { desires: [] };
    const projections = [];
    const queuedFeedback = [];
    for (const [id, record] of records) {
        const settled = updateOneDesire(record, grouped.get(id) ?? [], frame, roots, consumed, existing.has(id));
        const { desire, impulse, feedback } = settled;
        if (['active','dormant'].includes(desire.lifecycle) && desire.inferred && desire.drive <= EPS && !desire.inferredFrom.length) continue;
        state.desires.push(desire);
        const rankScore = Math.max(desire.urgency, impulse, desire.drive)
            * rankWeightFor(previousPersonality, desire.rootCategory);
        projections.push({ id, impulse, window: decideWindow(desire, impulse), rankScore });
        queuedFeedback.push(...feedback);
    }
    if (observedTurn !== null && records.size) consumed.add(observedTurn);
    return { state, projections, queuedFeedback, consumedKeys: [...consumed] };
}
