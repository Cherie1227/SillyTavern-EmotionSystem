import { clamp, createDesireState, describeDrive, normalizeDesireDomains, round } from './state.js';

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
    field: { strength: '执着', urgency: '迫切', frustration: '受挫', status: '状态', impulse: '即时冲动', sexualUrge: '当下性欲', attraction: '持续性吸引' },
    domain: { relationship: '关系', work: '工作', life: '生活事务', experience: '个人体验', intimacy: '亲密' },
});

// A fading cue loses half its salience in one hour of story time.
const URGENCY_HALF_LIFE_MINUTES = 60;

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
    if (update.eventTypes.includes('activation')
        && (next === 'dormant' || (next === 'satisfied' && !update.eventTypes.includes('fulfillment')))) next = 'active';
    if (next === 'active' && ['satisfied', 'abandoned'].includes(previous) && !update.eventTypes.includes('activation')
        && !(previous === 'abandoned' && update.eventTypes.includes('commitment'))) return previous;
    const hasEvidence = Boolean(normalizedText(update.cause));
    // Older judge responses only had a cause; current schema also reports the observed outcome.
    const hasOutcome = Object.hasOwn(update, 'observedOutcome') ? Boolean(normalizedText(update.observedOutcome)) : hasEvidence;
    if (next === 'satisfied' && (!update.eventTypes.includes('fulfillment')
        || !normalizedText(desire.successCriteria) || !hasOutcome)) next = previous;
    if (next === 'abandoned' && (!update.eventTypes.includes('reappraisal') || !hasEvidence)) next = previous;
    return next;
}

function driveKey(drive) {
    return JSON.stringify([drive.kind, drive.label, drive.target].map((s) => s.toLocaleLowerCase('en-US')));
}

function relativeIntensity(before, delta) {
    const percent = clamp(delta, -100, 100);
    if (percent === 0) return before;
    const scale = percent > 0 ? 100 - before : before;
    const next = before + scale * percent / 100;
    return percent < 0 && next < 0.05 ? 0 : round(clamp(next, 0, 100), 6);
}

function recordIntensityChange(changes, row, field, before, after, operation, cause, eventId = '') {
    if (before === after) return;
    changes.push({
        desireId: row.id || `drive:${hashString(driveKey(row))}`,
        label: row.kind && row.target ? `${row.label}（${row.target}）` : row.label,
        field, before, after, delta: round(after - before), operation,
        eventTypes: [], cause, eventId,
    });
}

export function decayDesireState(character, minutes) {
    const changes = [];
    if (!(minutes > 0)) return changes;
    const factor = 2 ** (-minutes / URGENCY_HALF_LIFE_MINUTES);
    const fade = (value) => {
        const remaining = value * factor;
        return remaining < 0.05 ? 0 : round(remaining, 6);
    };
    const cause = `剧情经过 ${minutes} 分钟，短时冲动或已消退线索的迫切度自然回落`;
    for (const desire of Object.values(character.desires || {})) {
        if (desire.urgencyCue !== 'fading' || !desire.urgency || !['active', 'dormant'].includes(desire.status)) continue;
        const before = desire.urgency;
        desire.urgency = fade(before);
        recordIntensityChange(changes, desire, 'urgency', before, desire.urgency, 'decay', cause);
    }
    if (character.drives?.length) {
        for (const drive of character.drives) {
            if (drive.kind === 'attraction') continue;
            const before = drive.value;
            drive.value = fade(before);
            recordIntensityChange(changes, drive, drive.kind, before, drive.value, 'decay', cause);
        }
        character.drives = character.drives.filter((drive) => drive.value > 0);
    }
    return changes;
}

function applyDriveUpdates(character, updates, processedGoals, changes, desireIds, { turnId, eventId, allowGoalDriveUpdates }) {
    if (!updates?.length) return;
    const seen = new Set();
    for (const update of updates) {
        const incoming = describeDrive(update);
        const delta = clamp(update?.delta, -100, 100);
        if (!incoming || !delta) continue;
        const key = driveKey(incoming);
        // A linked impulse is a change to a goal's urgency. An explicit goal update wins.
        let goal;
        if (update.desireId) {
            if (incoming.kind === 'attraction' || !Object.hasOwn(character.desires, update.desireId)) continue;
            goal = character.desires[update.desireId];
        } else if (incoming.kind === 'impulse') {
            goal = Object.values(character.desires).find((item) => item.status === 'active'
                && normalizedText(item.label) === incoming.label && normalizedText(item.target) === incoming.target);
        }
        if (goal) {
            if (!allowGoalDriveUpdates || processedGoals.has(goal.id) || goal.status !== 'active') continue;
            processedGoals.add(goal.id);
            const before = goal.urgency;
            goal.urgency = relativeIntensity(before, delta);
            if (goal.urgency !== before) {
                goal.lastChangedTurn = turnId;
                goal.cause = incoming.cause;
                desireIds.push(goal.id);
                recordIntensityChange(changes, goal, 'urgency', before, goal.urgency, 'update', incoming.cause, eventId);
            }
            continue;
        }
        if (seen.has(key)) continue;
        seen.add(key);
        const existing = character.drives.find((row) => driveKey(row) === key);
        if (existing && existing.lastEventId === eventId && existing.cause === incoming.cause) continue;
        const before = existing?.value || 0;
        const value = relativeIntensity(before, delta);
        if (value === before) continue;
        const drive = existing || incoming;
        drive.value = value;
        drive.cause = incoming.cause;
        drive.lastChangedTurn = turnId;
        drive.lastEventId = eventId;
        if (!existing) character.drives.push(drive);
        if (!value) character.drives = character.drives.filter((row) => row !== drive);
        recordIntensityChange(changes, drive, drive.kind, before, value, existing ? 'update' : 'create', incoming.cause, eventId);
    }
}

export function applyDesireUpdates(character, updates, { turnId, eventId, driveUpdates = [], allowGoalDriveUpdates = true }) {
    const changes = [];
    const desireIds = [];
    const processed = new Set();
    for (const update of updates || []) {
        if (!update || !normalizedText(update.cause) || !Array.isArray(update.eventTypes)
            || !update.eventTypes.length
            || update.eventTypes.some((type) => !DESIRE_EVENT_TYPES.includes(type))) continue;
        if (update.eventTypes.every((type) => type === 'fulfillment') && Object.hasOwn(update, 'observedOutcome')
            && !normalizedText(update.observedOutcome)) continue;
        let desire = null;
        let isNew = false;
        let operation = update.operation === 'create' ? 'create' : 'update';
        if (operation === 'update') {
            desire = Object.hasOwn(character.desires, update.desireId) ? character.desires[update.desireId] : null;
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
        const domains = normalizeDesireDomains(update.domains);
        if (domains.length) desire.domains = domains;
        if (['fading', 'ongoing'].includes(update.urgencyCue)) desire.urgencyCue = update.urgencyCue;
        if (update.eventTypes.includes('fulfillment') && normalizedText(update.observedOutcome)) {
            desire.lastOutcome = normalizedText(update.observedOutcome).slice(0, 500);
        }
        for (const field of ['strength', 'urgency', 'frustration']) {
            const delta = Number(update.delta?.[field]) || 0;
            if (delta) {
                desire[field] = update.deltaMode === 'relative'
                    ? relativeIntensity(desire[field], delta)
                    : round(clamp(desire[field] + delta, 0, 100));
            }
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
    applyDriveUpdates(character, driveUpdates, processed, changes, desireIds, { turnId, eventId, allowGoalDriveUpdates });
    return { changes, desireIds };
}
