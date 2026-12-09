export function bindWorldbookRolePanel(root, { importer, getKnownCharacters, onImported }) {
    const doc = root.ownerDocument;
    const disclosure = root.querySelector('#emov2_role_import');
    const refreshButton = root.querySelector('#emov2_role_import_refresh');
    const status = root.querySelector('#emov2_role_status');
    const list = root.querySelector('#emov2_role_entries');
    let generation = 0;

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

        if (!entry.canImport) {
            row.append(el('small', '当前条目不可收录'));
            return row;
        }
        const addedNames = (entry.importedRoles ?? []).map(role => role.characterName);
        const addedStatus = el('small');
        row.append(addedStatus);
        const controls = el('details');
        const controlsTitle = el('summary', '收录角色');
        controls.open = Boolean(entry.suggestedName && !entry.existingName && !addedNames.length);
        controls.append(controlsTitle);
        const inputRow = el('div');
        inputRow.className = 'emov2-row';
        const label = el('label', '角色名');
        const input = el('input');
        input.type = 'text';
        input.maxLength = 80;
        input.className = 'text_pole';
        input.value = entry.existingName || addedNames.length ? '' : entry.suggestedName;
        label.append(input);
        const profileLabel = el('label', '该角色的资料原文');
        profileLabel.className = 'emov2-role-profile';
        const excerpt = el('textarea');
        excerpt.rows = 3;
        excerpt.className = 'text_pole';
        profileLabel.append(excerpt);
        const confirm = el('button', '确认收录');
        confirm.type = 'button';
        confirm.className = 'menu_button';
        function paintControls() {
            const used = addedNames.length > 0;
            addedStatus.textContent = used ? `已收录 ${addedNames.join('、')}` : '';
            controlsTitle.textContent = used ? '收录另一角色' : '收录角色';
            excerpt.placeholder = used ? '粘贴这个角色在本条目中的原文段落' : '单角色条目可留空使用全文，有多个角色时请粘贴对应段落';
            confirm.disabled = !input.value.trim() || (used && !excerpt.value.trim());
        }
        paintControls();
        input.addEventListener('input', paintControls);
        excerpt.addEventListener('input', paintControls);
        confirm.addEventListener('click', async () => {
            const name = input.value.trim();
            if (confirm.disabled || refreshButton.disabled) return;
            const visible = generation;
            input.disabled = true;
            excerpt.disabled = true;
            confirm.disabled = true;
            refreshButton.disabled = true;
            try {
                const added = await importer.confirm({
                    entryId: entry.entryId, book: entry.book, characterName: name,
                    expectedContent: entry.content, expectedSourceSignature: entry.sourceSignature,
                    ...(excerpt.value.trim() ? { profileExcerpt: excerpt.value } : {}),
                }, { knownCharacters: getKnownCharacters() });
                if (visible !== generation) return;
                addedNames.push(added.characterName);
                input.value = '';
                excerpt.value = '';
                status.textContent = `已收录 ${added.characterName}，待首次判定。`;
                onImported();
            } catch (error) {
                if (visible !== generation) return;
                status.textContent = `收录失败。 ${error.message}`;
            } finally {
                if (visible === generation) {
                    input.disabled = false;
                    excerpt.disabled = false;
                    refreshButton.disabled = false;
                    paintControls();
                }
            }
        });
        inputRow.append(label);
        controls.append(inputRow, profileLabel, confirm);
        row.append(controls);
        return row;
    }

    function draw(entries, books) {
        const named = entries.filter(entry => entry.suggestedName);
        const other = entries.filter(entry => !entry.suggestedName);
        list.replaceChildren();
        if (!entries.length) {
            list.append(el('p', books.length ? '已找到关联世界书，当前没有可显示条目。' : '当前聊天未找到关联世界书。'));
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

    async function refresh(analyze = false) {
        if (refreshButton.disabled) return;
        const visible = ++generation;
        refreshButton.disabled = true;
        status.textContent = '正在读取关联世界书……';
        try {
            const { entries, books = [], loadedBooks = [], failedBooks } = await importer.list({ knownCharacters: getKnownCharacters(), analyze });
            if (visible !== generation) return;
            draw(entries, books);
            status.textContent = [
                loadedBooks.length ? `已读取 ${loadedBooks.join('、')} · 共 ${entries.length} 条` : '',
                failedBooks.length ? `读取失败的世界书：${failedBooks.join('、')}` : '',
            ].filter(Boolean).join('。');
        } catch (error) {
            if (visible === generation) status.textContent = `读取失败。 ${error.message}`;
        } finally {
            if (visible === generation) refreshButton.disabled = false;
        }
    }

    disclosure.addEventListener('toggle', () => {
        if (disclosure.open && !refreshButton.disabled) void refresh();
    });
    refreshButton.addEventListener('click', () => void refresh(true));
    return {
        reset() {
            generation++;
            disclosure.open = false;
            refreshButton.disabled = false;
            list.replaceChildren();
            status.textContent = '';
        },
    };
}
