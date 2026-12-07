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
    if (!helper?.getChatWorldbookName || !helper.getWorldbook) return [];
    const book = await helper.getChatWorldbookName('current');
    if (!book) return [];
    const entries = await helper.getWorldbook(book);
    const rows = [];
    for (const entry of entries ?? []) {
        if (entry?.extra?.createdBy !== 'anima_summary' || !Array.isArray(entry.extra.history)) continue;
        const blocks = new Map();
        for (const match of String(entry.content ?? '').matchAll(/<(\d+(?:_\d+)?)>([\s\S]*?)<\/\1>/gu)) {
            blocks.set(match[1], match[2]);
        }
        for (const item of entry.extra.history) {
            const id = String(item?.unique_id ?? item?.index ?? '');
            if (chatFile(item?.source_file) !== chatFile(context.chatId) || !blocks.has(id)) continue;
            rows.push({ ...item, index: id, text: blocks.get(id) });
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
        if (!response.ok || !response.body) return null;
        if (Number(response.headers.get('content-length')) > MAX_TRANSFER) {
            await response.body.cancel();
            throw new RangeError('anima-memory-size');
        }
        return limitedBytes(response.body, MAX_TRANSFER, signal);
    }
    const json = await post('/bm25/export_single', { libName: collection });
    if (json) {
        const pack = JSON.parse(decoder.decode(json));
        const docs = pack?.success === true && pack.data?.storedFields;
        if (docs && typeof docs === 'object') {
            const rows = Object.values(docs).filter(row => typeof row?.text === 'string' && row.text.trim());
            if (rows.length) return { rows, source: 'bm25' };
        }
    }
    const zip = await post('/export_collection', { collectionId: collection });
    return zip ? { rows: await vectorRecords(zip, signal), source: 'vector' } : { rows: [], source: null };
}

/** Reads summary candidates, without executing Anima or altering either extension's archive. */
export async function readAnimaMemories({ context, collectionId, signal, fetchImpl = globalThis.fetch,
    tavernHelper = globalThis.TavernHelper }) {
    const collection = currentCollection(context, collectionId);
    const chatId = chatFile(context.chatId);
    if (!chatId) return { status: 'unavailable', items: [], collection: null };
    signal?.throwIfAborted();
    // Chapter ranges locate historical floors; the recall container is never read.
    const [book, db] = await cancellableRead(Promise.allSettled([
        readChapters(tavernHelper, context),
        collection && fetchImpl ? readCollection(context, collection, fetchImpl, signal) : null,
    ]), signal);
    signal?.throwIfAborted();
    const chapters = book.status === 'fulfilled' ? book.value : [];
    const database = db.status === 'fulfilled' ? db.value : null;
    const candidates = new Map();
    for (const row of [...(database?.rows ?? []), ...chapters]) {
        if (typeof row?.text !== 'string' || !row.text.trim()) continue;
        if (row.doc_name || (row._source_db && row._source_db !== collection)) continue;
        if (row.source_file && chatFile(row.source_file) !== chatId) continue;
        const text = row.text.trim();
        if (row.range_start !== undefined || row.range_end !== undefined) {
            if (!limits(row.range_start, row.range_end)) {
                if (candidates.get(text)?.start === undefined) candidates.delete(text);
                continue;
            }
        }
        const item = { text, batch: row.batch_id, id: String(row.index ?? row.id ?? ''),
            ...(limits(row.range_start, row.range_end) && { start: row.range_start, end: row.range_end }) };
        if (item.start !== undefined || !candidates.has(text)) candidates.set(text, item);
    }
    const items = [...candidates.values()];
    const exceeded = db.status === 'rejected' && db.reason?.message === 'anima-memory-size';
    const status = items.length ? 'available' : exceeded ? 'tooLarge' : 'unavailable';
    return { status, items, collection, source: database?.source ?? (chapters.length ? 'chapters' : null) };
}
