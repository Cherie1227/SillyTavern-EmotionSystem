import { byId, make } from './elements.js';

const KINDS = {
    emotion: '情绪与欲望判定',
    'emotion-only': '情绪判定',
    desire: '欲望判定',
    'personality-baseline': '人格基线',
    'personality-observation': '人格观察',
    'generation-injection': '生成前注入',
    'relationship-baseline': '关系基线',
    'relationship-observation': '关系观察',
    'connection-test': '连接测试',
    'model-list': '模型列表',
};
const STATUSES = { pending: '等待返回', received: '已返回', error: '出现错误' };
const el = (name) => byId('emotion-system-io-' + name);
const parts = ['input', 'output', 'raw'];

function requestLabel(record) {
    const date = new Date(record.createdAt);
    const when = Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const match = /^m(\d+)-/.exec(record.turnId || '');
    return [when, KINDS[record.kind] || record.kind, record.profileName, match && `#${Number(match[1])}`, record.characterId,
        record.error ? '错误' : ''].filter(Boolean).join(' · ');
}

export async function copyPanelText(node, status) {
    if (!node?.textContent || !status) return;
    const value = node.textContent;
    try {
        await window.navigator.clipboard.writeText(value);
        status.textContent = '已复制全文。';
    } catch {
        if (!node.isConnected || node.textContent !== value) return;
        const range = document.createRange();
        range.selectNodeContents(node);
        const selection = window.getSelection();
        if (!selection) {
            status.textContent = '浏览器未开放剪贴板，请长按内容复制。';
            return;
        }
        selection.removeAllRanges();
        selection.addRange(range);
        status.textContent = '已选中全文，可使用系统复制。';
    }
}

export function createIoPage(getIORecords,cancelIORequest) {
    let selectedId = '';
    let openPart = '';
    let relationshipActor = '';

    function reset() {
        relationshipActor = '';
        selectedId = '';
        openPart = '';
        if (el('kind')) el('kind').value = 'all';
        if (el('state')) el('state').value = 'all';
        el('record')?.replaceChildren();
        for (const id of [...parts, 'error', 'status', 'copy-status']) {
            if (el(id)) el(id).textContent = '';
        }
        el('status')?.classList.remove('is-error');
        if (el('cancel')) el('cancel').hidden = true;
        if (el('detail')) el('detail').hidden = true;
    }

    function render() {
        const picker = el('record');
        if (!picker) return;
        const records = getIORecords?.() || [];
        const kind = el('kind').value;
        const state = el('state').value;
        const visible = records.filter((entry) => (kind === 'all' || entry.kind === kind || (kind === 'relationship' && entry.kind.startsWith('relationship-')))
            && (!relationshipActor || entry.characterId === relationshipActor)
            && (state === 'all' || entry.status === state));
        const record = visible.find((item) => item.id === selectedId) || visible[0];
        picker.replaceChildren(...visible.map((entry) => {
            const option = make('option', '', requestLabel(entry));
            option.value = entry.id;
            return option;
        }));
        picker.disabled = !record;
        el('detail').hidden = !record;
        if (record?.id !== selectedId) {
            selectedId = record?.id || '';
            openPart = '';
            el('copy-status').textContent = '';
        }
        if (el('cancel')) el('cancel').hidden = !(record?.canCancel && record.status === 'pending');
        el('status').classList.toggle('is-error', Boolean(record?.error));
        if (!record) {
            el('status').textContent = relationshipActor ? relationshipActor + ' 暂无符合筛选的关系记录。' : records.length ? '此筛选下没有记录。' : '本聊天还没有收发记录。';
            for (const id of [...parts, 'error']) el(id).textContent = '';
            return;
        }
        picker.value = record.id;
        const injection = record.kind === 'generation-injection';
        const contents = { input: record.input || '', output: record.modelText || record.output || '', raw: record.output || '' };
        const available = { input: true, output: !injection && (record.status !== 'pending' || Boolean(contents.output)),
            raw: Boolean(record.modelText && record.output && record.modelText !== record.output) };
        if (!available[openPart]) openPart = '';
        const timing = record.timing;
        const seconds = ms => `${(ms / 1000).toFixed(1)} 秒`;
        el('status').textContent = [
            `${visible.length} 条`,
            relationshipActor,
            injection ? (record.status === 'pending' ? '等待正文楼层' : '已归属正文楼层') : STATUSES[record.status] || record.status,
            injection ? '正文生成前' : (record.backend === 'independent' ? '独立 API' : '酒馆主连接'),
            timing && timing.stage, timing && (timing.timeoutMs ? `上限 ${seconds(timing.timeoutMs)}` : '持续等待'),
            timing?.httpStatus != null && `HTTP ${timing.httpStatus}`,
            timing?.headersMs != null && `响应头 ${seconds(timing.headersMs)}`,
            timing?.bodyMs != null && `接收正文 ${seconds(timing.bodyMs)}`,
            timing && timing.outcome !== 'pending' && `总用时 ${seconds(timing.elapsedMs)}`,
        ].filter(Boolean).join(' · ');
        el('error-section').hidden = !record.error;
        el('error').textContent = record.error || '';
        el('input-label').textContent = injection ? '本次生成的插件注册文本' : '请求输入';
        el('output-label').textContent = record.modelText ? '模型输出' : '接口输出';
        for (const part of parts) {
            const active = openPart === part;
            const button = el(part + '-label');
            button.hidden = !available[part];
            button.setAttribute('aria-expanded', String(active));
            el(part + '-section').hidden = !active;
            const node = el(part);
            const value = active ? contents[part] : '';
            if (node.textContent !== value) node.textContent = value;
            node.dataset.empty = active && !value ? 'true' : 'false';
            const copy = el(part + '-section').querySelector('[data-io-copy]');
            if (copy) copy.disabled = !value;
        }
    }

    function bind() {
        el('cancel')?.addEventListener('click',() => cancelIORequest?.(selectedId));
        for (const id of ['kind', 'state', 'record']) {
            el(id)?.addEventListener('change', () => {
                if (id === 'kind') relationshipActor = '';
                selectedId = id === 'record' ? el('record').value : '';
                openPart = '';
                el('copy-status').textContent = '';
                render();
            });
        }
        for (const part of parts) {
            el(part + '-label')?.addEventListener('click', () => {
                openPart = openPart === part ? '' : part;
                el('copy-status').textContent = '';
                render();
            });
        }
        document.querySelectorAll('[data-io-copy]').forEach((button) => {
            button.addEventListener('click', () => void copyPanelText(el(button.dataset.ioCopy), el('copy-status')));
        });
    }
    function openRelationship(actor) {
        relationshipActor = actor;
        selectedId = openPart = '';
        el('kind').value = 'relationship';
        el('state').value = 'all';
        render();
    }
    return { bind, render, reset, openRelationship };
}
