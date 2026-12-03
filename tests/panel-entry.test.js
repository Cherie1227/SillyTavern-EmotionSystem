import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTask } from 'node:timers/promises';

test('设置容器延迟出现、请求失败后重试和同时点击两个入口', async (t) => {
    const { onActivate } = await import('../index.js?panel-entry-test');
    const ids = new Map();
    const handlers = new Map();
    const settingsId = 'emotion-system-open-panel';
    const wandId = 'emotion-system-wand-button';
    const panelId = 'emotion-system-floating-panel';
    const element = (id) => Object.assign(new EventTarget(), {
        id, hidden: true, querySelectorAll: () => [], querySelector: () => null,
        closest(selector) { return selector.split(', ').includes('#' + id) ? this : null; },
    });
    const attach = (node) => ids.set(node.id, node);
    attach(Object.assign(element('extensionsMenu'), {
        insertAdjacentHTML: () => attach(element(wandId)),
    }));
    const doc = Object.assign(new EventTarget(), {
        getElementById: (id) => ids.get(id),
        querySelector: () => null,
        querySelectorAll: () => [],
        body: { append: (fragment) => fragment.mount() },
        createRange: () => ({
            createContextualFragment(html) {
                const root = element(html.match(/id="([^"]+)"/)?.[1]);
                return { querySelector: (selector) => selector === '#' + root.id ? root : null, mount: () => attach(root) };
            },
        }),
    });
    const context = {
        extensionSettings: {}, chatMetadata: {}, characters: [], chat: [],
        event_types: { APP_READY: 'ready' }, eventSource: { on: (name, handler) => handlers.set(name, handler) },
        setExtensionPrompt() {}, async saveMetadata() {},
    };
    const previousDocument = globalThis.document;
    const previousHost = globalThis.SillyTavern;
    t.after(() => {
        globalThis.document = previousDocument;
        globalThis.SillyTavern = previousHost;
    });
    globalThis.document = doc;
    globalThis.SillyTavern = { getContext: () => context };
    let panelRequests = 0;
    t.mock.method(globalThis, 'fetch', async (url) => {
        if (url.pathname === new URL('../settings.html', import.meta.url).pathname) {
            return new Response('<button id="' + settingsId + '"></button>');
        }
        assert.equal(url.pathname, new URL('../panel.html', import.meta.url).pathname);
        panelRequests++;
        if (panelRequests === 1) return new Response(null, { status: 503 });
        if (panelRequests === 2) return new Response('<div>wrong template</div>');
        return new Response('<section id="' + panelId + '" hidden></section>');
    });
    const errorLog = t.mock.method(console, 'error', () => {});
    onActivate();
    assert.ok(ids.has(wandId));
    attach({ id: 'extensions_settings2', append: (fragment) => fragment.mount() });
    await handlers.get('ready')();
    assert.ok(ids.has(settingsId));

    const click = (id) => {
        const event = new Event('click', { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'target', { value: ids.get(id) });
        doc.dispatchEvent(event);
    };
    for (const id of [settingsId, wandId]) {
        click(id);
        await nextTask();
        assert.equal(ids.has(panelId), false);
    }
    assert.equal(errorLog.mock.callCount(), 2);
    click(settingsId);
    click(wandId);
    await nextTask();
    assert.equal(panelRequests, 3);
    assert.equal(ids.get(panelId)?.hidden, false);
});
