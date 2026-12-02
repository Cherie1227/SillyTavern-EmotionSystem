import { worldbookCatalog, worldbookRows } from './worldbooks.js';

// SillyTavern exposes reading an individual book and listing names on its
// context. Global selections and auxiliary character books live on the module.
let hostModule;
function worldModule() {
    if (!hostModule) hostModule = import('/scripts/world-info.js').catch(() => ({}));
    return hostModule;
}

export async function worldbookCapabilities(context) {
    return { dynamic: Boolean(context.event_types?.WORLD_INFO_ACTIVATED),
        pinned: typeof (context.loadWorldInfo || (await worldModule()).loadWorldInfo) === 'function' };
}

export async function loadHostBook(context, name) {
    const read = context.loadWorldInfo || (await worldModule()).loadWorldInfo;
    if (!read) throw new Error('当前酒馆未提供世界书读取接口。');
    return read.call(context, name);
}

export async function listHostBooks(context, scopes, preferences) {
    const host = await worldModule();
    const names = await context.getWorldInfoNames?.() ?? context.world_names ?? host.world_names;
    return worldbookCatalog(context, {
        known: Array.isArray(names), names,
        global: context.selected_world_info ?? context.worldInfoSettings?.globalSelect ?? host.selected_world_info,
        charLore: context.worldInfoSettings?.charLore ?? host.world_info?.charLore,
        hasCharacterBindings: Boolean(context.worldInfoSettings || host.world_info),
    }, scopes, preferences);
}

export async function listHostRows(context, book) {
    if (!book) return [];
    const data = await loadHostBook(context, book);
    if (!data?.entries) throw new Error('世界书不存在或当前无法读取，请刷新书单。');
    return worldbookRows(book, data);
}

export function readBookScopes(groups) {
    const scopes = new Map();
    for (const [field, label] of [['globalLore', '全局'], ['chatLore', '聊天'], ['characterLore', '角色'], ['personaLore', '用户人设']]) {
        for (const entry of groups?.[field] || []) {
            if (!entry?.world) continue;
            if (!scopes.has(entry.world)) scopes.set(entry.world, new Set());
            scopes.get(entry.world).add(label);
        }
    }
    return scopes;
}
