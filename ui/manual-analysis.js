import { byId } from './elements.js';

const sameFloor = (a, b) => Boolean(a && b && a.turnId === b.turnId && a.messageIndex === b.messageIndex && a.playerKey === b.playerKey && a.sessionId === b.sessionId);

export function createManualAnalysis({ getManualAnalysisTarget, onReanalyze, onAnalyze }) {
    let dialog, confirm, fields, status, buttons = [];
    let target, opener, running, done = false;

    function refresh(current = getManualAnalysisTarget?.()) {
        if (!dialog) return;
        const settled = Boolean(current?.settled && onReanalyze);
        for (const button of buttons) {
            button.textContent = settled ? '重析当前楼' : '分析最近正文';
            button.disabled = sameFloor(running, current);
            if (settled) {
                button.setAttribute('aria-haspopup', 'dialog');
                button.setAttribute('aria-controls', dialog.id);
            } else {
                button.removeAttribute('aria-haspopup');
                button.removeAttribute('aria-controls');
            }
        }
        if (!dialog.open) return;
        const changed = !sameFloor(target, current) || !current?.settled;
        fields.disabled = changed || Boolean(running) || done;
        confirm.disabled = fields.disabled || !fields.querySelector('input:checked');
        confirm.textContent = running ? '正在重析…' : done ? '已完成' : '开始重析';
        if (changed) status.textContent = '当前正文或人设已切换，请返回后重新选择。';
    }

    function close(restoreFocus = true) {
        if (!dialog?.open) return;
        dialog.close();
        if (restoreFocus) opener?.focus({preventScroll:true});
        opener = target = null;
    }

    async function submit() {
        if (!target || running || done) return;
        const current = getManualAnalysisTarget?.();
        const modules = [...fields.querySelectorAll('input:checked')].map(input => input.value);
        if (!current?.settled || !sameFloor(target, current) || !modules.length) { refresh(current); return; }
        const request = { ...target, modules };
        running = request;
        status.textContent = '正在重新判定所选模块…';
        refresh(current);
        try {
            const result = await onReanalyze(request);
            if (running !== request) return;
            if (result?.ok === false) throw new Error(result.message || '本楼重析未完成。');
            if (dialog.open && sameFloor(target, request)) {
                done = true;
                status.textContent = result?.message || '所选模块已完成重析。';
            }
        } catch (error) {
            if (running === request && dialog.open && sameFloor(target, request)) status.textContent = error.message || '重析未完成，请重试。';
        } finally {
            if (running === request) {
                running = null;
                refresh();
                if (done && dialog.open) byId('es-manual-back').focus({preventScroll:true});
            }
        }
    }

    function bind(panel) {
        dialog = byId('es-manual-analysis');
        if (!dialog || !panel) return;
        confirm = byId('es-manual-confirm');
        fields = dialog.querySelector('fieldset');
        status = byId('es-manual-status');
        buttons = [...panel.querySelectorAll('[data-manual-analysis]')];
        fields.addEventListener('change', () => refresh());
        confirm.addEventListener('click', submit);
        byId('es-manual-back').addEventListener('click', () => close());
        dialog.addEventListener('keydown', event => {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
        });
        dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
        for (const button of buttons) button.addEventListener('click', () => {
            const current = getManualAnalysisTarget?.();
            if (!current?.settled || !onReanalyze) { onAnalyze?.(); return; }
            if (running) return;
            target = current;
            opener = button;
            done = false;
            fields.disabled = false;
            for (const input of fields.querySelectorAll('input')) input.checked = input.value === button.dataset.manualAnalysis;
            byId('es-manual-target').textContent = '第 ' + current.messageIndex + ' 楼' + (current.speakerName ? ' · ' + current.speakerName : '');
            status.textContent = '';
            dialog.showModal();
            refresh(current);
            (fields.querySelector('input:checked') || fields.querySelector('input')).focus({preventScroll:true});
        });
        refresh();
    }
    return { bind, refresh, close, reset() { close(false); running = null; done = false; refresh(); } };
}
