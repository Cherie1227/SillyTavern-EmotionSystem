import { EMOTION_BY_ID } from './constants.js';
import { clamp, getDriveId, readMotivation, round } from './state.js';

export { getDriveId };

const RESPONSE_LABELS = { none: '尚未应对', acted: '已采取行动', restrained: '已主动克制', deferred: '已调整安排', unmet: '结果未达成，可继续' };
const RULES = {
    inactive: ['无需行动', ''],
    background: ['背景倾向', '可在顺手的选择里自然体现。'],
    next: ['下次机会', '在下一个确实能推动目标的机会体现取舍。'],
    scene: ['当前相关场景', '在当前相关场景至少推进一步，规模由角色决定。'],
    now: ['本轮应对', '本轮轮到角色作决定时给出一次具体应对。延期需要体现安排或代价的变化。'],
    impulse: ['眼前回应', '眼前给出一次有指向的短时回应。可以很小，也可以是有根据的主动克制。'],
    waiting: ['已应对，等待变化', '保留当前感受，等新的实质机会、期限或阻碍出现后再决定下一步。'],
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
    let activation = 0;
    let estimated = 0;
    for (const source of motivation.sources || []) {
        const contribution = sourceActivation(character, source);
        activation = Math.max(activation, contribution);
        estimated = Math.max(estimated, 100 * contribution * source.readiness);
    }
    const urgency = active && isGoal ? baseUrgency + (100 - baseUrgency) * 0.5 * activation : baseUrgency;
    const drives = isGoal ? linked : [item];
    const measured = drives.filter((drive) => !drive.inferred && Number.isFinite(drive.lastSalience));
    const partial = drives.filter((drive) => !drive.inferred).map((drive) => clamp(drive.value, 0, 100));
    // A delta is a relative cue. Only an absolute reading measures the whole
    // current impulse and can replace a stronger inference, including with zero.
    const impulse = !active ? 0 : measured.length ? Math.max(...measured.map((drive) => drive.value))
        : motivation.observedZero ? 0 : Math.max(estimated, ...partial);
    const response = motivation.response || 'none';
    const responded = ['acted', 'restrained', 'deferred'].includes(response);
    const opportunity = motivation.opportunity || 'unknown';
    let rule = ruleFor(active, responded, urgency, impulse);
    if (rule === 'background' && response === 'unmet' && opportunity === 'available') rule = 'next';
    const [ruleLabel, baseText] = RULES[rule];
    const previousOutcome = active && response === 'unmet' ? '已知这次未得到想要的结果，可根据目前的机会重新选择做法。' : '';
    const ruleText = previousOutcome + baseText + (opportunity === 'blocked' && ['next', 'scene', 'now', 'impulse'].includes(rule)
        ? '眼下条件受限，可选实际做得到的准备、替代手段或主动克制。' : '');
    return { baseUrgency, urgency, impulse, activation, opportunity, response, responded, rule, ruleLabel, ruleText,
        cause: motivation.cause || '', responseCause: motivation.responseCause || '' };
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
        const sourceKey = source ? JSON.stringify([evidenceId, source.emotionId, source.rootId]) : '';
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
            motivation.sources = motivation.sources.filter((existing) => !sameRoot(existing, source));
            if (source.relevance && sourceStrength(character, source) > 0) motivation.sources.push(source);
            motivation.sources = motivation.sources.slice(-12);
            motivation.evidenceIds.push(sourceKey);
        }
        if (feedback) {
            if (row.opportunity === 'available' || row.opportunity === 'blocked') motivation.opportunity = row.opportunity;
            if (isOutcome) motivation.lastOutcomeEvidence = evidenceId;
            else if (row.response !== 'none') motivation.lastActionEvidence = evidenceId;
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
        motivation.evidenceIds = motivation.evidenceIds.slice(-64);
        item.motivation = motivation;
        record(character, item, before, changes, cause, eventId, evidenceId);
    }
    for (const drive of character.drives) {
        if (drive.inferred) drive.value = round(getMotivationView(character, drive, 'drive').impulse, 6);
    }
    character.drives = character.drives.filter((drive) => drive.value > 0 || (drive.inferred && drive.motivation?.sources.length));
    return changes;
}
