export const CURRENT_DESIRE_TIMING_VERSION = 1;

const validMinute = minute => Number.isSafeInteger(minute) && minute >= 0;
const validUrgency = value => Number.isFinite(value) && value >= 0 && value <= 100;

export function createDeadlineTiming(startMinute, dueMinute, startUrgency, targetUrgency) {
    if (!validMinute(startMinute) || !validMinute(dueMinute) || dueMinute <= startMinute
        || !validUrgency(startUrgency) || !validUrgency(targetUrgency)) return null;
    return { startMinute, dueMinute, startUrgency, targetUrgency: Math.max(startUrgency, targetUrgency) };
}

// Re-evaluate the same appointment from its saved start so message count cannot accelerate it.
// Quadratic progress gives less weight to early anticipation and more to the same time elapsed near the deadline.
export function deadlineUrgencyAt(timing, storyMinute) {
    if (!timing || !validMinute(storyMinute)) return null;
    const { startMinute, dueMinute, startUrgency, targetUrgency } = timing;
    if (storyMinute < startMinute || !validMinute(startMinute) || !validMinute(dueMinute)
        || dueMinute <= startMinute || !validUrgency(startUrgency) || !validUrgency(targetUrgency)
        || targetUrgency < startUrgency) return null;
    if (storyMinute >= dueMinute) return targetUrgency;
    const progress = (storyMinute - startMinute) / (dueMinute - startMinute);
    return startUrgency + (targetUrgency - startUrgency) * progress ** 2;
}
