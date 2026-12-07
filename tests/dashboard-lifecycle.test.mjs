import assert from 'node:assert/strict';
import test from 'node:test';
import { mountDashboard } from '../src/panel/dashboard.js';

function fixture(t, getSnapshot, version) {
    const doc = new EventTarget(), win = new EventTarget(), messages = [];
    const elements = new Map();
    function element(tag) {
        const node = Object.assign(new EventTarget(), {
            children: [], parentNode: null, open: false,
            contentWindow: { postMessage(message) { messages.push(message); } },
            setAttribute() {}, focus() {}, remove() {},
            append(...items) { for (const item of items) { this.children.push(item); item.parentNode = this; } },
            prepend(item) { this.children.unshift(item); item.parentNode = this; },
            appendChild(item) { this.append(item); },
            showModal() { this.open = true; },
            close() { this.open = false; this.dispatchEvent(new Event('close')); },
        });
        elements.set(tag, node);
        return node;
    }
    doc.createElement = element;
    doc.body = element('body');
    win.location = { origin: 'https://test.invalid' };
    const oldWindow = globalThis.window, oldDocument = globalThis.document;
    globalThis.window = win;
    globalThis.document = doc;
    const board = mountDashboard({ moduleDir: new URL('/extension/', win.location.origin), getSnapshot, version });
    t.after(() => {
        board.destroy();
        if (oldWindow === undefined) delete globalThis.window; else globalThis.window = oldWindow;
        if (oldDocument === undefined) delete globalThis.document; else globalThis.document = oldDocument;
    });
    const frame = elements.get('iframe'), dialog = elements.get('dialog');
    function ready() {
        win.dispatchEvent(Object.assign(new Event('message'), {
            origin: win.location.origin, source: frame.contentWindow,
            data: { source: 'emotion-system-dashboard', type: 'ready' },
        }));
    }
    return { board, doc, frame, dialog, messages, ready };
}

test('hidden boards do not fetch data, late iframe load preserves a live bridge, and bursts use one read', async t => {
    let calls = 0;
    const { board, doc, frame, dialog, messages, ready } = fixture(t, async () => ++calls);
    await board.refresh();
    assert.equal(frame.src, undefined);
    board.open();
    assert.equal(frame.parentNode, dialog);
    await board.refresh();
    assert.equal(calls, 0);
    ready();
    frame.dispatchEvent(new Event('load'));
    await Promise.all(Array.from({ length: 8 }, () => board.refresh()));
    assert.equal(board.ready, true);
    assert.equal(calls, 1);
    board.setCovered(true);
    await board.refresh();
    assert.equal(calls, 1);
    board.setCovered(false);
    await board.refresh();
    assert.equal(calls, 2);
    doc.hidden = true;
    doc.dispatchEvent(new Event('visibilitychange'));
    await board.refresh();
    assert.equal(calls, 2);
    doc.hidden = false;
    doc.dispatchEvent(new Event('visibilitychange'));
    await board.refresh();
    assert.equal(calls, 3);
    dialog.close();
    await board.refresh();
    assert.equal(calls, 3);
    board.open();
    await board.refresh();
    assert.equal(calls, 4);
    assert.deepEqual(messages.filter(m => m.type === 'visibility').map(m => m.visible), [true, false, true, false, true]);
});

test('the installed version reaches the dashboard even if the chat snapshot fails', async t => {
    let resolveVersion;
    const version = new Promise(resolve => { resolveVersion = resolve; });
    const { board, ready, messages } = fixture(t, async () => { throw new Error('unreadable archive'); }, version);
    board.open();
    ready();
    await board.refresh();
    assert.ok(messages.some(message => message.type === 'notice'));
    resolveVersion('1.2.3-test');
    await Promise.resolve();
    assert.deepEqual(messages.filter(message => message.type === 'version').map(message => message.version), ['1.2.3-test']);
});

test('a later chat invalidates a running snapshot, and closing drops a queued stale result', async t => {
    let calls = 0, release;
    const { board, dialog, messages, ready } = fixture(t, () => {
        if (++calls === 1) return new Promise(resolve => { release = resolve; });
        return calls;
    });
    board.open();
    ready();
    await Promise.resolve();
    const pending = board.refresh();
    void board.refresh();
    release('old chat');
    await pending;
    assert.deepEqual(messages.filter(m => m.type === 'snapshot').map(m => m.snapshot), [2]);
    const queued = board.refresh();
    dialog.close();
    await queued;
    assert.equal(calls, 2);
});
