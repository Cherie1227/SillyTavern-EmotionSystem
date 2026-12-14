// Anima 3.3.6 and anima-rag store chat summaries separately from the temporary
// recall container. Both export routes read existing files without creating an index.
const ROOT = '/api/plugins/anima-rag';
const MAX_TRANSFER = 16 * 1024 * 1024;
const MAX_INFLATED = 32 * 1024 * 1024;
const decoder = new TextDecoder();

function chatFile(value) {
    return typeof value === 'string' ? value.replace(/\.jsonl?$/iu, '') : '';
}

function sanitizeId(name) {
    return name.replace(/[^a-zA-Z0-9@._\-\u4e00-\u9fa5]/gu, '_');
}

function currentCollection(context, selectedId) {
    const chatId = chatFile(context.chatId);
    const bound = context.chatMetadata?.anima_rag_active_files;
    if (!chatId || !Array.isArray(bound)) return null;
    const character = context.characters?.[context.characterId]?.name ?? context.name2;
    const filename = sanitizeId(chatId);
    const characterName = typeof character === 'string' ? sanitizeId(character) : '';
    const smartId = characterName && /^\d{4}/u.test(filename) && !filename.startsWith(characterName)
        ? characterName + '_' + filename : filename;
    // The active list may also contain libraries from other chats. Only use
    // an explicitly bound library whose upstream identity matches this chat.
    if (selectedId !== undefined && selectedId !== smartId) return null;
    return smartId && !/^\.+$/u.test(smartId) && bound.includes(smartId) ? smartId : null;
}

async function limitedBytes(stream, limit, signal) {
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;
    try {
        for (;;) {
            signal?.throwIfAborted();
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > limit) throw new RangeError('anima-memory-size');
            chunks.push(value);
        }
    } catch (error) {
        await reader.cancel().catch(() => {});
        throw error;
    } finally {
        reader.releaseLock();
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return bytes;
}

// Read only root-level JSON referenced by an AdmZip export's Vectra index.
// Never extract files to disk or treat leftover/deleted metadata as an entry.
async function vectorRecords(bytes, signal) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const word = index => view.getUint16(index, true);
    const dword = index => view.getUint32(index, true);
    let end = bytes.length - 22;
    const earliest = Math.max(0, end - 65535);
    while (end >= earliest && !(dword(end) === 0x06054b50 && end + 22 + word(end + 20) === bytes.length)) end--;
    if (end < earliest || word(end + 4) || word(end + 6)) throw new Error('anima-memory-zip');
    const files = new Map();
    let cursor = dword(end + 16);
    for (let i = 0; i < word(end + 10); i++) {
        if (dword(cursor) !== 0x02014b50) throw new Error('anima-memory-directory');
        const nameSize = word(cursor + 28);
        const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameSize));
        if (/^[^/\\]+\.json$/iu.test(name)) {
            if (files.has(name)) throw new Error('anima-memory-duplicate');
            files.set(name, { method: word(cursor + 10), size: dword(cursor + 20),
                length: dword(cursor + 24), start: dword(cursor + 42) });
        }
        cursor += 46 + nameSize + word(cursor + 30) + word(cursor + 32);
    }
    let remaining = MAX_INFLATED;
    async function readJson(name) {
        const file = files.get(name);
        if (!file) return null;
        if (file.length > remaining) throw new RangeError('anima-memory-size');
        if (dword(file.start) !== 0x04034b50) throw new Error('anima-memory-entry');
        const dataStart = file.start + 30 + word(file.start + 26) + word(file.start + 28);
        if (dataStart + file.size > bytes.length) throw new Error('anima-memory-length');
        let data = bytes.subarray(dataStart, dataStart + file.size);
        if (file.method === 8) {
            const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
            data = await limitedBytes(stream, file.length, signal);
        } else if (file.method !== 0) throw new Error('anima-memory-compression');
        if (data.length !== file.length) throw new Error('anima-memory-length');
        remaining -= data.length;
        return JSON.parse(decoder.decode(data));
    }
    const index = await readJson('index.json');
    if (!Array.isArray(index?.items)) throw new Error('anima-memory-index');
    const rows = [];
    for (const item of index.items) {
        signal?.throwIfAborted();
        if (!item || typeof item.id !== 'string') continue;
        const record = item.metadata?.text ? item.metadata : await readJson(item.metadataFile ?? item.id + '.json');
        const metadata = record?.metadata ?? record;
        if (metadata) rows.push({ ...metadata, id: item.id });
    }
    return rows;
}

function limits(start, end) {
    return Number.isSafeInteger(start) && start >= 0 && Number.isSafeInteger(end) && end >= start && end > 0;
}

function cancellableRead(task, signal) {
    if (!signal) return task;
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        task.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
}

async function readChapters(helper, context) {
    const boundBook = context.chatMetadata?.world_info;
    let entries;
    if (typeof boundBook === 'string' && boundBook.trim() && typeof context.loadWorldInfo === 'function') {
        const material = await context.loadWorldInfo(boundBook);
        if (!material?.entries || typeof material.entries !== 'object') throw new Error('anima-worldbook-unavailable');
        entries = Object.values(material.entries);
    } else if (helper?.getChatWorldbookName && helper.getWorldbook) {
        const book = boundBook || await helper.getChatWorldbookName('current');
        if (book) entries = await helper.getWorldbook(book);
    }
    const rows = [];
    for (const entry of entries ?? []) {
        const metadata = [entry?.extra, entry?.extensions].find(extra => extra?.createdBy === 'anima_summary'
            && Array.isArray(extra.history));
        if (!metadata) continue;
        const blocks = new Map();
        for (const match of String(entry.content ?? '').matchAll(/<(\d+(?:_\d+)?)>([\s\S]*?)<\/\1>/gu)) {
            if (!blocks.has(match[1])) blocks.set(match[1], new Set());
            blocks.get(match[1]).add(match[2].trim());
        }
        for (const item of metadata.history) {
            const id = String(item?.unique_id ?? item?.index ?? '');
            if (chatFile(item?.source_file) !== chatFile(context.chatId) || !blocks.has(id)) continue;
            for (const text of blocks.get(id)) rows.push({ ...item, index: id, text });
        }
    }
    return rows;
}

async function readCollection(context, collection, fetchImpl, signal) {
    async function post(path, payload) {
        const headers = new Headers(context.getRequestHeaders?.());
        headers.set('Content-Type', 'application/json');
        const response = await fetchImpl(ROOT + path, { method: 'POST', credentials: 'same-origin',
            cache: 'no-store', redirect: 'error', headers, signal, body: JSON.stringify(payload) });
        if ([404,405].includes(response.status)) return null;
        if (!response.ok || !response.body) throw new Error('anima-memory-export');
        if (Number(response.headers.get('content-length')) > MAX_TRANSFER) {
            await response.body.cancel();
            throw new RangeError('anima-memory-size');
        }
        return limitedBytes(response.body, MAX_TRANSFER, signal);
    }
    // The two indexes can have different coverage after a migration or partial indexing.
    const [lexical, vector] = await Promise.allSettled([
        post('/bm25/export_single', {libName: collection}).then(bytes => {
            if (!bytes) return [];
            const pack = JSON.parse(decoder.decode(bytes));
            return pack.success && pack.data?.storedFields ? Object.values(pack.data.storedFields) : [];
        }),
        post('/export_collection', {collectionId: collection}).then(bytes => bytes ? vectorRecords(bytes,signal) : []),
    ]);
    signal?.throwIfAborted();
    const lex = lexical.status === 'fulfilled' ? lexical.value : [];
    const vec = vector.status === 'fulfilled' ? vector.value : [];
    const failed = [lexical, vector].find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
    return {rows:[...lex,...vec], source:lex.length ? vec.length ? 'bm25+vector' : 'bm25' : vec.length ? 'vector' : null};
}

/** Reads summary candidates, without executing Anima or altering either extension's archive. */
export async function readAnimaMemories({ context, collectionId, signal, fetchImpl = globalThis.fetch,
    tavernHelper = globalThis.TavernHelper }) {
    const collection = currentCollection(context, collectionId);
    const chatId = chatFile(context.chatId);
    if (!chatId) return { status: 'unavailable', items: [], collection: null };
    signal?.throwIfAborted();
    // Persisted summary chapters and search indexes are independent of per-turn recall.
    const [book, db] = await cancellableRead(Promise.allSettled([
        readChapters(tavernHelper, context),
        collection && fetchImpl ? readCollection(context, collection, fetchImpl, signal) : null,
    ]), signal);
    signal?.throwIfAborted();
    const chapters = book.status === 'fulfilled' ? book.value : [];
    const database = db.status === 'fulfilled' ? db.value : null;
    if (db.status === 'rejected' || book.status === 'rejected') {
        const oversized = db.status === 'rejected' && db.reason?.message === 'anima-memory-size';
        return {status:oversized ? 'tooLarge' : 'incomplete',items:[],collection};
    }
    const candidates = new Map();
    const conflicts = new Set();
    for (const row of [...(database?.rows ?? []), ...chapters]) {
        if (typeof row?.text !== 'string' || !row.text.trim()) continue;
        if (row.doc_name || (row._source_db && row._source_db !== collection)) continue;
        if (row.source_file && chatFile(row.source_file) !== chatId) continue;
        const text = row.text.trim();
        const batch = row.batch_id;
        const rawId = row.unique_id ?? row.index ?? row.id ?? '';
        const key = JSON.stringify([String(batch ?? String(rawId).split('_')[0]), rawId === '' ? text : String(rawId)]);
        if (row.range_start !== undefined || row.range_end !== undefined) {
            if (!limits(row.range_start, row.range_end)) {
                if (candidates.get(key)?.start === undefined) candidates.delete(key);
                continue;
            }
        }
        const item = { text, batch, id: String(rawId),
            ...(limits(row.range_start, row.range_end) && { start: row.range_start, end: row.range_end }) };
        const prior = candidates.get(key);
        if (prior && (prior.text !== text || (prior.start !== undefined && item.start !== undefined
            && (prior.start !== item.start || prior.end !== item.end)))) conflicts.add(key);
        if (!prior || item.start !== undefined) candidates.set(key, item);
    }
    for (const key of conflicts) candidates.delete(key);
    const items = [...candidates.values()];
    const status = items.length ? 'available' : 'unavailable';
    return { status, items, collection, conflicts:conflicts.size, source: database?.source ?? (chapters.length ? 'chapters' : null) };
}
