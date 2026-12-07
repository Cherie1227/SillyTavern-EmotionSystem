import { sha256 } from '../domain/history/digest.js';
import { p } from '../domain/params/index.js';
import { filterJudgeText } from '../input/filter.js';
import { readRelationshipStatus } from '../judge/relationship-status.js';
import { activeSwipeText } from './anchor.js';
import { readAnimaMemories } from './anima-memory.js';

function firstCurrentFloor(turn, chat) {
    const target = turn.targetMessageIndex;
    if (Array.isArray(turn.currentMessageIndices) && turn.currentMessageIndices.length) {
        return Math.min(...turn.currentMessageIndices, target);
    }
    if (turn.frame.current.some(row => row.isUser)) {
        // Older in-process callers may not have supplied currentMessageIndices.
        for (let floor = target - 1; floor >= (turn.guard?.first ?? 0); floor--) {
            const message = chat[floor];
            if (message && !message.is_system && !message.is_hidden && activeSwipeText(message).trim()) return floor;
        }
    }
    return target;
}

function projectHistoricalMessage(message, { preprocessRules, excludeVariableUpdates }) {
    if (!message || message.is_system || message.is_hidden) return null;
    // Historical macros may have a different value now. Reuse the user's text
    // projection and intentionally omit the live host macro resolver.
    const raw = activeSwipeText(message);
    const { text, privateSpans } = filterJudgeText(raw, { preprocessRules, excludeVariableUpdates });
    return text.trim() ? { raw, text, privateSpans } : null;
}

/** Manual cost preview needs character counts but never hashes or stores each floor. */
export function previewFullHistory(options) {
    const { context, turn } = options;
    const cutoff = firstCurrentFloor(turn, context.chat);
    const rows = [];
    for (let floor = 0; floor < cutoff; floor++) {
        const projected = projectHistoricalMessage(context.chat[floor], options);
        if (projected) rows.push({ text: projected.text });
    }
    return rows;
}

/** SillyTavern stores the historical persona avatar alongside user messages. */
export function historicalPersonaId(message) {
    if (!message?.is_user || typeof message.force_avatar !== 'string' || !message.force_avatar.trim()) return null;
    const avatar = message.force_avatar.trim();
    const origin = globalThis.location?.origin || 'http://sillytavern.local';
    try {
        const url = new URL(avatar, origin);
        if (url.origin !== origin) return null;
        let file;
        if (url.pathname === '/thumbnail' && url.searchParams.get('type') === 'persona') {
            file = url.searchParams.get('file');
        } else if (/^\/User(?:%20| )Avatars\/[^/]+$/iu.test(url.pathname) || !/[/:?#]/u.test(avatar)) {
            file = decodeURIComponent(url.pathname.split('/').at(-1));
        }
        return file && !/[/\\]/u.test(file) ? 'persona:' + file : null;
    } catch { return null; }
}

function conversationOwners(options) {
    const { chat } = options.context;
    const window = Math.max(1, Math.floor(Number(options.contextWindow) || p('P-INP-01')));
    const known = new Map();
    return floor => {
        const start = options.mode === 'full' ? 0 : Math.max(0, floor - window);
        let index = floor;
        let owner = null;
        for (; index >= start; index--) {
            if (known.has(index)) { owner = known.get(index); break; }
            const message = chat[index];
            if (message?.is_user) { owner = historicalPersonaId(message); break; }
        }
        // Read only the speaker metadata in the local window. If the window
        // starts in a long run of replies, ownership has not been established.
        if (index < start && start > 0) return undefined;
        for (let i = Math.max(index, 0); i <= floor; i++) known.set(i, owner);
        return owner;
    };
}

function historyRow(options, floor, ownerAt) {
    const { context, turn, resolveMessageId } = options;
    const message = context.chat[floor];
    const projected = projectHistoricalMessage(message, options);
    if (!projected) return null;
    const { raw, text } = projected;
    const frame = turn.frame;
    const speaker = String(message.name || (message.is_user ? '用户' : '角色'));
    const roles = (frame.knownTargets ?? frame.roles ?? []).filter(role =>
        message.original_avatar ? role.characterId === message.original_avatar
            : role.name === speaker || role.aliases?.includes(speaker));
    const owner = ownerAt(floor);
    const speakerId = message.is_user
        ? owner ?? (speaker === frame.currentUserName ? frame.currentUserId : null)
        : roles.length === 1 ? roles[0].characterId : null;
    const relationshipEligible = !frame.currentUserId?.startsWith('persona:') || owner === null || owner === frame.currentUserId;
    const swipe = message.swipe_id ?? Math.max(0, (message.swipes?.length ?? 1) - 1);
    const digest = sha256(JSON.stringify([floor, swipe, speaker, Boolean(message.is_user), speakerId, owner, relationshipEligible, raw, text]));
    const stableId = resolveMessageId?.(message, floor);
    const messageRef = typeof stableId === 'string' && stableId.trim() ? stableId : 'history_' + digest;
    return { messageRef, messageIndex: floor, speaker, isUser: Boolean(message.is_user), text,
        ...(projected.privateSpans && {privateSpans:projected.privateSpans}),
        ...(speakerId && { speakerId }), ...(!relationshipEligible && { relationshipEligible: false }), digest };
}

function rankedMemory(memory, options, cutoff) {
    const { frame } = options.turn;
    const names = [...new Set([frame.currentUserName, ...frame.roles.flatMap(role => [role.name, ...(role.aliases ?? [])])])]
        .filter(name => typeof name === 'string' && name.trim());
    const progress = options.context.chatMetadata ?? {};
    const lastFloor = progress.anima_last_summarized_id;
    const lastBatch = progress.anima_last_summarized_index;
    const ranked = [];
    for (const item of memory.items) {
        const mentions = names.filter(name => item.text.includes(name)).length;
        if (!mentions && names.length) continue;
        let { start, end } = item;
        if (start === undefined) {
            // The RAG database often has a batch ID but no message range. It
            // can locate a small search window, never an admissible floor by
            // itself. Only a matching phrase in actual allowed text is used.
            const batch = Number(item.batch);
            if (!Number.isSafeInteger(lastFloor) || lastFloor >= cutoff || lastFloor < 0
                || !Number.isSafeInteger(lastBatch) || lastBatch < 1
                || !Number.isSafeInteger(batch) || batch < 1 || batch > lastBatch) continue;
            start = Math.floor((batch - 1) * (lastFloor + 1) / lastBatch);
            end = Math.floor(batch * (lastFloor + 1) / lastBatch) - 1;
        }
        if (start < 0 || end < start || end >= cutoff) continue;
        ranked.push({ item, start, end, mentions });
    }
    ranked.sort((a, b) => b.mentions - a.mentions || Number(b.item.start !== undefined) - Number(a.item.start !== undefined)
        || b.end - a.end);
    return ranked;
}

function archiveHints(ranked, contextFloors, slots) {
    const recent = new Set(contextFloors);
    const hints = new Map();
    // Bound older raw-body reads to one additional configured window. Take
    // candidates round-robin so a single long summary cannot consume it all.
    for (let distance = 0; distance < slots && hints.size < slots; distance++) {
        for (const candidate of ranked) {
            const floor = candidate.end - distance;
            if (floor < candidate.start || recent.has(floor)) continue;
            if (!hints.has(floor) && hints.size >= slots) continue;
            const items = hints.get(floor) ?? [];
            items.push(candidate.item);
            hints.set(floor, items);
        }
    }
    return hints;
}

function verifiedFacts(frame, history, ranked, collection) {
    const actor = frame.roles.length === 1 ? frame.roles[0] : null;
    if (!actor || !frame.currentUserId || !frame.currentUserName || !collection || !actor.modules?.includes('relationship')) return [];
    const matched = new Map();
    for (const row of history) {
        if (row.isUser || row.relationshipEligible === false || actor.characterId !== row.speakerId) continue;
        const relevant = ranked.filter(hint => hint.start <= row.messageIndex && hint.end >= row.messageIndex);
        if (!relevant.length) continue;
        for (const sentence of row.text.match(/[^。！？!?\n]+(?:[。！？!?]+|$)/gu) ?? []) {
            const text = sentence.trim();
            if (!text || !text.includes(frame.currentUserName)
                || ![actor.name, ...(actor.aliases ?? [])].some(name => name && text.includes(name))) continue;
            const candidates = relevant.filter(({ item }) => item.id && item.text.includes(text));
            if (!candidates.length) continue;
            const other = (frame.knownTargets ?? []).some(role => role.characterId !== actor.characterId
                && role.characterId !== frame.currentUserId && [role.name, ...(role.aliases ?? [])].some(n => n && text.includes(n)));
            if (other) continue;
            // Selectable history concerns the actor-player relationship. Use the
            // same owner/direction parser as the relationship panel, on this
            // full unedited source sentence with no card or neighboring input.
            const assessment = readRelationshipStatus({ ...frame, bootstrapHistory: [], roles: [{
                ...actor, materials: [], relationshipMaterials: [],
            }], current: [{ ...row, text }] }, actor.characterId);
            if (!assessment?.states?.some(state => state.source === 'current')) continue;
            for (const { item } of candidates) {
                const key = JSON.stringify([item.id, text]);
                if (matched.has(key) && matched.get(key)?.messageIndex !== row.messageIndex) matched.set(key, null);
                else if (!matched.has(key)) matched.set(key, { characterId: actor.characterId, targetId: frame.currentUserId,
                    collection, sliceId: item.id, messageIndex: row.messageIndex, messageRef: row.messageRef, text });
            }
        }
    }
    return [...matched.values()].filter(Boolean);
}

function localMatch(summary, body, frame) {
    const actorNames = frame.roles.flatMap(role => [role.name, ...(role.aliases ?? [])]).filter(Boolean);
    if (frame.currentUserName && body.split(/[。！？!?\n]/u).some(sentence => sentence.trim()
        && sentence.includes(frame.currentUserName) && actorNames.some(name => sentence.includes(name))
        && summary.includes(sentence.trim()))) return true;
    // This is a locator only. Removing names prevents attribution of an
    // unrelated person's act just because both characters occur in the scene.
    let needle = summary;
    for (const name of [frame.currentUserName, ...actorNames]) {
        if (name) needle = needle.replaceAll(name, ' ');
    }
    const bodyText = body.normalize('NFKC').toLocaleLowerCase();
    const segments = needle.normalize('NFKC').toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    return segments.some(segment => {
        for (let i = 0; i + 5 <= segment.length; i++) {
            if (bodyText.includes(segment.slice(i, i + 5))) return true;
        }
        return false;
    });
}

function signature(row) {
    return row ? [row.messageIndex, row.messageRef, row.digest] : null;
}

/** Build verified baseline-only evidence. Neither Anima prose nor estimates are returned as evidence. */
export function collectBootstrapHistory(options, memory = { status: 'disabled', items: [] }) {
    const { context, turn, signal } = options;
    const mode = options.mode === 'fromNow' ? 'current' : ['current', 'full'].includes(options.mode) ? options.mode : 'quick';
    const cutoff = firstCurrentFloor(turn, context.chat);
    const contextFloors = turn.frame.context.map(row => row.messageIndex).filter(i => i >= 0 && i < cutoff);
    const slots = Math.max(1, Math.floor(Number(options.contextWindow) || p('P-INP-01')));
    const ranked = mode === 'quick' && options.useAnima && memory.items.length ? rankedMemory(memory, options, cutoff) : [];
    const hints = archiveHints(ranked, contextFloors, slots);
    const floors = mode === 'full' ? Array.from({ length: cutoff }, (_, i) => i)
        : mode === 'quick' ? [...new Set([...contextFloors, ...hints.keys()])].sort((a, b) => a - b) : [];
    const history = [];
    const examined = [];
    const matchedFloors = [];
    const matchedSlices = [];
    const ownerAt = conversationOwners(options);
    for (const floor of floors) {
        signal?.throwIfAborted();
        const row = historyRow(options, floor, ownerAt);
        examined.push(signature(row));
        if (!row) continue;
        const candidates = hints.get(floor);
        if (candidates) {
            const matches = candidates.filter(item => localMatch(item.text, row.text, turn.frame));
            if (!matches.length) continue;
            matchedFloors.push(floor);
            matchedSlices.push({ floor, ids: [...new Set(matches.map(item => item.id || sha256(item.text)))] });
        }
        const { digest, ...source } = row;
        history.push(source);
    }
    return {
        history,
        animaFacts: ranked.length ? verifiedFacts(turn.frame, history, ranked,
            memory.collection ?? (memory.source === 'chapters' ? 'chat:' + context.chatId : null)) : [],
        coverage: { mode, cutoff, floors: history.map(row => row.messageIndex),
            anima: { status: memory.status, source: memory.source ?? null,
                items: memory.items.length, matchedFloors, matchedSlices } },
        guard: { floors, digest: sha256(JSON.stringify(examined)) },
    };
}

/** Use with the host chat guard before committing an asynchronous result. */
export function isBootstrapHistoryCurrent(result, options) {
    if (!result?.guard || !options.context?.chat || !options.turn?.frame) return false;
    if (firstCurrentFloor(options.turn, options.context.chat) !== result.coverage.cutoff) return false;
    const ownerAt = conversationOwners(options);
    const current = result.guard.floors.map(floor => signature(historyRow(options, floor, ownerAt)));
    return sha256(JSON.stringify(current)) === result.guard.digest;
}

export async function readBootstrapHistory(options) {
    options.signal?.throwIfAborted();
    if (!options.useAnima || ['current', 'fromNow', 'full'].includes(options.mode)) return collectBootstrapHistory(options);
    const memory = await readAnimaMemories(options);
    return collectBootstrapHistory(options, memory);
}

export async function listAnimaBackgrounds(options) {
    const result = await readBootstrapHistory({ ...options, mode: 'quick', useAnima: true });
    return result.animaFacts;
}

export function matchesAnimaBackground(fact, sourceBundle) {
    if (!fact) return false;
    return sourceBundle?.animaFacts?.some(option => [
        'characterId','targetId','collection','sliceId','messageIndex','messageRef','text',
    ].every(key => fact[key] === option[key])) ?? false;
}
