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
 * 来源是用户人设、当前角色卡或群成员，以及已确认的聊天角色。
 */
export function listParticipants({ importedRoles = [] } = {}) {
    const ctx = st.getContext?.();
    if (!ctx) return [];

    const out = [];
    const seen = new Set();

    const push = (key, name, kind, aliases = [], paused = false) => {
        if (!key || seen.has(key)) return;
        seen.add(key);
        out.push({ key, name: name || key, kind, aliases, paused });
    };
    const aliasesOf = card => {
        const nickname = card?.data?.nickname ?? card?.nickname;
        return typeof nickname === 'string' && nickname.trim() ? [nickname.trim()] : [];
    };

    push(USER_KEY, ctx.name1 || '你', 'user');

    if (ctx.groupId != null && ctx.groupId !== '') {
        const group = ctx.groups?.find((g) => String(g.id) === String(ctx.groupId));
        for (const avatar of group?.members ?? []) {
            const card = ctx.characters?.find((c) => c.avatar === avatar);
            push(avatar, card?.name ?? String(avatar).replace(/\.png$/i, ''), 'char', aliasesOf(card));
        }
    } else {
        const index = ctx.characterId == null || ctx.characterId === '' ? NaN : Number(ctx.characterId);
        const card = Number.isInteger(index) ? ctx.characters?.[index] : null;
        if (card?.avatar) push(card.avatar, card.name, 'char', aliasesOf(card));
    }

    for (const role of importedRoles) {
        push(role.characterId, role.characterName, 'npc', role.aliases, role.trackingEnabled !== true);
    }

    return out;
}

/** 某角色某模块最终是否注入：角色覆盖优先，否则取全局 */
export function resolveSwitch(cfg, characterKey, moduleKey) {
    const overrides = cfg.characterModuleOverrides?.[characterKey];
    if (overrides && moduleKey in overrides) return Boolean(overrides[moduleKey]);
    if (characterKey === USER_KEY) return false;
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
export function renderMatrix(container, cfg, handlers, { importedRoles } = {}) {
    if (!container) return;
    const people = listParticipants({ importedRoles });
    const doc = container.ownerDocument;
    const make = (tag, text, className) => {
        const element = doc.createElement(tag);
        if (text) element.textContent = text;
        if (className) element.className = className;
        return element;
    };

    const countEl = document.getElementById('emov2_matrix_count');
    if (countEl) {
        const overridden = people.filter((p) => hasOverride(cfg, p.key)).length;
        countEl.textContent = people.length
            ? `${people.length} 个角色${overridden ? `，${overridden} 个有单独设置` : '，全部跟随全局'}`
            : '';
    }

    if (people.length === 0) {
        container.replaceChildren(make('p', '当前没有可识别的角色。打开一个聊天后再刷新。', 'emov2-hint'));
        return;
    }

    const head = make('div', '', 'emov2-matrix-head');
    head.append(make('span', '角色'));
    for (const module of MODULES) {
        const cell = make('span', module.label);
        cell.title = module.title;
        head.append(cell);
    }
    head.append(make('span'));
    container.replaceChildren(head);

    for (const person of people) {
        const row = make('div', '', hasOverride(cfg, person.key) ? 'emov2-matrix-row' : 'emov2-matrix-row is-follow');
        const name = make('span', person.paused ? `${person.name} · 待首次判定` : person.name, 'emov2-matrix-name');
        name.title = name.textContent;
        row.append(name);
        for (const module of MODULES) {
            const box = make('input');
            box.type = 'checkbox';
            box.checked = !person.paused && resolveSwitch(cfg, person.key, module.key);
            box.disabled = person.paused;
            box.title = person.paused ? '需先完成该模块的一次分析' : `${person.name} · ${module.title}`;
            box.setAttribute('aria-label', `${person.name} · ${module.title}`);
            box.addEventListener('change', () => handlers.onToggle(person.key, module.key, box.checked));
            row.append(box);
        }
        const reset = make('button', '✕', 'menu_button');
        reset.type = 'button';
        reset.title = '清除此角色的单独设置';
        reset.disabled = !hasOverride(cfg, person.key);
        reset.addEventListener('click', () => handlers.onReset(person.key));
        row.append(reset);
        container.append(row);
    }
}
