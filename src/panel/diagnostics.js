/** Export stable facts only. Original messages, connection details and prompts belong to the chat. */
export async function chatDiagnostics(view) {
    const history = await view.historicalReadings();
    const codes = rows => (rows ?? []).map(row => row.code ?? row.reason).filter(value => typeof value === 'string');
    return {
        revision: view.revision,
        activeFloor: view.activeHeadPosition ?? -1,
        storyMinute: view.state?.storyMinute ?? null,
        history: history.map(({ position, messageId, turnId, status }) => ({ position, messageId, turnId, status })),
        storageDiagnostics: codes(view.diagnostics),
        calculationDiagnostics: codes(view.state?.diagnostics),
        judgementFailure: view.activeHeadInput?.judgementFailure ?? null,
        failedSections: view.activeHeadInput?.failedSections ?? [],
    };
}

export function bindDiagnosticCopy(root, read) {
    const button = root.querySelector('#emov2_copy_diagnostics');
    const status = root.querySelector('#emov2_copy_status');
    const area = root.querySelector('#emov2_diagnostic_text');
    button.addEventListener('click', async () => {
        button.disabled = true;
        area.hidden = true;
        area.value = '';
        try {
            const report = await read();
            const text = JSON.stringify(report, null, 2);
            try {
                await navigator.clipboard.writeText(text);
                status.textContent = '已复制本聊天诊断。';
            } catch {
                area.hidden = false;
                area.value = text;
                area.focus();
                area.select();
                status.textContent = '诊断已选中，可长按复制。';
            }
        } catch {
            status.textContent = '无法读取当前聊天的诊断。';
        } finally {
            button.disabled = false;
        }
    });
}
