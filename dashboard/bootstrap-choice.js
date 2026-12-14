// Keep the saved choice authoritative until an explicit replacement is read back.
// Remount on a change of chat, player or saved choice, never on a roster refresh.
export function createBootstrapChoice(jsx, React, Form) {
    function ScopedChoice(props) {
        const { setup, selection, busy, onSave } = props;
        const [editing, setEditing] = React.useState(false);
        const canEdit = Boolean(selection && setup?.canReplace && !setup.locked);
        const replacing = canEdit && editing;
        const saved = replacing ? undefined : selection;
        const unavailable = setup?.locked && !saved;
        let message = '';
        if (setup?.locked) {
            message = (setup.records ? '本聊天已有 ' + setup.records + ' 条判定记录。' : '本聊天已有判定结果。')
                + '更改范围会影响已有读数。确需重新建档时，请先查看设置里的“当前聊天存档”。';
        } else if (canEdit) {
            message = replacing
                ? '保存后才替换原选择，取消可保留原设置。关系背景和已选切片请重新选填。'
                : '已保存建档选择，还没有判定记录。可直接重选，无需重置旧档。';
        } else if (setup?.awaitingResetSetup) {
            message = '旧档已重置。先选择范围并保存，再开始判定。';
        }
        const helper = message && jsx.jsxs('div', { className: 'bootstrap-setup-note', children: [
            jsx.jsx('p', { role: 'status', children: message }),
            canEdit && jsx.jsx('button', { type: 'button', className: 'button button-ghost',
                disabled: busy, onClick: () => setEditing(!editing),
                children: replacing ? '取消重选' : '重新选择建档范围' }),
        ] });
        return jsx.jsx(Form, { ...props, selection: saved, helper, canEdit, replacing, unavailable,
            // Never transfer relationship text / slice references into a different role or player.
            seed: replacing ? { mode: selection.mode, useAnima: selection.useAnima, backgroundFact: '' } : saved,
            busy: busy || unavailable,
            onSave: (choice, refs) => onSave(setup ? { ...choice, setupToken: setup.token, replaceChoice: replacing } : choice, refs),
        }, replacing ? 'edit' : 'read');
    }
    return props => jsx.jsx(ScopedChoice, props, props.setup?.token ?? 'preview');
}
