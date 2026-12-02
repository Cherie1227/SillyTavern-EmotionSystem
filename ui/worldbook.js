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
    let rowPage = 0;
    let allBooks = false;
    const pages = new Map();
    const expanded = new Map();

    function status(message, error = false) {
        const node = el('status');
        if (!node) return;
        node.textContent = message;
        node.classList.toggle('is-error', error);
    }

    function lock(locked) {
        for (const id of ['mode', 'anima', 'scope', 'refresh']) el(id).disabled = locked || (id !== 'refresh' && !model);
        el('books').inert = locked;
        el('pins').inert = locked;
    }

    function renderLatest() {
        const node = el('latest');
        node.replaceChildren();
        const caps = model?.capabilities;
        if (caps) node.append(make('p', 'emotion-system-card-note', '宿主支持 · 本轮激活' + (caps.dynamic ? '可监听' : '不可监听') + ' · 固定条目' + (caps.pinned ? '可读取' : '不可读取')));
        const snapshot = model?.latest;
        if (!snapshot) {
            node.append(make('p', 'emotion-system-card-note', '当前聊天还没有保存判定时使用的世界书来源。'));
            return;
        }
        if (snapshot.status === 'missing') {
            node.append(make('p', 'emotion-system-card-note', '这一楼原本激活的世界书来源无法还原。'));
        }
        if (snapshot.activationStatus === 'not-reported') node.append(make('p', 'emotion-system-card-note', '本楼未收到激活清单。'));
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

    function button(label, className, click) {
        const node = make('button', className, label);
        node.type = 'button';
        node.addEventListener('click', click);
        return node;
    }

    function pager(page, total, move, label) {
        const nav = make('nav', 'es-wb-pager');
        nav.setAttribute('aria-label', label);
        for (const [text, offset] of [['上一页', -1], ['下一页', 1]]) {
            if (offset === 1) nav.append(make('span', '', (page + 1) + ' / ' + total));
            const link = button(text, 'es-wb-text-button', () => move(page + offset));
            link.disabled = offset < 0 ? page === 0 : page + 1 >= total;
            link.setAttribute('aria-label', label + ' · ' + text);
            link.dataset.pager = label + offset;
            nav.append(link);
        }
        return nav;
    }

    function renderEntries(book) {
        const body = make('div', 'es-wb-rows');
        body.id = 'emotion-system-wb-open-entries';
        if (rowError) body.append(make('p', 'emotion-system-api-status is-error', rowError));
        else if (!rows) body.append(make('p', 'emotion-system-card-note', '正在读取条目…'));
        else if (!rows.length) body.append(make('p', 'emotion-system-card-note', '这本书没有可查看的条目。'));
        else {
            const pageSize = 12;
            const count = Math.ceil(rows.length / pageSize);
            rowPage = Math.min(rowPage, count - 1);
            body.append(make('p', 'emotion-system-card-note', rows.length + ' 条 · ' + (isSelected(book.name)
                ? '勾选条目作为固定参考。' : '选用这本书后即可固定条目。')));
            for (const row of rows.slice(rowPage * pageSize, (rowPage + 1) * pageSize)) body.append(pinRow(row));
            if (count > 1) body.append(pager(rowPage, count, page => {
                rowPage = page;
                renderBooks();
                el('books').querySelector('[data-pin-uid]')?.focus();
            }, '书内条目'));
        }
        return body;
    }

    function bookRow(book, pins) {
        const prefs = model.preferences;
        const card = make('div', 'es-wb-directory-row');
        const head = make('div', 'es-wb-directory-head');
        if (prefs.mode === 'manual') {
            const label = make('label', 'es-wb-select-book');
            const check = make('input');
            check.type = 'checkbox';
            check.checked = prefs.books.includes(book.name);
            check.disabled = book.missing && !check.checked;
            check.setAttribute('aria-label', '选用 ' + book.name);
            check.dataset.bookSelect = book.name;
            check.addEventListener('change', () => {
                const books = prefs.books.filter(name => name !== book.name);
                if (check.checked) books.push(book.name);
                void save({ ...prefs, books });
            });
            label.append(check);
            head.append(label);
        }
        const current = openBook === book.name;
        const toggle = button('', 'es-wb-open-book', () => openRows(current ? '' : book.name));
        toggle.dataset.bookOpen = book.name;
        toggle.setAttribute('aria-expanded', String(current));
        toggle.setAttribute('aria-label', (current ? '收起' : '查看') + book.name + '的条目');
        if (current) toggle.setAttribute('aria-controls', 'emotion-system-wb-open-entries');
        toggle.disabled = Boolean(book.missing);
        const text = make('span', 'es-wb-row-text');
        text.append(make('strong', '', book.name));
        const info = [...book.scopes];
        if (pins.has(book.name)) info.push('已固定');
        if (book.missing) info.push('酒馆中未找到');
        if (info.length) text.append(make('small', '', info.join(' · ')));
        toggle.append(text);
        head.append(toggle);
        card.append(head);
        if (current) card.append(renderEntries(book));
        return card;
    }

    function bookGroup(key, title, books, pins, defaultOpen) {
        const details = make('details', 'es-wb-directory-group');
        const summary = make('summary');
        summary.dataset.bookGroup = key;
        summary.append(make('span', '', title), make('small', '', books.length + ' 本'));
        const body = make('div', 'es-wb-directory-slice');
        details.append(summary, body);
        const pageSize = 8;
        function renderPage() {
            body.replaceChildren();
            if (!details.open) return;
            const count = Math.ceil(books.length / pageSize);
            const page = Math.max(0, Math.min(pages.get(key) || 0, count - 1));
            for (const book of books.slice(page * pageSize, (page + 1) * pageSize)) body.append(bookRow(book, pins));
            if (count > 1) body.append(pager(page, count, next => {
                pages.set(key, next);
                if (books.some(book => book.name === openBook)) clearRows();
                renderPage();
                body.querySelector('[data-book-open]:not(:disabled)')?.focus();
            }, title));
        }
        details.open = expanded.get(key) ?? defaultOpen;
        renderPage();
        let renderedOpen = details.open;
        details.addEventListener('toggle', () => {
            if (!details.isConnected || renderedOpen === details.open) return;
            renderedOpen = details.open;
            expanded.set(key, details.open);
            if (!details.open && books.some(book => book.name === openBook)) clearRows();
            renderPage();
        });
        return details;
    }

    function renderBooks() {
        const list = el('books');
        const focus = list.contains(document.activeElement) ? document.activeElement : null;
        const focusKey = focus && { ...focus.dataset };
        list.replaceChildren();
        if (!model) return;
        renderPins();
        const prefs = model.preferences, manual = prefs.mode === 'manual';
        const pins = new Set(prefs.pins.map(item => item.book));
        el('mode').value = prefs.mode;
        el('anima').value = prefs.animaHistory;
        el('scope-note').textContent = manual
            ? '本聊天仅读取选用书籍的本轮激活条目和固定条目。留空即停用世界书输入。'
            : '读取酒馆本轮激活的条目。打开书名可查看或固定条目。';
        const query = el('search').value.trim().toLocaleLowerCase();
        el('scope').setAttribute('aria-pressed', String(allBooks));
        el('scope').textContent = allBooks ? '返回相关书籍' : '浏览全部书库（' + model.books.length + '）';
        const count = (manual ? '已选 ' + prefs.books.length + ' 本 · ' : '') + '已固定 ' + prefs.pins.length + ' / ' + model.maxPinned;
        const matches = query ? model.books.filter(book => book.name.toLocaleLowerCase().includes(query)) : model.books;
        el('count').textContent = query ? '全库匹配 ' + matches.length + ' 本 · ' + count : count;
        if (allBooks || query) {
            if (matches.length) list.append(bookGroup(query ? 'search' : 'all', query ? '搜索结果' : '全部书库', matches, pins, true));
        } else {
            const saved = [], local = [], global = [];
            for (const book of matches) {
                if (pins.has(book.name) || (manual && prefs.books.includes(book.name))) saved.push(book);
                else if (book.scopes.some(scope => scope !== '全局')) local.push(book);
                else if (book.scopes.length) global.push(book);
            }
            if (saved.length) list.append(bookGroup('saved', '已固定与手动选用', saved, pins, saved.length <= 8));
            if (local.length) list.append(bookGroup('local', '当前聊天关联', local, pins, true));
            if (global.length) list.append(bookGroup('global', '全局启用', global, pins, false));
        }
        if (!list.childElementCount) list.append(make('p', 'emotion-system-card-note', query
            ? '没有找到匹配的书名。' : allBooks ? '酒馆没有提供可用的世界书。' : '还没有关联或固定的书籍，可浏览全部书库。'));
        if (focusKey && Object.keys(focusKey).length) [...list.querySelectorAll('button,input,summary')].find(c =>
            Object.entries(focusKey).every(([key, value]) => c.dataset[key] === value))?.focus({ preventScroll: true });
    }

    function clearRows() {
        rowGeneration++;
        openBook = '';
        rowPage = 0;
        rows = null;
        rowError = '';
    }

    async function openRows(book) {
        const request = ++rowGeneration;
        openBook = book;
        rowPage = 0;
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
        allBooks = false;
        pages.clear();
        expanded.clear();
        rowPage = 0;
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
        el('search').addEventListener('input', () => {
            clearRows();
            pages.delete('search');
            expanded.delete('search');
            renderBooks();
        });
        el('scope').addEventListener('click', () => {
            clearRows();
            el('search').value = '';
            allBooks = !allBooks;
            expanded.delete('all');
            renderBooks();
        });
    }

    return { bind, reset, observe, isOpen: () => Boolean(el('config')?.open) };
}
