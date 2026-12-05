/*
 * 角色 × 模块 矩阵
 *
 * 为什么要有它：全局那排开关是"默认值"，但实际使用里同一个聊天里不同角色的
 * 需求并不一样——旁白 NPC 不需要人格注入，自带情绪描写的角色卡不需要情绪注入。
 * 只给全局开关的话，用户只能全开或全关。
 *
 * 角色身份用 avatar 文件名，不用数组下标：characterId 是 characters 里的位置，
 * 换一张卡就变；avatar 才是角色卡的稳定标识。
 *
 * 覆盖的语义：某格有值 = 该角色显式设定；缺省 = 跟随全局。
 * 所以"重置"是删 key，不是写回全局当前值——否则以后改全局，这个角色不会跟着变。
 */

import { st } from '../st.js';

export const MODULES = [
    { key: 'injectEmotion', label: '情', title: '情绪' },
    { key: 'injectDesire', label: '欲', title: '欲望' },
    { key: 'injectRelationship', label: '关', title: '关系' },
    { key: 'injectPersonality', label: '人', title: '人格' },
    { key: 'injectBodyState', label: '身', title: '身体状态' },
    { key: 'authorGameInject', label: '玩', title: '作者玩法' },
];

const USER_KEY = '__user__';

/**
 * 当前聊天里"可能会被分析"的角色。
 * 三个来源：用户自己、当前角色卡或群成员、正文里出现过的其他名字。
 */
export function listParticipants() {
    const ctx = st.getContext?.();
    if (!ctx) return [];

    const out = [];
    const seen = new Set();

    const push = (key, name, kind) => {
        if (!key || seen.has(key)) return;
        seen.add(key);
        out.push({ key, name: name || key, kind });
    };

    push(USER_KEY, ctx.name1 || '你', 'user');

    if (ctx.groupId) {
        const group = ctx.groups?.find((g) => String(g.id) === String(ctx.groupId));
        for (const avatar of group?.members ?? []) {
            const card = ctx.characters?.find((c) => c.avatar === avatar);
            push(avatar, card?.name ?? String(avatar).replace(/\.png$/i, ''), 'char');
        }
    } else {
        const index = Number(ctx.characterId);
        const card = Number.isInteger(index) ? ctx.characters?.[index] : null;
        if (card?.avatar) push(card.avatar, card.name, 'char');
    }

    // 正文里出现过的说话人（NPC）。只扫最近 30 条，避免长聊天拖慢面板。
    const chat = Array.isArray(ctx.chat) ? ctx.chat.slice(-30) : [];
    const known = new Set(out.map((x) => x.name));
    for (const message of chat) {
        const name = String(message?.name ?? '').trim();
        if (!name || known.has(name)) continue;
        if (message.is_system) continue;
        known.add(name);
        push(`name:${name}`, name, 'npc');
    }

    return out;
}

/** 某角色某模块最终是否注入：角色覆盖优先，否则取全局 */
export function resolveSwitch(cfg, characterKey, moduleKey) {
    const overrides = cfg.characterModuleOverrides?.[characterKey];
    if (overrides && moduleKey in overrides) return Boolean(overrides[moduleKey]);
    return Boolean(cfg[moduleKey]);
}

/** 该角色是否有任何覆盖 */
export function hasOverride(cfg, characterKey) {
    return Object.keys(cfg.characterModuleOverrides?.[characterKey] ?? {}).length > 0;
}

/**
 * 渲染矩阵。
 * @param {HTMLElement} container
 * @param {object} cfg 当前设置
 * @param {{onToggle:(characterKey:string, moduleKey:string, next:boolean)=>void, onReset:(characterKey:string)=>void}} handlers
 */
export function renderMatrix(container, cfg, handlers) {
    if (!container) return;
    const people = listParticipants();

    const countEl = document.getElementById('emov2_matrix_count');
    if (countEl) {
        const overridden = people.filter((p) => hasOverride(cfg, p.key)).length;
        countEl.textContent = people.length
            ? `${people.length} 个角色${overridden ? `，${overridden} 个有单独设置` : '，全部跟随全局'}`
            : '';
    }

    if (people.length === 0) {
        container.innerHTML = '<p class="emov2-hint">当前没有可识别的角色。打开一个聊天后再刷新。</p>';
        return;
    }

    const head = [
        '<div class="emov2-matrix-head">',
        '<span>角色</span>',
        ...MODULES.map((m) => `<span title="${m.title}">${m.label}</span>`),
        '<span></span>',
        '</div>',
    ].join('');

    const rows = people.map((person) => {
        const cells = MODULES.map((m) => {
            const checked = resolveSwitch(cfg, person.key, m.key);
            return `<input type="checkbox" data-person="${person.key}" data-module="${m.key}" ${checked ? 'checked' : ''} title="${person.name} · ${m.title}">`;
        }).join('');
        const follow = hasOverride(cfg, person.key) ? '' : ' is-follow';
        return [
            `<div class="emov2-matrix-row${follow}">`,
            `<span class="emov2-matrix-name" title="${person.name}">${person.name}</span>`,
            cells,
            `<span class="menu_button" data-reset="${person.key}" title="清除这个角色的单独设置">✕</span>`,
            '</div>',
        ].join('');
    }).join('');

    container.innerHTML = head + rows;

    container.querySelectorAll('input[type=checkbox]').forEach((box) => {
        box.addEventListener('change', () => {
            handlers.onToggle(box.dataset.person, box.dataset.module, box.checked);
        });
    });

    container.querySelectorAll('[data-reset]').forEach((button) => {
        button.addEventListener('click', () => handlers.onReset(button.dataset.reset));
    });
}
