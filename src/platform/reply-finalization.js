const finalizations = new WeakMap();

export function trackReplyFinalization(message, ready) {
    const entry = { ready, claimed: false, finished: false };
    const settle = () => { entry.finished = true; };
    void ready.then(settle, settle);
    finalizations.set(message, entry);
    return entry;
}

export function claimReplyFinalization(message) {
    const entry = finalizations.get(message);
    if (!entry || entry.finished) return undefined;
    entry.claimed = true;
    return entry.ready;
}

/** Read the installed rewriter's status without starting, cancelling or writing a rewrite. */
export async function waitForVeridisReply(load, { chat, message, index, signal }) {
    const modules = await load();
    if (!modules || signal.aborted) return false;
    const { lifecycle, state } = modules;
    const session = lifecycle.getActive();
    if (!session || session.chatRef !== chat) return false;
    const owns = task => task?.generationId === session.generationId && task?.messageRef === message;
    while (!signal.aborted && lifecycle.getSession(session.generationId) === session) {
        if (session.messageRef && (session.messageRef !== message || session.messageId !== index)) return false;
        const writable = owns(state.pendingApply?.task) || owns(state.activeTask);
        const paused = session.phase === 'paused' || session.requestState === 'paused';
        const pending = writable || owns(state.runningTask) || paused;
        if (session.phase === 'cancelled' || session.phase === 'superseded') return false;
        // After a verified termination and cleanup, the provider promise may
        // linger. Veridis discards its eventual response using the aborted signal.
        const terminated = session.requestState === 'cancelled' && !writable;
        if (session.finalSource && (terminated || (!pending && !['scheduled', 'running'].includes(session.requestState)))) {
            return session.messageId === index && session.messageRef === message;
        }
        // Give the host a chance to deliver its final-message event. Reading the
        // state on a later tick also covers rewrites already applying a result.
        await new Promise(resolve => setTimeout(resolve, 35));
    }
    return false;
}
