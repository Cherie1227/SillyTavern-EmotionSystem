let sequence = 0;

// One volatile receipt per judgement. No diagnostic fields enter the provider request or the chat archive.
export function createTurnReceipt(now = Date.now) {
    const start = now(), observers = new Set();
    const id = String(++sequence);
    let first, savingAt, supplement, done = false;
    function dispatch(report) {
        if (typeof report === 'function') observers.add(report);
    }
    return {
        async duringSupplement(stage, controller, run) {
            const token = { stage, controller };
            supplement = token;
            try { return await run(); }
            finally { if (supplement === token) supplement = null; }
        },
        stopSupplement(runId, stage) {
            if (id !== runId || done || savingAt !== undefined || !supplement || supplement.stage !== stage
                || supplement.controller.signal.aborted) return false;
            supplement.controller.abort();
            return true;
        },
        context() {
            const elapsed = Math.max(0, now() - start);
            first ??= elapsed;
            return { runId: id, preparationMs: first, sinceStartMs: elapsed, ...(supplement && { canEndSupplement:true }) };
        },
        dispatch,
        pending() {
            if (done) return;
            savingAt ??= now();
            for (const fn of observers) fn({ type:'save', state:'saving' });
        },
        finish(state, reason, written) {
            if (done) return;
            done = true;
            const end = now();
            const detail = { type:'save', state, reason, turnMs:Math.max(0,end-start),
                ...(savingAt !== undefined && { writeMs: Math.max(0,end-savingAt) }),
                ...(Number.isSafeInteger(written?.revision) && { archiveRevision:written.revision }),
                ...(typeof written?.recordId === 'string' && { recordId: written.recordId }) };
            for (const fn of observers) fn(detail);
            observers.clear();
        },
    };
}
