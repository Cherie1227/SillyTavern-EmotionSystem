import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { confirmSettingsSave, verifySavedSettings } from '../src/platform/settings-save.js';
import { MODULE_KEY } from '../src/settings.js';

const updated = 'settings_updated';
const flush = () => new Promise(resolve => setImmediate(resolve));

test('explicit save subscribes before the write and cleans up its acknowledgement and timeout', async t => {
    const events = new EventEmitter();
    const clear = t.mock.method(globalThis, 'clearTimeout');
    await confirmSettingsSave({ events, updated, save() {
        assert.equal(events.listenerCount(updated), 1);
        events.emit(updated);
    } });
    assert.equal(events.listenerCount(updated), 0);
    assert.equal(clear.mock.callCount(), 1);
});

test('another settings event cannot finish a write that is still pending', async () => {
    const events = new EventEmitter();
    let finish, settled = false;
    const result = confirmSettingsSave({ events, updated, save: () => new Promise(resolve => { finish = resolve; }) })
        .then(() => { settled = true; });
    events.emit(updated);
    await flush();
    assert.equal(settled, false);
    finish();
    await result;
    assert.equal(events.listenerCount(updated), 0);
});

test('a deferred host write waits for a fresh update after the save function returns', async () => {
    const events = new EventEmitter();
    events.emit(updated);
    let settled = false;
    const result = confirmSettingsSave({ events, updated, save: async () => {} }).then(() => { settled = true; });
    await flush();
    assert.equal(settled, false);
    events.emit(updated);
    await result;
    assert.equal(events.listenerCount(updated), 0);
});

test('both swallowed errors and stalled host calls time out and release listeners', async () => {
    for (const save of [() => {}, () => new Promise(() => {})]) {
        const events = new EventEmitter();
        await assert.rejects(confirmSettingsSave({ events, updated, save, timeoutMs: 10 }), /重试/);
        assert.equal(events.listenerCount(updated), 0);
        events.emit(updated);
    }
});

test('synchronous and asynchronous host failures are retryable and retain the original error', async () => {
    const original = new Error('offline');
    for (const save of [() => { throw original; }, () => Promise.reject(original)]) {
        const events = new EventEmitter();
        await assert.rejects(confirmSettingsSave({ events, updated, save }), error =>
            error.cause === original && /重试/.test(error.message));
        assert.equal(events.listenerCount(updated), 0);
    }
});

test('readback compares only requested fields, accepts both response formats and never sends the expected values', async t => {
    const expected = { apiKey: 'example-fixture', mapping: { a: [1, 2], b: 3 } };
    const stored = { extension_settings: { [MODULE_KEY]: { mapping: { b: 3, a: [1, 2] }, extra: true, apiKey: expected.apiKey } } };
    let settings = JSON.stringify(stored);
    const signal = new AbortController().signal;
    const headers = { 'X-CSRF-Token': 'fixture' };
    const read = t.mock.method(globalThis, 'fetch', async (url, request) => {
        assert.equal(url, '/api/settings/get');
        assert.equal(request.method, 'POST');
        assert.equal(request.mode, 'same-origin');
        assert.equal(request.credentials, 'same-origin');
        assert.equal(request.cache, 'no-store');
        assert.equal(request.body, '{}');
        assert.deepEqual(request.headers, headers);
        assert.equal(request.signal, signal);
        return { ok: true, json: async () => ({ settings }) };
    });
    assert.equal(await verifySavedSettings({}, { headers, signal }), true);
    assert.equal(read.mock.callCount(), 0);
    assert.equal(await verifySavedSettings(expected, { headers, signal }), true);
    settings = stored;
    assert.equal(await verifySavedSettings(expected, { headers: () => headers, signal }), true);
    assert.equal(await verifySavedSettings({ mapping: { b: 3, a: [2, 1] } }, { headers, signal }), false);
    assert.equal(await verifySavedSettings({ missing: false }, { headers, signal }), false);
    settings = 'invalid settings text containing example-fixture';
    await assert.rejects(verifySavedSettings(expected, { headers, signal }), error =>
        /重试/.test(error.message) && !error.message.includes('example-fixture') && !error.cause);
});

test('a successful unrelated event cannot confirm a swallowed write failure with mismatched saved fields', async () => {
    const events = new EventEmitter();
    let finish, reads = 0;
    const result = confirmSettingsSave({ events, updated, save: () => new Promise(resolve => { finish = resolve; }),
        verify: async () => { reads++; return false; } });
    events.emit(updated);
    assert.equal(reads, 0);
    finish();
    await assert.rejects(result, /重试/);
    assert.equal(reads, 1);
    assert.equal(events.listenerCount(updated), 0);
});

test('matching disk data confirms a completed write on hosts without success events', async () => {
    let reads = 0;
    await confirmSettingsSave({ save: () => {}, verify: async () => { reads++; return true; } });
    assert.equal(reads, 1);
    reads = 0;
    await confirmSettingsSave({ save: () => {}, verify: async () => ++reads === 2, retryDelayMs: 5 });
    assert.equal(reads, 2);
});

test('a deferred settings event triggers a fresh disk check only after the host saves', async () => {
    const events = new EventEmitter();
    let reads = 0, written = false;
    const result = confirmSettingsSave({ events, updated, save: () => {}, verify: async () => { reads++; return written; } });
    await flush();
    assert.equal(reads, 1);
    written = true;
    events.emit(updated);
    await result;
    assert.equal(reads, 2);
    assert.equal(events.listenerCount(updated), 0);
});

test('a hanging readback is aborted on the same deadline and releases its subscription', async () => {
    const events = new EventEmitter();
    let received;
    const result = confirmSettingsSave({ events, updated, timeoutMs: 10, save() { events.emit(updated); },
        verify: signal => new Promise((_, reject) => {
            received = signal;
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
    });
    await assert.rejects(result, /重试/);
    assert.equal(received.aborted, true);
    assert.equal(events.listenerCount(updated), 0);
});
