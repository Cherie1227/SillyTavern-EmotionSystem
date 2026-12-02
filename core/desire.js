import { clamp, createDesireState, DESIRE_HORIZONS, DESIRE_POLARITIES, describeDrive, driveKey, getDriveId, normalizeDesireDomains, readMotivation, round, stableHash } from './state.js';

import { hasLibidoEvidence } from './libido-evidence.js';
import { inferredDriveObservation } from './motivation.js';

export { DESIRE_HORIZONS, DESIRE_POLARITIES };

export const DESIRE_EVENT_TYPES = Object.freeze(['activation', 'blockage', 'fulfillment', 'commitment', 'reappraisal']);
export const DESIRE_STATUSES = Object.freeze(['active', 'dormant', 'satisfied', 'abandoned']);
export const DESIRE_DIRECTIONS = Object.freeze(['approach', 'avoidance']);
export const DESIRE_ROOT_CATEGORIES = Object.freeze([
    '联结／归属', '自由／自主', '安全／生存', '能力／成就', '认可／地位',
    '照顾／创造', '探索／刺激', '享乐', '公正／补偿',
    '占有／排他', '支配／控制', '报复／惩罚', '伤害／羞辱', '毁灭／自毁',
]);

export const DESIRE_LABELS = Object.freeze({
    polarity: { constructive: '建设性', destructive: '破坏性', neutral: '中性', undetermined: '未定' },
    horizon: { current: '当前目标', long: '长期目标', unspecified: '时程未定' },
    direction: { approach: '趋近', avoidance: '回避' },
    status: { active: '活跃', dormant: '潜伏', satisfied: '已满足', abandoned: '已放弃' },
    field: { outcome: '实际结果', motivation: '动机与应对', strength: '执着', urgency: '迫切', frustration: '受挫', status: '状态', impulse: '即时冲动', sexualUrge: '当下性欲', attraction: '持续性吸引' },
    domain: { relationship: '关系', work: '工作', life: '生活事务', experience: '个人体验', intimacy: '亲密' },
});

// A fading cue loses half its salience in one hour of story time.
const URGENCY_HALF_LIFE_MINUTES = 60;

function normalizedText(value) {
    return String(value || '').normalize('NFKC').trim().replace(/\s+/gu, ' ');
}

function criteriaKey(value) {
    return normalizedText(value).replace(/[。.!！?？；;]+$/u, '').trim().toLocaleLowerCase('en-US');
}

function identityOf(desire, polarity = desire.polarity || 'undetermined', includeCriteria = true) {
    const parts = [desire.label, desire.target, desire.rootId, polarity, desire.direction];
    if (includeCriteria) parts.push(criteriaKey(desire.successCriteria));
    return parts
        .map((value) => normalizedText(value).toLocaleLowerCase('en-US'))
        .join('\n');
}

function newDesireId(character, update) {
    // Keep old IDs for goals already referenced by saved appraisals and branches.
    const base = `desire:${stableHash(identityOf(update, undefined, false))}`;
    const identity = identityOf(update);
    let id = base;
    let suffix = 2;
    while (character.desires[id] && identityOf(character.desires[id]) !== identity) id = `${base}-${suffix++}`;
    return id;
}

function validCreate(update) {
    return normalizedText(update.label)
        && normalizedText(update.target)
        && DESIRE_ROOT_CATEGORIES.includes(update.rootId)
        && (!update.polarity || DESIRE_POLARITIES.includes(update.polarity))
        && DESIRE_DIRECTIONS.includes(update.direction)
        && normalizedText(update.successCriteria)
        && normalizedText(update.cause);
}

function resolveStatus(desire, update, isNew) {
    const previous = isNew ? 'active' : desire.status;
    let next = DESIRE_STATUSES.includes(update.status) ? update.status : previous;
    if (update.eventTypes.includes('activation')
        && (next === 'dormant' || (next === 'satisfied' && !update.eventTypes.includes('fulfillment')))) next = 'active';
    if (['active', 'dormant'].includes(next) && ['satisfied', 'abandoned'].includes(previous) && !update.eventTypes.includes('activation')
        && !(previous === 'abandoned' && update.eventTypes.includes('commitment'))) return previous;
    const hasEvidence = Boolean(normalizedText(update.cause));
    // Older judge responses only had a cause; current schema also reports the observed outcome.
    const hasOutcome = Object.hasOwn(update, 'observedOutcome') ? Boolean(normalizedText(update.observedOutcome)) : hasEvidence;
    if (next === 'satisfied' && (!update.eventTypes.includes('fulfillment')
        || !normalizedText(desire.successCriteria) || !hasOutcome)) next = previous;
    if (next === 'abandoned' && (!update.eventTypes.includes('reappraisal') || !hasEvidence)) next = previous;
    return next;
}

function resetDecisionCycle(desire, keepOutcome) {
    const old = desire.motivation || {};
    // Replay guards survive the end of an episode. Its action window and
    // emotional links need fresh evidence before affecting the next one.
    desire.motivation = readMotivation({ evidenceIds: old.evidenceIds, lastActionEvidence: old.lastActionEvidence,
        lastOutcomeEvidence: old.lastOutcomeEvidence });
    if (!keepOutcome) desire.lastOutcome = '';
}

function relativeIntensity(before, delta) {
    const percent = clamp(delta, -100, 100);
    if (percent === 0) return before;
    const scale = percent > 0 ? 100 - before : before;
    const next = before + scale * percent / 100;
    return percent < 0 && next < 0.05 ? 0 : round(clamp(next, 0, 100), 6);
}

function recordIntensityChange(changes, row, field, before, after, operation, cause, eventId = '', evidenceId = '') {
    if (before === after) return;
    changes.push({
        desireId: row.id || getDriveId(row),
        label: row.kind && row.target ? `${row.label}（${row.target}）` : row.label,
        ...(row.goalRef ? { goalRef: row.goalRef } : {}),
        field, before, after, delta: round(after - before), operation,
        eventTypes: [], cause, eventId, evidenceId,
    });
}

function recordDriveObservation(goal, driveId, value, turnId) {
    goal.motivation = readMotivation(goal.motivation);
    const zero = new Set(goal.motivation.zeroDriveIds);
    if (value) zero.delete(driveId);
    else zero.add(driveId);
    goal.motivation.zeroDriveIds = [...zero];
    goal.motivation.observedZero = !value;
    goal.motivation.observationTurn = turnId;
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
            if (drive.kind === 'attraction' || drive.inferred) continue;
            const before = drive.value;
            drive.value = fade(before);
            if (!drive.value && drive.goalRef && character.desires[drive.goalRef]) {
                const goal = character.desires[drive.goalRef];
                recordDriveObservation(goal, getDriveId(drive), 0, drive.lastChangedTurn || '');
            }
            recordIntensityChange(changes, drive, drive.kind, before, drive.value, 'decay', cause);
        }
        character.drives = character.drives.filter((drive) => drive.value > 0 || drive.inferred);
    }
    return changes;
}

function applyDriveUpdates(character, updates, settledUrgency, changes, desireIds, options) {
    const { turnId, eventId, allowGoalDriveUpdates, motivationUpdates, immediateUpdates, evidence, facts } = options;
    if (!updates?.length) return;
    const seen = new Set();
    for (const update of updates) {
        const incoming = describeDrive(update);
        const delta = clamp(update?.delta, -100, 100);
        const salience = Number.isFinite(update?.salience) ? clamp(update.salience, 0, 100) : null;
        if (!incoming) continue;
        const inferred = update.origin === 'inferred';
        const estimate = inferred ? inferredDriveObservation(character, incoming, motivationUpdates, immediateUpdates) : null;
        if (inferred && (estimate === null || delta || salience !== null || incoming.kind !== 'impulse')) continue;
        if (!inferred && !delta && salience === null) continue;
        let goal;
        if (update.desireId && incoming.kind !== 'attraction') {
            if (!Object.hasOwn(character.desires, update.desireId)) continue;
            goal = character.desires[update.desireId];
        } else if (incoming.kind === 'impulse') {
            const matches = Object.values(character.desires).filter((item) => item.status === 'active'
                && normalizedText(item.label) === incoming.label && normalizedText(item.target) === incoming.target);
            if (matches.length === 1) goal = matches[0];
        }
        if (incoming.kind === 'attraction' && !delta) continue;
        if (inferred && (goal || Object.values(character.desires).some((desire) => desire.createdTurn === turnId
            && desire.label === incoming.label && desire.target === incoming.target))) continue;
        incoming.goalRef = goal?.id || '';
        const key = driveKey(incoming);
        const evidenceId = normalizedText(update.evidenceId).slice(0, 200);
        const operationKey = JSON.stringify([key, evidenceId]);
        if (seen.has(operationKey)) continue;
        seen.add(operationKey);
        let existing = character.drives.find((row) => driveKey(row) === key);
        if (!existing && goal) {
            // If this same standalone urge gains an explicit link, carry its observation forward.
            const standaloneKey = driveKey({ ...incoming, goalRef: '' });
            existing = character.drives.find((row) => !row.goalRef && driveKey(row) === standaloneKey);
        }
        if (facts && incoming.kind === 'sexualUrge' &&
            !hasLibidoEvidence(update, facts.get(evidenceId), existing)) continue;
        const driveEvidence = JSON.stringify([getDriveId(existing || incoming), incoming.kind, evidenceId]);
        if (evidenceId && evidence.has(driveEvidence)) continue;
        if (inferred && existing) continue;
        if (!evidenceId && existing && existing.lastEventId === eventId && existing.cause === incoming.cause
            && (salience === null || existing.lastSalience === salience)) continue;
        const measure = JSON.stringify([goal?.id, 'urgency', evidenceId]);
        const legacyCue = update.legacyGoalCue === true || (!Object.hasOwn(update, 'origin')
            && !Object.hasOwn(update, 'salience') && !evidenceId);
        const mayChangeGoal = legacyCue && allowGoalDriveUpdates;
        if (salience === null && delta && goal?.status === 'active' && mayChangeGoal
            && !settledUrgency.has(measure) && !(evidenceId && evidence.has(measure))) {
            settledUrgency.add(measure);
            if (evidenceId) evidence.add(measure);
            const before = goal.urgency;
            goal.urgency = relativeIntensity(before, delta);
            if (goal.urgency !== before) {
                goal.lastChangedTurn = turnId;
                if (!desireIds.includes(goal.id)) {
                    goal.cause = incoming.cause;
                    desireIds.push(goal.id);
                }
                recordIntensityChange(changes, goal, 'urgency', before, goal.urgency, 'update', incoming.cause, eventId, evidenceId);
            }
        }
        const before = existing?.value || 0;
        // A legacy goal-labelled delta affected only its urgency. Absolute
        // salience is a direct impulse reading, independent of that urgency.
        if (goal && legacyCue && salience === null && (!mayChangeGoal || goal.status !== 'active'
            || (!existing && incoming.kind === 'impulse' && incoming.label === normalizedText(goal.label)))) continue;
        const value = inferred ? estimate : salience === null || incoming.kind === 'attraction'
            ? relativeIntensity(before, delta) : salience;
        const driveId = getDriveId(existing || incoming);
        const priorZero = goal?.motivation?.zeroDriveIds?.length
            ? goal.motivation.zeroDriveIds.includes(driveId) : goal?.motivation?.observedZero;
        const afterMeasuredZero = Boolean(priorZero && !inferred && !legacyCue && delta);
        if (goal && (salience !== null || afterMeasuredZero || Number.isFinite(existing?.lastSalience))) {
            recordDriveObservation(goal, driveId, value, turnId);
        }
        if (evidenceId) evidence.add(driveEvidence);
        if (!value && !existing && !inferred) continue;
        const drive = existing || { ...incoming, id: getDriveId(incoming), createdTurn: turnId };
        if (inferred) drive.inferred = true;
        else delete drive.inferred;
        // Once an absolute rating established the whole impulse, a later signed
        // change adjusts that reading. Falling back to an old high inference
        // here would erase an observed reduction after a response.
        if (salience !== null || afterMeasuredZero || Number.isFinite(drive.lastSalience)) drive.lastSalience = value;
        drive.value = value;
        drive.label = incoming.label;
        drive.goalRef = incoming.goalRef;
        drive.cause = incoming.cause;
        if (incoming.kind === 'sexualUrge') {
            // Only a quotation accepted by the current evidence gate belongs to this observation.
            if (facts) drive.evidenceQuote = update.evidenceQuote.trim();
            else delete drive.evidenceQuote;
        }
        drive.lastChangedTurn = turnId;
        drive.lastEventId = eventId;
        if (!existing) character.drives.push(drive);
        recordIntensityChange(changes, drive, drive.kind, before, value, goal ? 'observe' : existing ? 'update' : 'create', incoming.cause, eventId, evidenceId);
    }
}

// Only a separate current fact can add base urgency on top of a linked feeling.
function usesEmotionEvidence(character, goal, update, context) {
    const changesUrgency = update.delta?.urgency || ['ongoing', 'fading'].includes(update.urgencyCue);
    if (!context.facts || !update.evidenceId || !changesUrgency) return false;
    const matchesGoal = row => {
        if (row.desireId) return row.desireId === goal.id;
        if (row.driveId) return character.drives.some(drive => getDriveId(drive) === row.driveId && drive.goalRef === goal.id);
        return goal.createdTurn === context.turnId && normalizedText(row.label) === goal.label && normalizedText(row.target) === goal.target;
    };
    const links = context.motivationUpdates.filter(row => row.relevance > 0 && row.emotionId && row.rootId && matchesGoal(row));
    if (links.some(row => row.evidenceId === update.evidenceId)) return true;
    const roots = [...(goal.motivation?.sources || []), ...links];
    return context.emotionEvidence.some(e => e.evidenceId === update.evidenceId && roots.some(r => r.emotionId === e.emotionId && r.rootId === e.rootId));
}

export function applyDesireUpdates(character, updates, { turnId, eventId, driveUpdates = [], allowGoalDriveUpdates = true, motivationUpdates = [], immediateUpdates = [], facts, emotionEvidence = [] }) {
    const changes = [];
    const desireIds = [];
    const processed = new Set();
    const evidence = new Set(character.processedDesireEvidence || []);
    const settledUrgency = new Set();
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
            if (!desire && !update.desireId && normalizedText(update.label)) {
                const matches = Object.values(character.desires).filter((item) => item.createdTurn === turnId
                    && item.label === normalizedText(update.label) && item.target === normalizedText(update.target)
                    && (!normalizedText(update.successCriteria) || criteriaKey(item.successCriteria) === criteriaKey(update.successCriteria)));
                if (matches.length === 1) desire = matches[0];
            }
            if (!desire) continue;
        } else {
            if (!validCreate(update)) continue;
            const identity = identityOf(update);
            desire = Object.values(character.desires).find((item) => identityOf(item) === identity) || null;
            if (!desire) {
                // A previously unevaluated goal can acquire a valence without changing its ID.
                const sameGoal = Object.values(character.desires).filter((item) =>
                    (!update.polarity || update.polarity === 'undetermined' || item.polarity === 'undetermined')
                    && identityOf(item, 'undetermined') === identityOf(update, 'undetermined'));
                if (sameGoal.length === 1) desire = sameGoal[0];
                if (sameGoal.length > 1) continue;
            }
            if (desire) operation = 'update';
        }
        if (!desire) {
            const id = newDesireId(character, update);
            desire = createDesireState(id, normalizedText(update.label));
            desire.target = normalizedText(update.target);
            desire.rootId = normalizedText(update.rootId);
            desire.polarity = update.polarity || 'undetermined';
            desire.direction = update.direction;
            desire.successCriteria = normalizedText(update.successCriteria);
            desire.createdTurn = turnId;
            isNew = true;
        }
        const evidenceId = normalizedText(update.evidenceId).slice(0, 200);
        const goalFact = JSON.stringify([desire.id, 'goal', evidenceId]);
        if (processed.has(goalFact) || (evidenceId && evidence.has(goalFact))) continue;
        processed.add(goalFact);
        if (evidenceId) evidence.add(goalFact);
        const urgencyFact = JSON.stringify([desire.id, 'urgency', evidenceId]);
        const emotionalUrgency = usesEmotionEvidence(character, desire, update, { facts, emotionEvidence, turnId, motivationUpdates });
        if (Number(update.delta?.urgency) && !emotionalUrgency) settledUrgency.add(urgencyFact);

        const before = {
            strength: desire.strength,
            urgency: desire.urgency,
            frustration: desire.frustration,
            status: isNew ? '' : desire.status,
            outcome: desire.lastOutcome,
        };
        const nextStatus = resolveStatus(desire, update, isNew);
        const reactivates = !isNew && desire.status !== 'active' && nextStatus === 'active'
            && (update.eventTypes.includes('activation') || (desire.status === 'abandoned' && update.eventTypes.includes('commitment')));
        if (reactivates) resetDecisionCycle(desire, desire.status === 'dormant');
        const domains = normalizeDesireDomains(update.domains);
        if (domains.length) desire.domains = domains;
        if (DESIRE_HORIZONS.includes(update.horizon) && update.horizon !== 'unspecified') desire.horizon = update.horizon;
        if (desire.polarity === 'undetermined' && DESIRE_POLARITIES.includes(update.polarity)) desire.polarity = update.polarity;
        if (!emotionalUrgency && ['fading', 'ongoing'].includes(update.urgencyCue)) desire.urgencyCue = update.urgencyCue;
        if (normalizedText(update.observedOutcome)) {
            desire.lastOutcome = normalizedText(update.observedOutcome).slice(0, 500);
        }
        for (const field of ['strength', 'urgency', 'frustration']) {
            if (field === 'urgency' && emotionalUrgency) continue;
            const delta = Number(update.delta?.[field]) || 0;
            if (delta) {
                if (evidenceId && field === 'urgency') {
                    if (evidence.has(urgencyFact)) continue;
                    evidence.add(urgencyFact);
                }
                desire[field] = update.deltaMode === 'relative'
                    ? relativeIntensity(desire[field], delta)
                    : round(clamp(desire[field] + delta, 0, 100));
            }
        }
        desire.status = nextStatus;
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
        if (!desireIds.includes(desire.id)) desireIds.push(desire.id);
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
                ...(update.delta?.[field] && !(field === 'urgency' && emotionalUrgency) ? {
                    deltaMode: update.deltaMode === 'relative' ? 'relative' : 'points', inputDelta: update.delta[field],
                } : {}),
                cause: desire.cause,
                eventId, evidenceId,
            });
        }
        if (before.outcome !== desire.lastOutcome) {
            changes.push({
                desireId: desire.id, label: desire.label, field: 'outcome', before: before.outcome, after: desire.lastOutcome,
                delta: null, operation, eventTypes: [...update.eventTypes], cause: desire.cause, eventId, evidenceId,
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
                eventId, evidenceId,
            });
        }
    }
    applyDriveUpdates(character, driveUpdates, settledUrgency, changes, desireIds, { turnId, eventId, allowGoalDriveUpdates, motivationUpdates, immediateUpdates, evidence, facts });
    character.processedDesireEvidence = [...evidence].slice(-600);
    return { changes, desireIds };
}
