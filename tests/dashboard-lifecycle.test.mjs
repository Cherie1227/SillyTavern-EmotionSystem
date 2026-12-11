import assert from 'node:assert/strict';
import test from 'node:test';
import { mountDashboard } from '../src/panel/dashboard.js';

function fixture(t, getSnapshot, version, handlers = {}, sessionStorage) {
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
    win.sessionStorage = sessionStorage;
    const oldWindow = globalThis.window, oldDocument = globalThis.document;
    globalThis.window = win;
    globalThis.document = doc;
    const board = mountDashboard({ moduleDir: new URL('/extension/', win.location.origin), getSnapshot, version, ...handlers });
    t.after(() => {
        board.destroy();
        if (oldWindow === undefined) delete globalThis.window; else globalThis.window = oldWindow;
        if (oldDocument === undefined) delete globalThis.document; else globalThis.document = oldDocument;
    });
    const frame = elements.get('iframe'), dialog = elements.get('dialog');
    function receive(data) {
        win.dispatchEvent(Object.assign(new Event('message'), {
            origin: win.location.origin, source: frame.contentWindow, data,
        }));
    }
    function ready() { receive({ source: 'emotion-system-dashboard', type: 'ready' }); }
    return { board, doc, frame, dialog, messages, ready, receive };
}

test('启动仅清理旧嵌入设置草稿，保留独立原型草稿和其他会话项', async t => {
    const key = 'hearttrace.emotion-system.settings.draft.v1';
    const form = { apiKey: 'fixture-key', activeModelProfile: '', readingGuide: {} };
    const legacy = { ...form, characterModuleOverrides: {}, modelProfiles: [{ name: '旧方案', apiKey: 'fixture-profile-key' }], settingProfiles: [] };
    for (const [name, draft, removed] of [
        ['旧嵌入草稿', JSON.stringify(legacy), true],
        ['独立草稿', JSON.stringify(form), false],
        ['来源不明的旧草稿', JSON.stringify({ ...form, modelProfiles: [] }), false],
        ['格式不可识别', '{', false],
    ]) {
        await t.test(name, subtest => {
            const data = new Map([[key, draft], ['other', 'keep']]);
            fixture(subtest, async () => ({}), undefined, {}, {
                getItem: id => data.get(id),
                removeItem: id => data.delete(id),
            });
            assert.equal(data.get(key), removed ? undefined : draft);
            assert.equal(data.get('other'), 'keep');
        });
    }
});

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
    assert.deepEqual(messages.filter(m => m.type === 'visibility').map(m => m.visible), [true, false, true, false, true, false, true]);
});

test('read-only dashboard commands respond without rereading the chat, and edits refresh it', async t => {
    let snapshots = 0;
    const { board, ready, receive, messages } = fixture(t, async () => ++snapshots, undefined, {
        onRequest: async type => ({ message: type }),
    });
    board.open();
    ready();
    await board.refresh();
    for (const type of ['config-load', 'roles-load', 'worldbook-list', 'role-anima', 'config-test', 'extension-check']) {
        receive({ source: 'emotion-system-dashboard', type, requestId: type });
        await new Promise(resolve => setImmediate(resolve));
        assert.ok(messages.some(message => message.requestId === type && message.ok));
    }
    assert.equal(snapshots, 1);
    receive({ source: 'emotion-system-dashboard', type: 'role-save-roster', requestId: 'edit' });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(messages.some(message => message.requestId === 'edit' && message.ok));
    assert.equal(snapshots, 2);
});

test('model list results retain the dashboard channel and can settle their request', async t => {
    const { receive, messages } = fixture(t, async () => ({}), undefined, {
        onRequest: (_type, payload) => ({ source: payload.transport, type: 'models', ids: ['test-model'] }),
    });
    for (const transport of ['st', 'direct']) {
        receive({ source: 'emotion-system-dashboard', type: 'config-models', requestId: transport, transport });
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(messages.find(message => message.requestId === transport), {
            source: 'emotion-system-dashboard', type: 'config-response', ids: ['test-model'], requestId: transport, ok: true,
        });
    }
});

test('model changes and rejected settings skip the timeline, while role-affecting settings refresh it', async t => {
    let snapshots = 0;
    const config = { model: 'first', injectEmotion: true, characterModuleOverrides: {} };
    const { board, ready, receive, messages } = fixture(t, async () => {
        snapshots++;
        return { roleStore: { globalInjection: { injectEmotion: config.injectEmotion }, overrides: config.characterModuleOverrides } };
    }, undefined, {
        onRequest(type, payload) {
            if (payload.patch?.temperature === -1) throw new RangeError('temperature');
            if (type === 'config-save') Object.assign(config, payload.patch);
            if (type === 'config-profile' && payload.kind === 'setting') config.injectEmotion = true;
            return { config: structuredClone(config) };
        },
    });
    board.open();
    ready();
    await board.refresh();
    const request = async (type, payload) => {
        receive({ source: 'emotion-system-dashboard', type, requestId: type, ...payload });
        await new Promise(resolve => setImmediate(resolve));
    };
    await request('config-save', { patch: { ...config, model: 'next', stream: true } });
    await request('config-models', {});
    await request('config-profile', { kind: 'model', action: 'load' });
    await request('config-save', { patch: { temperature: -1 } });
    assert.ok(messages.some(message => message.requestId === 'config-save' && !message.ok));
    assert.equal(snapshots, 1);
    await request('config-save', { patch: { ...config, injectEmotion: false } });
    assert.equal(snapshots, 2);
    await request('config-profile', { kind: 'setting', action: 'load' });
    assert.equal(snapshots, 3);
    await request('config-save', { patch: { characterModuleOverrides: { actor: { injectEmotion: false } } } });
    assert.equal(snapshots, 4);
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

test('manual judge requests expose pending state, reject duplicates, and always release the button', async t => {
    let finish, calls = 0;
    const { board, ready, receive, messages } = fixture(t, async () => ({ busy: false }), undefined, {
        onRequest(type, payload) {
            calls++;
            assert.equal(type, 'role-judge');
            if (payload.roster[0] === 'broken') return Promise.reject(new Error('模型暂时不可用'));
            return new Promise(resolve => { finish = resolve; });
        },
    });
    board.open();
    ready();
    receive({ source: 'emotion-system-dashboard', type: 'role-judge', requestId: 'manual-1', roster: ['actor'] });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1);
    assert.equal(messages.filter(message => message.type === 'judging').at(-1)?.busy, true);
    receive({ source: 'emotion-system-dashboard', type: 'role-judge', requestId: 'duplicate', roster: ['actor'] });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1);
    assert.ok(messages.some(message => message.requestId === 'duplicate' && message.ok === false && /已有判定/.test(message.message)));
    finish({ result: { status: 'accepted' }, message: '已保存到本聊天。' });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(messages.some(message => message.requestId === 'manual-1' && message.ok === true && message.result.status === 'accepted'));
    assert.equal(messages.filter(message => message.type === 'judging').at(-1).busy, false);
    receive({ source: 'emotion-system-dashboard', type: 'role-judge', requestId: 'manual-2', roster: ['broken'] });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(messages.some(message => message.requestId === 'manual-2' && message.ok === false && message.message === '模型暂时不可用'));
    assert.deepEqual(messages.filter(message => message.type === 'notice').map(message => message.message), ['已保存到本聊天。', '模型暂时不可用']);
    assert.deepEqual(messages.filter(message => message.type === 'judging').map(message => message.busy), [false, true, false, true, false]);
});

test('旧档重置后立即释放判定按钮，迟到的旧请求不会终止新的判定', async t => {
    const pending = [];
    const { board, ready, receive, messages } = fixture(t, async () => ({}), undefined, {
        onRequest: () => new Promise(resolve => pending.push(resolve)),
    });
    board.open();
    ready();
    const request = id => receive({ source: 'emotion-system-dashboard', type: 'role-judge', requestId: id, roster: ['actor'] });
    const busy = () => messages.filter(row => row.type === 'judging').at(-1).busy;
    request('before-reset');
    assert.equal(busy(), true);
    board.releaseCancelledJudgement();
    assert.equal(busy(), false);
    request('after-reset');
    pending[0]({ message: '旧判定' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(busy(), true);
    assert.ok(!messages.some(row => row.type === 'notice' && row.message === '旧判定'));
    pending[1]({ message: '新判定' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(busy(), false);
});

test('an old cancelled judgement cannot mark its replacement as finished', async t => {
    const pending = [];
    const { board, ready, receive, messages } = fixture(t, async () => ({}), undefined, {
        onRequest: () => new Promise(resolve => pending.push(resolve)),
    });
    const ask = (type, requestId) => receive({ source: 'emotion-system-dashboard', type, requestId });
    const flush = () => new Promise(resolve => setImmediate(resolve));
    board.open();
    ready();
    ask('role-judge', 'old');
    await flush();
    ask('cancel');
    ask('role-judge', 'next');
    await flush();
    pending[0]({ result: { status: 'cancelled' }, message: '原判定已经取消。' });
    await flush();
    assert.ok(messages.some(row => row.requestId === 'old'));
    assert.ok(!messages.some(row => row.type === 'notice' && row.message === '原判定已经取消。'));
    assert.equal(messages.filter(row => row.type === 'judging').at(-1).busy, true);
    ask('role-judge', 'third');
    await flush();
    assert.ok(messages.some(row => row.requestId === 'third' && !row.ok));
    assert.equal(pending.length, 2);
    pending[1]({ result: { status: 'accepted' }, message: '已保存到本聊天。' });
    await flush();
    assert.equal(messages.filter(row => row.type === 'notice').at(-1)?.message, '已保存到本聊天。');
    assert.equal(messages.filter(row => row.type === 'judging').at(-1).busy, false);
});

test('a slow archive snapshot cannot bring back the spinner after an automatic judgement settles', async t => {
    let runtimeBusy = true, readSnapshot;
    const { board, ready, messages } = fixture(t, () => {
        const snapshot = { busy: runtimeBusy, result: 'saved' };
        return new Promise(resolve => { readSnapshot = () => resolve(snapshot); });
    }, undefined, { getBusy: () => runtimeBusy });
    board.open();
    ready();
    await Promise.resolve();
    assert.equal(messages.at(-1).busy, true);

    runtimeBusy = false;
    board.syncJudging();
    assert.equal(messages.at(-1).busy, false);
    readSnapshot();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(messages.at(-1).snapshot, { busy: false, result: 'saved' });
});

test('a fresh pending judgement stays busy across snapshot delivery and reopening', async t => {
    let finish;
    const { board, dialog, ready, receive, messages } = fixture(t, async () => ({ busy: false }), undefined, {
        getBusy: () => false,
        onRequest: () => new Promise(resolve => { finish = resolve; }),
    });
    const flush = () => new Promise(resolve => setImmediate(resolve));
    board.open();
    ready();
    receive({ source: 'emotion-system-dashboard', type: 'role-judge', requestId: 'rejudge' });
    await flush();
    assert.equal(messages.filter(message => message.type === 'snapshot').at(-1).snapshot.busy, true);
    dialog.close();
    board.open();
    ready();
    await flush();
    assert.equal(messages.filter(message => message.type === 'judging').at(-1).busy, true);
    assert.equal(messages.filter(message => message.type === 'snapshot').at(-1).snapshot.busy, true);
    finish({ result: { status: 'accepted' } });
    await flush();
    assert.equal(messages.filter(message => message.requestId === 'rejudge').at(-1).result.status, 'accepted');
    assert.equal(messages.filter(message => message.type === 'judging').at(-1).busy, false);
    assert.equal(messages.filter(message => message.type === 'snapshot').at(-1).snapshot.busy, false);
});
