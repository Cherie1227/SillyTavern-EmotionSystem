/** Preserve protocols recorded by older chats. Empty archives adopt the installed default. */
export function personalityProtocolForView(view, fallback = 2) {
    const frame = view?.storedInput?.frame ?? view?.activeHeadInput?.frame;
    if (!frame) return fallback;
    return [1,2,3,4].includes(frame.personalityAnchorValueVersion) ? frame.personalityAnchorValueVersion : 2;
}
