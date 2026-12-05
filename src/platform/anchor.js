/*
 * 消息锚点与分支对齐
 *
 * 为什么需要它：楼层号不是身份。删一层之后全体前移，而且平台不报错——
 * 按 index 存取的话，第 5 楼的状态会静默认到原来的第 6 楼头上。
 *
 * 锚点用「内容」而不是「位置」。两条通道：
 *   full —— 类型+说话人+头像+时间戳+swipe 签名+内容哈希。最严，用于日常对齐。
 *   core —— 去掉时间戳，只留类型+说话人+头像+swipe 签名+内容哈希。
 *
 * 为什么要 core：`send_date` 在同一字段上有两种类型——正常消息是
 * `toISOString()` 字符串，而「复制消息」（mes_edit_copy）写成 `Date.now()` 数字。
 * 任何拿它做 `===` 的地方都会因此误判。归一化只能解决类型，解决不了平台改写，
 * 所以再留一条不含时间戳的通道做兜底。
 *
 * core 通道只在 full 一个都对不上时才启用，且必须是最长公共前缀——
 * 放宽匹配会让"被删掉的那层"偷走下一个说话者的状态。
 */

const SEP = '\u0001';

/** FNV-1a 32 位，输出 base36。够用，不需要抗碰撞。 */
export function hashText(input) {
    const text = String(input ?? '');
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(36);
}

/**
 * 时间戳归一化。
 * 数字（Date.now()）、ISO 字符串、undefined 三种情况都要落到同一个形状。
 */
export function normalizeStamp(value) {
    if (value === null || value === undefined || value === '') return '';
    if (typeof value === 'number' && Number.isFinite(value)) return `n${value}`;
    const text = String(value).trim();
    if (!text) return '';
    const asNumber = Number(text);
    if (Number.isFinite(asNumber) && /^\d+$/.test(text)) return `n${asNumber}`;
    return `s${text}`;
}

/** 当前生效的那条 swipe 的正文 */
export function activeSwipeText(message) {
    if (Array.isArray(message?.swipes) && message.swipes.length > 0) {
        const index = Number.isInteger(message.swipe_id) ? message.swipe_id : message.swipes.length - 1;
        const text = message.swipes[index];
        if (typeof text === 'string') return text;
    }
    return String(message?.mes ?? '');
}

function speakerOf(message) {
    return String(message?.name ?? message?.original_avatar ?? message?.avatar ?? '');
}

function typeOf(message) {
    if (message?.is_user) return 'u';
    if (message?.is_system) return 's';
    return 'c';
}

/**
 * 生成锚点。
 * @returns {{full: string, core: string}}
 */
export function buildAnchor(message) {
    const type = typeOf(message);
    const speaker = speakerOf(message);
    const avatar = String(message?.original_avatar ?? message?.avatar ?? '');
    const swipeId = Number.isInteger(message?.swipe_id) ? message.swipe_id : 0;
    const swipeCount = Array.isArray(message?.swipes) ? message.swipes.length : 0;
    const swipeSig = `${swipeId}/${swipeCount}/${hashText(activeSwipeText(message))}`;
    const stamp = normalizeStamp(message?.send_date);
    const core = [type, speaker, avatar, swipeSig].join(SEP);
    return { full: [core, stamp].join(SEP), core };
}

/** 整段历史的双通道锚点数组 */
export function buildAnchors(chat) {
    return (chat ?? []).map(buildAnchor);
}

/** 最长公共前缀长度 */
export function longestCommonPrefix(a, b, pick) {
    const limit = Math.min(a.length, b.length);
    let i = 0;
    while (i < limit && pick(a[i]) === pick(b[i])) i += 1;
    return i;
}

/**
 * 对齐上一次与本次的锚点序列。
 *
 * @param {Array<{full:string,core:string}>} prev 存档里的锚点
 * @param {Array<{full:string,core:string}>} next 当前 chat 的锚点
 * @returns {{length:number, mode:'strict'|'loose'|'none', dropped:number, added:number}}
 *   length = 可以保留的前缀条数；其余一律丢弃并重算，不做推测。
 */
export function reconcile(prev, next) {
    const before = prev ?? [];
    const after = next ?? [];
    const fullLen = longestCommonPrefix(before, after, (x) => x.full);
    const coreLen = longestCommonPrefix(before, after, (x) => x.core);

    let length = fullLen;
    let mode = 'strict';

    // full 一条都没对上，而 core 对上了：说明时间戳被平台改过，用一个"内容相同"的兜底
    if (fullLen === 0 && coreLen > 0) {
        length = coreLen;
        mode = 'loose';
    }

    return {
        length,
        mode: length === 0 ? 'none' : mode,
        dropped: Math.max(0, before.length - length),
        added: Math.max(0, after.length - length),
    };
}
