import { EMOTION_BY_ID } from './constants.js';
import { clamp, getDriveId, readMotivation, retainMotivationEvidence, round } from './state.js';

export { getDriveId };

const RESPONSE_LABELS = { none: '尚未应对', acted: '已采取行动', restrained: '已主动克制', deferred: '已调整安排', unmet: '结果未达成，可继续' };
const RULES = {
    inactive: { label: '无需决策', description: '' },
    background: { label: '背景倾向', description: '眼前的选择涉及时，可体现这项偏好。' },
    next: { label: '下次相关机会', window: '下次相关机会', description: '出现能推进所求的机会时作出选择。' },
    scene: { label: '当前相关场景', window: '当前相关场景', description: '在当前相关场景内作出选择，角色也可以主动创造条件。' },
    now: { label: '下个自主时点', window: '本轮轮到角色作选择时', description: '在下一个能自主决定的时点作出选择。' },
    impulse: { label: '眼前的冲动', window: '眼前能自主作选择时', description: '眼前能作自主选择时，决定如何处理这股冲动。' },
    waiting: { label: '本次已决策', description: '目标仍然有效。角色形成新判断、找到新的做法或获知局面变化时，可以产生下一次决策。' },
};

function text(value, limit) {
    return typeof value === 'string' ? value.normalize('NFKC').trim().replace(/\s+/gu, ' ').slice(0, limit) : '';
}

function sameRoot(left, right) {
    return left.emotionId === right.emotionId && left.rootId === right.rootId;
}

function sourceStrength(character, source) {
    const immediate = character.immediateEmotions?.find((row) => sameRoot(row, source));
    if (immediate || source.channel === 'immediate') return clamp(immediate?.value ?? 0, 0, 100);
    const root = character.emotions?.[source.emotionId]?.roots?.find((row) => row.rootId === source.rootId);
    return clamp(root?.value ?? 0, 0, 100);
}

function currentSource(character, row, immediateUpdates) {
    const rootId = typeof row?.rootId === 'string' ? row.rootId.trim().slice(0, 160) : '';
    if (!Object.hasOwn(EMOTION_BY_ID, row?.emotionId) || !rootId
        || ![0, 0.5, 1].includes(row.relevance) || !Number.isFinite(row.readiness)) return null;
    const source = { emotionId: row.emotionId, rootId,
        relevance: row.relevance, readiness: clamp(row.readiness, 0, 1), channel: 'persistent' };
    if (character.immediateEmotions?.some((item) => sameRoot(item, source))
        || immediateUpdates.some((item) => sameRoot(item, source))) source.channel = 'immediate';
    return source;
}

function sourceActivation(character, source) {
    return source.relevance * (sourceStrength(character, source) / 100) ** 2;
}

// Only an inferred new drive is gated. A directly described wish may be weak.
export function inferredDriveObservation(character, drive, updates, immediateUpdates) {
    let strongest = 0;
    let eligible = false;
    for (const row of updates) {
        if (row?.desireId || row?.driveId || !text(row?.evidenceId, 200) || !text(row.cause, 500)
            || text(row.label, 200) !== drive.label || text(row.target, 160) !== drive.target) continue;
        const source = currentSource(character, row, immediateUpdates);
        if (!source) continue;
        const activation = sourceActivation(character, source);
        if (activation < 0.25) continue;
        eligible = true;
        strongest = Math.max(strongest, 100 * activation * source.readiness);
    }
    return eligible ? strongest : null;
}

function ruleFor(active, responded, urgency, impulse) {
    if (!active) return 'inactive';
    if (responded) return 'waiting';
    if (urgency > 80) return 'now';
    if (impulse > 80) return 'impulse';
    if (urgency > 60) return 'scene';
    if (urgency > 30) return 'next';
    return 'background';
}

export function getMotivationView(character, item, kind = 'desire') {
    const isGoal = kind === 'desire';
    if (!isGoal && item.goalRef && Object.hasOwn(character.desires || {}, item.goalRef)) {
        return getMotivationView(character, character.desires[item.goalRef], 'desire');
    }
    const active = isGoal ? item.status === 'active' : item.kind !== 'attraction';
    const linked = isGoal ? (character.drives || []).filter((drive) => drive.goalRef === item.id && drive.kind !== 'attraction') : [];
    const motivation = item.motivation || {};
    const baseUrgency = isGoal ? clamp(item.urgency, 0, 100) : 0;
    const drives = isGoal ? linked : [item];
    const observed = drives.filter(drive => !drive.inferred);
    const absolute = new Set(observed.filter(drive => Number.isFinite(drive.lastSalience)).map(getDriveId));
    const zero = new Set(motivation.zeroDriveIds || []);
    let activation = 0;
    let estimated = 0;
    for (const source of motivation.sources || []) {
        const contribution = sourceActivation(character, source);
        activation = Math.max(activation, contribution);
        // A reading replaces the estimate for its own drive. Older sources that
        // only identify the goal retain the existing goal-wide observation rule.
        const measured = source.driveId ? absolute.has(source.driveId) || zero.has(source.driveId)
            : absolute.size > 0 || motivation.observedZero;
        if (!measured) estimated = Math.max(estimated, 100 * contribution * source.readiness);
    }
    const urgency = active && isGoal ? baseUrgency + (100 - baseUrgency) * 0.5 * activation : baseUrgency;
    // A standalone sexual urge is measured by its own direct evidence.
    const impulseEstimate = !isGoal && item.kind === 'sexualUrge' ? 0 : estimated;
    const impulse = active ? Math.max(impulseEstimate, ...observed.map(drive => clamp(drive.value, 0, 100))) : 0;
    const response = motivation.response || 'none';
    const responded = ['acted', 'restrained', 'deferred'].includes(response);
    const opportunity = motivation.opportunity || 'unknown';
    let rule = ruleFor(active, responded, urgency, impulse);
    if (rule === 'background' && response === 'unmet' && opportunity === 'available') rule = 'next';
    const timing = RULES[rule];
    const ruleText = timing.description + (timing.window && opportunity === 'blocked' ? '眼下能够使用的手段受限。' : '');
    return { baseUrgency, urgency, impulse, activation, opportunity, response, responded, rule,
        ruleLabel: timing.label, ruleText, decisionWindow: timing.window || '',
        cause: motivation.cause || '', responseCause: motivation.responseCause || '',
        lastActionCause: motivation.lastActionCause || (responded ? motivation.responseCause : '') || '',
        lastFeedbackCause: motivation.lastFeedbackCause || (response === 'unmet' ? motivation.responseCause : '') || '' };
}

function resolveTarget(character, row, turnId) {
    if (row.desireId && row.driveId) return null;
    if (row.desireId) return Object.hasOwn(character.desires, row.desireId) ? character.desires[row.desireId] : null;
    if (row.driveId) return character.drives.find((drive) => getDriveId(drive) === row.driveId) || null;
    const label = text(row.label, 200);
    if (!label) return null;
    const target = text(row.target, 160);
    const matches = [...Object.values(character.desires), ...character.drives].filter((item) =>
        item.createdTurn === turnId && text(item.label, 200) === label && text(item.target, 160) === target);
    const decisions = new Set(matches.map((item) => item.goalRef ? character.desires[item.goalRef] : item));
    return decisions.size === 1 ? [...decisions][0] : null;
}

function record(character, item, before, changes, cause, eventId, evidenceId) {
    const after = getMotivationView(character, item, item.kind ? 'drive' : 'desire');
    const summary = (view) => `${view.ruleLabel} · 迫切 ${round(view.urgency)} · 冲动 ${round(view.impulse)} · ${RESPONSE_LABELS[view.response]}`;
    changes.push({ desireId: item.id || getDriveId(item), label: item.label, field: 'motivation',
        before: summary(before), after: summary(after), delta: null, operation: 'motivation',
        cause, eventId, evidenceId, eventTypes: [] });
}

export function applyMotivationUpdates(character, updates = [], { turnId, eventId, sceneTransition = false, immediateUpdates = [] }) {
    const changes = [];
    const items = [...Object.values(character.desires), ...character.drives];
    for (const item of items) {
        const motivation = item.motivation;
        if (!motivation) continue;
        for (const source of motivation.sources) {
            if (immediateUpdates.some((entry) => sameRoot(entry, source))) source.channel = 'immediate';
        }
        motivation.sources = motivation.sources.filter((source) => sourceStrength(character, source) > 0
            && !(sceneTransition && source.channel === 'persistent'));
        if (sceneTransition) motivation.opportunity = 'unknown';
    }

    for (const row of updates || []) {
        const evidenceId = text(row?.evidenceId, 200);
        const cause = text(row?.cause, 500);
        if (!evidenceId || !cause || !['none', 'acted', 'restrained', 'deferred', 'opportunity', 'unmet'].includes(row.response)) continue;
        const target = resolveTarget(character, row, turnId);
        if (!target || target.kind === 'attraction') continue;
        // A linked observed impulse and its goal describe one decision.
        const item = target.goalRef ? character.desires[target.goalRef] : target;
        if (!item) continue;
        const motivation = readMotivation(item.motivation);
        let source = currentSource(character, row, immediateUpdates);
        if ((row.emotionId || row.rootId) && !source) continue;
        if (source && !sourceStrength(character, source) && !immediateUpdates.some((entry) => sameRoot(entry, source))) {
            if (row.response === 'none') continue;
            // A witnessed response can stand alone after the underlying feeling
            // has gone. An unmatched emotion cannot become its current driver.
            source = null;
        }
        if (source && target.goalRef) source.driveId = getDriveId(target);
        const sourceKey = source ? JSON.stringify(source.driveId
            ? [evidenceId, source.emotionId, source.rootId, source.driveId] : [evidenceId, source.emotionId, source.rootId]) : '';
        const isOutcome = row.response === 'unmet' || row.response === 'opportunity';
        const outcomeKey = JSON.stringify([evidenceId, 'outcome']);
        const feedbackKey = isOutcome ? outcomeKey : JSON.stringify([evidenceId, row.response === 'none' ? 'context' : 'action']);
        const updateSource = source && !motivation.evidenceIds.includes(sourceKey);
        const knownOutcome = evidenceId === motivation.lastOutcomeEvidence || motivation.evidenceIds.includes(outcomeKey);
        const repeatedAction = row.response !== 'none' && !isOutcome && evidenceId === motivation.lastActionEvidence;
        const feedback = !knownOutcome && !repeatedAction && !motivation.evidenceIds.includes(feedbackKey);
        if (!updateSource && !feedback) continue;
        const before = getMotivationView(character, item, item.kind ? 'drive' : 'desire');
        if (updateSource) {
            if (source.relevance && motivation.observationTurn !== turnId) motivation.observedZero = false;
            motivation.sources = motivation.sources.filter(existing => !sameRoot(existing, source) || existing.driveId !== source.driveId);
            if (source.relevance && sourceStrength(character, source) > 0) motivation.sources.push(source);
            motivation.sources = motivation.sources.slice(-12);
            motivation.evidenceIds.push(sourceKey);
        }
        if (feedback) {
            if (row.opportunity === 'available' || row.opportunity === 'blocked') motivation.opportunity = row.opportunity;
            if (isOutcome) {
                motivation.lastOutcomeEvidence = evidenceId;
                motivation.lastFeedbackCause = cause;
            } else if (row.response !== 'none') {
                motivation.lastActionEvidence = evidenceId;
                motivation.lastActionCause = cause;
            }
            if (row.response === 'opportunity') {
                motivation.response = 'none';
                motivation.responseCause = '';
            } else if (row.response !== 'none') {
                motivation.response = row.response;
                motivation.responseCause = cause;
            }
            // A confirmed outcome supersedes an action citing the same fact,
            // including when the judge returns those two rows in reverse order.
            motivation.evidenceIds.push(feedbackKey);
        }
        motivation.cause = cause;
        motivation.lastTurnId = turnId;
        motivation.evidenceIds = retainMotivationEvidence(motivation.evidenceIds);
        item.motivation = motivation;
        record(character, item, before, changes, cause, eventId, evidenceId);
    }
    for (const drive of character.drives) {
        if (drive.inferred) drive.value = round(getMotivationView(character, drive, 'drive').impulse, 6);
    }
    character.drives = character.drives.filter((drive) => drive.value > 0 || (drive.inferred && drive.motivation?.sources.length));
    return changes;
}
