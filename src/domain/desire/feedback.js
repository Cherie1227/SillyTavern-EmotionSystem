import { EMOTION_ROOT_IDS } from '../emotion/index.js';
import { p } from '../params/index.js';
import { atStrict, pulse, ratio } from '../primitives/index.js';
import { desireFamilyFor } from './emotion-links.js';
import { responded, updateDrive, urgencyFloor } from './values.js';
import { CURRENT_DESIRE_TIMING_VERSION } from './deadline-timing.js';
import { decisionDeadline, isExplicitRefusal, opportunityClosed } from './opportunity.js';
import { conditionChangeKey, recordPlanChange, registerOpportunityPlan } from './opportunity-plan.js';

const actionBands = Object.freeze({
    acted: ['P-ACT-10'],
    restrained: ['P-ACT-11', 'P-ACT-12'],
    deferred: ['P-ACT-13', 'P-ACT-14'],
});
const outcomeStatuses = new Set(['success', 'failure', 'partial', 'unknown']);
// An undetermined result may be recorded in the judged floor. It is not a
// settled consequence and cannot overwrite an earlier action or confirmed outcome.
export function settlesDesireOutcome(status, desireTimingVersion) {
    return outcomeStatuses.has(status) && (status !== 'unknown' || desireTimingVersion !== CURRENT_DESIRE_TIMING_VERSION);
}
const emotionRoots = new Set(EMOTION_ROOT_IDS);

// Frozen snapshots predating evidence-based reactions used the B.15 table.
// Freshly parsed action/outcome events always carry their own reactions array.
const feedbackFamilies = ['approach', 'power', 'conflict', 'avoidance', 'dark'];
const feedbackRows = [
    ['acted', ['hope', 'hope', 'hope', 'hope', 'hope']],
    ['restrained', ['anger', 'anger', 'anger', 'anxiety', 'anger']],
    ['deferred', [null, null, null, null, null]],
    ['success', ['joy', 'pride', 'joy', 'relief', 'joy']],
    ['failure', ['disappointment', 'anger', 'anger', 'anxiety', 'anger']],
    ['unmet', [null, null, null, null, null]],
];
const successOverrides = [
    ['被认可', { rootId: 'pride', operation: 'stimulus' }],
    ['保护', { rootId: 'joy', operation: 'stimulus' }],
    ['求证', { rootId: 'disappointment', operation: 'stimulus' }],
    ['自我惩罚', { rootId: 'guilt', operation: 'repair' }],
];
const feedbackByKind = new Map(feedbackRows);
const overridesByCategory = new Map(successOverrides);
if (feedbackByKind.size !== feedbackRows.length || overridesByCategory.size !== successOverrides.length
    || new Set(feedbackFamilies).size !== feedbackFamilies.length) {
    throw new Error('E-DES-EMO 的事件、欲望族和槽级例外必须唯一');
}
if (feedbackRows.some(([, roots]) => roots.length !== feedbackFamilies.length
    || roots.some(rootId => rootId !== null && !emotionRoots.has(rootId)))
    || successOverrides.some(([category, { rootId }]) => !desireFamilyFor(category) || !emotionRoots.has(rootId))) {
    throw new Error('E-DES-EMO 只允许使用完整的欲望族和已定义的情绪根');
}

function isStrength(value) {
    return Number.isInteger(value) && value >= 0 && value <= 100;
}

function replyTriggers(signal) {
    if (signal?.kind === 'opportunityChange') {
        return signal.before === 'blocked' && signal.after === 'available';
    }
    if (!emotionRoots.has(signal?.rootId)) return false;
    if (signal.kind === 'newRoot') return true;
    return signal.kind === 'rootDelta' && Number.isFinite(signal.deltaValue)
        && Math.abs(signal.deltaValue) >= atStrict(p('P-ACT-20'), 0.5);
}

function applyAction(desire, action, timedRules) {
    if (isStrength(action.strength)) {
        const [urgencyBand, frustrationBand] = actionBands[action.response];
        const intensity = action.strength / 100;
        desire.urgency = Math.max(urgencyFloor(), pulse(desire.urgency, atStrict(p(urgencyBand), intensity), -1));
        if (frustrationBand) {
            desire.frustration = pulse(desire.frustration, atStrict(p(frustrationBand), intensity), 1);
        }
    }
    desire.motivation.response = action.response;
    desire.motivation.lastActionEvidence = action.evidenceId;
    delete desire.motivation.lastOutcomeStatus;
    delete desire.motivation.lastOutcome;
    delete desire.motivation.decisionRefused;
    if (action.messageRef && action.quote) {
        desire.motivation.lastAction = { messageRef: action.messageRef, quote: action.quote };
        if (timedRules && Object.hasOwn(action, 'opportunityPlan')) {
            registerOpportunityPlan(desire.motivation.lastAction, action.opportunityPlan, action.storyMinute);
        } else {
            const due = action.reclassifiedFrom === 'deferred' ? null : decisionDeadline(action.quote, action.storyMinute);
            if (due !== null) desire.motivation.lastAction.dueMinute = due;
        }
    } else {
        delete desire.motivation.lastAction;
    }
}

function applyOutcome(desire, outcome, desireTimingVersion) {
    const keepDecision = desireTimingVersion === CURRENT_DESIRE_TIMING_VERSION
        && (Boolean(desire.motivation.lastActionEvidence) || responded(desire.motivation.response));
    const intensity = outcome.strength / 100;
    if (outcome.status === 'success') {
        desire.frustration = 0;
        desire.drive = updateDrive(desire.drive, outcome.strength, -1);
        desire.urgency = urgencyFloor();
        if (!keepDecision) desire.motivation.response = 'acted';
    } else {
        const failed = outcome.status === 'failure';
        const frustrationBand = p(failed ? 'P-ACT-15' : 'P-ACT-17');
        if (Array.isArray(outcome.reactions)) {
            // Keep the calibrated middle and upper rates. Scale very weak
            // outcomes down to zero, then apply them to the remaining room.
            const rate = Math.min(atStrict(frustrationBand, intensity), (frustrationBand[0] + frustrationBand[1]) * intensity);
            desire.frustration = ratio(desire.frustration, rate, 100, 1);
        } else {
            desire.frustration = pulse(desire.frustration, atStrict(frustrationBand, intensity), 1);
        }
        if (failed) {
            desire.urgency = pulse(desire.urgency, atStrict(p('P-ACT-16'), intensity), 1);
        }
        if (!keepDecision) desire.motivation.response = 'unmet';
    }
    desire.motivation.lastOutcomeEvidence = outcome.evidenceId;
    desire.motivation.lastOutcomeStatus = outcome.status;
    if (Array.isArray(outcome.reactions)) {
        desire.motivation.lastOutcome = { status: outcome.status, messageRef: outcome.messageRef, quote: outcome.quote,
            evidenceId: outcome.evidenceId };
    }
    if (outcome.status === 'failure' && (outcome.decisionRefused ?? isExplicitRefusal(outcome.quote))) {
        desire.motivation.decisionRefused = true;
    }
}

function eligiblePayload(event, desireTimingVersion) {
    switch (event?.kind) {
        case 'action':
            if (event.response === 'restrained' && event.reclassifiedFrom === 'deferred' && event.strength === undefined) return event;
            return Object.hasOwn(actionBands, event.response) && isStrength(event.strength) ? event : null;
        case 'outcome':
            return settlesDesireOutcome(event.outcome?.status, desireTimingVersion) && isStrength(event.outcome.strength) ? event.outcome : null;
        case 'reply':
            return replyTriggers(event.signal) ? event.signal : null;
        default:
            return null;
    }
}

/** Apply evidence already tied to this desire, in the chronology established by the caller (§7.5). */
export function applyDesireFeedback(desire, events, { consumedKeys = [], desireTimingVersion } = {}) {
    const next = { ...desire, motivation: { ...desire.motivation } };
    const consumed = new Set(consumedKeys);
    const appliedEvents = [];
    const timedRules = desireTimingVersion === CURRENT_DESIRE_TIMING_VERSION;
    let lastActionStartUrgency;
    if (next.lifecycle !== 'active') return { desire: next, consumedKeys: [...consumed], appliedEvents };

    for (const event of events) {
        if (timedRules && (event.kind === 'conditionUpdate' || event.kind === 'cancelOpportunity')) {
            const key = conditionChangeKey(event, next.id);
            if (!consumed.has(key) && event.evidenceId && event.messageRef && event.quote && recordPlanChange(next.motivation, event)) {
                consumed.add(key);
                appliedEvents.push(event);
            }
            continue;
        }
        const payload = eligiblePayload(event, desireTimingVersion);
        if (typeof payload?.evidenceId !== 'string' || !payload.evidenceId.trim()) continue;
        const key = JSON.stringify([payload.evidenceId, next.id, event.kind]);
        if (consumed.has(key)) continue;

        switch (event.kind) {
            case 'action':
                lastActionStartUrgency = next.urgency;
                applyAction(next, payload, timedRules);
                appliedEvents.push({ ...event });
                break;
            case 'outcome':
                applyOutcome(next, payload, desireTimingVersion);
                appliedEvents.push({ ...event, outcome: { ...payload } });
                break;
            case 'reply':
                if (opportunityClosed(next.motivation)) continue;
                if (timedRules && next.motivation.lastAction && (Object.hasOwn(next.motivation.lastAction, 'plan')
                    || next.motivation.lastAction.cancelled)) continue;
                if (payload.actionRef && (payload.actionRef !== next.motivation.lastActionEvidence
                    || next.motivation.response === 'none')) continue;
                next.motivation.response = 'none';
                next.urgencyCue = 'rising';
                appliedEvents.push({ ...event, signal: { ...payload } });
                break;
        }
        consumed.add(key);
    }
    return { desire: next, consumedKeys: [...consumed], appliedEvents,
        ...(desireTimingVersion === CURRENT_DESIRE_TIMING_VERSION && lastActionStartUrgency !== undefined && { lastActionStartUrgency }) };
}

function fearOrAnxietyDeclined(emotionEvents, characterId) {
    let fearDelta = 0;
    let anxietyDelta = 0;
    for (const event of emotionEvents) {
        if (event.phase !== 'currentObservation' || !Number.isFinite(event.deltaValue)
            || (characterId !== undefined && event.characterId !== characterId)) continue;
        if (event.rootId === 'fear') fearDelta += event.deltaValue;
        if (event.rootId === 'anxiety') anxietyDelta += event.deltaValue;
    }
    return fearDelta < 0 || anxietyDelta < 0;
}

function samePassage(left, right) {
    if (left.evidenceId && left.evidenceId === right.evidenceId) return true;
    return left.messageRef && left.messageRef === right.messageRef
        && Number.isSafeInteger(left.passageStart) && Number.isSafeInteger(right.passageStart)
        && ((left.passageStart <= right.passageStart && right.passageEnd <= left.passageEnd)
            || (right.passageStart <= left.passageStart && left.passageEnd <= right.passageEnd));
}

function appendObservedReactions(descriptors, desire, event, payload, context) {
    const { characterId, emotionEvents = [], queuedReactions = [] } = context;
    for (const reaction of payload.reactions) {
        const { rootId, operation } = reaction;
        if (!emotionRoots.has(rootId) || !['stimulus', 'repair'].includes(operation)
            || !isStrength(reaction.strength) || !reaction.strength) continue;
        const priorEffect = effect => effect.rootId === rootId && effect.operation === operation
            && effect.characterId === characterId && (samePassage(reaction, effect) || effect.evidenceId === payload.evidenceId);
        if (emotionEvents.some(effect => effect.phase === 'currentObservation' && priorEffect(effect))
            || queuedReactions.some(priorEffect) || descriptors.some(priorEffect)) continue;
        const sourceId = operation === 'repair' ? reaction.sourceId ?? desire.id : desire.id;
        if (operation === 'repair' && !context.emotionRoots?.[rootId]?.sources?.some(source => source.sourceId === sourceId && source.value > 0)) continue;
        if (rootId === 'relief' && operation === 'stimulus') {
            const concern = reaction.concern;
            if (!concern || !emotionEvents.some(effect => effect.phase === 'currentObservation' && effect.operation === 'repair'
                && effect.characterId === characterId && effect.rootId === concern.rootId && effect.sourceId === concern.sourceId
                && effect.previousSourceValue > effect.sourceValue && samePassage(effect, concern)
                && (samePassage(effect, payload) || samePassage(effect, reaction)))) continue;
        }
        const action = event.kind === 'action';
        descriptors.push({
            ...reaction, characterId, sourceId, event: action ? event.response : payload.status,
            strength: atStrict(p(action ? 'P-ACT-18' : 'P-ACT-19'), reaction.strength / 100),
            ...(rootId === 'relief' && operation === 'stimulus' && { reliefQualified: true }),
        });
    }
}

/** Build next-turn E9 descriptors from applied feedback and this character's accepted emotion events. */
export function describeDesireEmotionFeedback(desire, appliedEvents, context = {}) {
    const { emotionEvents = [], characterId } = context;
    const descriptors = [];
    for (const event of appliedEvents) {
        if (event.kind !== 'action' && event.kind !== 'outcome') continue;
        const isAction = event.kind === 'action';
        const payload = isAction ? event : event.outcome;
        if (Array.isArray(payload.reactions)) {
            appendObservedReactions(descriptors, desire, event, payload, context);
            continue;
        }
        const familyIndex = feedbackFamilies.indexOf(desireFamilyFor(desire.rootCategory));
        if (familyIndex === -1) continue;
        if (!isStrength(payload.strength)) continue;
        const kind = isAction ? payload.response : ['success', 'failure'].includes(payload.status) ? payload.status : 'unmet';
        const override = kind === 'success' ? overridesByCategory.get(desire.rootCategory) : undefined;
        const rootId = override?.rootId ?? feedbackByKind.get(kind)?.[familyIndex];
        if (!rootId || (rootId === 'relief' && !fearOrAnxietyDeclined(emotionEvents, characterId))) continue;
        descriptors.push({
            event: kind,
            evidenceId: payload.evidenceId,
            ...(payload.messageRef && payload.quote ? { messageRef: payload.messageRef, quote: payload.quote } : {}),
            ...(characterId !== undefined ? { characterId } : {}),
            rootId,
            operation: override?.operation ?? 'stimulus',
            sourceId: desire.id,
            strength: atStrict(p(isAction ? 'P-ACT-18' : 'P-ACT-19'), payload.strength / 100),
            ...(rootId === 'relief' ? { reliefQualified: true } : {}),
        });
    }
    return descriptors;
}
