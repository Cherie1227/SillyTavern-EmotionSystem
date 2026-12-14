import { sha256 } from '../domain/history/digest.js';
import { activeSwipeText } from './anchor.js';

const ENTRY = '[ANIMA_Chat_History_Container]';
const STORE = 'emotion_system_anima_recall';
const VARIANT_STORE = 'emotion_system_anima_recall_variant';
const scope = ctx => JSON.stringify([ctx.chatId,ctx.groupId ?? null,ctx.characterId ?? null]);
const swipe = msg => Number.isInteger(msg.swipe_id) ? msg.swipe_id : Math.max(0,(msg.swipes?.length ?? 1)-1);
const normalized = value => value.replace(/\s+/gu, ' ').trim();
const templateValue = /^\{\{(?:chatHistory|rag|recent_history)\}\}$/iu;

function storedRecall(message, slot) {
    const active = message.extra?.[VARIANT_STORE];
    return message.swipe_info?.[slot]?.extra?.[VARIANT_STORE]
        ?? (active?.slot === slot ? active : message.extra?.[STORE]?.[slot]);
}

function saveRecall(message, item) {
    message.extra ??= {};
    if (message.extra[STORE]) delete message.extra[STORE][item.slot];
    message.extra[VARIANT_STORE] = item;
    const variant = message.swipe_info?.[item.slot];
    if (variant) {
        variant.extra ??= {};
        variant.extra[VARIANT_STORE] = item;
    }
}

function splitTemplate(content, template) {
    const fields = [...template.matchAll(/\{\{(chatHistory|rag|recent_history)\}\}/giu)];
    if (!fields.length) return null;
    // Match fixed template literals. Ambiguous separators cannot assign bytes to a field.
    let pos = 0, templateEnd = 0;
    const result = {};
    for (let i=0; i<fields.length; i++) {
        const field = fields[i];
        const prefix = template.slice(templateEnd, field.index);
        if (!content.startsWith(prefix,pos)) return null;
        pos += prefix.length;
        templateEnd = field.index + field[0].length;
        const suffix = template.slice(templateEnd,fields[i+1]?.index);
        let end;
        if (i === fields.length - 1) {
            if (!content.endsWith(suffix)) return null;
            end = content.length - suffix.length;
        } else {
            if (!suffix) return null;
            end = content.indexOf(suffix,pos);
            if (end < 0 || content.indexOf(suffix,end+suffix.length) !== -1) return null;
        }
        if (end < pos) return null;
        const value = content.slice(pos,end).trim();
        if (value && !templateValue.test(value)) {
            const key = field[1].toLowerCase() === 'recent_history' ? 'immediateHistory' : 'recalledMemories';
            if (result[key] && result[key] !== value) return null;
            result[key] = value;
        }
        pos = end;
    }
    return result;
}

function taggedRecall(content) {
    const result = {};
    for (const hit of content.matchAll(/<(recalledMemories|immediateHistory)\s*>([\s\S]*?)<\/\1\s*>/giu)) {
        const key = hit[1].toLowerCase() === 'immediatehistory' ? 'immediateHistory' : 'recalledMemories';
        const text = hit[2].replace(/^\s*\[IMPORTANT:[^\]]*\]\s*/iu,'').trim();
        if (text && !templateValue.test(text)) {
            if (result[key] && result[key] !== text) return null;
            result[key] = text;
        }
    }
    return Object.keys(result).length ? result : null;
}

function extractRecall(content, ctx) {
    if (typeof content !== 'string' || !content.trim()) return null;
    const global = ctx.extensionSettings?.anima_memory_system?.rag;
    const card = ctx.characters?.[ctx.characterId]?.data?.extensions?.anima_rag_settings;
    const template = (card?.injection_settings ?? global?.injection_settings)?.template;
    if (typeof template === 'string' && template.trim()) {
        const parts = splitTemplate(content.replace(/\r\n?/gu,'\n'),template.replace(/\r\n?/gu,'\n'));
        if (parts && Object.keys(parts).length) return parts;
        if (parts) return null;
    }
    return taggedRecall(content) ?? ((!template
        && !/\{\{(?:chatHistory|rag|recent_history)\}\}|<\/?(?:recalledMemories|immediateHistory)\b/iu.test(content))
        ? { recalledMemories: content.trim() } : null);
}

function promptStrings(text) {
    if (typeof text === 'string') return [normalized(text)];
    if (!Array.isArray(text)) return [];
    return text.flatMap(row => {
        if (typeof row?.content === 'string') return [normalized(row.content)];
        if (!Array.isArray(row?.content)) return [];
        return row.content.filter(part => part?.type === 'text' && typeof part.text === 'string')
            .map(part => normalized(part.text));
    });
}

/** Observe the host-selected entry without changing or requesting host generation. */
export function createRecallCapture(getContext,getPlayer) {
    let pending = null;
    const matches = (request, ctx) => request && request.metadata === ctx.chatMetadata && request.scope === scope(ctx);
    return {
        async start(type, signal) {
            const ctx = getContext();
            const request = {scope:scope(ctx), metadata:ctx.chatMetadata, type, signal};
            pending = request;
            request.player = await getPlayer();
        },
        clear() { pending = null; },
        quietStarted() {
            if (!pending?.delivered) pending = null;
            else pending.ignorePrompts = true;
        },
        activated(entries) {
            const ctx = getContext();
            if (!pending || pending.ignorePrompts || !matches(pending, ctx)) return;
            const book = ctx.chatMetadata?.world_info;
            const owned = book && Array.isArray(entries) ? entries.filter(entry =>
                entry?.world === book && (entry.comment ?? entry.name) === ENTRY) : [];
            pending.entry = owned.length === 1 ? owned[0].content : null;
            pending.content = extractRecall(pending.entry, ctx);
        },
        promptReady(text, dryRun) {
            const ctx = getContext();
            if (!pending || pending.ignorePrompts || dryRun || !matches(pending, ctx)) return;
            // Only the last non-preview prompt can supply this reply's snapshot.
            pending.delivered = null;
            if (!pending.content) return;
            const parts = promptStrings(text);
            const original = normalized(pending.entry);
            // Entries removed by prompt rules or budget still appear in WORLD_INFO_ACTIVATED.
            pending.delivered = parts.some(part => part.includes(original)) ? pending.content : null;
            if (!pending.delivered) {
                const fields = Object.entries(pending.content).filter(([key, value]) => parts.some(part => {
                    const fragment = taggedRecall(part)?.[key];
                    return fragment && normalized(fragment) === normalized(value);
                }));
                if (fields.length) pending.delivered = Object.fromEntries(fields);
            }
            pending.expectedIndex = ['swipe', 'continue'].includes(pending.type) ? ctx.chat.length - 1 : ctx.chat.length;
        },
        finish(index, type) {
            const ctx = getContext(), request = pending;
            pending = null;
            const message = ctx.chat[index];
            if (!request || !matches(request, ctx) || request.signal?.aborted || type === 'first_message'
                || !request.player || !message || message.is_user || message.is_system || message.is_hidden) return;
            const slot = swipe(message);
            const variant = message.swipe_info?.[slot];
            if (!request.delivered || request.expectedIndex !== index) {
                if (message.extra?.[STORE]) delete message.extra[STORE][slot];
                if (message.extra) delete message.extra[VARIANT_STORE];
                if (variant?.extra?.[STORE]) delete variant.extra[STORE][slot];
                if (variant?.extra) delete variant.extra[VARIANT_STORE];
                return;
            }
            // On a non-streaming continuation the host updates mes before syncing swipes.
            const item = {scope:request.scope, player:request.player, slot,
                digest:sha256(String(message.mes ?? activeSwipeText(message))), content:request.delivered};
            saveRecall(message, item);
        },
    };
}

export function replyRecall(ctx, index, player) {
    const msg = ctx.chat?.[index];
    if (!msg) return null;
    const slot = swipe(msg);
    const item = storedRecall(msg, slot);
    return item && item.scope === scope(ctx) && item.player === player && item.digest === sha256(activeSwipeText(msg))
        ? item.content : null;
}

/** Only call on a native same-variant edit or a verified rewrite of this reply. */
export function rebindReplyRecall(ctx, message, index, slot, player) {
    if (!player || ctx.chat[index] !== message || swipe(message) !== slot || message.is_user || message.is_system || message.is_hidden) return;
    const item = storedRecall(message, slot);
    if (!item || item.scope !== scope(ctx) || item.player !== player) return;
    const digest = sha256(activeSwipeText(message));
    if (digest !== item.digest) saveRecall(message, { ...item, slot, digest });
}

export { swipe as recallReplySlot };
