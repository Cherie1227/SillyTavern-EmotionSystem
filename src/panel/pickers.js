/*
 * 模型列表与方案下拉的渲染。
 *
 * 这里只拼 DOM，不做网络、不做设置读写——逻辑在 src/model-list.js 和 src/profiles.js，
 * 那两个文件能直接在 node 里测。这里出 bug 只会难看，不会算错。
 */

import { filterModelIds } from '../model-list.js';

/** 列表最多画多少条。手机上几千条会卡，靠搜索缩小范围。 */
export const MODEL_LIST_LIMIT = 60;

/**
 * 画模型列表。点一条就回调 onPick(id)。
 * 当前选中的那条加 active 标记，跟输入框里的名字对得上。
 */
export function renderModelList(container, ids, query, activeModel, onPick) {
    if (!container) return;
    container.innerHTML = '';

    if (!ids.length) {
        container.appendChild(hint('还没有模型表。填好地址和 Key 后点「拉取」。'));
        return;
    }

    const visible = filterModelIds(ids, query);
    if (!visible.length) {
        container.appendChild(hint(`没有匹配「${String(query).trim()}」的模型`));
        return;
    }

    const frag = document.createDocumentFragment();
    for (const id of visible.slice(0, MODEL_LIST_LIMIT)) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = id === activeModel ? 'emov2-model-item active' : 'emov2-model-item';
        item.textContent = id;
        item.addEventListener('click', () => onPick?.(id));
        frag.appendChild(item);
    }
    container.appendChild(frag);

    if (visible.length > MODEL_LIST_LIMIT) {
        container.appendChild(hint(`还有 ${visible.length - MODEL_LIST_LIMIT} 个没显示，继续输入缩小范围`));
    }
}

/** 「共 132 个 · 端点 · 时间」一句话说明 */
export function describeModelCache(cache, query) {
    const ids = Array.isArray(cache?.ids) ? cache.ids : [];
    if (!ids.length) return '还没拉取过';
    const total = ids.length;
    const shown = filterModelIds(ids, query).length;
    const countText = shown === total ? `共 ${total} 个` : `共 ${total} 个 · 筛选后 ${shown} 个`;
    const parts = [countText];
    if (cache.endpoint) parts.push(cache.endpoint);
    if (cache.fetchedAt) parts.push(new Date(cache.fetchedAt).toLocaleString('zh-CN', { hour12: false }));
    return parts.join(' · ');
}

/** 方案下拉：第一项是占位，后面按保存顺序排 */
export function fillProfileSelect(select, list, active, placeholder) {
    if (!select) return;
    select.innerHTML = '';
    const none = document.createElement('option');
    none.value = '';
    none.textContent = placeholder;
    select.appendChild(none);

    for (const profile of Array.isArray(list) ? list : []) {
        if (!profile?.name) continue;
        const option = document.createElement('option');
        option.value = profile.name;
        option.textContent = profile.name;
        select.appendChild(option);
    }
    // 当前方案可能已经被删了，这时回落到占位项而不是留一个不存在的选中值
    select.value = Array.isArray(list) && list.some((p) => p?.name === active) ? active : '';
}

function hint(text) {
    const div = document.createElement('div');
    div.className = 'emov2-hint';
    div.textContent = text;
    return div;
}
