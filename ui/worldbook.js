import { byId, make } from './elements.js';

const el = (part) => byId('emotion-system-wb-' + part);

function sourceLabel(type) {
    return { 'anima-history': 'Anima 历史记忆', 'anima-knowledge': 'Anima 知识', world: '世界书资料' }[type] || '';
}

function formatEntry(entry) {
    const origin = [entry.book, entry.title || entry.comment || '未命名条目'].filter(Boolean).join(' / ');
    const uid = entry.uid == null || entry.uid === '' ? '' : '#' + entry.uid;
    const usage = { activated: '本轮激活', pinned: '固定参考', both: '本轮激活与固定参考' }[entry.usage];
    const reason = {
        'history-ignored': '已忽略历史记忆', disabled: '条目已停用', 'book-unavailable': '书籍无法读取',
        'entry-unavailable': '原条目已移除', 'dynamic-limit': '超出本轮激活条目上限', 'not-selected': '未勾选书籍', empty: '内容为空',
    }[entry.reason];
    return [origin, uid, sourceLabel(entry.sourceType), usage, reason].filter(Boolean).join(' · ');
}

export function createWorldbookPage({ getWorldbookSources, getWorldbookRows, onWorldbookPreferencesChange }) {
    let model = null;
    let generation = 0;
    let rowGeneration = 0;
    let saving = false;
    let openBook = '';
    let rows = null;
    let rowError = '';
    let recordKey = '';

    function status(message, error = false) {
        const node = el('status');
        if (!node) return;
        node.textContent = message;
        node.classList.toggle('is-error', error);
    }

    function lock(locked) {
        for (const id of ['mode', 'anima', 'refresh']) el(id).disabled = locked || (id !== 'refresh' && !model);
        el('books').inert = locked;
        el('pins').inert = locked;
    }

    function renderLatest() {
        const node = el('latest');
        node.replaceChildren();
        const snapshot = model?.latest;
        if (!snapshot) {
            node.append(make('p', 'emotion-system-card-note', '当前聊天还没有保存判定时使用的世界书来源。'));
            return;
        }
        if (snapshot.status === 'missing') {
            node.append(make('p', 'emotion-system-card-note', '这一楼原本激活的世界书来源无法还原。'));
        }
        const entries = snapshot.entries || [];
        node.append(make('p', '', '已纳入 ' + entries.length + ' 条'));
        for (const entry of entries) node.append(make('p', 'es-wb-source', formatEntry(entry)));
        const omitted = snapshot.omitted || [];
        if (omitted.length) {
            const skipped = make('details');
            skipped.append(make('summary', '', '未纳入 ' + omitted.length + ' 条'));
            for (const entry of omitted) skipped.append(make('p', 'es-wb-source', formatEntry(entry)));
            node.append(skipped);
        }
    }

    function isSelected(book) {
        return model.preferences.mode === 'follow' || model.preferences.books.includes(book);
    }

    function pinRow(row) {
        const label = make('label', 'es-wb-pin');
        const checkbox = make('input');
        checkbox.type = 'checkbox';
        checkbox.dataset.pinUid = String(row.uid);
        checkbox.setAttribute('aria-label', '固定参考 ' + row.title);
        const pinned = model.preferences.pins.some((pin) => pin.book === row.book && pin.uid === String(row.uid));
        checkbox.checked = pinned;
        const ignored = row.sourceType === 'anima-history' && model.preferences.animaHistory === 'ignore';
        const unavailable = row.disabled || ignored || !isSelected(row.book) || model.preferences.pins.length >= model.maxPinned;
        checkbox.disabled = !pinned && unavailable;
        const description = make('span');
        description.append(make('span', '', row.title || '未命名条目'));
        const meta = [sourceLabel(row.sourceType), row.disabled ? '已停用' : '', ignored ? '已忽略' : ''].filter(Boolean).join(' · ');
        if (meta) description.append(make('small', '', meta));
        label.append(checkbox, description);
        checkbox.addEventListener('change', () => {
            const pins = model.preferences.pins.filter((pin) => pin.book !== row.book || pin.uid !== String(row.uid));
            if (checkbox.checked) pins.push({ book: row.book, uid: String(row.uid) });
            void save({ ...model.preferences, pins });
        });
        return label;
    }

    function renderPins() {
        const { preferences, books } = model;
        const current = el('pins');
        current.replaceChildren();
        el('pin-box').hidden = !preferences.pins.length;
        for (const pin of preferences.pins) {
            const book = books.find((item) => item.name === pin.book);
            const row = openBook === pin.book ? rows?.find((item) => String(item.uid) === pin.uid) : null;
            const name = pin.book + ' / ' + (row?.title || '条目 #' + pin.uid);
            const wrapper = make('div', 'es-wb-book-head');
            const label = make('span', '', name);
            const issue = !book || book.missing ? '来源已移除' : !isSelected(pin.book) ? '书籍未勾选' : row?.disabled ? '已停用' : '';
            if (issue) label.append(make('small', '', issue));
            const remove = make('button', 'menu_button', '取消固定');
            remove.type = 'button';
            remove.dataset.removeBook = pin.book;
            remove.dataset.removeUid = pin.uid;
            remove.setAttribute('aria-label', '取消固定 ' + name);
            remove.addEventListener('click', () => void save({ ...preferences,
                pins: preferences.pins.filter((item) => item.book !== pin.book || item.uid !== pin.uid) }));
            wrapper.append(label, remove);
            current.append(wrapper);
        }
    }

    function renderBooks() {
        const list = el('books');
        const focus = list.contains(document.activeElement) ? document.activeElement : null;
        const focusKey = focus ? { ...focus.dataset } : null;
        list.replaceChildren();
        if (!model) return;
        renderPins();
        const prefs = model.preferences;
        const manual = prefs.mode === 'manual';
        el('mode').value = prefs.mode;
        el('anima').value = prefs.animaHistory;
        el('scope-note').textContent = manual
            ? '本聊天仅读取勾选书籍的本轮激活条目和固定条目。留空即停用世界书输入。'
            : '读取酒馆本轮激活的条目。可展开书籍，固定需要跨轮参考的设定。';
        const search = el('search').value.trim().toLocaleLowerCase();
        const related = el('scope').value === 'related';
        const books = model.books.filter((book) => (!related || book.scopes.length) && book.name.toLocaleLowerCase().includes(search))
            .sort((a, b) => Number(Boolean(b.scopes.length)) - Number(Boolean(a.scopes.length)) || a.name.localeCompare(b.name, 'zh'));
        el('count').textContent = (manual ? '已选 ' + prefs.books.length + ' 本 · ' : '') + '已固定 ' + prefs.pins.length + ' / ' + model.maxPinned;
        for (const book of books) {
            const card = make('div', 'es-wb-book');
            const header = make('div', 'es-wb-book-head');
            const label = make('label', 'es-wb-title');
            if (manual) {
                const check = make('input');
                check.type = 'checkbox';
                check.checked = prefs.books.includes(book.name);
                check.disabled = book.missing && !check.checked;
                check.dataset.bookSelect = book.name;
                check.addEventListener('change', () => {
                    const books = prefs.books.filter((name) => name !== book.name);
                    if (check.checked) books.push(book.name);
                    void save({ ...prefs, books });
                });
                label.append(check);
            }
            const title = make('span');
            title.append(make('strong', '', book.name));
            const scope = book.missing ? '酒馆中未找到' : book.scopes.join(' · ');
            if (scope) title.append(make('small', '', scope));
            label.append(title);
            const toggle = make('button', 'menu_button', openBook === book.name ? '收起条目' : '查看条目');
            toggle.type = 'button';
            toggle.dataset.bookOpen = book.name;
            toggle.setAttribute('aria-expanded', String(openBook === book.name));
            toggle.setAttribute('aria-label', (openBook === book.name ? '收起' : '查看') + book.name + '的条目');
            toggle.disabled = Boolean(book.missing);
            toggle.addEventListener('click', () => openRows(openBook === book.name ? '' : book.name));
            header.append(label, toggle);
            card.append(header);
            if (openBook === book.name) {
                const body = make('div', 'es-wb-rows');
                if (rowError) body.append(make('p', 'emotion-system-api-status is-error', rowError));
                else if (!rows) body.append(make('p', 'emotion-system-card-note', '正在读取条目…'));
                else if (!rows.length) body.append(make('p', 'emotion-system-card-note', '这本书没有可查看的条目。'));
                else {
                    body.append(make('p', 'emotion-system-card-note', isSelected(book.name)
                        ? '勾选条目作为固定参考。' : '勾选这本书后即可固定条目。'));
                    for (const row of rows) body.append(pinRow(row));
                }
                card.append(body);
            }
            list.append(card);
        }
        if (!books.length) list.append(make('p', 'emotion-system-card-note', '当前范围没有匹配的世界书。'));
        if (focusKey) {
            const controls = [...list.querySelectorAll('button,input')];
            controls.find((c) => Object.entries(focusKey).every(([k, v]) => c.dataset[k] === v))?.focus({ preventScroll: true });
        }
    }

    async function openRows(book) {
        const request = ++rowGeneration;
        openBook = book;
        rows = null;
        rowError = '';
        renderBooks();
        if (!book) return;
        try {
            const data = await getWorldbookRows(book);
            if (request !== rowGeneration) return;
            rows = data;
        } catch (error) {
            if (request !== rowGeneration) return;
            rowError = '读取条目失败：' + error.message;
        }
        renderBooks();
    }

    async function refresh() {
        if (saving || !getWorldbookSources || !el('config')?.open) return;
        const request = ++generation;
        try {
            const data = await getWorldbookSources();
            if (request !== generation) return;
            model = data;
            status('');
            lock(false);
            renderBooks();
            renderLatest();
        } catch (error) {
            if (request === generation) status('读取世界书来源失败：' + error.message, true);
        }
    }

    async function save(preferences) {
        if (saving || !model) return;
        saving = true;
        const request = ++generation;
        const active = document.activeElement;
        const selector = active && el('config').contains(active) ? { id: active.id, data: { ...active.dataset } } : null;
        lock(true);
        try {
            const data = await onWorldbookPreferencesChange(preferences);
            if (request !== generation) return;
            model = data;
            status('已保存本聊天的来源设置。');
            renderLatest();
        } catch (error) {
            if (request === generation) status('保存失败：' + error.message, true);
        } finally {
            if (request === generation) {
                saving = false;
                lock(false);
                renderBooks();
                if (selector && document.activeElement === document.body && el('config').open) {
                    const controls = [...el('config').querySelectorAll('input,select,button')];
                    let next = selector.id ? byId(selector.id) : controls.find((control) =>
                        Object.keys(selector.data).length && Object.entries(selector.data).every(([key, val]) => control.dataset[key] === val));
                    if (!next && selector.data.removeBook) next = el('pin-box').hidden ? el('refresh') : el('pin-box').querySelector('summary');
                    next?.focus({ preventScroll: true });
                }
            }
        }
    }

    function reset() {
        generation++;
        rowGeneration++;
        saving = false;
        model = null;
        openBook = '';
        rows = null;
        rowError = '';
        recordKey = '';
        for (const id of ['books', 'pins', 'latest', 'status', 'count', 'scope-note']) el(id)?.replaceChildren();
        if (el('search')) el('search').value = '';
        if (el('scope')) el('scope').value = 'all';
        if (el('config')) {
            el('config').open = false;
            el('pin-box').open = false;
            el('pin-box').hidden = true;
            lock(false);
        }
    }

    function observe(records) {
        const recent = records.find((row) => row.kind === 'emotion');
        const next = recent ? recent.id + '/' + recent.status : '';
        if (next === recordKey) return;
        recordKey = next;
        void refresh();
    }

    function bind() {
        const page = el('config');
        if (!page) return;
        if (!getWorldbookSources) {
            page.hidden = true;
            return;
        }
        lock(false);
        page.addEventListener('toggle', () => { if (page.open) void refresh(); });
        el('refresh').addEventListener('click', async () => {
            const book = openBook;
            await refresh();
            if (model && book && book === openBook) await openRows(book);
        });
        el('mode').addEventListener('change', (event) => { if (model) void save({ ...model.preferences, mode: event.target.value }); });
        el('anima').addEventListener('change', (event) => { if (model) void save({ ...model.preferences, animaHistory: event.target.value }); });
        el('search').addEventListener('input', renderBooks);
        el('scope').addEventListener('change', renderBooks);
    }

    return { bind, reset, observe, isOpen: () => Boolean(el('config')?.open) };
}
