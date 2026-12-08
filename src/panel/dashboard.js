const CHANNEL = 'emotion-system-dashboard';

/** The immersive UI is a same-origin, static part of this extension. */
export function mountDashboard({ moduleDir, version, getSnapshot, onJudge, onCancel, onOpenSettings, onRequest }) {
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
    let busy = false;
    let covered = false;
    let destroyed = false;
    let reading;
    let refreshGeneration = 0;
    let focusReturn;
    function send(type, payload = {}) {
        frame.contentWindow?.postMessage({ source: CHANNEL, type, ...payload }, window.location.origin);
    }
    const visible = () => !destroyed && dialog.open && !doc.hidden;
    const canRead = () => ready && visible() && !covered;
    function updateVisibility() {
        if (ready) send('visibility', { visible: visible() });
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
                        if (canRead() && generation === refreshGeneration) send('snapshot', { snapshot });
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

    function receive(event) {
        if (event.origin !== window.location.origin || event.source !== frame.contentWindow) return;
        const message = event.data;
        if (message?.source !== CHANNEL) return;
        if (message.type === 'ready') {
            ready = true;
            loading.hidden = true;
            updateVisibility();
            // Installation metadata is available even when the chat archive cannot be read.
            void Promise.resolve(version).then(value => {
                if (!destroyed && typeof value === 'string' && value.trim()) send('version', { version: value.trim() });
            });
            void refresh();
        } else if (message.type === 'close') dialog.close();
        else if (message.type === 'settings') onOpenSettings?.(message.view);
        else if (message.type === 'cancel') {
            onCancel?.();
            busy = false;
            send('judging', { busy: false });
            send('notice', { message: '已取消本次判定，已有状态保持不变。' });
        } else if (message.type === 'judge') {
            if (busy || typeof message.characterId !== 'string') return;
            busy = true;
            send('judging', { busy: true });
            void Promise.resolve(onJudge(message.characterId)).then(result => {
                send('notice', { message: result?.message ?? '判定流程已结束。' });
            }).catch(error => send('notice', { message: `判定未保存 · ${error.message}` }))
                .finally(() => {
                    busy = false;
                    send('judging', { busy: false });
                    void refresh();
                });
        } else if (typeof message.requestId === 'string' && message.requestId && onRequest) {
            const requestId = message.requestId;
            const { type, requestId: ignored, ...payload } = message;
            const judging = type === 'role-judge';
            if (judging && busy) {
                send('config-response', { requestId, ok: false, message: '已有判定正在进行，请等待完成或先取消。' });
                return;
            }
            if (judging) { busy = true; send('judging', { busy: true }); }
            void Promise.resolve(onRequest(type, payload)).then(result => {
                send('config-response', { ...(result && typeof result === 'object' ? result : {}), requestId, ok: true });
            }).catch(error => {
                send('config-response', { requestId, ok: false, message: error?.message ?? '操作未完成' });
            }).finally(() => {
                if (judging) { busy = false; send('judging', { busy: false }); }
                void refresh();
            });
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
        setCovered(value) {
            if (value === covered) return;
            covered = value;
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
