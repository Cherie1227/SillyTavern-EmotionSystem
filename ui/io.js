import { byId, make } from './elements.js';

const KINDS = {
    'emotion': '情绪与欲望判定',
    'personality-baseline': '人格基线',
    'personality-observation': '人格观察',
    'generation-injection': '生成前注入',
    'connection-test': '连接测试',
    'model-list': '模型列表',
};
const STATUSES = { pending: '等待返回', received: '已返回', error: '出现错误' };
const el = (name) => byId('emotion-system-io-' + name);

function requestLabel(record) {
    const date = new Date(record.createdAt);
    const when = Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const match = /^m(\d+)-/.exec(record.turnId || '');
    return [when, KINDS[record.kind] || record.kind, match && `#${Number(match[1])}`, record.characterId].filter(Boolean).join(' · ');
}

export function createIoPage(getIORecords) {
    let selectedId = '';

    function reset() {
        selectedId = '';
        el('record')?.replaceChildren();
        for (const id of ['input', 'output', 'raw', 'error', 'status', 'copy-status']) {
            if (el(id)) el(id).textContent = '';
        }
        el('status')?.classList.remove('is-error');
        if (el('detail')) el('detail').hidden = true;
        if (el('raw-section')) el('raw-section').open = false;
    }

    function render() {
        const picker = el('record');
        if (!picker) return;
        const records = getIORecords?.() || [];
        const record = records.find((item) => item.id === selectedId) || records[0];
        if (!record) {
            reset();
            picker.disabled = true;
            el('status').textContent = '运行一次判定或生成正文后，可在这里查看实际收发的内容。';
            return;
        }
        picker.replaceChildren(...records.map((entry) => {
            const option = make('option', '', requestLabel(entry));
            option.value = entry.id;
            return option;
        }));
        picker.disabled = false;
        picker.value = record.id;
        el('detail').hidden = false;
        const injection = record.kind === 'generation-injection';
        const received = record.status !== 'pending';
        const output = record.modelText || record.output || '';
        const detail = [
            injection ? '已记录' : STATUSES[record.status] || record.status,
            injection ? '正文生成前' : (record.backend === 'independent' ? '独立 API' : '酒馆主连接'),
            !injection && received && !output && !record.error ? '返回内容为空' : '',
        ];
        el('status').textContent = detail.filter(Boolean).join(' · ');
        el('status').classList.toggle('is-error', Boolean(record.error));
        el('input-label').textContent = injection ? '注册给酒馆的完整提示' : '请求输入';
        el('input').textContent = record.input ?? '';
        el('output-section').hidden = injection || (!received && !output);
        el('output-label').textContent = record.modelText ? '模型原文' : '接口输出';
        el('output').textContent = output;
        el('raw-section').hidden = !record.modelText || record.modelText === record.output;
        el('raw').textContent = el('raw-section').hidden ? '' : record.output || '';
        el('error-section').hidden = !record.error;
        el('error').textContent = record.error || '';
    }

    function bind() {
        el('record')?.addEventListener('change', (event) => {
            selectedId = event.target.value;
            el('raw-section').open = false;
            el('copy-status').textContent = '';
            render();
        });
        document.querySelectorAll('[data-io-copy]').forEach((button) => {
            button.addEventListener('click', async () => {
                const target = el(button.dataset.ioCopy);
                if (!target?.textContent) return;
                try {
                    await window.navigator.clipboard.writeText(target.textContent);
                    el('copy-status').textContent = '已复制完整内容。';
                } catch {
                    const range = document.createRange();
                    range.selectNodeContents(target);
                    const selection = window.getSelection();
                    selection.removeAllRanges();
                    selection.addRange(range);
                    el('copy-status').textContent = '已选中全文，可使用系统复制。';
                }
            });
        });
    }
    return { bind, render, reset };
}
