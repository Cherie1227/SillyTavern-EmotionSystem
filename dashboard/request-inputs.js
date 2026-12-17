import { createArchiveControls } from './chat-archive.js';

const CHANNEL = 'emotion-system-dashboard';
const STAGE = {
    scout:'判定侦察', detail:'正式判定', 'baseline-repair':'关系建档补判', 'personality-audit':'人格建档补核',
    'personality-fact-review':'人格历史复核', 'bootstrap-history':'建档历史回看', 'material-people':'世界书人物扫描',
    'material-stages':'作者阶段读取', 'material-progress':'作者进度读取',
    'personality-trial':'人格三维试判（只读）',
    'connection-test':'连接测试', 'model-list':'拉取模型',
};
const timestamp = new Intl.DateTimeFormat('zh-CN', { hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23' });
const outputStates = { waiting:'等待回包', streaming:'正在接收正文', received:'回包已收齐', failed:'接收失败', cancelled:'请求已取消' };
const judgementStates = { accepted:'通过校验', partial:'部分通过校验', rejected:'校验未通过' };
const saveStates = { saving:'正在写入并读回', skipped:'本轮未写入', saved:'本轮已写入并读回', failed:'未写入判定', stale:'判定已过期', degraded:'已保存本轮状态推进' };
const failures = { 'supplement-ended':'已结束补判，仅保留已通过的结果', 'supplement-failed':'补判请求失败，已停止后续请求，仅保留已通过的结果',
    'invalid-detail':'返回的判定未通过格式或原文校验', 'detail-incomplete':'模型未完成正式回复',
    'incomplete-rebuild':'建档重建结果不完整', 'invalid-history-review':'历史依据校验失败' };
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
        (entry.runId ? '判定 ' + entry.runId + ' · ' : '') + (STAGE[entry.stage] ?? '模型请求'),
        entry.trigger === 'manual' ? '手动' : entry.trigger === 'automatic' ? '自动' : '',
        Number.isSafeInteger(entry.floor) ? '第 ' + entry.floor + ' 楼' : '',
        entry.model ?? (entry.mode === 'quiet' ? '酒馆当前连接' : ''),
        entry.stream === true ? '流式' : entry.stream === false ? '非流式' : '',
    ].filter(Boolean).join(' · ');
}

function seconds(ms) {
    return Math.round(ms / 1000) + ' 秒';
}

function floorLogControls(request) {
    const panel = node('details', '', 'settings-disclosure floor-log');
    const options = node('div', '', 'floor-log-options');
    function select(title, pairs, value) {
        const label = node('label', title);
        const control = node('select');
        control.setAttribute('aria-label', title);
        for (const [id,text] of pairs) control.add(new Option(text,id));
        control.value = value;
        label.append(control);
        options.append(label);
        return control;
    }
    const count = select('导出范围', [5,10,20].map(n => [n,'最近 '+n+' 楼']), '10');
    const format = select('文件格式', [['txt','TXT 文本'],['json','JSON 数据']], 'txt');
    const extra = node('label', '', 'floor-log-extra');
    const input = node('input');
    input.type = 'checkbox';
    extra.append(input, '附带完整判定输入（可能包含角色卡和更早的正文）');
    const tip = node('p','含正文、注入、结算和本页仍保留的对应回包。仅下载到本机，分享前请脱敏。','request-input-status');
    const button = node('button','导出测试日志','button ghost');
    button.type = 'button';
    const status = node('p','','request-input-status');
    status.setAttribute('role','status');
    const link = node('a','再次下载');
    link.hidden = true;
    const body = node('div','','floor-log-body');
    body.append(options, tip, extra, button, status, link);
    panel.append(node('summary','导出楼层日志'), body);
    let revision = 0;
    function clear() {
        revision++;
        if (link.hasAttribute('href')) URL.revokeObjectURL(link.href);
        link.removeAttribute('href');
        link.hidden = true;
        status.textContent = '';
        button.disabled = false;
    }
    panel.addEventListener('change',clear);
    button.addEventListener('click', async () => {
        clear();
        const serial = revision;
        button.disabled = true;
        status.textContent = '正在读取当前聊天…';
        try {
            const {file} = await request('floor-log-export', {
                recentCount:Number(count.value), format:format.value, includeInputs:input.checked,
            }, 30000);
            if (revision !== serial) return;
            const blob = new Blob([file.content], { type:file.mimeType });
            link.href = URL.createObjectURL(blob);
            link.download = file.filename;
            link.hidden = false;
            link.click();
            status.textContent = '已生成 '+file.count+' 楼，附 '+file.requests+' 条请求记录。若未开始下载，可点下方链接。';
        } catch (error) {
            if (revision === serial) status.textContent = error.message || '导出失败，请重试。';
        } finally {
            if (revision === serial) button.disabled = false;
        }
    });
    return { panel, invalidate() { clear(); input.checked = false; } };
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
        title.append(node('h3', '判定请求'));
        const refresh = node('button', '刷新', 'button ghost request-input-refresh');
        refresh.type = 'button';
        heading.append(title, refresh);
        const views = node('div', '', 'request-input-views');
        const inputTab = node('button', '输入管理', 'button ghost');
        const outputTab = node('button', '输出管理', 'button ghost');
        inputTab.type = outputTab.type = 'button';
        views.append(inputTab, outputTab);
        inputTab.setAttribute('aria-pressed', 'true');
        outputTab.setAttribute('aria-pressed', 'false');
        const status = node('p', '', 'request-input-status');
        status.setAttribute('role', 'status');
        const list = node('ul', '', 'request-input-list');
        list.setAttribute('aria-label', '本聊天的请求');
        const selected = node('div', '', 'request-input-selected');
        const logs = floorLogControls(request);
        panel.append(heading, views, logs.panel, status, list, selected);
        const archive = createArchiveControls(request);
        this.replaceChildren(archive.panel, panel);

        const requests = new Map();
        let scope = 0, listVersion = 0, selectedId = null, detailVersion = 0, view = 'input', entries = [];
        let pollTimer, visible = true;
        const receive = event => {
            if (event.source !== window.parent || event.origin !== location.origin || event.data?.source !== CHANNEL) return;
            const message = event.data;
            if (message.type === 'visibility') {
                visible = message.visible === true;
                clearTimeout(pollTimer);
                if (!visible) { logs.invalidate(); archive.invalidate(); return; }
            }
            if (message.type === 'snapshot' && visible) void archive.reload();
            if (message.type === 'request-inputs-changed' || (message.type === 'visibility' && message.visible)) {
                if (message.scopeChanged || message.type === 'visibility') {
                    logs.invalidate();
                    archive.invalidate();
                    void archive.reload();
                    scope++;
                    clearTimeout(pollTimer);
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
            logs.invalidate();
            archive.invalidate();
            clearTimeout(pollTimer);
            for (const waiter of requests.values()) {
                clearTimeout(waiter.timer);
                waiter.reject(new Error('已离开请求输入'));
            }
            requests.clear();
        }, { once:true });

        function request(type, payload = {}, timeoutMs = 8000) {
            return new Promise((resolve, reject) => {
                const requestId = 'request-input-' + (++sequence);
                const timer = timeoutMs && setTimeout(() => {
                    requests.delete(requestId);
                    reject(new Error('读取超时，请刷新'));
                }, timeoutMs);
                requests.set(requestId, { resolve, reject, timer });
                window.parent.postMessage({ source:CHANNEL, type, requestId, ...payload }, location.origin);
            });
        }

        async function show(entry) {
            clearTimeout(pollTimer);
            selectedId = entry.id;
            const version = ++detailVersion, owner = scope;
            for (const button of list.querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.id === entry.id));
            if (view === 'output') return showOutput(entry, version, owner);
            selected.replaceChildren(node('p', '正在读取请求…', 'request-input-status'));
            try {
                const { detail } = await request('request-input-detail', { id:entry.id });
                if (lifetime.signal.aborted || owner !== scope || version !== detailVersion || selectedId !== entry.id) return;
                const summary = node('h4', entryLabel(entry));
                const parts = detail.groups.map(group => disclosure(group.label, group.text));
                selected.replaceChildren(summary, ...parts, disclosure('完整请求输入 JSON', detail.raw));
            } catch (error) {
                if (!lifetime.signal.aborted && owner === scope && version === detailVersion && selectedId === entry.id) {
                    selected.replaceChildren(node('p', error.message, 'request-input-status'));
                }
            }
        }

        async function showOutput(entry, version, owner) {
            const metadata = node('p', '正在读取输出…', 'request-input-status');
            const code = node('pre', '', 'request-input-text');
            code.tabIndex = 0;
            code.setAttribute('aria-label', '模型输出正文');
            const progress = node('div', '', 'request-run-progress');
            const stage = node('p', '', 'request-input-status');
            const latest = node('button', '查看这一步', 'button ghost');
            const finish = node('button', '结束补判并保存已通过的结果', 'button ghost');
            const hint = node('p', '', 'request-input-status');
            latest.type = finish.type = 'button';
            progress.hidden = true;
            progress.append(stage, latest, finish, hint);
            selected.replaceChildren(node('h4', entryLabel(entry)), metadata, progress, code);
            let revision, action, ending = false;
            latest.onclick = () => {
                const row = entries.find(item => item.id === action?.id);
                if (row) void show(row);
                else void loadList();
            };
            finish.onclick = async () => {
                if (!current() || !action?.canEnd || ending) return;
                const { id, runId } = action;
                ending = finish.disabled = true;
                try {
                    const result = await request('request-end-supplement', { id, runId });
                    if (current()) hint.textContent = result.message;
                } catch (error) {
                    if (current()) hint.textContent = error.message;
                    ending = finish.disabled = false;
                }
            };
            const current = () => visible && !lifetime.signal.aborted && owner === scope && version === detailVersion;
            async function poll() {
                if (!current()) return;
                try {
                    const { output } = await request('request-output-detail', { id:entry.id, revision });
                    if (!current()) return;
                    if (!output) {
                        metadata.textContent = '本条请求没有模型正文';
                        return;
                    }
                    revision = output.revision;
                    if (typeof output.text === 'string') code.textContent = output.text;
                    action = output.progress;
                    progress.hidden = !action || (action.id === entry.id && !action.canEnd);
                    if (!progress.hidden) {
                        stage.textContent = '本轮尚未写入 · ' + (STAGE[action.stage] ?? '模型请求') + ' · '
                            + outputStates[action.state] + ' ' + seconds(action.elapsedMs);
                        latest.hidden = action.id === entry.id;
                        finish.hidden = !action.canEnd;
                        if (!ending) hint.textContent = action.canEnd
                            ? '继续等待可补全缺项。结束后会跳过剩余补判，已发出的请求可能计费。' : '';
                    }
                    metadata.textContent = [
                        outputStates[output.state],
                        Number.isFinite(output.latencyMs ?? output.elapsedMs) && seconds(output.latencyMs ?? output.elapsedMs),
                        entry.stream && Number.isFinite(output.firstTextMs) && '首段正文 ' + seconds(output.firstTextMs),
                        Number.isFinite(entry.preparationMs) && '首次请求前准备 ' + seconds(entry.preparationMs),
                        Number.isFinite(output.writeMs) && '写入及核对 ' + seconds(output.writeMs),
                        Number.isFinite(output.turnMs) && '整次判定 ' + seconds(output.turnMs),
                        Number.isSafeInteger(output.archiveRevision) && '存档版本 ' + output.archiveRevision,
                        output.recordId && '记录 ' + output.recordId.slice(0,12),
                        output.status && 'HTTP ' + output.status,
                        output.finishReason && '结束原因 ' + output.finishReason,
                        Number.isSafeInteger(output.expected)
                            ? '关系补判采纳 ' + output.recovered + ' / ' + output.expected + ' 项'
                            : judgementStates[output.judgement],
                        Number.isSafeInteger(output.nominated) && '截至本步人格提名 ' + output.nominated
                            + ' 维，校验保留 ' + output.admitted + ' 维（按角色和维度去重）',
                        saveStates[output.save],
                        output.message !== outputStates[output.state] && output.message, failures[output.reason] ?? output.reason,
                        failures[output.saveReason] ?? (!output.message && output.saveReason !== output.reason && output.saveReason),
                        output.truncated && '记录仅保留输出开头',
                    ].filter(Boolean).join(' · ');
                    if (['waiting', 'streaming'].includes(output.state)
                        || (entry.runId && (!output.save || output.save === 'saving'))) {
                        pollTimer = setTimeout(() => void poll(), 500);
                    }
                } catch (error) {
                    if (current()) metadata.textContent = error.message;
                }
            }
            await poll();
        }

        for (const [button, name] of [[inputTab, 'input'], [outputTab, 'output']]) {
            button.addEventListener('click', () => {
                if (view === name) return;
                view = name;
                inputTab.setAttribute('aria-pressed', String(view === 'input'));
                outputTab.setAttribute('aria-pressed', String(view === 'output'));
                const entry = entries.find(row => row.id === selectedId) ?? (view === 'output' ? entries[0] : null);
                if (entry) void show(entry);
            }, { signal:lifetime.signal });
        }

        async function loadList() {
            const version = ++listVersion;
            try {
                const { entries: result } = await request('request-input-list');
                if (lifetime.signal.aborted || version !== listVersion) return;
                const previousNewest = entries[0]?.id;
                entries = result;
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
                if (view === 'output' && entries.length && (!selectedId ||
                    (entries[0].runId && Number(entries[0].id) > Number(selectedId) &&
                        entries.find(row => row.id === selectedId)?.runId !== entries[0].runId
                        && entries[0].id !== previousNewest))) void show(entries[0]);
            } catch (error) {
                if (!lifetime.signal.aborted && version === listVersion) status.textContent = error.message;
            }
        }
        refresh.addEventListener('click', () => { void archive.reload(); void loadList(); }, { signal:lifetime.signal });
        void archive.reload();
        void loadList();
    }

    disconnectedCallback() {
        this.#stop?.abort();
        this.#stop = undefined;
        this.replaceChildren();
    }
}

customElements.define('emov2-request-inputs', RequestInputs);
