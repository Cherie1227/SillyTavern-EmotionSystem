import { projectCharacterVitals } from '../domain/realtime/index.js';

/** Only the current and preceding calculated projections are cached. Older or alternate
 * paths can always be reconstructed from the accepted raw per-actor state summaries. */
export function createVitalProjection() {
    const cache = new Map();

    function apply(id, previous, characters) {
        if (id && cache.has(id)) return cache.get(id);
        const next = Object.assign(Object.create(null), previous);
        for (const { characterId, realtime } of characters) {
            if (!realtime?.pad || !realtime.load || !Number.isFinite(realtime.motion)) continue;
            next[characterId] = projectCharacterVitals(realtime, previous[characterId]?.heartRate?.bpm);
        }
        if (id) {
            cache.set(id, next);
            if (cache.size > 2) cache.delete(cache.keys().next().value);
        }
        return next;
    }

    async function forView(view, beforeHead = false) {
        const all = view.activeReadingIds ?? [];
        const ids = beforeHead ? all.slice(0, -1) : all;
        if (!ids.length) return {};
        const last = ids.at(-1);
        if (cache.has(last)) return cache.get(last);
        const ancestor = ids.findLast(id => cache.has(id));
        let readings = cache.get(ancestor) ?? {};
        for (const { id, summary } of await view.activeReadings(ancestor, { beforeHead })) {
            readings = apply(id, readings, summary?.characters ?? []);
        }
        return readings;
    }

    return { forView, apply };
}
