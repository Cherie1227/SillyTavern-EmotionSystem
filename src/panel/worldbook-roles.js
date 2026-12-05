export function bindWorldbookRolePanel(root, { importer, getKnownCharacters, onImported }) {
    const doc = root.ownerDocument;
    const disclosure = root.querySelector('#emov2_role_import');
    const refreshButton = root.querySelector('#emov2_role_import_refresh');
    const status = root.querySelector('#emov2_role_status');
    const list = root.querySelector('#emov2_role_entries');
    let generation = 0;
    let loaded = false;

    function el(tag, text) {
        const element = doc.createElement(tag);
        if (text) element.textContent = text;
        return element;
    }

    function renderEntry(entry) {
        const row = el('article');
        row.className = 'emov2-role-entry';
        row.append(el('strong', entry.title), el('small', entry.book));
        if (entry.matchedKeyword) row.append(el('small', `匹配关键词 ${entry.matchedKeyword}`));
        if (entry.conflicting) row.append(el('small', '姓名线索有歧义，请核对条目。'));
        if (entry.existingName) row.append(el('small', `线索匹配名单中的 ${entry.existingName}`));
        const preview = el('details');
        const content = el('pre', entry.content);
        content.className = 'emov2-readable-preview';
        preview.append(el('summary', '查看条目内容'), content);
        row.append(preview);

        if (entry.imported || !entry.canImport) {
            row.append(el('small', entry.imported ? '已收录' : '当前条目不可收录'));
            return row;
        }
        const controls = el(entry.existingName ? 'details' : 'div');
        if (entry.existingName) controls.append(el('summary', '手动指定另一角色'));
        const inputRow = el('div');
        inputRow.className = 'emov2-row';
        const label = el('label', '角色名');
        const input = el('input');
        input.type = 'text';
        input.maxLength = 80;
        input.className = 'text_pole';
        input.value = entry.existingName ? '' : entry.suggestedName;
        label.append(input);
        const confirm = el('button', '确认收录');
        confirm.type = 'button';
        confirm.className = 'menu_button';
        confirm.disabled = !input.value.trim();
        input.addEventListener('input', () => { confirm.disabled = !input.value.trim(); });
        confirm.addEventListener('click', async () => {
            const name = input.value.trim();
            if (!name || refreshButton.disabled) return;
            const visible = generation;
            input.disabled = true;
            confirm.disabled = true;
            refreshButton.disabled = true;
            try {
                const added = await importer.confirm({
                    entryId: entry.entryId, book: entry.book, characterName: name,
                    expectedContent: entry.content, expectedSourceSignature: entry.sourceSignature,
                }, { knownCharacters: getKnownCharacters() });
                if (visible !== generation) return;
                confirm.textContent = '已收录';
                status.textContent = `已收录 ${added.characterName}，当前为暂停判定。`;
                onImported();
            } catch (error) {
                if (visible !== generation) return;
                status.textContent = `收录失败。 ${error.message}`;
                input.disabled = false;
                confirm.disabled = false;
            } finally {
                if (visible === generation) refreshButton.disabled = false;
            }
        });
        inputRow.append(label, confirm);
        controls.append(inputRow);
        row.append(controls);
        return row;
    }

    function draw(entries) {
        const named = entries.filter(entry => entry.suggestedName);
        const other = entries.filter(entry => !entry.suggestedName);
        list.replaceChildren();
        if (!entries.length) {
            list.append(el('p', '当前聊天没有可查看的关联世界书条目。'));
            return;
        }
        if (!named.length) list.append(el('p', '暂未找到明确姓名，可展开其他条目选择。'));
        for (const entry of named) list.append(renderEntry(entry));
        if (other.length) {
            const remaining = el('details');
            remaining.append(el('summary', `其他条目（${other.length}）`));
            for (const entry of other) remaining.append(renderEntry(entry));
            list.append(remaining);
        }
    }

    async function refresh() {
        if (refreshButton.disabled) return;
        const visible = ++generation;
        refreshButton.disabled = true;
        status.textContent = '正在读取关联世界书……';
        try {
            const { entries, failedBooks } = await importer.list({ knownCharacters: getKnownCharacters() });
            if (visible !== generation) return;
            draw(entries);
            loaded = true;
            status.textContent = failedBooks.length ? `读取失败的世界书：${failedBooks.join('、')}` : '';
        } catch (error) {
            if (visible === generation) status.textContent = `读取失败。 ${error.message}`;
        } finally {
            if (visible === generation) refreshButton.disabled = false;
        }
    }

    disclosure.addEventListener('toggle', () => {
        if (disclosure.open && !loaded && !refreshButton.disabled) void refresh();
    });
    refreshButton.addEventListener('click', () => void refresh());
    return {
        reset() {
            generation++;
            loaded = false;
            disclosure.open = false;
            refreshButton.disabled = false;
            list.replaceChildren();
            status.textContent = '';
        },
    };
}
