const CHANNEL = 'emotion-system-dashboard';
const STAGE = {
    scout:'判定侦察', detail:'正式判定', 'baseline-repair':'关系建档补判',
    'bootstrap-history':'建档历史回看', 'material-people':'世界书人物扫描',
    'material-stages':'作者阶段读取', 'material-progress':'作者进度读取',
    'connection-test':'连接测试', 'model-list':'拉取模型',
};
const timestamp = new Intl.DateTimeFormat('zh-CN', { hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23' });
let sequence = 0;

function node(tag, text, className) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
}

function disclosure(label, text) {
    const details = node('details', '', 'settings-disclosure');
    const code = node('pre', '', 'request-input-text');
    details.append(node('summary', label), code);
    details.addEventListener('toggle', () => { code.textContent = details.open ? text : ''; });
    return details;
}

function entryLabel(entry) {
    return [
        STAGE[entry.stage] ?? '模型请求',
        entry.trigger === 'manual' ? '手动' : entry.trigger === 'automatic' ? '自动' : '',
        Number.isSafeInteger(entry.floor) ? '第 ' + entry.floor + ' 楼' : '',
        entry.model ?? (entry.mode === 'quiet' ? '酒馆当前连接' : ''),
        entry.stream === true ? '流式' : entry.stream === false ? '非流式' : '',
    ].filter(Boolean).join(' · ');
}

class RequestInputs extends HTMLElement {
    #stop;

    connectedCallback() {
        if (window.parent === window || new URLSearchParams(location.search).get('embedded') !== '1' || this.#stop) return;
        const lifetime = new AbortController();
        this.#stop = lifetime;
        const panel = node('section', '', 'settings-subsection request-input-panel');
        const heading = node('div', '', 'settings-subsection-heading');
        const title = node('div');
        title.append(node('h3', '请求输入'), node('p', '记录保留在本次酒馆页面中，最多查看最近 30 次。'));
        const refresh = node('button', '刷新', 'button ghost request-input-refresh');
        refresh.type = 'button';
        heading.append(title, refresh);
        const status = node('p', '', 'request-input-status');
        status.setAttribute('role', 'status');
        const list = node('ul', '', 'request-input-list');
        list.setAttribute('aria-label', '本聊天的请求');
        const selected = node('div', '', 'request-input-selected');
        panel.append(heading, status, list, selected);
        this.replaceChildren(panel);

        const requests = new Map();
        let scope = 0, listVersion = 0, selectedId = null, detailVersion = 0;
        const receive = event => {
            if (event.source !== window.parent || event.origin !== location.origin || event.data?.source !== CHANNEL) return;
            const message = event.data;
            if (message.type === 'request-inputs-changed' || (message.type === 'visibility' && message.visible)) {
                if (message.scopeChanged || message.type === 'visibility') {
                    scope++;
                    selectedId = null;
                    list.replaceChildren();
                    selected.replaceChildren();
                }
                void loadList();
                return;
            }
            if (message.type !== 'config-response') return;
            const waiter = requests.get(message.requestId);
            if (!waiter) return;
            requests.delete(message.requestId);
            clearTimeout(waiter.timer);
            if (message.ok) waiter.resolve(message);
            else waiter.reject(new Error(message.message || '请求记录暂未读取'));
        };
        window.addEventListener('message', receive, { signal:lifetime.signal });
        lifetime.signal.addEventListener('abort', () => {
            for (const waiter of requests.values()) {
                clearTimeout(waiter.timer);
                waiter.reject(new Error('已离开请求输入'));
            }
            requests.clear();
        }, { once:true });

        function request(type, payload = {}) {
            return new Promise((resolve, reject) => {
                const requestId = 'request-input-' + (++sequence);
                const timer = setTimeout(() => {
                    requests.delete(requestId);
                    reject(new Error('读取超时，请刷新'));
                }, 8000);
                requests.set(requestId, { resolve, reject, timer });
                window.parent.postMessage({ source:CHANNEL, type, requestId, ...payload }, location.origin);
            });
        }

        async function show(entry) {
            selectedId = entry.id;
            const version = ++detailVersion, owner = scope;
            for (const button of list.querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.id === entry.id));
            selected.replaceChildren(node('p', '正在读取请求…', 'request-input-status'));
            try {
                const { detail } = await request('request-input-detail', { id:entry.id });
                if (lifetime.signal.aborted || owner !== scope || version !== detailVersion || selectedId !== entry.id) return;
                const summary = node('h4', entryLabel(entry));
                const parts = detail.groups.map(group => disclosure(group.label, group.text));
                const ordinary = entry.stage === 'detail' || entry.stage === 'scout';
                selected.replaceChildren(summary, ...parts, disclosure('完整请求输入 JSON', detail.raw));
                if (ordinary && !detail.groups.some(group => group.label === 'Anima 召回记忆')) {
                    summary.after(node('p', '本次未发送 Anima 召回记忆', 'request-input-status'));
                }
            } catch (error) {
                if (!lifetime.signal.aborted && owner === scope && version === detailVersion && selectedId === entry.id) {
                    selected.replaceChildren(node('p', error.message, 'request-input-status'));
                }
            }
        }

        async function loadList() {
            const version = ++listVersion;
            try {
                const { entries } = await request('request-input-list');
                if (lifetime.signal.aborted || version !== listVersion) return;
                if (selectedId && !entries.some(entry => entry.id === selectedId)) {
                    selectedId = null;
                    selected.replaceChildren();
                }
                status.textContent = entries.length ? entries.length + ' 条请求' : '当前聊天还没有请求记录';
                list.replaceChildren(...entries.map(entry => {
                    const item = node('li');
                    const button = node('button', '', 'request-input-row');
                    const time = node('time', timestamp.format(entry.time));
                    time.dateTime = new Date(entry.time).toISOString();
                    button.type = 'button';
                    button.dataset.id = entry.id;
                    button.setAttribute('aria-pressed', String(entry.id === selectedId));
                    button.addEventListener('click', () => void show(entry));
                    button.append(time, node('span', entryLabel(entry)));
                    item.append(button);
                    return item;
                }));
            } catch (error) {
                if (!lifetime.signal.aborted && version === listVersion) status.textContent = error.message;
            }
        }
        refresh.addEventListener('click', () => void loadList(), { signal:lifetime.signal });
        void loadList();
    }

    disconnectedCallback() {
        this.#stop?.abort();
        this.#stop = undefined;
        this.replaceChildren();
    }
}

customElements.define('emov2-request-inputs', RequestInputs);
