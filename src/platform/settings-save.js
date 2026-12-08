import { MODULE_KEY } from '../settings.js';

const unconfirmed = '酒馆尚未确认设置已保存，请检查连接后重试。';

function equalJson(a, b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && equalJson(a[key], b[key]));
}

/** Compare only the submitted extension fields. The read request never contains their values. */
export async function verifySavedSettings(expected, { headers, signal } = {}) {
    const entries = Object.entries(expected);
    if (!entries.length) return true;
    try {
        const response = await fetch('/api/settings/get', {
            method: 'POST', headers: typeof headers === 'function' ? headers() : headers, body: '{}',
            cache: 'no-store', mode: 'same-origin', credentials: 'same-origin', signal,
        });
        if (!response.ok) throw new Error();
        const { settings } = await response.json();
        const values = typeof settings === 'string' ? JSON.parse(settings) : settings;
        const stored = values?.extension_settings?.[MODULE_KEY];
        return Boolean(stored) && entries.every(([key, value]) => Object.hasOwn(stored, key) && equalJson(value, stored[key]));
    } catch {
        // A parse error can contain part of the settings file, including credentials.
        throw new Error('无法读取酒馆已保存的设置，请检查连接后重试。');
    }
}

/** The host may defer the save, or return normally after an unsuccessful HTTP response. */
export async function confirmSettingsSave({ save, events, updated, verify, timeoutMs = 15000, retryDelayMs = 3500 }) {
    const remove = events?.removeListener ?? events?.off;
    const canListen = updated && typeof events?.on === 'function' && typeof remove === 'function';
    if (typeof save !== 'function' || (!canListen && typeof verify !== 'function')) {
        throw new Error('酒馆的设置保存接口不可用，请刷新后重试。');
    }

    const controller = new AbortController();
    let acknowledge, timer, retryTimer, observed = false;
    const updatedEvent = new Promise(resolve => { acknowledge = resolve; });
    function onUpdated() { observed = true; acknowledge(); }
    async function writeAndConfirm() {
        await save();
        if (controller.signal.aborted) return;
        if (!verify) return updatedEvent;
        const eventBeforeRead = observed;
        if (await verify(controller.signal)) return;
        if (eventBeforeRead || controller.signal.aborted) throw new Error(unconfirmed);
        // Older hosts can lack the event. A deferred current host may retry on
        // three successive one-second debounces. Re-read at most once.
        const retry = new Promise(resolve => { retryTimer = setTimeout(resolve, retryDelayMs); });
        await Promise.race([updatedEvent, retry]);
        if (controller.signal.aborted || !await verify(controller.signal)) throw new Error(unconfirmed);
    }
    if (canListen) events.on(updated, onUpdated);
    try {
        const deadline = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(unconfirmed)), timeoutMs);
        });
        await Promise.race([writeAndConfirm(), deadline]);
    } catch (cause) {
        throw new Error(unconfirmed, { cause });
    } finally {
        clearTimeout(timer);
        if (retryTimer !== undefined) clearTimeout(retryTimer);
        controller.abort();
        acknowledge();
        if (canListen) remove.call(events, updated, onUpdated);
    }
}
