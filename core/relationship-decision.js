import { bindingRelationshipScale, relationshipStage, resolveRelationshipStages, signedRelationship } from './relationship-development.js';

// Evaluate an author's rule against the already-settled state for this character
// and player. The external scale and the plugin's signed scale stay distinct.
export const RULE_KINDS = Object.freeze(['gate', 'timing', 'style', 'required', 'chance']);
const windows = { now: '本轮轮到角色作选择时', scene: '当前相关场景', next: '下次相关机会', background: '' };
const str = value => typeof value === 'string' ? value.trim() : '';
const hasValue = value => value !== undefined && value !== null && value !== '';
const number = value => typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')
    ? Number(value) : NaN;
const every = values => values.includes(false) ? false : values.includes(null) ? null : true;

export function readRelationshipCondition(raw) {
    if (!raw || !['field', 'stage', 'fact'].includes(raw.kind) || !str(raw.key)) return null;
    if (['op','scope','source','initiator','recipient'].some(key => raw[key] !== undefined && typeof raw[key] !== 'string')) return null;
    const op = str(raw.op) || 'eq';
    const scalar = typeof raw.value === 'string' ? raw.value.trim() !== '' : typeof raw.value === 'boolean' || Number.isFinite(raw.value);
    if (!['eq', 'neq', 'gt', 'gte', 'lt', 'lte'].includes(op) || !scalar) return null;
    return { kind: raw.kind, key: str(raw.key), scope: str(raw.scope), source: str(raw.source), op,
        value: String(raw.value), ...(raw.legacyResentmentAxis === true ? { legacyResentmentAxis: true } : {}), initiator: str(raw.initiator), recipient: str(raw.recipient) };
}

export function relationshipConditions(value) {
    // Missing lists are compatible with older unconditional rules. A supplied
    // malformed list must stay unknown across repeated save/load cycles.
    return value === undefined ? [] : Array.isArray(value) ? value.map(readRelationshipCondition) : [null];
}

export function readRelationshipRule(raw) {
    if (!raw || !RULE_KINDS.includes(raw.kind) || !str(raw.id) || !str(raw.quote)) return null;
    const conditions = relationshipConditions(raw.conditions);
    const exceptions = relationshipConditions(raw.exceptions);
    // A malformed condition is permanently unresolved rather than an empty
    // conjunction accidentally granting a permission.
    const probability = number(raw.probability);
    return { id: str(raw.id), source: str(raw.source), slot: str(raw.slot), quote: str(raw.quote),
        kind: raw.kind, action: str(raw.action), goalId: str(raw.goalId), targetGoal: str(raw.targetGoal),
        text: str(raw.text), window: str(raw.window), conditions, exceptions, exclusive: raw.exclusive === true,
        prohibit: raw.prohibit === true, once: raw.once === true, overrides: str(raw.overrides),
        chanceOwner: ['external', 'plugin'].includes(raw.chanceOwner) ? raw.chanceOwner : '',
        probability: Number.isFinite(probability) && probability >= 0 && probability <= 1 ? probability : null,
        opportunityKey: str(raw.opportunityKey), fulfillmentKey: str(raw.fulfillmentKey), drawKey: str(raw.drawKey) };
}

function sameValue(left, right) {
    return typeof left === 'boolean' ? String(left) === right : String(left) === String(right);
}

function compare(value, op, wanted) {
    if (!hasValue(value)) return null;
    if (op === 'eq' || op === 'neq') return sameValue(value, wanted) === (op === 'eq');
    const n = number(value), w = number(wanted);
    if (!Number.isFinite(n) || !Number.isFinite(w)) return null;
    return ({ gt: n > w, gte: n >= w, lt: n < w, lte: n <= w })[op];
}

function matchesSource(row, source) {
    return !source || [row.source, row.owner, row.sourceId, row.authority, row.binding].includes(source);
}

function factRows(view, key, kind = 'fact') {
    return (kind === 'stage' ? view.stages : view.facts).filter(row => row.id === key || row.key === key);
}

function participant(role, context) {
    if (role === 'actor' || context.actorNames.includes(role)) return 'actor';
    if (role === 'user' || context.playerNames.includes(role)) return 'user';
    return role;
}

export function evaluateRelationshipCondition(test, view, context = { actorNames: [], playerNames: [] }) {
    if (!test) return null;
    if (test.kind === 'field') {
        const rows = view.fields.filter(row => (row.field === test.key || row.binding === test.key)
            && (row.scope || '') === test.scope && matchesSource(row, test.source));
        if (rows.length !== 1) return null;
        const row = rows[0];
        // Author named variables always keep their own thresholds. A raw
        // threshold cannot silently borrow an inferred signed value.
        const nativeScale = Boolean(row.binding && (test.key === row.binding || test.source === row.binding))
            || (test.source && test.source !== 'generic' && row.owner !== 'generic');
        const value = nativeScale ? row.rawValue : row.value;
        return compare(!nativeScale && test.legacyResentmentAxis && Number.isFinite(value) ? -value : value, test.op, test.value);
    }
    // A bound status or variable may itself hold the author's current named
    // stage. Its original string is authoritative only for this exact binding.
    const bound = test.source && test.kind === 'stage' ? factRows(view, test.key)
        .filter(row => row.authority === 'external' && matchesSource(row, test.source)) : [];
    const rows = (bound.length ? bound : factRows(view, test.key, test.kind)).filter(row => matchesSource(row, test.source)
        && (row.scope || '') === test.scope);
    if (rows.length !== 1) return null;
    const row = rows[0];
    const participants = ['initiator', 'recipient'].filter(key => test[key]).map(key =>
        !row[key] ? null : participant(row[key], context) === participant(test[key], context));
    return every([...participants, compare(row.value, test.op, test.value)]);
}

// Only active source text and currently bound live readings can grant author
// permissions. A status block is read at the end of its own narrative turn.
export function currentRelationshipView(view, snapshot, actor, player, lastEnd, names = {}) {
    if (!snapshot) return view;
    const samePair = snapshot.actor === actor && snapshot.playerKey === player;
    const bindings = samePair && snapshot.phase === 'pre' ? snapshot.bindings || [] : [];
    const readings = (source, phase) => (source?.readings || []).filter(row => row && row.actor === actor &&
        row.playerKey === player && row.phase === phase && hasValue(row.value));
    const live = samePair && snapshot.phase === 'pre' ? readings(snapshot, 'pre') : [];
    const recorded = lastEnd?.actor === actor && lastEnd.playerKey === player && lastEnd.phase === 'end'
        ? readings(lastEnd, 'end') : [];
    // A current capture may deliberately have no reading, e.g. an omitted
    // result or a configuration change between generations.
    const priorStatus = binding => lastEnd === undefined && binding?.kind === 'status';
    const enabled = row => {
        const source = row.evidenceSource || row.source;
        if (!source) return true;
        const text = source.startsWith('preset:') ? snapshot.definitions?.[source] : snapshot.profileFields?.[source];
        const cardField = ['description', 'personality', 'scenario', 'mes_example', 'manual', 'world'].includes(source);
        if (source.startsWith('preset:') || source.startsWith('world:') || cardField && snapshot.profileFields !== undefined ||
            Object.hasOwn(snapshot.profileFields || {}, source)) {
            return samePair && typeof text === 'string' && Boolean(row.quote) && text.includes(row.quote);
        }
        return true;
    };
    const facts = view.facts.filter(row => enabled(row) && (row.authority !== 'external' ||
        priorStatus(bindings.find(b => b.key === row.source)) && row.phase === 'end'));
    const fields = view.fields.map(row => {
        const available = row.owner === 'external'
            ? priorStatus(bindings.find(b => b.key === row.binding))
            : enabled(row);
        return available ? row : { ...row, value: null, rawValue: null, stage: '未知' };
    });
    for (const reading of [...live, ...recorded]) {
        const binding = bindings.find(b => b.key === reading.key && (b.kind === 'status') === (reading.phase === 'end') &&
            (b.scope || '') === (reading.scope || ''));
        if (!binding) continue;
        if (reading.phase === 'end') {
            const previous = lastEnd.bindings?.find(b => b.key === binding.key);
            if (!previous || previous.kind !== binding.kind || previous.field !== binding.field ||
                previous.scale !== binding.scale || (previous.scope || '') !== (binding.scope || '') ||
                !binding.locator || previous.locator !== binding.locator) continue;
        }
        const scope = binding.scope || '', field = binding.field || 'custom';
        const scale = bindingRelationshipScale(field, binding.scale);
        const value = signedRelationship(field, reading.value, scale);
        if (typeof reading.value === 'number' && field !== 'custom' && scale !== 'raw' && value === null) continue;
        // An external reading is a fact about a value. It cannot invent the
        // occurrence or identity of the action that supposedly made it change.
        facts.push({ ...reading, id: reading.key, label: reading.key, authority: 'external' });
        const match = fields.findIndex(row => row.field === field && row.scope === scope &&
            (!row.binding || row.binding === binding.key));
        if (match >= 0 && (fields[match].locked || fields[match].owner === 'conflict')) continue;
        const current = { ...fields[match], field, scope, label: fields[match]?.label || binding.key, binding: binding.key,
            owner: 'external', source: 'external', sourceId: reading.source, scale,
            rawValue: reading.value, value, stage: relationshipStage(field, value) };
        if (match === -1) fields.push(current);
        else fields[match] = current;
    }
    return resolveRelationshipStages({ ...view, fields, facts, stages: view.stages.filter(enabled),
        stageDefinitions: (view.stageDefinitions || []).filter(enabled), rules: view.rules.filter(enabled) },
        evaluateRelationshipCondition, { actorNames: [actor, names.characterName].filter(Boolean),
            playerNames: [player, names.playerName, '{{user}}', ...(names.playerAliases || [])].filter(Boolean) });
}

function groupEvaluation(items, evaluate) {
    const groups = new Map();
    for (const rule of items) {
        // A slot is a single timing, condition, or other semantic rule within
        // an action/goal. Different independent gate slots all have to pass.
        const key = JSON.stringify([rule.kind, rule.goalId || rule.targetGoal, rule.action, rule.slot || rule.id]);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(rule);
    }
    return [...groups.values()].map(group => {
        const superseded = new Set(group.map(rule => rule.overrides).filter(Boolean));
        const primary = group.filter(rule => !superseded.has(rule.id));
        const rules = [...new Map(primary.map(rule => {
            const { id, quote, source, slot, overrides, ...meaning } = rule;
            return [JSON.stringify(meaning), rule];
        })).values()];
        const value = rules.length === 1 ? evaluate(rules[0]) : null;
        return { rule: rules[0] || group[0], value, conflict: rules.length !== 1,
            exclusive: (primary.length ? primary : group).some(rule => rule.exclusive) };
    });
}

function truth(value) {
    if (value === true || value === 'true' || value === 1 || value === '1') return true;
    if (value === false || value === 'false' || value === 0 || value === '0') return false;
    return null;
}

function observedFact(view, key) {
    if (!key) return null;
    const rows = factRows(view, key);
    return rows.length === 1 ? rows[0] : null;
}

// Stable across panel previews and repeated generations of the same independent
// opportunity, without writing to a chat while constructing a prompt.
function roll(parts) {
    let hash = 2166136261;
    for (const char of JSON.stringify(parts)) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
    hash ^= hash >>> 16;
    hash = Math.imul(hash, 0x85ebca6b);
    hash ^= hash >>> 13;
    return (hash >>> 0) / 4294967296;
}

function opportunityState(rule, view, context) {
    const opening = observedFact(view, rule.opportunityKey);
    if (!opening || truth(opening.value) !== true || !(str(opening.opportunityId) || str(opening.eventId))) return 'missing-opportunity';
    const id = opening.opportunityId || opening.eventId;
    const completed = [
        ...factRows(view, rule.fulfillmentKey),
        ...(view.events || []).filter(row => row.record === 'fact' && row.key === rule.fulfillmentKey),
    ];
    if (rule.fulfillmentKey && completed.some(row => truth(row.value) === true &&
        (rule.once || row.opportunityId === id))) return 'fulfilled';
    if (rule.kind !== 'chance' && !rule.chanceOwner && rule.probability === null) return 'available';
    if (rule.chanceOwner === 'external') {
        const draws = factRows(view, rule.drawKey).filter(row => row.authority === 'external' && row.opportunityId === id);
        if (draws.length !== 1) return 'awaiting-external';
        const draw = draws[0];
        const result = truth(draw.value);
        return result === null ? 'awaiting-external' : result ? 'available' : 'not-drawn';
    }
    if (rule.chanceOwner !== 'plugin' || rule.probability === null || !context.seed) return 'unresolved';
    return roll([context.seed, context.actor, context.player, rule.source, rule.id, id]) < rule.probability ? 'available' : 'not-drawn';
}

function targetMatches(rule, slot) {
    if (!rule.goalId && !rule.targetGoal) return true;
    if (!slot) return false;
    return rule.goalId ? (slot.id === rule.goalId || slot.item.id === rule.goalId) : slot.item.label === rule.targetGoal;
}

function compatibleTiming(sources) {
    // Conjunctive author deadlines can only replace the generic timing if all
    // active definitions agree. Optional suggestions alone cannot suppress it.
    const active = sources.filter(x => x.value === true);
    if (sources.some(x => x.exclusive && x.value !== true)) return null;
    if (!active.length) return undefined;
    const unique = new Set(active.map(x => x.rule.window));
    return unique.size === 1 && Object.hasOwn(windows, active[0].rule.window) ? active[0].rule
        : active.some(x => x.exclusive) ? null : undefined;
}

const output = (kind, text, action, goalId, targetGoal) => ({ kind, text, action, goalId, targetGoal });

export function relationshipDecision(view, character, slots, options = {}) {
    const rules = (view.rules || []).map(readRelationshipRule).filter(Boolean);
    const context = { actor: character.characterId, actorNames: [character.characterId, character.characterName],
        player: options.playerKey, playerNames: [options.playerKey, options.playerName, '{{user}}', ...(options.playerAliases || [])].filter(Boolean),
        seed: options.relationshipSeed };
    function evaluate(rule) {
        const required = every(rule.conditions.map(test => evaluateRelationshipCondition(test, view, context)));
        if (rule.kind !== 'gate') return required;
        const test = rule.prohibit ? (required === null ? null : !required) : required;
        const exception = rule.exceptions.length ? every(rule.exceptions.map(c => evaluateRelationshipCondition(c, view, context))) : false;
        return test === true || exception === true ? true : test === null || exception === null ? null : false;
    }
    const checks = groupEvaluation(rules, evaluate);
    const entries = [], diagnostics = [], added = new Set();
    const add = (kind, text, rule) => {
        const goal = slots.find(slot => (rule.goalId || rule.targetGoal) && targetMatches(rule, slot));
        const row = output(kind, text, rule.action, goal?.item.id || '', goal?.item.label || '');
        const key = JSON.stringify(row);
        if (text && !added.has(key)) { added.add(key); entries.push(row); }
    };
    const eligible = checks.filter(({ rule }) => targetMatches(rule, null) || slots.some(slot => targetMatches(rule, slot)));
    const gates = eligible.filter(x => x.rule.kind === 'gate');
    for (const check of eligible) {
        const { rule, value, conflict } = check;
        let status = conflict ? 'conflict' : value === null ? 'unknown' : value ? 'active' : 'inactive';
        if (rule.kind === 'gate') {
            if (value === false && rule.action) add('行动限制', '当前条件不允许采用这项做法', rule);
            if (value === null && rule.action) add('行动条件', '仅在作者约定的条件明确成立时可采用', rule);
        } else if (rule.kind === 'style' && value === true) {
            add('条件表现', rule.text, rule);
        } else if (['chance', 'required'].includes(rule.kind) && value === true) {
            const relevantGates = gates.filter(({ rule: gate }) => (!gate.action || gate.action === rule.action)
                && (!(gate.goalId || gate.targetGoal) || slots.some(slot => targetMatches(gate, slot) && targetMatches(rule, slot))));
            const permitted = every(relevantGates.map(check => check.value));
            status = permitted === false ? 'blocked' : permitted === null ? 'unresolved' : opportunityState(rule, view, context);
            if (status === 'available') add(rule.kind === 'required' ? '作者触发' : '可用机会', rule.text || rule.action, rule);
        }
        diagnostics.push({ ruleId: rule.id, source: rule.source, action: rule.action, status, kind: rule.kind,
            ...(rule.kind === 'chance' ? { eligibility: value === true && !['blocked','unresolved','missing-opportunity'].includes(status)
                ? 'eligible' : value === false || status === 'blocked' ? 'ineligible' : 'unknown' } : {}) });
    }

    for (const slot of slots) {
        if (!['now', 'scene', 'next', 'background', 'impulse'].includes(slot.view.rule)) continue;
        // A method gate by itself never consumes the decision window of its goal.
        const timings = eligible.filter(x => x.rule.kind === 'timing' && (x.rule.goalId || x.rule.targetGoal)
            && targetMatches(x.rule, slot));
        const timing = compatibleTiming(timings);
        if (timing === undefined) continue;
        slot.authorRetainsFull = ['now', 'scene', 'impulse'].includes(slot.view.rule);
        if (timing === null) {
            slot.view = { ...slot.view, rule: 'authorWaiting', ruleLabel: '等待作者约定的时机', ruleText: '', decisionWindow: '', authorConstraint: '等待作者约定的条件或时机' };
        } else {
            slot.view = { ...slot.view, rule: timing.window, ruleLabel: '作者约定时机', ruleText: timing.text,
                decisionWindow: (timing.window === 'background' ? '' : timing.text || windows[timing.window]) };
        }
    }
    return { entries, diagnostics };
}
