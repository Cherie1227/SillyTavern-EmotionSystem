import { reconcileMessageIdentities, sameTurnVariant } from './index.js';
import { sha256 } from './digest.js';

export const ARCHIVE_VERSION = 1;
const copy = value => value === undefined ? undefined : structuredClone(value);

function persistedIndex(index) {
    const entry = ({ messageId, anchor, variant, hidden }) => ({ messageId, anchor, variant, hidden });
    return { nextLocalId: index.nextLocalId, entries: index.entries.map(entry), unresolved: index.unresolved.map(entry) };
}

/** Prefixes include unanalysed floors so editing a user message invalidates a dependent answer. */
function prefixKeys(entries) {
    let key = '';
    return entries.map(entry => {
        key = sha256(JSON.stringify([key, entry.variant, entry.anchor.speakerId]));
        return key;
    });
}

function equalEntry(a, b) {
    return a?.messageId && sameTurnVariant(a.variant, b.variant);
}

/** Only checked frames on a complete causal chain are eligible for replay. */
export function alignArchive(stored, { messages, owner, currentUserId, rulesVersion }) {
    if (stored && (stored.version !== ARCHIVE_VERSION || !Array.isArray(stored.records)
        || !Array.isArray(stored.index?.entries))) throw new Error('archive-version-unsupported');
    const index = reconcileMessageIdentities(stored?.index, messages);
    const branch = Boolean(stored && stored.owner !== owner);
    const diagnostics = [];
    const prefix = prefixKeys(index.entries);
    let visibilityDigest = '';
    const visibility = index.entries.map((entry, floor) => {
        if (entry.hidden) visibilityDigest = sha256(JSON.stringify([visibilityDigest, floor]));
        return visibilityDigest;
    });
    let permitted;
    if (branch) {
        let n = 0;
        while (n < index.entries.length && n < stored.index.entries.length
            && equalEntry(index.entries[n], stored.index.entries[n])) n++;
        // A branch can select a known alternate swipe at its fork point.
        if (n === index.entries.length - 1 && index.entries[n]?.messageId
            && index.entries[n].messageId === stored.index.entries[n]?.messageId) n++;
        permitted = new Set(index.entries.slice(0, n).map(entry => entry.messageId));
        diagnostics.push({ code: 'archive-branch', inheritedFloors: n });
    }
    const surviving = new Set([...index.entries, ...index.unresolved].map(entry => entry.messageId));
    const rows = (stored?.records ?? []).filter(row => surviving.has(row.messageId) && (!branch || permitted.has(row.messageId)));
    const byMessage = new Map();
    for (const row of rows) {
        if (!byMessage.has(row.messageId)) byMessage.set(row.messageId, []);
        byMessage.get(row.messageId).push(row);
    }
    const active = [];
    const activePositions = [];
    const checked = [];
    let previousId = null;
    for (const [position, entry] of index.entries.entries()) {
        if (!entry.messageId) {
            diagnostics.push({ code: 'archive-ambiguous-message', position });
            continue;
        }
        const variants = byMessage.get(entry.messageId) ?? [];
        const applicable = variants.filter(row => row.prefix === prefix[position] && row.previousId === previousId
            && (row.reviewVisibility === undefined || row.reviewVisibility === visibility[position])
            && row.currentUserId === currentUserId && row.rulesVersion === rulesVersion
            && sameTurnVariant(row.variant, entry.variant));
        if (applicable.length === 1) {
            active.push(applicable[0]);
            activePositions.push(position);
            previousId = applicable[0].id;
        }
        for (const row of variants) {
            if (row === active.at(-1)) continue;
            checked.push({ row, position, status: sameTurnVariant(row.variant, entry.variant) ? 'check' : 'inactive' });
        }
    }
    if (checked.some(entry => entry.status === 'check')) diagnostics.push({ code: 'archive-predecessor-invalid' });
    if (rows.some(row => row.rulesVersion !== rulesVersion)) diagnostics.push({ code: 'archive-rules-unsupported' });
    if (!stored && messages.length) diagnostics.push({ code: 'archive-no-analysis-history' });
    if (index.deletedMessageIds.length) diagnostics.push({ code: 'archive-deleted', messageIds: index.deletedMessageIds });
    const nextIndex = persistedIndex(index);
    const indexChanged = !stored || branch || JSON.stringify(nextIndex) !== JSON.stringify(stored.index)
        || rows.length !== stored.records.length;
    return { index, prefix, visibility, active, activePositions, checked, diagnostics, indexChanged,
        archive: { version: ARCHIVE_VERSION, owner, revision: stored?.revision ?? 0,
            index: nextIndex, records: rows, ...(stored?.init && { init: stored.init }),
            ...(stored?.roster && { roster: stored.roster }),
            ...(stored?.head && active.at(-1)?.id === stored.head.id && { head: stored.head }) } };
}

function toBase64(bytes) {
    let raw = '';
    for (let i = 0; i < bytes.length; i += 16384) raw += String.fromCharCode(...bytes.subarray(i, i + 16384));
    return btoa(raw);
}

async function transform(bytes, stream) {
    return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}

async function pack(payload) {
    const json = JSON.stringify(payload);
    const bytes = await transform(new TextEncoder().encode(json), new CompressionStream('gzip'));
    const packed = { data: toBase64(bytes), digest: sha256(json) };
    await unpack(packed);
    return packed;
}

async function unpack(packed) {
    const compressed = Uint8Array.from(atob(packed.data), c => c.charCodeAt(0));
    const bytes = await transform(compressed, new DecompressionStream('gzip'));
    const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (sha256(json) !== packed.digest) throw new Error('archive-corrupt');
    return JSON.parse(json);
}

export async function readArchiveRecord(row) {
    const payload = row.packed ? await unpack(row.packed) : copy(row.payload);
    const id = sha256(JSON.stringify([row.prefix, row.variant.turnId, row.previousId,
        row.currentUserId, row.rulesVersion, payload.input]));
    if (id !== row.id || (row.summaryDigest !== undefined
        && (payload.summary === undefined || sha256(JSON.stringify(payload.summary)) !== row.summaryDigest))
        || (row.checkpoint && sha256(JSON.stringify(payload.checkpoint)) !== row.checkpointDigest)
        || ((payload.presentation !== undefined || row.presentationDigest !== undefined)
            && (!payload.presentation || sha256(JSON.stringify(payload.presentation)) !== row.presentationDigest))) {
        throw new Error('archive-corrupt');
    }
    return payload;
}

// A checkpoint's record ID commits to its input, rules, target, prefix and predecessor.
export async function replayArchive(active, reduce, head) {
    if (!active.length) return undefined;
    if (active.at(-1).id === head?.id && head.digest === sha256(JSON.stringify(head.state))) return copy(head.state);
    let index = active.length - 1;
    while (index >= 0 && !active[index].checkpoint) index--;
    let state = index < 0 ? undefined : (await readArchiveRecord(active[index])).checkpoint;
    for (const row of active.slice(index + 1)) state = await reduce(state, (await readArchiveRecord(row)).input);
    return state;
}

export async function appendArchive(aligned, { input, summary, state, presentation, currentUserId, rulesVersion, hotLimit, judgedAt }) {
    if (!Number.isSafeInteger(hotLimit) || hotLimit < 1) throw new Error('invalid-archive-window');
    const position = aligned.index.entries.length - 1;
    const entry = aligned.index.entries[position];
    if (!entry?.messageId) throw new Error('archive-ambiguous-message');
    const { variant, messageId } = entry;
    const prior = aligned.active.filter(row => row.messageId !== messageId);
    const previousId = prior.at(-1)?.id ?? null;
    const prefix = aligned.prefix[position];
    const id = sha256(JSON.stringify([prefix, variant.turnId, previousId, currentUserId, rulesVersion, input]));
    const checkpoint = (prior.length + 1) % hotLimit === 0;
    const payload = { input: copy(input), ...(summary !== undefined && { summary: copy(summary) }),
        ...(presentation && { presentation: copy(presentation) }),
        ...(checkpoint && { checkpoint: copy(state) }) };
    const stateDigest = sha256(JSON.stringify(state));
    const row = { id, messageId, variant, prefix, currentUserId, rulesVersion, previousId, checkpoint, payload,
        ...(Number.isFinite(judgedAt) && { judgedAt }),
        ...(input.frame?.bootstrapVersion && { reviewVisibility: aligned.visibility[position] }),
        ...(summary !== undefined && { summaryDigest: sha256(JSON.stringify(summary)) }),
        ...(presentation && { presentationDigest: sha256(JSON.stringify(presentation)) }),
        ...(checkpoint && { checkpointDigest: stateDigest }) };
    const records = aligned.archive.records.filter(old => !(sameTurnVariant(old.variant, variant) && old.prefix === prefix
        && old.currentUserId === currentUserId && old.rulesVersion === rulesVersion && old.previousId === previousId));
    records.push(row);
    const hotMessages = new Set(aligned.index.entries.slice(-hotLimit).map(item => item.messageId));
    const compacted = [];
    for (const item of records) {
        if (item.packed || hotMessages.has(item.messageId)) compacted.push(item);
        else {
            const { payload: oldPayload, ...metadata } = item;
            compacted.push({ ...metadata, packed: await pack(oldPayload) });
        }
    }
    return { ...aligned.archive, records: compacted, head: { id, state: copy(state), digest: stateDigest } };
}
