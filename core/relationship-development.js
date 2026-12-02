// Direction refers to the displayed axis. Author and host readings keep their original units.
export const relationshipFields = Object.freeze({
    liking: '好感', trust: '信任', care: '长期牵挂', romance: '恋慕', resentment: '怨恨',
});
const gradeIndex = { light: 0, meaningful: 1, major: 2, decisive: 3 };
const bipolar = field => field === 'liking' || field === 'trust';

export function relationshipBounds(field) {
    return bipolar(field) ? [-100, 100] : [0, 100];
}

// Older host bindings named “signed” used −100 for maximum resentment.
// A new positive host scale must be declared, even when the current reading is zero.
export function bindingRelationshipScale(field, scale) {
    if (field === 'resentment' && (scale === 'signed' || scale === 'negative100')) return 'negative100';
    if (field === 'resentment' && scale === 'intensity100') return 'intensity100';
    if (scale === 'signed') return 'signed';
    if (scale === 'legacy_50_neutral' || scale === 'center50') return 'center50';
    return 'raw';
}

export function signedRelationship(field, raw, scale) {
    if (field === 'custom' || !Number.isFinite(raw)) return null;
    if (scale === 'center50') return bipolar(field) && raw >= 0 && raw <= 100 ? 2 * raw - 100 : null;
    if (scale === 'negative100') return field === 'resentment' && raw >= -100 && raw <= 0 ? Math.abs(raw) : null;
    if (scale !== 'signed' && !(field === 'resentment' && scale === 'intensity100')) return null;
    const [lo, hi] = relationshipBounds(field);
    return raw >= lo && raw <= hi ? raw : null;
}

function toSourceValue(value, scale) {
    if (scale === 'center50') return (value + 100) / 2;
    if (scale === 'negative100' && value !== 0) return -value;
    return value;
}

const stages = {
    liking: [['略有反感','反感','很反感','极为反感'],['略有好感','有好感','很喜欢','极为喜欢']],
    trust: [['略有疑虑','不信任','明显不信任','极不信任'],['略有信任','比较信任','高度信任','信任极深']],
    care: ['很弱','偶有牵挂','明确在意','经常挂念','深为牵挂','极深牵挂'],
    romance: ['很弱','初萌','已有心动','明确倾心','深切恋慕','恋慕极深'],
    resentment: ['很弱','有些介怀','持续介怀','积怨较深','强烈怨恨','极深怨恨'],
};

export function relationshipStage(field, value) {
    if (!Number.isFinite(value) || !Object.hasOwn(stages, field)) return '未知';
    if (value === 0) return bipolar(field) ? '中立' : '无';
    const a = Math.abs(value);
    if (bipolar(field)) {
        return stages[field][Number(value > 0)][a < 20 ? 0 : a < 50 ? 1 : a < 80 ? 2 : 3];
    }
    return stages[field][a < 20 ? 0 : a < 40 ? 1 : a < 60 ? 2 : a < 75 ? 3 : a < 90 ? 4 : 5];
}

function targetFor(field, direction, index, isDaily, depth) {
    if (isDaily) {
        const magnitude = depth === 'deep' ? 95 : depth === 'preference' ? 80 : 60;
        const [lo, hi] = relationshipBounds(field);
        return Math.max(lo, Math.min(hi, direction * magnitude));
    }
    if (bipolar(field)) return direction * [30,60,90,100][index];
    return (direction > 0 ? [65,80,95,100] : [35,20,5,0])[index];
}

export function estimatedRelationship(row, cell, daily, novelty) {
    const x = cell.value, index = gradeIndex[row.grade] ?? 0;
    const speed = row.eventSpeed ?? row.basis?.speed ?? (row.direction > 0 ? cell.speedUp : cell.speedDown);
    const target = targetFor(cell.field, row.direction, index, daily, row.depth);
    if ((target - x) * row.direction <= 0) return x;
    const b = daily ? 8/3 : [4,12,28,55][index];
    return x + (target - x) * -Math.expm1(-b * speed * novelty / 100);
}

export function relativeRelationship(row, cell, novelty) {
    const [lo,hi] = relationshipBounds(cell.field);
    const width = hi - lo, headroom = row.direction > 0 ? hi - cell.value : cell.value - lo;
    const fraction = [0.02,0.05,0.1,0.1][gradeIndex[row.grade] ?? 0];
    const change = Math.min(headroom, width * fraction * novelty * (0.35 + 0.65 * headroom / width));
    return cell.value + row.direction * change;
}

export function developRelationship(cell, row, history) {
    if (row.kind === 'absolute' || row.kind === 'external' || row.kind === 'author_delta') {
        let raw = row.value;
        if (row.kind === 'author_delta') {
            const delta = row.basis ? row.basis.delta : cell.increments.find(item => item.id === row.ruleId)?.delta;
            if (!Number.isFinite(delta) || cell.rawValue === null) return;
            raw = cell.rawValue + delta;
            const { min, max } = row.basis || cell;
            if (Number.isFinite(min)) raw = Math.max(min, raw);
            if (Number.isFinite(max)) raw = Math.min(max, raw);
            if (cell.scale === 'center50') raw = Math.max(0, Math.min(100,raw));
            if (['signed', 'negative100', 'intensity100'].includes(cell.scale) && cell.field !== 'custom') {
                const [lo, hi] = cell.scale === 'negative100' ? [-100, 0] : relationshipBounds(cell.field);
                raw = Math.max(lo, Math.min(hi,raw));
            }
        }
        if (row.kind === 'absolute' && cell.owner === 'generic' && cell.scale !== 'raw') {
            const signed = signedRelationship(cell.field,raw,row.scale || 'signed');
            if (signed === null) return;
            raw = toSourceValue(signed,cell.scale);
        }
        const next = signedRelationship(cell.field,raw,cell.scale);
        if (!Number.isFinite(raw) || (cell.scale !== 'raw' && cell.field !== 'custom' && next === null)) return;
        history.pending = [];
        cell.trend = 0;
        cell.direction = 0;
        cell.rangeMin = cell.rangeMax = null;
        // A qualitative reassessment in the same stage confirms the prior reading.
        if (row.kind === 'absolute' && row.estimated !== false && cell.value !== null
            && relationshipStage(cell.field,cell.value) === relationshipStage(cell.field,next)
            && next !== 0 && Math.abs(next) !== 100) return;
        cell.value = next;
        cell.rawValue = raw;
        return;
    }

    const direction = row.direction;
    if (!direction) return;
    if (row.kind === 'weak') {
        let pieces;
        if (cell.trend === direction) pieces = [row];
        else {
            cell.trend = 0;
            if (history.pending[0]?.direction !== direction) history.pending = [];
            history.pending.push(row);
            if (history.pending.length < 3) return;
            cell.trend = direction;
            pieces = history.pending;
            history.pending = [];
        }
        history.used = pieces.map(piece => piece.eventId);
        if (cell.value === null) cell.direction = direction;
        else {
            const previous = cell.value;
            for (const piece of pieces) cell.value = estimatedRelationship(piece,cell,true,1);
            if (cell.value !== previous) cell.direction = direction;
        }
    } else {
        // Repeated evidence for one unresolved matter loses novelty. A genuinely
        // independent opportunity leaves matter empty, even in the same setting.
        const k = JSON.stringify([row.matter,direction]);
        const i = row.matter ? (history.matters.get(k) || 0) : 0;
        if (row.matter) history.matters.set(k,i+1);
        const novelty = [1,0.5,0.25][i] ?? 0;
        history.novelty = novelty;
        if (!novelty) return;
        history.pending = [];
        cell.trend = 0;
        if (cell.value === null) cell.direction = direction;
        else {
            const previous = cell.value;
            cell.value = row.kind === 'relative' ? relativeRelationship(row,cell,novelty)
                : estimatedRelationship(row,cell,false,novelty);
            if (cell.value !== previous) cell.direction = direction;
        }
    }
    if (cell.value !== null) {
        cell.rangeMin = cell.rangeMax = null;
        cell.rawValue = toSourceValue(cell.value,cell.scale);
    }
}

// A stage is a label defined by the author for one relationship slot. Keep
// latch state separately from its visibility so an unavailable input cannot
// assert an exit or activate an unrelated stage.
export function resolveRelationshipStages(view, evaluate, context = { actorNames: [], playerNames: [] }) {
    const stages = (view.stages || []).filter(row => !row.derived);
    const definitions = view.stageDefinitions || [];
    if (!definitions.length) return { ...view, stages, stageState: [] };
    const slotKey = (key, scope) => JSON.stringify([key, scope || '']);
    const groups = new Map();
    for (const def of definitions) {
        const key = slotKey(def.slot, def.scope);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(def);
    }
    const identity = row => JSON.stringify([row.source,row.id,row.scope]);
    const previous = new Map((view.stageState || []).map(row => [identity(row),row.active]));
    const state = [], derived = new Map(), resolved = new Set(), visiting = new Set(), cyclic = new Set();
    const visible = () => [...stages.filter(row => !derived.has(slotKey(row.key || row.id,row.scope))), ...derived.values()];
    function resolve(key, path) {
        if (resolved.has(key)) return;
        if (visiting.has(key)) {
            for (const member of path.slice(path.indexOf(key))) cyclic.add(member);
            return;
        }
        visiting.add(key);
        const rows = groups.get(key);
        for (const def of rows) {
            for (const test of [...def.conditions, ...def.exitConditions]) {
                if (test?.kind !== 'stage') continue;
                const dependency = slotKey(test.key,test.scope);
                const upstream = groups.get(dependency);
                if (upstream && (!test.source || test.source === 'card' || upstream.some(row => row.source === test.source))) {
                    resolve(dependency,[...path,key]);
                }
            }
        }
        visiting.delete(key);
        resolved.add(key);
        const inputs = { ...view, stages: visible() };
        const all = conditions => {
            const results = conditions.map(condition => evaluate(condition,inputs,context));
            return results.includes(false) ? false : results.includes(null) ? null : true;
        };
        const candidates = [];
        for (const def of rows) {
            const enter = def.conditions.length ? all(def.conditions) : false;
            const exit = def.exitConditions.length ? all(def.exitConditions) : false;
            const wasActive = previous.get(identity(def)) ?? def.initialActive;
            const active = !cyclic.has(key) && exit !== true && (enter === true || def.latched && wasActive);
            state.push({ id:def.id, source:def.source, scope:def.scope, active });
            const certain = exit === false && active;
            if (certain || exit === null && active || enter === null && !active && exit !== true) candidates.push({ def, certain });
        }
        const overrides = new Set(candidates.filter(r => r.certain).map(r => r.def.overrides).filter(Boolean));
        const possible = candidates.filter(r => !overrides.has(r.def.id));
        const confirmed = possible.find(r => r.certain);
        if (!confirmed || new Set(possible.map(r => r.def.value)).size !== 1) return;
        const def = confirmed.def;
        derived.set(key,{ id: def.slot, key: def.slot, label: def.slot, value: def.value, scope: def.scope,
            definitionId: def.id, stageLabel: def.label, source: def.source, authority: 'card', quote: def.quote,
            turnId: '', eventId: '', initiator: '', recipient: '', derived: true });
    }
    for (const key of groups.keys()) resolve(key,[]);
    return { ...view, stages:visible(), stageState:state };
}
