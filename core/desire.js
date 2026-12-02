import { clamp, createDesireState, round } from './state.js';

export const DESIRE_EVENT_TYPES = Object.freeze(['activation', 'blockage', 'fulfillment', 'commitment', 'reappraisal']);
export const DESIRE_STATUSES = Object.freeze(['active', 'dormant', 'satisfied', 'abandoned']);
export const DESIRE_POLARITIES = Object.freeze(['constructive', 'destructive']);
export const DESIRE_DIRECTIONS = Object.freeze(['approach', 'avoidance']);
export const DESIRE_ROOT_CATEGORIES = Object.freeze([
    '联结／归属', '自由／自主', '安全／生存', '能力／成就', '认可／地位',
    '照顾／创造', '探索／刺激', '享乐', '公正／补偿',
    '占有／排他', '支配／控制', '报复／惩罚', '伤害／羞辱', '毁灭／自毁',
]);

export const DESIRE_LABELS = Object.freeze({
    polarity: { constructive: '建设性', destructive: '破坏性' },
    direction: { approach: '趋近', avoidance: '回避' },
    status: { active: '活跃', dormant: '潜伏', satisfied: '已满足', abandoned: '已放弃' },
    field: { strength: '执着', urgency: '迫切', frustration: '受挫', status: '状态' },
});

function normalizedText(value) {
    return String(value || '').normalize('NFKC').trim().replace(/\s+/gu, ' ');
}

function identityOf(desire) {
    return [desire.label, desire.target, desire.rootId, desire.polarity, desire.direction]
        .map((value) => normalizedText(value).toLocaleLowerCase('en-US'))
        .join('\n');
}

function hashString(text) {
    let hash = 2166136261;
    for (let index = 0; index < text.length; index += 1) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
}

function newDesireId(character, identity) {
    const base = `desire:${hashString(identity)}`;
    let id = base;
    let suffix = 2;
    while (character.desires[id] && identityOf(character.desires[id]) !== identity) id = `${base}-${suffix++}`;
    return id;
}

function validCreate(update) {
    return normalizedText(update.label)
        && normalizedText(update.target)
        && DESIRE_ROOT_CATEGORIES.includes(update.rootId)
        && DESIRE_POLARITIES.includes(update.polarity)
        && DESIRE_DIRECTIONS.includes(update.direction)
        && normalizedText(update.successCriteria)
        && normalizedText(update.cause);
}

function resolveStatus(desire, update, isNew) {
    const previous = isNew ? 'active' : desire.status;
    let next = DESIRE_STATUSES.includes(update.status) ? update.status : previous;
    if (update.eventTypes.includes('activation') && ['dormant', 'satisfied'].includes(next)) next = 'active';
    const hasEvidence = Boolean(normalizedText(update.cause));
    if (next === 'satisfied' && (!update.eventTypes.includes('fulfillment')
        || !normalizedText(desire.successCriteria) || !hasEvidence)) next = previous;
    if (next === 'abandoned' && (!update.eventTypes.includes('reappraisal') || !hasEvidence)) next = previous;
    return next;
}

export function applyDesireUpdates(character, updates, { turnId, eventId }) {
    const changes = [];
    const desireIds = [];
    const processed = new Set();
    for (const update of updates || []) {
        if (!update || !Array.isArray(update.eventTypes)
            || !update.eventTypes.length
            || update.eventTypes.some((type) => !DESIRE_EVENT_TYPES.includes(type))) continue;
        let desire = null;
        let isNew = false;
        let operation = update.operation === 'create' ? 'create' : 'update';
        if (operation === 'update') {
            desire = character.desires[update.desireId] || null;
            if (!desire) continue;
        } else {
            if (!validCreate(update)) continue;
            const identity = identityOf(update);
            desire = Object.values(character.desires).find((item) => identityOf(item) === identity) || null;
            if (desire) operation = 'update';
        }
        if (!desire) {
            const id = newDesireId(character, identityOf(update));
            desire = createDesireState(id, normalizedText(update.label));
            desire.target = normalizedText(update.target);
            desire.rootId = normalizedText(update.rootId);
            desire.polarity = update.polarity;
            desire.direction = update.direction;
            desire.successCriteria = normalizedText(update.successCriteria);
            desire.createdTurn = turnId;
            isNew = true;
        }
        if (processed.has(desire.id)) continue;
        processed.add(desire.id);

        const before = {
            strength: desire.strength,
            urgency: desire.urgency,
            frustration: desire.frustration,
            status: isNew ? '' : desire.status,
        };
        for (const field of ['strength', 'urgency', 'frustration']) {
            const delta = Number(update.delta?.[field]) || 0;
            desire[field] = round(clamp((isNew ? 0 : desire[field]) + delta, 0, 100));
        }
        desire.status = resolveStatus(desire, update, isNew);
        if (desire.status === 'satisfied' || desire.status === 'abandoned') {
            desire.urgency = 0;
            desire.frustration = 0;
        }
        if (update.cause) desire.cause = normalizedText(update.cause);
        if (isNew || before.strength !== desire.strength || before.urgency !== desire.urgency
            || before.frustration !== desire.frustration || before.status !== desire.status || update.cause) {
            desire.lastChangedTurn = turnId;
        }
        character.desires[desire.id] = desire;
        desireIds.push(desire.id);
        for (const field of ['strength', 'urgency', 'frustration']) {
            if (before[field] === desire[field]) continue;
            changes.push({
                desireId: desire.id,
                label: desire.label,
                field,
                before: before[field],
                after: desire[field],
                delta: round(desire[field] - before[field]),
                operation,
                eventTypes: [...update.eventTypes],
                cause: desire.cause,
                eventId,
            });
        }
        if (before.status !== desire.status) {
            changes.push({
                desireId: desire.id,
                label: desire.label,
                field: 'status',
                before: before.status,
                after: desire.status,
                delta: 0,
                operation,
                eventTypes: [...update.eventTypes],
                cause: desire.cause,
                eventId,
            });
        }
    }
    return { changes, desireIds };
}
