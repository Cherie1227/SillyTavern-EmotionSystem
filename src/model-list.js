/*
 * 模型列表的纯逻辑：端点规范化、排序、过滤、去重。
 *
 * 单独成文件是为了能在 node 里直接测——不 import 任何酒馆模块、不碰 DOM。
 * 面板上的"拉取 / 搜索 / 选中"三个动作全落在这三个函数上。
 */

/** 排序规则：按首字母，不区分大小写，数字按数值（model-2 排在 model-10 前） */
const modelOrder = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/**
 * 把用户填的各种写法收敛成 base（后面直接拼 /models）。
 * 允许：https://x/v1 · https://x/v1/ · https://x/v1/chat/completions · https://x
 * 非法或空值返回空串——由调用方决定报什么错，这里不抛。
 */
export function normalizeBase(raw) {
    if (typeof raw !== 'string') return '';
    let url = raw.trim();
    if (!url) return '';
    url = url.replace(/\/+$/, '');
    url = url.replace(/\/chat\/completions$/, '');
    return url.replace(/\/+$/, '');
}

export function sameModelConnection(a, b) {
    return normalizeBase(a.apiUrl) === normalizeBase(b.apiUrl) && a.apiKey === b.apiKey && a.apiMode === b.apiMode;
}

/** A model list fetched for an unsaved connection follows that connection when the user saves it. */
export function withModelCachePatch(current, patch, draft) {
    const next = { ...current, ...patch };
    const base = normalizeBase(next.apiUrl);
    const accessChanged = base !== normalizeBase(current.apiUrl) || next.apiKey !== current.apiKey;
    if ((accessChanged || next.apiMode !== current.apiMode) && draft && sameModelConnection(next, draft)
        && !Object.hasOwn(patch, 'modelCache')) {
        return { ...patch, modelCache: draft.cache };
    }
    if (accessChanged || (next.modelCache?.endpoint && next.modelCache.endpoint !== base)) {
        return { ...patch, modelCache: { endpoint: '', fetchedAt: 0, ids: [] } };
    }
    return patch;
}

/**
 * 排序 + 去重 + 清洗。
 * 去重保留第一次出现的写法（大小写不同算不同模型，交给排序让它们相邻）。
 */
export function sortModelIds(ids) {
    if (!Array.isArray(ids)) return [];
    const seen = new Set();
    const cleaned = [];
    for (const raw of ids) {
        if (typeof raw !== 'string') continue;
        const id = raw.trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        cleaned.push(id);
    }
    // V8 的 sort 是稳定的：敏感度 base 下只差大小写的两项会保留原相对顺序
    return cleaned.sort(modelOrder.compare);
}

/** 按子串过滤，大小写不敏感；空查询原样返回一份副本 */
export function filterModelIds(ids, query) {
    const list = Array.isArray(ids) ? ids : [];
    const needle = String(query ?? '').trim().toLowerCase();
    if (!needle) return list.slice();
    return list.filter((id) => typeof id === 'string' && id.toLowerCase().includes(needle));
}
