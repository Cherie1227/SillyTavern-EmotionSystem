import { at, pulse } from '../primitives/index.js';

export const saturationCuts = Object.freeze([20, 40, 60, 80]);
const edges = [0, ...saturationCuts, 100];

// Spend only the strength needed to reach the next edge at that band's gain.
// The remainder crosses into the next band, including during a downward repair.
export function traverseBands(previous, strength, bands, modifier, direction) {
    let value = previous;
    let remaining = strength;
    for (let offset = 0; offset < bands.length && remaining > 0; offset++) {
        const index = direction === 1 ? offset : bands.length - 1 - offset;
        const edge = edges[direction === 1 ? index + 1 : index];
        const distance = (edge - value) * direction;
        if (distance <= 0) continue;
        const gain = at(bands[index], strength / 100) * modifier;
        const needed = distance / gain;
        if (remaining <= needed) return pulse(value, direction * remaining, gain);
        value = edge;
        remaining -= needed;
    }
    return value;
}

// A fresh event may use the emotional state that had already formed before
// the aftershock window. Retaining that alternative prevents a tiny intervening
// event from suddenly discounting the entire next reaction.
export function recoveryTrace(source, minute, window, transform = value => value, elapsed = 0) {
    const saved = source?.recoveryTrace;
    let cooled = transform(saved?.cooled ?? 0);
    const recent = [];
    const touches = saved?.recent ?? (source ? [{ minute: source.lastTouchedAbsMinutes, value: source.value }] : []);
    for (const touch of touches) {
        const value = transform(touch.value);
        if (value <= 0) continue;
        const storyAge = Number.isFinite(minute) && Number.isFinite(touch.minute) ? minute - touch.minute : 0;
        const age = Math.max((touch.age ?? 0) + elapsed, storyAge);
        if (age > window) {
            cooled = Math.max(cooled, value);
        } else {
            recent.push({ minute: touch.minute, value, age });
        }
    }
    return { cooled, recent };
}

export function recordTouch(trace, minute, value) {
    const index = trace.recent.findIndex(touch => touch.minute === minute && touch.age === 0);
    if (index !== -1) trace.recent[index] = { minute, value: Math.max(trace.recent[index].value, value), age: 0 };
    else trace.recent.push({ minute, value, age: 0 });
    return trace;
}

const order = value => Number.isFinite(value) ? value : Infinity;
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

export function inStoryOrder(entries, messageOrder, queued) {
    const messages = new Map(messageOrder.map((ref, i) => [ref, i]));
    return entries.sort((a, b) => {
        const left = a.observation, right = b.observation;
        return (queued ? compare(order(left.storyMinute), order(right.storyMinute)) : 0)
            || compare(order(messages.get(left.messageRef)), order(messages.get(right.messageRef)))
            || compare(left.messageRef ?? '', right.messageRef ?? '')
            || compare(order(left.passageStart), order(right.passageStart))
            || compare(a.operation === 'repair', b.operation === 'repair')
            || compare(a.rootId, b.rootId) || compare(left.sourceId, right.sourceId)
            || compare(left.evidenceId, right.evidenceId);
    });
}
