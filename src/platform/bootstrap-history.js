import { indexMentions } from '../domain/roles/mentions.js';
import { sha256 } from '../domain/history/digest.js';
import { p } from '../domain/params/index.js';
import { filterJudgeText } from '../input/filter.js';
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

function signature(row) {
    return row ? [row.messageIndex, row.messageRef, row.digest] : null;
}

// Persona metadata is available even on hidden floors. Track conflicting ownership
// without using historical message bodies or inferring a persona from a nickname.
function slicePlayerScope(context,turn,cutoff) {
    const foreign = [0];
    let owner = null;
    for (let index=0; index<cutoff; index++) {
        const msg = context.chat[index];
        if (msg?.is_user) owner = historicalPersonaId(msg);
        foreign.push(foreign[index] + Number(Boolean(owner && owner !== turn.frame.currentUserId)));
    }
    return foreign;
}

function sliceHistory(options, memory, cutoff) {
    const { context, turn } = options;
    const last = context.chatMetadata?.anima_last_summarized_id;
    const lastBatch = context.chatMetadata?.anima_last_summarized_index;
    const collection = memory.collection ?? ('chat:' + context.chatId);
    const scope = slicePlayerScope(context,turn,cutoff);
    const mentions = indexMentions(turn.frame);
    const history = [];
    for (const item of memory.items) {
        options.signal?.throwIfAborted();
        const batch = Number(item.batch);
        // Unranged slices have no reliable individual floor number. A verified
        // collection high-water mark can establish that the whole batch is earlier.
        const dated = Number.isSafeInteger(item.end);
        if (dated ? item.end >= cutoff : !(Number.isSafeInteger(last) && last >= 0 && last < cutoff
            && (!Number.isSafeInteger(lastBatch) || !Number.isFinite(batch) || batch <= lastBatch))) continue;
        const { text, privateSpans } = filterJudgeText(item.text, {
            preprocessRules: options.preprocessRules, excludeVariableUpdates: options.excludeVariableUpdates,
        });
        if (!text) continue;
        const messageRef = 'anima_' + sha256(JSON.stringify([context.chatId, collection, item.id, item.batch ?? null, item.text]));
        const actors = mentions(text);
        actors.delete(turn.frame.currentUserId);
        const subject = actors.size === 1 && turn.frame.roles.find(role => actors.has(role.characterId));
        history.push({ sourceKind: 'animaSlice', collection, sliceId: item.id || messageRef, messageRef,
            messageIndex: dated ? item.end : last, ...(dated && { startFloor: item.start, endFloor: item.end }),
            ...(Number.isFinite(batch) && { batch }), speaker: 'Anima', isUser: false, text,
            ...(privateSpans && {privateSpans}),
            ...(subject && {subjectId: subject.characterId}),
            ...(scope[(dated ? item.end : last)+1] !== scope[dated ? item.start : 0] ? {relationshipEligible:false} : {}) });
    }
    history.sort((a,b) => a.messageIndex - b.messageIndex || (a.batch ?? 0) - (b.batch ?? 0));
    const actor = turn.frame.roles.length === 1 && turn.frame.roles[0];
    const animaFacts = actor?.modules.includes('relationship') ? history
        .filter(row => row.relationshipEligible !== false && row.subjectId === actor.characterId && turn.frame.currentUserName && mentions(row.text).has(turn.frame.currentUserId))
        .map(row => ({characterId: actor.characterId, targetId: turn.frame.currentUserId, collection,
            sliceId: row.sliceId, messageRef: row.messageRef, messageIndex: row.messageIndex, text: row.text,
            ...(row.startFloor !== undefined && { startFloor: row.startFloor, endFloor: row.endFloor })})) : [];
    return { history, animaFacts, coverage: {mode:'anima', cutoff, floors:[],
        anima:{status:memory.status, source:memory.source ?? null, items:memory.items.length, accepted:history.length, ...(memory.conflicts && {conflicts:memory.conflicts})}},
        guard:{ chatId:context.chatId, collection, summarized:last, batch:lastBatch, personaScope:sha256(JSON.stringify(scope)) } };
}

export function collectBootstrapHistory(options, memory = {status:'disabled', items:[]}) {
    const {context, turn} = options;
    const mode = ['current', 'fromNow'].includes(options.mode) ? 'current' : options.mode === 'full' ? 'full' : 'quick';
    const cutoff = firstCurrentFloor(turn, context.chat);
    if (mode === 'quick' && options.useAnima) return sliceHistory(options, memory, cutoff);
    const floors = mode === 'full' ? Array.from({ length: cutoff }, (_, i) => i)
        : mode === 'quick' ? turn.frame.context.map(row => row.messageIndex).filter(i => i >= 0 && i < cutoff) : [];
    const ownerAt = conversationOwners(options);
    const rows = floors.map(floor => { options.signal?.throwIfAborted(); return historyRow(options,floor,ownerAt); });
    const history = rows.filter(Boolean).map(({digest,...row}) => row);
    return { history, animaFacts: [], coverage:{mode,cutoff,floors:history.map(row => row.messageIndex),
        anima:{status:'disabled',source:null,items:0}}, guard:{floors,digest:sha256(JSON.stringify(rows.map(signature)))} };
}

/** Use with the host chat guard before committing an asynchronous result. */
export function isBootstrapHistoryCurrent(result, options) {
    if (!result?.guard || !options.context?.chat || !options.turn?.frame) return false;
    if (firstCurrentFloor(options.turn, options.context.chat) !== result.coverage.cutoff) return false;
    if (result.coverage.mode === 'anima') return result.guard.chatId === options.context.chatId
        && result.guard.summarized === options.context.chatMetadata?.anima_last_summarized_id
        && result.guard.batch === options.context.chatMetadata?.anima_last_summarized_index
        && result.guard.personaScope === sha256(JSON.stringify(slicePlayerScope(options.context,options.turn,result.coverage.cutoff)))
        && (result.guard.collection === 'chat:' + options.context.chatId
            || options.context.chatMetadata?.anima_rag_active_files?.includes(result.guard.collection) === true);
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

export function markAnimaBackgrounds(bundle, selection, currentUserId) {
    if (!selection || selection.targetId !== currentUserId || !Array.isArray(selection.refs) ||
        !selection.refs.length || bundle?.coverage?.mode !== 'anima') return bundle?.history ?? [];
    const refs = new Set(selection.refs);
    const matches = new Set((bundle.animaFacts ?? []).filter(fact => fact.targetId === currentUserId &&
        fact.characterId === selection.characterId && refs.has(fact.messageRef)).map(fact => fact.messageRef));
    return bundle.history.map(row => matches.has(row.messageRef)
        ? { ...row, relationshipBackgroundFor: selection.characterId } : row);
}
