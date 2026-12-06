import { EMOTION_ROOT_IDS } from '../emotion/index.js';
import { p } from '../params/index.js';
import { atStrict, pulse } from '../primitives/index.js';
import { desireFamilyFor } from './emotion-links.js';
import { updateDrive, urgencyFloor } from './values.js';
import { decisionDeadline, isExplicitRefusal, opportunityClosed } from './opportunity.js';

const actionBands = Object.freeze({
    acted: ['P-ACT-10'],
    restrained: ['P-ACT-11', 'P-ACT-12'],
    deferred: ['P-ACT-13', 'P-ACT-14'],
});
const outcomeStatuses = new Set(['success', 'failure', 'partial', 'unknown']);
const emotionRoots = new Set(EMOTION_ROOT_IDS);

// B.15, 列顺序为趋近、权力、对抗、回避、黑暗。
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

function applyAction(desire, action) {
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
    delete desire.motivation.decisionRefused;
    if (action.messageRef && action.quote) {
        desire.motivation.lastAction = { messageRef: action.messageRef, quote: action.quote };
        const due = action.reclassifiedFrom === 'deferred' ? null : decisionDeadline(action.quote, action.storyMinute);
        if (due !== null) desire.motivation.lastAction.dueMinute = due;
    } else {
        delete desire.motivation.lastAction;
    }
}

function applyOutcome(desire, outcome) {
    const intensity = outcome.strength / 100;
    if (outcome.status === 'success') {
        desire.frustration = 0;
        desire.drive = updateDrive(desire.drive, outcome.strength, -1);
        desire.urgency = urgencyFloor();
        desire.motivation.response = 'acted';
    } else {
        const failed = outcome.status === 'failure';
        const frustrationBand = p(failed ? 'P-ACT-15' : 'P-ACT-17');
        desire.frustration = pulse(desire.frustration, atStrict(frustrationBand, intensity), 1);
        if (failed) {
            desire.urgency = pulse(desire.urgency, atStrict(p('P-ACT-16'), intensity), 1);
        }
        desire.motivation.response = 'unmet';
    }
    desire.motivation.lastOutcomeEvidence = outcome.evidenceId;
    desire.motivation.lastOutcomeStatus = outcome.status;
    if (isExplicitRefusal(outcome.quote) && outcome.status === 'failure') desire.motivation.decisionRefused = true;
}

function eligiblePayload(event) {
    switch (event?.kind) {
        case 'action':
            if (event.response === 'restrained' && event.reclassifiedFrom === 'deferred' && event.strength === undefined) return event;
            return Object.hasOwn(actionBands, event.response) && isStrength(event.strength) ? event : null;
        case 'outcome':
            return outcomeStatuses.has(event.outcome?.status) && isStrength(event.outcome.strength) ? event.outcome : null;
        case 'reply':
            return replyTriggers(event.signal) ? event.signal : null;
        default:
            return null;
    }
}

/** Apply evidence already tied to this desire, in the chronology established by the caller (§7.5). */
export function applyDesireFeedback(desire, events, { consumedKeys = [] } = {}) {
    const next = { ...desire, motivation: { ...desire.motivation } };
    const consumed = new Set(consumedKeys);
    const appliedEvents = [];
    if (next.lifecycle !== 'active') return { desire: next, consumedKeys: [...consumed], appliedEvents };

    for (const event of events) {
        const payload = eligiblePayload(event);
        if (typeof payload?.evidenceId !== 'string' || !payload.evidenceId.trim()) continue;
        const key = JSON.stringify([payload.evidenceId, next.id, event.kind]);
        if (consumed.has(key)) continue;

        switch (event.kind) {
            case 'action':
                applyAction(next, payload);
                appliedEvents.push({ ...event });
                break;
            case 'outcome':
                applyOutcome(next, payload);
                appliedEvents.push({ ...event, outcome: { ...payload } });
                break;
            case 'reply':
                if (opportunityClosed(next.motivation)) continue;
                if (payload.actionRef && (payload.actionRef !== next.motivation.lastActionEvidence
                    || next.motivation.response === 'none')) continue;
                next.motivation.response = 'none';
                next.urgencyCue = 'rising';
                appliedEvents.push({ ...event, signal: { ...payload } });
                break;
        }
        consumed.add(key);
    }
    return { desire: next, consumedKeys: [...consumed], appliedEvents };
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

/** Build next-turn E9 descriptors from applied feedback and this character's accepted emotion events. */
export function describeDesireEmotionFeedback(desire, appliedEvents, { emotionEvents = [], characterId } = {}) {
    const familyIndex = feedbackFamilies.indexOf(desireFamilyFor(desire.rootCategory));
    if (familyIndex === -1) return [];
    const descriptors = [];
    for (const event of appliedEvents) {
        if (event.kind !== 'action' && event.kind !== 'outcome') continue;
        const isAction = event.kind === 'action';
        const payload = isAction ? event : event.outcome;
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
