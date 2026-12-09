import { desireId } from './records.js';
import { settlesDesireOutcome } from './feedback.js';
import { scheduledOpportunity, verifiedOpening } from './opportunity.js';
import { CURRENT_DESIRE_TIMING_VERSION } from './deadline-timing.js';

const actionResponses = new Set(['acted', 'restrained', 'deferred']);
const eventOrder = { action: 0, outcome: 1, conditionUpdate: 2, cancelOpportunity: 3, reply: 4 };
const nonempty = value => typeof value === 'string' && Boolean(value.trim());
const validStrength = value => Number.isInteger(value) && value >= 0 && value <= 100;

export function locateCurrentDesireEvidence(current) {
    const messagesByRef = new Map();
    for (const [index, message] of current.entries()) {
        if (!nonempty(message?.messageRef) || typeof message.text !== 'string') continue;
        messagesByRef.set(message.messageRef, messagesByRef.has(message.messageRef) ? null : { ...message, index });
    }
    return evidence => {
        if (!nonempty(evidence?.evidenceId) || !nonempty(evidence.quote)) return null;
        const message = messagesByRef.get(evidence.messageRef);
        if (!message) return null;
        const offset = evidence.passageStart ?? message.text.indexOf(evidence.quote);
        // An exact quote may still occur more than once.
        if (!Number.isSafeInteger(offset) || offset < 0 || message.text.slice(offset, offset + evidence.quote.length) !== evidence.quote
            || (evidence.passageStart === undefined && message.text.indexOf(evidence.quote, offset + 1) !== -1)) return null;
        return { message, offset };
    };
}

function quoteFields({ evidenceId, messageRef, quote }) {
    return { evidenceId, messageRef, quote };
}

function reactionFields(evidence, locateEvidence) {
    return Array.isArray(evidence.reactions)
        ? { reactions: evidence.reactions.filter(reaction => locateEvidence(reaction)) } : {};
}

export function compareDesireEvidencePosition(left, right) {
    return left.message.index - right.message.index || left.offset - right.offset;
}

function confirmReply(signal, emotionEvents, characterId, currentUserId, desireTarget) {
    if (signal.kind === 'opportunityChange') {
        return signal.before === 'blocked' && signal.after === 'available'
            ? { kind: signal.kind, before: signal.before, after: signal.after,
                ...(signal.actionRef && { actionRef: signal.actionRef }), ...quoteFields(signal) }
            : null;
    }
    if (signal.kind !== 'newRoot' && signal.kind !== 'rootDelta') return null;
    const matches = emotionEvents.filter(event =>
        event.phase === 'currentObservation' && event.characterId === characterId
        && event.rootId === signal.rootId && event.evidenceId === signal.evidenceId
        && event.messageRef === signal.messageRef && event.quote === signal.quote
        && (!event.targetId || event.targetId === currentUserId || event.targetId === desireTarget));
    if (matches.length !== 1) return null;
    const [effect] = matches;
    const verified = signal.kind === 'newRoot'
        ? effect.previousRootValue === 0 && Number.isFinite(effect.rootValue) && effect.rootValue > 0
        : effect.previousRootValue > 0 && Number.isFinite(effect.deltaValue);
    if (!verified) return null;
    return {
        kind: signal.kind, rootId: signal.rootId, ...quoteFields(signal),
        ...(signal.kind === 'rootDelta' ? { deltaValue: effect.deltaValue } : {}),
    };
}

/** Order this desire's accepted observations by exact current-text position (§7.5). */
export function observedDesireFeedback(desire, observations, {
    current = [], locateEvidence = locateCurrentDesireEvidence(current), characterId, currentUserId, emotionEvents = [],
    previousMinute, storyMinute, desireTimingVersion, deadlineClockEnabled = true,
} = {}) {
    const ordered = [];
    const timedRules = desireTimingVersion === CURRENT_DESIRE_TIMING_VERSION;
    const canReceiveReply = nonempty(currentUserId) && nonempty(characterId) && characterId !== currentUserId;
    for (const observation of observations) {
        if (!observation || (observation.id ?? desireId(characterId, observation)) !== desire.id) continue;
        const directAction = actionResponses.has(observation.response);
        const response = directAction ? observation.response : observation.silenceKind;
        const actionEvidence = directAction ? observation.responseEvidence
            : response === 'restrained' ? observation.silenceEvidence : null;
        const action = locateEvidence(actionEvidence);
        const reclassified = response === 'restrained' && observation.reclassifiedFrom === 'deferred';
        if (action && (validStrength(observation.responseStrength) || reclassified)) {
            ordered.push({
                ...action, event: {
                    kind: 'action', response, ...quoteFields(actionEvidence), ...reactionFields(actionEvidence, locateEvidence),
                    ...(reclassified ? { reclassifiedFrom: 'deferred' } : { strength: observation.responseStrength }),
                    ...(Number.isSafeInteger(storyMinute) && { storyMinute }),
                    ...(timedRules && !reclassified && Object.hasOwn(observation, 'opportunityPlan')
                        && { opportunityPlan: observation.opportunityPlan }),
                },
            });
        }
        if (timedRules) {
            const actionRef = desire.motivation?.lastActionEvidence;
            const lastAction = desire.motivation?.lastAction;
            for (const update of Array.isArray(observation.conditionUpdates) ? observation.conditionUpdates : []) {
                const position = locateEvidence(update);
                if (!position || !actionRef || update.actionRef !== actionRef || !['met', 'blocked'].includes(update.status)
                    || !lastAction?.plan?.conditions.some(c => c.kind === 'fact' && c.quote === update.conditionQuote)) continue;
                ordered.push({ ...position, event: { kind: 'conditionUpdate', actionRef, conditionQuote: update.conditionQuote,
                    status: update.status, ...quoteFields(update) } });
            }
            const cancel = observation.cancelOpportunity;
            const position = locateEvidence(cancel);
            if (position && actionRef && cancel.actionRef === actionRef) {
                ordered.push({ ...position, event: { kind: 'cancelOpportunity', actionRef, ...quoteFields(cancel) } });
            }
        }
        const { outcome, replySignal } = observation;
        const outcomePosition = locateEvidence(outcome);
        if (outcomePosition && settlesDesireOutcome(outcome.status, desireTimingVersion) && validStrength(outcome.strength)) {
            ordered.push({
                ...outcomePosition, event: {
                    kind: 'outcome', outcome: { status: outcome.status, strength: outcome.strength,
                        ...(typeof outcome.decisionRefused === 'boolean' && { decisionRefused: outcome.decisionRefused }),
                        ...quoteFields(outcome), ...reactionFields(outcome, locateEvidence) },
                },
            });
        }
        const reply = locateEvidence(replySignal);
        const bound = replySignal?.actionRef && reply && verifiedOpening(replySignal, {
            lastAction: desire.motivation?.lastAction, lastActionRef: desire.motivation?.lastActionEvidence,
        }, reply.message, replySignal.quote, currentUserId);
        if (replySignal?.actionRef && !bound) continue;
        if (bound || (canReceiveReply && reply?.message.isUser === true && reply.message.speakerId === currentUserId)) {
            const signal = confirmReply(replySignal, emotionEvents, characterId, currentUserId, desire.target);
            if (signal) ordered.push({ ...reply, event: { kind: 'reply', signal } });
        }
    }

    ordered.sort((left, right) => compareDesireEvidencePosition(left, right) || eventOrder[left.event.kind] - eventOrder[right.event.kind]);
    const lastActionIsKnown = nonempty(desire.motivation?.lastActionEvidence);
    const firstAction = ordered.find(({ event }) => event.kind === 'action');
    const events = ordered.filter(item => item.event.kind !== 'reply' || lastActionIsKnown
        || (firstAction && compareDesireEvidencePosition(firstAction, item) < 0)).map(({ event }) => event);
    const deadline = (!timedRules || deadlineClockEnabled) && scheduledOpportunity(desire, previousMinute, storyMinute, timedRules);
    if (deadline) events.push({ kind: 'reply', signal: deadline });
    return events;
}
