// Request bodies can contain whole cards and conversations. Keep only the current
// session's recent attempts, outside chat metadata and rolling backups.
export function createIOInspector(onChange) {
    let entries = [];
    let sequence = 0;

    function clear() {
        entries = [];
    }

    function begin({ kind, backend, turnId = '', characterId = '', owner, redact = (value) => value }) {
        const record = {
            id: String(++sequence), createdAt: new Date().toISOString(), kind, backend,
            turnId, characterId, status: 'pending', input: '', output: '', modelText: '', error: '',
        };
        entries = [{ owner, record }, ...entries].slice(0, 20);
        onChange?.();

        // A provider can echo authorization in an error even though our own
        // capture never sees the transport headers or the configured endpoint.
        function update(values) {
            if (!entries.some((item) => item.record === record)) return;
            Object.assign(record, values);
            onChange?.();
        }

        return {
            input(body) {
                update({ input: redact(JSON.stringify(body, null, 2)) });
            },
            output(raw) {
                const value = typeof raw === 'string' ? raw : JSON.stringify(raw, null, 2);
                update({ output: redact(value ?? '') });
            },
            modelText(content) {
                if (typeof content === 'string') update({ modelText: redact(content) });
            },
            received() {
                update({ status: 'received' });
            },
            fail(error) {
                update({ status: 'error', error: redact(String(error?.message ?? error)) });
            },
        };
    }

    function list(owner) {
        return entries.filter((item) => item.owner === owner).map((item) => item.record);
    }

    return { begin, clear, list };
}

export function generationIORecord(capture) {
    return {
        id: 'generation-' + (capture.turnId || capture.capturedAt),
        kind: 'generation-injection', backend: 'host', status: 'received',
        turnId: String(capture.turnId || ''), characterId: '', createdAt: String(capture.capturedAt || capture.createdAt || ''),
        input: capture.enabled === false ? '' : String(capture.text || ''), output: '', modelText: '', error: '',
    };
}
