export const MAX_PINNED = 8;
export const MAX_ACTIVATED = 20;

export function worldEntryId(book, uid) {
    return book ? JSON.stringify([String(book), String(uid)]) : String(uid);
}

export function normalizeWorldbookPreferences(raw = {}) {
    const prefs = raw || {};
    const books = [...new Set((Array.isArray(prefs.books) ? prefs.books : [])
        .filter((book) => typeof book === 'string' && book.length))];
    const pins = new Map();
    for (const pin of Array.isArray(prefs.pins) ? prefs.pins : []) {
        if (!pin || typeof pin.book !== 'string' || !pin.book || pin.uid == null || pin.uid === '') continue;
        pins.set(worldEntryId(pin.book, pin.uid), { book: pin.book, uid: String(pin.uid) });
    }
    return { mode: prefs.mode === 'manual' ? 'manual' : 'follow', books,
        pins: [...pins.values()].slice(0, MAX_PINNED), animaHistory: prefs.animaHistory === 'ignore' ? 'ignore' : 'background' };
}

function identifySource(entry, title, keys) {
    const declared = entry.sourceType;
    const markers = [title, ...keys, entry.content || ''].join('\n');
    if (declared === 'anima-history' || /[<\[]\/?ANIMA_Chat_History_Container(?=[\s>\]])/iu.test(markers)) return 'anima-history';
    if (declared === 'anima-knowledge' || /[<\[]\/?ANIMA_Knowledge_Container(?=[\s>\]])/iu.test(markers)) return 'anima-knowledge';
    return 'world';
}

function normalizeEntry(entry, defaultBook = '', defaultUid) {
    if (!entry || typeof entry !== 'object') return null;
    const book = String(entry.world || entry.book || defaultBook || '');
    const uid = entry.uid ?? entry.id ?? defaultUid;
    if (uid == null || uid === '') return null;
    const keywords = entry.key ?? entry.keys;
    const keys = Array.isArray(keywords) ? keywords.map(String).filter(Boolean).slice(0, 20) : [];
    const title = String(entry.comment || entry.title || keys.join('、') || '未命名条目').trim();
    return { book, uid: String(uid), entryId: worldEntryId(book, uid), title, keys,
        sourceType: identifySource(entry, title, keys), disabled: Boolean(entry.disable || entry.disabled),
        content: String(entry.content ?? '').trim() };
}

function bookEntries(book, data, normalize = normalizeEntry) {
    if (!data?.entries || typeof data.entries !== 'object') return [];
    return Object.entries(data.entries).map(([uid, entry]) => normalize(entry, book, uid)).filter(Boolean);
}

export function worldbookRows(book, data) {
    return bookEntries(book, data).map(({ content, keys, ...row }) => row);
}

const dateDigits = '[0-9〇零一二三四五六七八九十两]';
const declaredDate = new RegExp(
    `^(?:${dateDigits}{1,4}年(?:${dateDigits}{1,3}月(?:${dateDigits}{1,3}[日号])?)?|${dateDigits}{1,3}月${dateDigits}{1,3}[日号])$`,
    'u',
);

function declaredCharacterName(content) {
    let name = '';
    const fields = /^[ \t\u3000]*(?:角色名|姓名)[ \t\u3000]*[：:][ \t\u3000]*([^\r\n]*)$/gmu;
    for (const [, field] of content.matchAll(fields)) {
        const candidate = field.normalize('NFKC').trim().replace(/\s+/gu, ' ');
        if (!candidate || candidate.length > 80
            || !/^[\p{L}\p{M}\p{N} .·・'’_-]+$/u.test(candidate) || !/\p{L}/u.test(candidate)
            || declaredDate.test(candidate)) return '';
        if (name && name.toLocaleLowerCase('en-US') !== candidate.toLocaleLowerCase('en-US')) return '';
        name ||= candidate;
    }
    return name;
}

export function worldbookRoleRows(book, data) {
    return bookEntries(book, data, (entry, requestedBook, uid) => {
        const row = normalizeEntry(entry, requestedBook, uid);
        if (!row) return null;
        const bookName = String(requestedBook || row.book);
        const rawKeys = entry.key ?? entry.keys;
        const keys = Array.isArray(rawKeys)
            ? rawKeys.filter(key => typeof key === 'string').map(key => key.trim()).filter(Boolean)
            : [];
        return {
            ...row,
            book: bookName,
            entryId: worldEntryId(bookName, row.uid),
            keys,
            sourceType: identifySource(entry, row.title, keys),
            keysAreRegex: entry.keysAreRegex === true || entry.use_regex === true || entry.useRegex === true || entry.isRegex === true,
            declaredName: declaredCharacterName(row.content),
        };
    });
}

export function prepareWorldActivations(entries) {
    return Array.isArray(entries) ? entries.map((entry, index) => normalizeEntry(entry, '', index)).filter(Boolean) : [];
}

export function normalizeWorldInfoEntries(entries, { maxEntries = MAX_ACTIVATED, maxChars = Infinity } = {}) {
    if (!Array.isArray(entries)) return [];
    const rows = [];
    let used = 0;
    for (const [index, raw] of entries.entries()) {
        if (rows.length >= maxEntries || used >= maxChars) break;
        const row = normalizeEntry(raw, '', index);
        if (!row || row.disabled || !row.content) continue;
        row.content = row.content.slice(0, maxChars - used);
        used += row.content.length;
        rows.push(row);
    }
    return rows;
}

export async function resolveWorldbookSnapshot({ activated = [], preferences, loadBook, turnId, status = 'captured', activationStatus }) {
    const prefs = normalizeWorldbookPreferences(preferences);
    const selected = (book) => prefs.mode === 'follow' || prefs.books.includes(book);
    const pins = prefs.pins.filter(({ book }) => selected(book));
    const pinIds = new Set(pins.map(({ book, uid }) => worldEntryId(book, uid)));
    const seen = new Set(), entries = [], omitted = [];
    let dynamicCount = 0;

    function omit(row, reason) {
        omitted.push({ book: row.book, uid: row.uid, title: row.title || '', reason });
    }
    function add(row, usage) {
        if (seen.has(row.entryId)) return;
        seen.add(row.entryId);
        if (!selected(row.book)) return omit(row, 'not-selected');
        if (row.disabled) return omit(row, 'disabled');
        if (row.sourceType === 'anima-history' && prefs.animaHistory === 'ignore') return omit(row, 'history-ignored');
        if (!row.content) return omit(row, 'empty');
        if (usage === 'activated' && dynamicCount >= MAX_ACTIVATED) return omit(row, 'dynamic-limit');
        if (usage === 'activated') dynamicCount++;
        const { disabled, ...entry } = row;
        entries.push({ ...entry, usage });
    }

    for (const [index, raw] of (Array.isArray(activated) && status === 'captured' ? activated : []).entries()) {
        const row = normalizeEntry(raw, '', index);
        if (row) add(row, pinIds.has(row.entryId) ? 'both' : 'activated');
    }
    const remaining = pins.filter(({ book, uid }) => !seen.has(worldEntryId(book, uid)));
    const byBook = new Map(await Promise.all([...new Set(remaining.map((pin) => pin.book))].map(async (book) => {
        try {
            const data = await loadBook(book);
            return [book, data?.entries ? new Map(bookEntries(book, data).map((row) => [row.uid, row])) : null];
        } catch {
            return [book, null];
        }
    })));
    for (const pin of remaining) {
        const rows = byBook.get(pin.book);
        const row = rows?.get(pin.uid);
        if (row) add(row, 'pinned');
        else omit(pin, rows ? 'entry-unavailable' : 'book-unavailable');
    }
    return { turnId, status, sourceVersion: 2, ...(activationStatus ? { activationStatus } : {}), entries, omitted };
}

export function classifyStoredSnapshot(snapshot) {
    if (snapshot.sourceVersion === 2) return snapshot;
    return { ...snapshot, sourceVersion: 2, entries: snapshot.entries.filter(row => row && typeof row === 'object')
        .map(row => ({ ...row, sourceType: identifySource(row, row.title || '', Array.isArray(row.keys) ? row.keys : []) })) };
}

export function worldbookCatalog(context, host, observedScopes, preferences) {
    const indexed = new Map();
    const available = new Set(host.names || []);
    function include(name, scope) {
        if (typeof name !== 'string' || !name) return;
        if (!indexed.has(name)) indexed.set(name, new Set());
        if (scope) indexed.get(name).add(scope);
    }
    for (const name of available) include(name);
    for (const name of host.global || []) include(name, '全局');
    include(context.chatMetadata?.world_info, '聊天');
    include(context.powerUserSettings?.persona_description_lorebook, '用户人设');
    const group = context.groups?.find((entry) => String(entry.id) === String(context.groupId));
    const cards = new Set([context.characters?.[context.characterId]]);
    for (const avatar of group?.members || []) cards.add(context.characters?.find((card) => card?.avatar === avatar));
    for (const card of cards) {
        if (!card) continue;
        include(card.data?.extensions?.world, '角色');
        const filename = String(card.avatar || '').replace(/\.[^./]+$/, '');
        for (const name of host.charLore?.find((row) => row.name === filename)?.extraBooks || []) include(name, '角色');
    }
    const liveScopes = new Set();
    if (context.chatMetadata) liveScopes.add('聊天');
    if (context.powerUserSettings) liveScopes.add('用户人设');
    if (Array.isArray(host.global)) liveScopes.add('全局');
    if (host.hasCharacterBindings || Array.isArray(host.charLore)) liveScopes.add('角色');
    for (const [name, scopes] of observedScopes || []) {
        for (const scope of scopes) if (!liveScopes.has(scope)) include(name, scope);
    }
    for (const book of [...preferences.books, ...preferences.pins.map((pin) => pin.book)]) include(book);
    return [...indexed].map(([name, scopes]) => ({ name, scopes: [...scopes], missing: Boolean(host.known && !available.has(name)) }))
        .sort((a, b) => Number(b.scopes.length > 0) - Number(a.scopes.length > 0) || a.name.localeCompare(b.name, 'zh-CN'));
}
