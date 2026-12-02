// One field, one audience and one set of conditions are replayed at a time.
// Time bounds come from the host timeline, which also owns branch rollback.
const week = 7 * 24 * 60;
const feelings = new Set('05 06 07 08 09 10 11 12 13 16 21 42 43 45 46 47 48 49 51 54 55 56 57'.split(' '));

function tierFor(code, info, stability) {
    if (stability === 'core' || stability === 'general') return stability;
    const limited = info.audience !== 'shared' || Boolean(info.condition || info.domain);
    if (code === '44' || (limited && info.mode === 'skill' && code === '58')) return 'local';
    return 'general';
}

function eligibility(batch, direction, tier, code, info) {
    const aligned = batch.filter(row => row.direction === direction);
    const net = aligned.length * 2 - batch.length;
    if (tier === 'local') return net >= 2 && aligned.slice(1).some(row => row.free);
    if (net < 3 || new Set(aligned.map(row => row.context)).size < 2) return false;
    if (code === '51' && !info.condition && !info.domain && new Set(aligned.map(row => row.topic).filter(Boolean)).size < 2) return false;
    if (info.audience === 'others' && aligned.some(row => row.interpersonal)
        && new Set(aligned.map(row => row.target).filter(Boolean)).size < 2) return false;
    const dated = aligned.filter(row => Number.isFinite(row.storyMinutes) && Number.isFinite(row.earliestMinute));
    const firstLatest = dated.reduce((first, row) => Math.min(first, row.storyMinutes), Infinity);
    const lastEarliest = dated.reduce((last, row) => Math.max(last, row.earliestMinute), -Infinity);
    return lastEarliest - firstLatest >= week;
}

function votes(row, code) {
    if (!row.diagnostic || !row.direction) return false;
    if (row.kind === 'feeling') return feelings.has(code);
    return row.kind === 'contrast' || row.kind === 'confirmation';
}

export function developPersonality(initial, facet, info, observations, inheritedAt) {
    const state = { ...initial, changes: [...initial.changes] };
    const batches = new Map();
    let mode = info.mode;
    let ownsReading = initial.ownsReading;
    state.trend = initial.trend ?? null;
    state.tier = tierFor(facet.code, { ...info, mode }, state.stability);
    const directions = new Map();
    for (const row of observations) {
        if (!votes(row, facet.code)) continue;
        const prior = directions.get(row.eventId);
        directions.set(row.eventId, prior === undefined || prior === row.direction ? row.direction : 0);
    }
    for (const row of observations) {
        if (row.stability !== 'unknown' && row.stabilityQuote) {
            // Observing a particular new habit does not lower an established core threshold.
            if (state.stability !== 'core' || row.stability === 'core') {
                state.stability = row.stability;
                state.stabilityQuote = row.stabilityQuote;
                state.tier = tierFor(facet.code, { ...info, mode }, state.stability);
            }
        }
        if (!votes(row, facet.code) || directions.get(row.eventId) !== row.direction) continue;
        directions.delete(row.eventId);
        const direction = row.direction;
        mode = facet.code === '58' && row.mode === 'skill' ? 'skill' : 'trait';
        state.tier = tierFor(facet.code, { ...info, mode }, state.stability);
        if (!batches.has(mode)) batches.set(mode, []);
        const batch = batches.get(mode);
        const retained = state.tier === 'core' && row.retention
            && eligibility(batch, direction, 'general', facet.code, info);
        batch.push(row);
        if (state.tier === 'core' ? !retained : !eligibility(batch, direction, state.tier, facet.code, info)) continue;
        if (!ownsReading && inheritedAt) {
            // Take a dated starting value when an independently learned exception
            // first becomes effective. A later general shift cannot rewrite it.
            const parent = inheritedAt(row);
            state.baseline = parent.current;
            state.current = parent.current;
            state.baselineSource = parent.baselineSource;
            state.baselineDirection = parent.direction;
            state.direction = parent.direction;
            state.changes = [];
        }
        if (state.current === null) {
            // Discover/change direction without inventing a calibrated score.
            if (state.baselineDirection === null) {
                state.baselineSource = 'story';
                state.baselineDirection = state.direction = direction;
                state.establishedQuote = row.quote;
            } else {
                // Becoming less trusting than a previously trusting baseline does
                // not tell us whether the character has become distrustful.
                state.trend = direction;
                if (state.direction !== direction) state.direction = null;
            }
        } else {
            const before = state.current;
            const lower = Math.max(0, state.baseline - 12), upper = Math.min(100, state.baseline + 12);
            state.current = Math.max(lower, Math.min(upper, before + 2 * direction));
            state.direction = Math.sign(state.current - 50);
            if (state.current !== before) state.changes.push({
                before, after: state.current, delta: state.current - before, route: state.tier,
                turnId: row.turnId, quote: row.quote, reason: row.reason, audience: info.audience,
                scope: row.scope, scopeKey: row.scopeKey, condition: info.condition, domain: info.domain,
            });
        }
        ownsReading = true;
        batches.set(mode, []);
    }
    state.mode = mode;
    state.ownsReading = ownsReading;
    state.offset = state.current === null || state.baseline === null ? 0 : state.current - state.baseline;
    return state;
}

export function noteStatuses(notes, keyFor) {
    const groups = new Map();
    for (const row of notes) {
        const key = JSON.stringify([row.type, row.noteKey, keyFor(row)]);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(row);
    }
    return [...groups.values()].flatMap(list => {
        const baselines = list.filter(row => !row.turnId);
        const history = list.filter(row => row.turnId);
        const confirmed = [];
        const established = baselines.length > 0;
        const tier = list.find(row => row.stability === 'core') ? 'core'
            : 'general';
        const records = baselines.map(row => ({ ...row, status: 'baseline' }));
        for (const row of history) {
            // A new statement of intent can be remembered immediately; permanence
            // requires subsequent evidence in the same scope.
            let status = 'observation';
            if (row.type !== 'description' && ['repeat','confirmation'].includes(row.kind)) {
                const info = { ...row, mode: 'trait' };
                const retained = tier === 'core' && row.retention && eligibility(confirmed, 1, 'general', '', info);
                confirmed.push({ ...row, interpersonal: Boolean(row.target), direction: 1 });
                if (retained || (tier !== 'core' && eligibility(confirmed, 1, tier, '', info))) status = 'established';
                else if (established) status = 'corroborated';
            }
            records.push({ ...row, status });
        }
        return records;
    });
}
