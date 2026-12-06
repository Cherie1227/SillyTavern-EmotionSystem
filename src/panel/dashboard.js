const CHANNEL = 'emotion-system-dashboard';

/** The immersive UI is a same-origin, static part of this extension. */
export function mountDashboard({ moduleDir, getSnapshot, onJudge, onCancel, onOpenSettings }) {
    const doc = document;
    const dialog = doc.createElement('dialog');
    dialog.className = 'emov2-dashboard-dialog';
    dialog.setAttribute('aria-label', '心迹 · 情绪系统看板');

    const frame = doc.createElement('iframe');
    frame.className = 'emov2-dashboard-frame';
    frame.title = '心迹 · 情绪系统看板';
    frame.src = new URL('dashboard/index.html?embedded=1&page=relationship', moduleDir).href;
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
    dialog.append(frame, loading);
    doc.body.appendChild(dialog);

    let ready = false;
    let busy = false;
    let refreshGeneration = 0;
    let focusReturn;
    function send(type, payload = {}) {
        frame.contentWindow?.postMessage({ source: CHANNEL, type, ...payload }, window.location.origin);
    }
    async function refresh() {
        const generation = ++refreshGeneration;
        try {
            const snapshot = await getSnapshot();
            if (generation === refreshGeneration) send('snapshot', { snapshot });
        } catch (error) {
            if (generation === refreshGeneration) send('notice', { message: `状态暂未读取 · ${error.message}` });
        }
        return ready;
    }
    frame.addEventListener('load', () => {
        ready = false;
        loadingText.textContent = '正在读取当前聊天…';
        // The React bridge sends ready after installing its message listener.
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
        }
    }
    window.addEventListener('message', receive);
    dialog.addEventListener('cancel', event => {
        event.preventDefault();
        dialog.close();
    });
    dialog.addEventListener('close', () => {
        if (focusReturn?.isConnected) focusReturn.focus();
    });
    return {
        open(opener) {
            if (dialog.open) return;
            focusReturn = opener;
            dialog.showModal();
            void refresh();
        },
        refresh,
        notify(message) { send('notice', { message }); },
        focus() { if (dialog.open) frame.focus(); },
        isOpen: () => dialog.open,
        get ready() { return ready; },
        destroy() { window.removeEventListener('message', receive); dialog.remove(); },
    };
}
