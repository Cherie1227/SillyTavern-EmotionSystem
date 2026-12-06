/** Read the active SillyTavern swipe, including an intentionally empty reply. */
export function activeSwipeText(message) {
    if (Array.isArray(message?.swipes) && message.swipes.length > 0) {
        const index = Number.isInteger(message.swipe_id) ? message.swipe_id : message.swipes.length - 1;
        const text = message.swipes[index];
        if (typeof text === 'string') return text;
    }
    return String(message?.mes ?? '');
}
