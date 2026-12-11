import { injectionKeys } from './dashboard-commands.js';

const CHANNEL = 'emotion-system-dashboard';
const chatEdits = new Set(['role-save-overrides', 'role-save-roster', 'role-init', 'role-judge', 'worldbook-import', 'archive-change']);

function roleSettingsKey(settings, overrides) {
    return JSON.stringify([injectionKeys.map(key => Boolean(settings[key])), overrides ?? {}]);
}

function clearLegacyEmbeddedDraft() {
    // 0.8.10 stored the full host response under the prototype's tab-scoped key.
    // Standalone drafts place neither profile lists nor role overrides in the form.
    const key = 'hearttrace.emotion-system.settings.draft.v1';
    try {
        const storage = window.sessionStorage;
        const raw = storage?.getItem(key);
        if (!raw) return;
        const draft = JSON.parse(raw);
        if (Array.isArray(draft?.modelProfiles) && Array.isArray(draft.settingProfiles)
            && draft.characterModuleOverrides && typeof draft.characterModuleOverrides === 'object'
            && !Array.isArray(draft.characterModuleOverrides)) storage.removeItem(key);
    } catch { /* Inaccessible storage and unrecognised drafts do not block startup. */ }
}

/** The immersive UI is a same-origin, static part of this extension. */
export function mountDashboard({ moduleDir, version, getSnapshot, getBusy, onJudge, onCancel, onOpenSettings, onRequest }) {
    clearLegacyEmbeddedDraft();
    const doc = document;
    const dialog = doc.createElement('dialog');
    dialog.className = 'emov2-dashboard-dialog';
    dialog.setAttribute('aria-label', '心迹 · 情绪系统看板');

    const frame = doc.createElement('iframe');
    frame.className = 'emov2-dashboard-frame';
    frame.title = '心迹 · 情绪系统看板';
    frame.setAttribute('allow', 'clipboard-write');

    const loading = doc.createElement('div');
    loading.className = 'emov2-dashboard-loading';
    loading.setAttribute('role', 'status');
    const loadingText = doc.createElement('span');
    loadingText.textContent = '正在打开心迹看板…';
    const loadingClose = doc.createElement('button');
    loadingClose.type = 'button';
    loadingClose.className = 'menu_button';
    loadingClose.textContent = '关闭';
    loadingClose.addEventListener('click', () => dialog.close());
    loading.append(loadingText, loadingClose);
    dialog.append(loading);
    doc.body.appendChild(dialog);

    let ready = false;
    let activeJudge;
    let covered = false;
    let destroyed = false;
    let reading;
    let refreshGeneration = 0;
    let lastRoleSettings;
    let announcedBusy;
    let focusReturn;
    function send(type, payload = {}) {
        frame.contentWindow?.postMessage({ ...payload, source: CHANNEL, type }, window.location.origin);
    }
    const busyNow = () => Boolean(activeJudge || getBusy?.());
    function syncJudging(force = false) {
        if (!ready) return;
        const busy = busyNow();
        if (!force && announcedBusy === busy) return;
        announcedBusy = busy;
        send('judging', { busy });
    }
    function startJudging() {
        activeJudge = Symbol();
        syncJudging();
        return activeJudge;
    }
    function endJudging(token) {
        if (token !== activeJudge) return;
        activeJudge = undefined;
        syncJudging();
    }
    const visible = () => !destroyed && dialog.open && !doc.hidden && !covered;
    const canRead = () => ready && visible();
    function updateVisibility() {
        if (ready) send('visibility', { visible: visible() });
    }
    function affectsSnapshot(type, payload, result) {
        if (type === 'config-profile' && (payload.kind !== 'setting' || payload.action !== 'load')) return false;
        if (type === 'config-profile' || type === 'config-save') {
            // The settings page can submit a complete form even if only the model changed.
            const config = result?.config;
            if (!config || lastRoleSettings === undefined) {
                return type === 'config-profile' || Object.keys(payload.patch ?? {}).some(key => injectionKeys.includes(key) || key === 'characterModuleOverrides');
            }
            const next = roleSettingsKey(config, config.characterModuleOverrides);
            const changed = next !== lastRoleSettings;
            lastRoleSettings = next;
            return changed;
        }
        return chatEdits.has(type) || type === 'extension-update';
    }
    function refresh() {
        ++refreshGeneration;
        if (!canRead()) return Promise.resolve(ready);
        // Multiple host events often describe the same finished turn. Read only
        // the latest state; if it changes during an actual read, take one more.
        reading ??= Promise.resolve().then(async () => {
            try {
                while (canRead()) {
                    const generation = refreshGeneration;
                    try {
                        const snapshot = await getSnapshot();
                        if (canRead() && generation === refreshGeneration) {
                            const roles = snapshot?.roleStore;
                            lastRoleSettings = roles?.globalInjection ? roleSettingsKey(roles.globalInjection, roles.overrides) : undefined;
                            // Archive reads may arrive after the judgement starts or settles.
                            // The transport's current state is authoritative at dispatch.
                            send('snapshot', { snapshot: snapshot && typeof snapshot === 'object'
                                ? { ...snapshot, busy: busyNow() } : snapshot });
                        }
                    } catch (error) {
                        if (canRead() && generation === refreshGeneration) send('notice', { message: `状态暂未读取 · ${error.message}` });
                    }
                    if (generation === refreshGeneration) break;
                }
                return ready;
            } finally {
                reading = undefined;
            }
        });
        return reading;
    }
    frame.addEventListener('load', () => {
        // Child effects can post ready before slow media finish loading.
        if (!ready) loadingText.textContent = '正在读取当前聊天…';
    });
    frame.addEventListener('error', () => {
        loading.hidden = false;
        loadingText.textContent = '看板资源加载失败，请重新更新插件。';
    });

    async function receive(event) {
        if (event.origin !== window.location.origin || event.source !== frame.contentWindow) return;
        const message = event.data;
        if (message?.source !== CHANNEL) return;
        if (message.type === 'ready') {
            ready = true;
            loading.hidden = true;
            updateVisibility();
            syncJudging(true);
            // Installation metadata is available even when the chat archive cannot be read.
            void Promise.resolve(version).then(value => {
                if (!destroyed && typeof value === 'string' && value.trim()) send('version', { version: value.trim() });
            });
            void refresh();
        } else if (message.type === 'close') dialog.close();
        else if (message.type === 'settings') onOpenSettings?.(message.view);
        else if (message.type === 'cancel') {
            onCancel?.();
            endJudging(activeJudge);
            send('notice', { message: '已取消本次判定，已有状态保持不变。' });
        } else if (message.type === 'judge') {
            if (activeJudge || typeof message.characterId !== 'string') return;
            const token = startJudging();
            try {
                const result = await onJudge(message.characterId);
                if (token === activeJudge) send('notice', { message: result?.message ?? '判定流程已结束。' });
            } catch (error) {
                if (token === activeJudge) send('notice', { message: `判定未保存 · ${error.message}` });
            } finally {
                endJudging(token);
                void refresh();
            }
        } else if (typeof message.requestId === 'string' && message.requestId && onRequest) {
            const requestId = message.requestId;
            const { type, requestId: ignored, ...payload } = message;
            const judging = type === 'role-judge';
            if (judging && activeJudge) {
                send('config-response', { requestId, ok: false, message: '已有判定正在进行，请等待完成或先取消。' });
                return;
            }
            const token = judging ? startJudging() : undefined;
            let judgementNotice;
            try {
                const result = await onRequest(type, payload);
                judgementNotice = result?.message;
                send('config-response', { ...(result && typeof result === 'object' ? result : {}), requestId, ok: true });
                if (affectsSnapshot(type, payload, result)) void refresh();
            } catch (error) {
                judgementNotice = error?.message ?? '操作未完成';
                send('config-response', { requestId, ok: false, message: judgementNotice });
                // An edit can have saved successfully before reloading its result failed.
                if (chatEdits.has(type)) void refresh();
            } finally {
                if (judging) {
                    // A slow judgement can outlive the dashboard's configuration request timer.
                    if (token === activeJudge && judgementNotice) send('notice', { message: judgementNotice });
                    endJudging(token);
                }
            }
        }
    }
    window.addEventListener('message', receive);
    function documentVisibilityChanged() {
        updateVisibility();
        void refresh();
    }
    doc.addEventListener('visibilitychange', documentVisibilityChanged);
    dialog.addEventListener('cancel', event => {
        event.preventDefault();
        dialog.close();
    });
    dialog.addEventListener('close', () => {
        if (dialog.open) return;
        ++refreshGeneration;
        updateVisibility();
        if (focusReturn?.isConnected) focusReturn.focus();
    });
    return {
        open(opener) {
            if (dialog.open) return;
            focusReturn = opener;
            dialog.showModal();
            if (!frame.parentNode) {
                frame.src = new URL('dashboard/index.html?embedded=1&page=relationship', moduleDir).href;
                dialog.prepend(frame);
            }
            updateVisibility();
            void refresh();
        },
        refresh,
        syncJudging,
        releaseCancelledJudgement() { endJudging(activeJudge); },
        requestInputsChanged(scopeChanged = false) { if (canRead()) send('request-inputs-changed', { scopeChanged }); },
        setCovered(value) {
            if (value === covered) return;
            covered = value;
            updateVisibility();
            void refresh();
        },
        notify(message) { send('notice', { message }); },
        focus() { if (dialog.open) frame.focus(); },
        isOpen: () => dialog.open,
        get ready() { return ready; },
        destroy() {
            destroyed = true;
            doc.removeEventListener('visibilitychange', documentVisibilityChanged);
            window.removeEventListener('message', receive);
            dialog.remove();
        },
    };
}
