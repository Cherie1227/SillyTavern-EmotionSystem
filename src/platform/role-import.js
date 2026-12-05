import { prepareWorldbookRole, worldbookImportCandidates, worldbookRoleRows } from '../domain/roles/worldbook.js';
import { chatMetadata, ctx, makeGuard, readRoot, ROOT_KEY } from './context.js';

const ROLE_KEY = 'worldbookRoles';

function activeCards(context) {
    const cards = Array.isArray(context.characters) ? context.characters : [];
    if (context.groupId != null && context.groupId !== '') {
        const group = context.groups?.find(row => String(row.id) === String(context.groupId));
        const members = new Set(group?.members ?? []);
        return cards.filter(card => members.has(card?.avatar));
    }
    return context.characterId != null && context.characterId !== '' && cards[context.characterId]
        ? [cards[context.characterId]] : [];
}

const strings = (values) => Array.isArray(values) ? values.map(value => typeof value === 'string' ? value.trim() : '').filter(Boolean) : [];

export function associatedWorldbookNames(context, settings = context.worldInfoSettings ?? {}) {
    const cards = activeCards(context);
    const extras = Array.isArray(settings?.charLore) ? settings.charLore : [];
    return [...new Set(strings([
        context.chatMetadata?.world_info,
        ...strings(context.selected_world_info),
        ...strings(settings?.globalSelect),
        context.powerUserSettings?.persona_description_lorebook,
        ...cards.flatMap(card => {
            const filename = String(card.avatar ?? '').replace(/\.[^./]+$/, '');
            const otherBooks = extras.find(row => row?.name === filename)?.extraBooks;
            return [card.data?.extensions?.world, ...strings(otherBooks)];
        }),
    ]))];
}

function sourceCharacters(context, knownCharacters) {
    const roles = new Map();
    const add = (role) => {
        const id = role?.characterId ?? role?.key;
        const name = role?.characterName ?? role?.name;
        if (typeof id !== 'string' || !id || typeof name !== 'string' || !name.trim()) return;
        const previous = roles.get(id);
        roles.set(id, {
            characterId: id,
            characterName: previous?.characterName ?? name,
            characterKind: previous?.characterKind ?? role.characterKind ?? role.kind,
            aliases: [...new Set([...(previous?.aliases ?? []), ...strings(role.aliases)])],
        });
    };
    add({ characterId: '__user__', characterName: context.name1, characterKind: 'user' });
    for (const card of activeCards(context)) {
        add({
            characterId: card.avatar,
            characterName: card.name ?? card.data?.name,
            characterKind: 'char',
            aliases: [card.data?.nickname, card.nickname],
        });
    }
    for (const role of knownCharacters) add(role);
    return [...roles.values()];
}

function copyRole(role) {
    return {
        ...role,
        modules: Object.fromEntries(Object.entries(role.modules ?? {}).map(([name, entry]) => [name, { ...entry }])),
    };
}

export function readWorldbookRoles() {
    const roles = readRoot()?.[ROLE_KEY];
    if (!Array.isArray(roles)) return [];
    return roles.filter(role => role?.characterId && role?.sourceEntryId).map(copyRole);
}

function verifyChat(guard) {
    if (!guard.isValid()) throw new Error('已切换聊天，请重新查看世界书候选。');
}

/**
 * The UI passes the selected entry and the content it showed. A fresh host
 * read plus the session guard keeps the confirmation bound to that chat.
 */
export function createWorldbookRoleImporter({
    loadBook = (name, context) => context.loadWorldInfo(name),
    saveMetadata = (context) => context.saveMetadata(),
    getAssociatedBooks = () => [],
} = {}) {
    let pending = Promise.resolve();

    async function bookNames(context) {
        const extra = await getAssociatedBooks(context);
        return [...new Set([...associatedWorldbookNames(context), ...strings(extra)])];
    }

    async function list({ knownCharacters = [] } = {}) {
        const guard = makeGuard();
        const context = ctx();
        const books = await bookNames(context);
        verifyChat(guard);
        const results = await Promise.allSettled(books.map(async book => worldbookRoleRows(book, await loadBook(book, context))));
        verifyChat(guard);
        const entries = [];
        const failedBooks = [];
        results.forEach((result, index) => {
            if (result.status === 'fulfilled') entries.push(...result.value);
            else failedBooks.push(books[index]);
        });
        return { entries: worldbookImportCandidates(entries, sourceCharacters(ctx(), knownCharacters), readWorldbookRoles()), failedBooks };
    }

    async function saveConfirmed(request, knownCharacters, guard) {
        verifyChat(guard);
        const context = ctx();
        const { book, entryId, characterName, expectedContent, expectedSourceSignature } = request;
        if (!(await bookNames(context)).includes(book)) throw new Error('这本世界书已不关联当前聊天。');
        verifyChat(guard);
        const entries = worldbookRoleRows(book, await loadBook(book, context));
        verifyChat(guard);
        const matches = entries.filter(entry => entry.entryId === entryId);
        const entry = matches[0];
        if (matches.length !== 1) throw new Error('世界书条目已失效或身份不唯一，请刷新。');
        if (entry.content !== expectedContent
            || (expectedSourceSignature !== undefined && entry.sourceSignature !== expectedSourceSignature)) {
            throw new Error('世界书条目有改动，请刷新并重新确认。');
        }
        const metadata = chatMetadata();
        if (!metadata) throw new Error('请先打开聊天再收录。');
        const existingRoot = readRoot();
        if (existingRoot != null && (typeof existingRoot !== 'object' || Array.isArray(existingRoot))) {
            throw new Error('当前聊天的情绪系统存档格式异常。');
        }
        const current = ctx();
        const role = prepareWorldbookRole(entry, characterName, sourceCharacters(current, knownCharacters), readWorldbookRoles());
        const root = readRoot({ create: true });
        const previous = root[ROLE_KEY];
        const updated = [...(Array.isArray(previous) ? previous : []), role];
        root[ROLE_KEY] = updated;
        try {
            await saveMetadata(current);
        } catch (error) {
            if (root[ROLE_KEY] === updated) {
                if (previous === undefined) delete root[ROLE_KEY];
                else root[ROLE_KEY] = previous;
                if (existingRoot == null && metadata[ROOT_KEY] === root && Object.keys(root).length === 0) delete metadata[ROOT_KEY];
            }
            throw error;
        }
        return copyRole(role);
    }

    function confirm(request, { knownCharacters = [] } = {}) {
        const guard = makeGuard();
        const result = pending.then(() => saveConfirmed(request, knownCharacters, guard));
        pending = result.catch(() => {});
        return result;
    }

    return { list, confirm };
}
