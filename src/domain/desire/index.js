import { p } from '../params/index.js';
import { sha256 } from '../history/digest.js';
import { EPS } from '../primitives/index.js';
import { activationFor, desireFamilyFor, effectiveLink, inferredActivationFor } from './emotion-links.js';
import { applyDesireFeedback, describeDesireEmotionFeedback } from './feedback.js';
import { compareDesireEvidencePosition, locateCurrentDesireEvidence, observedDesireFeedback } from './observed-feedback.js';
import { createDesire, desireId, pairedEmotionEvents, restoreDesire } from './records.js';
import { rankWeightFor } from './ranking.js';
import { authorGoalResult, repeatsFulfilledGoal } from './fulfillment.js';
import { createDeadlineTiming, CURRENT_DESIRE_TIMING_VERSION, deadlineUrgencyAt } from './deadline-timing.js';
import { decisionDeadline, hasPendingDeadline, isExplicitRefusal } from './opportunity.js';
import { conditionChangeKey, pendingOpportunityPlan, settleOpportunityPlan } from './opportunity-plan.js';
import { ageDesire, baseUrgencyFor, computeImpulse, decideWindow, updateDrive, updateUrgency, urgencyFloor, waitingForOpening } from './values.js';

export const CURRENT_DESIRE_CAUSAL_VERSION = 2;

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

function overlaps(left, right) {
    if (!left || !right || !left.messageRef || left.messageRef !== right.messageRef) return false;
    return left.evidenceId === right.evidenceId || (Number.isSafeInteger(left.passageStart)
        && Number.isSafeInteger(right.passageStart) && left.passageStart < right.passageEnd && right.passageStart < left.passageEnd);
}

// A changed root can carry several causes and several desires may share a target.
// Attribute only the event/source supported for this particular goal.
function motiveEvents(desire, observations, frame) {
    if (desireFamilyFor(desire.rootCategory) === 'dark') return [];
    const events = [];
    for (const event of frame.emotionEvents) {
        if (event.characterId !== frame.characterId || !event.evidenceId) continue;
        const ownQueue = event.phase === 'queuedFeedback' && desire.id && event.sourceId === desire.id;
        if (!ownQueue && event.phase !== 'currentObservation') continue;
        const targetMatches = desire.target && desire.target === event.targetId && event.targetEvidence?.evidenceId;
        const explicit = observations.map(row => row.emotionMotive).filter(motive => motive?.rootId === event.rootId
            && overlaps(event, motive.emotion) && frame.locateEvidence(motive.intent));
        const directions = new Set(explicit.map(motive => motive.direction));
        if (directions.size > 1 || (explicit.length && event.targetId && event.targetId !== desire.target)) continue;
        if (!explicit.length && frame.desireCausalVersion >= CURRENT_DESIRE_CAUSAL_VERSION) continue;
        const linked = targetMatches && observations.some(row => overlaps(event, row.goalEvidence ?? row));
        if (!ownQueue && !explicit.length && !linked) continue;
        const direction = explicit[0]?.direction ?? effectiveLink(event.rootId, desire.rootCategory);
        if (!direction || !Number.isFinite(event.sourceValue)) continue;
        if (event.operation === 'stimulus' && event.sourceValue <= event.previousSourceValue) continue;
        events.push({ ...event, direction, strength: event.sourceValue,
            relevance: frame.emotionRoots?.[event.rootId]?.sources?.find(source => source.sourceId === event.sourceId)?.relevanceApplied
                ? 1 : event.relevance });
    }
    return events;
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
        const causes = frame.causalEvidence ? motiveEvents(candidate, [candidate], frame) : [];
        const supporting = frame.causalEvidence ? causes.filter(event => event.operation === 'stimulus' && event.direction > 0)
            : currentSupport(candidate, frame.characterId, frame.emotionEvents);
        if (!supporting.some(event => event.rootId === candidate.rootId)) continue;
        const inferredFrom = frame.causalEvidence ? supporting.map(event => event.rootId)
            : supportRoots(candidate, frame.emotionRoots).filter(rootId => supporting.some(event => event.rootId === rootId));
        const { activation } = frame.causalEvidence ? activationFor(candidate.rootCategory, causes)
            : inferredActivationFor(candidate, frame.emotionRoots);
        const created = createDesire(frame.characterId, candidate, { inferredFrom, activation,
            ...(frame.causalEvidence && { verifiedRoot: candidate.rootId }) });
        if (created) records.set(id, created);
    }
}

function newInputs(desire, observations, paired, feedback, consumed, frame) {
    const feedbackEvidence = new Set(feedback.filter(event => event.kind === 'action' || event.kind === 'outcome')
        .map(event => event.outcome?.evidenceId ?? event.evidenceId));
    const driveEvents = observations.flatMap(({ driveDelta }) => {
        const position = frame.locateEvidence(driveDelta);
        return position ? [{ driveDelta, ...position }] : [];
    }).sort(compareDesireEvidencePosition);
    const goals = new Map();
    const contradictory = new Set();
    for (const { driveDelta: event } of driveEvents) {
        if (feedbackEvidence.has(event.evidenceId)) continue;
        const key = JSON.stringify([desire.id, 'goal', event.evidenceId]);
        if (consumed.has(key) || contradictory.has(key)) continue;
        const prior = goals.get(key);
        if (!prior) goals.set(key, event);
        else if (frame.desireCausalVersion >= CURRENT_DESIRE_CAUSAL_VERSION && prior.direction !== event.direction) {
            contradictory.add(key);
            goals.delete(key);
        }
    }
    const urgencyKey = event => JSON.stringify([desire.id, 'urgency', event.evidenceId]);
    const causeKeys = [...goals.values(), ...paired].map(urgencyKey).filter(key => !consumed.has(key));
    const independentCause = goals.size > 0 || paired.some(event => event.phase === 'currentObservation' && !consumed.has(urgencyKey(event)));
    return { goals, causeKeys, independentCause };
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

function setDeadlineAnchor(desire, storyMinute, lastActionStartUrgency, changedAim) {
    if (!hasPendingDeadline(desire)) return;
    const action = desire.motivation.lastAction;
    if (lastActionStartUrgency === undefined && action.timing && !changedAim) return;
    const target = Math.max(lastActionStartUrgency ?? desire.urgency, baseUrgencyFor(desire.drive));
    const timing = createDeadlineTiming(storyMinute, action.dueMinute, desire.urgency, target);
    if (timing) desire.motivation.lastAction = { ...action, timing };
    else if (action.timing && changedAim) {
        desire.motivation.lastAction = { ...action };
        delete desire.motivation.lastAction.timing;
    }
}

function supersedesAppointment(event, desire, consumed) {
    if (event.kind === 'cancelOpportunity') return event.actionRef === desire.motivation.lastActionEvidence
        && !consumed.has(conditionChangeKey(event, desire.id));
    const evidence = event.outcome ?? event;
    if (consumed.has(JSON.stringify([evidence.evidenceId, desire.id, event.kind]))) return false;
    if (event.kind === 'outcome') return evidence.status === 'failure' && (evidence.decisionRefused ?? isExplicitRefusal(evidence.quote));
    return event.kind === 'action' && event.reclassifiedFrom !== 'deferred'
        && (Object.hasOwn(event, 'opportunityPlan') || decisionDeadline(event.quote, event.storyMinute) !== null);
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
    const paired = frame.causalEvidence ? motiveEvents(desire, observations, frame) : pairedEmotionEvents(desire, frame.characterId, frame.emotionEvents, {
        includeQueued: isExisting && desire.lifecycle === 'active',
    });
    const observed = observedDesireFeedback(desire, observations, frame);
    const lastOutcome = observed.filter(event => event.kind === 'outcome').at(-1)?.outcome;
    const narrative = lastOutcome?.status === 'success' && observations.map(row => row.outcome).find(outcome =>
        outcome?.evidenceId === lastOutcome.evidenceId && outcome.scope === 'goal' && desire.goalCriterion?.quote === outcome.criterionQuote);
    const fulfilled = narrative ? { ...narrative, source:'current' } : authorGoalResult(desire, frame);
    const timedRules = frame.desireTimingVersion === CURRENT_DESIRE_TIMING_VERSION;
    const scheduled = timedRules && hasPendingDeadline(desire);
    const replaced = scheduled && Number.isSafeInteger(frame.storyMinute) && frame.storyMinute >= desire.motivation.lastAction.dueMinute
        && (fulfilled || observed.some(event => supersedesAppointment(event, desire, consumed)));
    const events = replaced ? observed.filter(event => event.signal?.origin !== 'clock') : observed;
    const { goals, causeKeys, independentCause } = newInputs(desire, observations, paired, events, consumed, frame);
    const mentions = observations.flatMap(row => [row, row.readinessEvidence, row.responseEvidence, row.silenceEvidence])
        .filter(evidence => frame.locateEvidence(evidence))
        .map(evidence => JSON.stringify([desire.id, 'mention', evidence.evidenceId]));
    const observedChange = mentions.some(key => !consumed.has(key))
        || events.some(event => {
            if (event.kind === 'conditionUpdate' || event.kind === 'cancelOpportunity') return !consumed.has(conditionChangeKey(event, desire.id));
            const source = event.outcome ?? event.signal ?? event;
            return !consumed.has(JSON.stringify([source.evidenceId, desire.id, event.kind]));
        });
    const relatedEvidence = causeKeys.length > 0 || observedChange;
    const waiting = timedRules && waitingForOpening(desire.motivation);
    const evaluateDeadline = scheduled && !replaced && frame.deadlineClockEnabled && Number.isSafeInteger(frame.storyMinute);
    for (const key of mentions) consumed.add(key);
    const next = isExisting ? ageDesire(desire, {
        deltaMinutes: scheduled ? 0 : frame.deltaMinutes, observationComplete: frame.observationComplete,
        relatedEvidence: waiting ? independentCause || observedChange : relatedEvidence,
    }) : { ...desire };
    if (evaluateDeadline) {
        const scheduledUrgency = deadlineUrgencyAt(desire.motivation.lastAction.timing, frame.storyMinute);
        if (scheduledUrgency !== null) next.urgency = Math.max(next.urgency, scheduledUrgency);
    }
    if (next.inferred && frame.emotionRoots && frame.causalEvidence) {
        const activeRoots = new Set(paired.filter(event => event.direction > 0 && event.operation === 'stimulus').map(event => event.rootId));
        next.inferredFrom = [...new Set([...next.inferredFrom, ...activeRoots])]
            .filter(id => frame.emotionRoots[id]?.sources?.some(source => !source.resolved && source.value > EPS));
    } else if (next.inferred && frame.emotionRoots) {
        const newlySupported = currentSupport(next, frame.characterId, frame.emotionEvents).map(event => event.rootId);
        const sourced = new Set([...next.inferredFrom, ...newlySupported]);
        next.inferredFrom = supportRoots(next, frame.emotionRoots).filter(rootId => sourced.has(rootId));
    }
    if ((relatedEvidence || fulfilled || evaluateDeadline) && next.lifecycle === 'dormant') next.lifecycle = 'active';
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
    const { activation } = frame.causalEvidence ? activationFor(next.rootCategory, paired)
        : next.inferred ? inferredActivationFor(next, frame.emotionRoots, paired)
        : activationFor(next.rootCategory, roots);
    if (causeKeys.length) {
        // The goal's own emotional feedback has reached this calculation. Waiting
        // continues from the settled urgency and narrative time until a new external fact.
        const supported = !frame.causalEvidence || goals.size || paired.some(event => event.direction > 0 && event.operation === 'stimulus');
        if (supported && (!waiting || independentCause)) next.urgency = updateUrgency(next.urgency, next.drive, activation);
        for (const key of causeKeys) consumed.add(key);
    }
    const impulse = computeImpulse(activation, currentReadiness(observations, frame.locateEvidence));
    const result = applyDesireFeedback(next, events, { consumedKeys: consumed, desireTimingVersion: frame.desireTimingVersion });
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
    if (timedRules) {
        const changedAim = settled.drive !== desire.drive || settled.urgency !== next.urgency;
        const minute = frame.deadlineClockEnabled || result.lastActionStartUrgency !== undefined ? frame.storyMinute : null;
        settleOpportunityPlan(settled, minute, consumed);
        setDeadlineAnchor(settled, minute, result.lastActionStartUrgency, changedAim);
    }
    if (settled.lifecycle === 'active' && settled.silentTurns >= p('P-ACT-21') && settled.urgency <= urgencyFloor() + EPS
        && !(timedRules && (hasPendingDeadline(settled) || (settled.motivation.lastAction?.plan && pendingOpportunityPlan(settled.motivation))))) settled.lifecycle = 'dormant';
    const feedback = describeDesireEmotionFeedback(settled, result.appliedEvents, frame);
    return { desire: settled, impulse, feedback };
}

/** Settle an accepted D5 frame against a supplied pre-state and emit next-turn effects. */
export function reduceDesireTurn(previous, {
    characterId, currentUserId, currentUserName, roleMaterials, authorStatus, current = [], desires = [], inferredCandidates = [], goalCorrections = [],
    deltaMinutes, previousMinute, storyMinute, desireTimingVersion, deadlineClockEnabled = true,
    observationComplete = false, emotionRoots, emotionEvents = [], consumedKeys = [], previousPersonality,
    causalEvidence = false, desireCausalVersion = 0,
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
    const queuedFeedback = [];
    const frame = {
        characterId, currentUserId, currentUserName, roleMaterials, authorStatus, queuedReactions: queuedFeedback,
        causalEvidence, desireCausalVersion,
        locateEvidence: locateCurrentDesireEvidence(current),
        inferredCandidates, deltaMinutes: alreadyObserved ? 0 : deltaMinutes, previousMinute, storyMinute, desireTimingVersion, deadlineClockEnabled,
        observationComplete: observedTurn !== null && !alreadyObserved, emotionRoots, emotionEvents,
    };
    const roots = Object.values(emotionRoots ?? {}).map(root => ({ rootId: root.rootId, strength: root.value }));
    if (emotionRoots) addInferences(records, frame);
    const grouped = groupObservations(characterId, desires, records);
    const state = { desires: [] };
    const projections = [];
    for (const [id, record] of records) {
        const settled = updateOneDesire(record, grouped.get(id) ?? [], frame, roots, consumed, existing.has(id));
        const { desire, impulse, feedback } = settled;
        if (['active','dormant'].includes(desire.lifecycle) && desire.inferred && desire.drive <= EPS && !desire.inferredFrom.length) continue;
        state.desires.push(desire);
        const rankScore = Math.max(desire.urgency, impulse, desire.drive)
            * rankWeightFor(previousPersonality, desire.rootCategory);
        projections.push({ id, impulse, window: decideWindow(desire, impulse, desireTimingVersion), rankScore,
            ...(desireTimingVersion === CURRENT_DESIRE_TIMING_VERSION && { desireTimingVersion }) });
        queuedFeedback.push(...feedback);
    }
    if (observedTurn !== null && records.size) consumed.add(observedTurn);
    return { state, projections, queuedFeedback, consumedKeys: [...consumed] };
}
