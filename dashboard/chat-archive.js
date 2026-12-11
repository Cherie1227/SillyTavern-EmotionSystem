export function createArchiveControls(request) {
    const panel = document.createElement('section');
    panel.className = 'settings-subsection request-input-panel chat-archive-controls';
    const heading = document.createElement('h3');
    heading.textContent = '当前聊天存档';
    const summary = document.createElement('p');
    summary.className = 'request-input-status';
    const actions = document.createElement('div');
    actions.className = 'request-input-views';
    function button(label, parent) {
        const element = document.createElement('button');
        element.type = 'button';
        element.className = 'button ghost';
        element.textContent = label;
        parent.append(element);
        return element;
    }
    const reset = button('一键重置旧档', actions);
    const restore = button('撤销上次重置', actions);
    const confirmation = document.createElement('div');
    const warning = document.createElement('p');
    const choices = document.createElement('div');
    choices.className = 'request-input-views';
    const confirm = button('确认重置', choices);
    const cancel = button('取消', choices);
    confirmation.append(warning, choices);
    const notice = document.createElement('p');
    notice.className = 'request-input-status';
    notice.setAttribute('role', 'status');
    panel.append(heading, summary, actions, confirmation, notice);
    let info, choice, generation = 0, read = 0, writing = false;

    function render() {
        reset.disabled = writing || !info?.canReset;
        restore.hidden = !info?.canRestore;
        restore.disabled = writing;
        confirmation.hidden = !choice;
        confirm.disabled = writing;
        cancel.disabled = writing;
    }
    function invalidate() {
        ++generation;
        ++read;
        info = choice = undefined;
        writing = false;
        summary.textContent = '正在读取当前聊天存档…';
        notice.textContent = '';
        render();
    }
    async function reload() {
        const version = ++read;
        try {
            const { archive } = await request('archive-inspect', {}, 0);
            if (version !== read) return;
            if (choice && choice.token !== archive.token) choice = undefined;
            info = archive;
            const state = !info.canReset ? '待建档' : info.records === null ? '旧格式存档' : info.records + ' 条判定记录';
            summary.textContent = info.chat + ' · ' + state;
        } catch (error) {
            if (version !== read) return;
            info = choice = undefined;
            summary.textContent = error.message;
        }
        render();
    }
    function ask(action) {
        if (!info || writing) return;
        choice = { action, token: info.token };
        notice.textContent = '';
        const target = '「' + info.chat + '」';
        if (action === 'reset') {
            warning.textContent = '重置' + target + '内所有角色的插件读数、判定记录和首次建档选择？聊天正文、Anima 记忆、角色名单和插件设置会保留。'
                + (info.canRestore ? '本次备份会替换上一次备份。' : '插件会保留一份可撤销的备份。');
            confirm.textContent = '确认重置';
        } else {
            const at = info.backupAt ? new Date(info.backupAt).toLocaleString('zh-CN') : '';
            warning.textContent = '恢复' + target + (at ? '在 ' + at + ' ' : '') + '重置前的插件存档？'
                + (info.canReset ? '重置后新建的插件记录将被替换。' : '');
            confirm.textContent = '确认恢复';
        }
        render();
        cancel.focus();
    }
    reset.onclick = () => ask('reset');
    restore.onclick = () => ask('restore');
    cancel.onclick = () => {
        const opener = choice?.action === 'restore' ? restore : reset;
        choice = undefined;
        render();
        opener.focus();
    };
    confirm.onclick = async () => {
        if (!choice || writing) return;
        const version = generation;
        const operation = choice;
        writing = true;
        render();
        notice.textContent = '正在保存并核对本聊天存档…';
        try {
            const result = await request('archive-change', operation, 0);
            if (version === generation) notice.textContent = result.message;
        } catch (error) {
            if (version === generation) notice.textContent = error.message;
        } finally {
            if (version === generation) {
                choice = undefined;
                await reload();
                if (version === generation) {
                    writing = false;
                    render();
                    (info?.canReset ? reset : restore).focus();
                }
            }
        }
    };
    invalidate();
    return { panel, reload, invalidate };
}
