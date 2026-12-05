/*
 * 平台上下文：会话身份 + 失效锁 + chat_metadata 读写
 *
 * 两把锁缺一不可（查证自酒馆源码）：
 *   session   —— invalidateAnalysis() 时 +1，单调递增，管"同聊天内失效"
 *   identity  —— [groupId, characterId, chatId] 现算活值，管"切走再切回"
 * 异步回调必须两者同时匹配，否则丢弃。
 *   只比 session：切走再切回 session 没变 → 旧回调写进新上下文
 *   只比 identity：同聊天内重新生成时 identity 没变 → 旧回调覆盖新结果
 */

import { getContext } from '../../../../extensions.js';

export const ROOT_KEY = 'emotion_system_v2';

let sessionCounter = 0;

/** 任何"当前分析作废"的时刻调用。只增不减。 */
export function invalidateAnalysis() {
    sessionCounter += 1;
    return sessionCounter;
}

export function currentSession() {
    return sessionCounter;
}

/**
 * 现算当前会话身份。切聊天、换角色、进群聊都会变。
 * 不缓存：缓存住就会在切走再切回时给出过期值。
 */
export function chatIdentity() {
    const ctx = getContext();
    return [ctx.groupId ?? '', ctx.characterId ?? '', ctx.chatId ?? ''].join('|');
}

/** 一次性拿到两者的快照，异步发起前调用，回来时比对 */
export function makeGuard() {
    const token = { session: sessionCounter, identity: chatIdentity() };
    token.isValid = () => token.session === sessionCounter && token.identity === chatIdentity();
    return token;
}

/** 活跃上下文（活对象，改它等于改酒馆状态，慎用） */
export function ctx() {
    return getContext();
}

/** 当前 chat 数组（活引用） */
export function chatArray() {
    const c = getContext();
    return Array.isArray(c.chat) ? c.chat : [];
}

/** chat_metadata（活引用，随聊天文件走，删聊天即无） */
export function chatMetadata() {
    const c = getContext();
    return c.chatMetadata ?? null;
}

/** 取本模块在 chat_metadata 里的根；create=false 时不存在就返回 null */
export function readRoot({ create = false } = {}) {
    const meta = chatMetadata();
    if (!meta) return null;
    if (!meta[ROOT_KEY] && create) meta[ROOT_KEY] = {};
    return meta[ROOT_KEY] ?? null;
}

/** 删掉本模块在 chat_metadata 里的根（重置用） */
export function dropRoot() {
    const meta = chatMetadata();
    if (meta && ROOT_KEY in meta) delete meta[ROOT_KEY];
}

/** 为日志准备的短标识，便于人核对 */
export function describeIdentity() {
    const ctx = getContext();
    const kind = ctx.groupId ? '群聊' : '单人';
    return `${kind}·${ctx.name2 || ctx.name1 || '?'}·chat=${ctx.chatId ?? '-'}`;
}
