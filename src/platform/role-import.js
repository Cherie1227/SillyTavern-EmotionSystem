import { prepareWorldbookRole, worldbookImportCandidates, worldbookRoleRows } from '../domain/roles/worldbook.js';
import { authorReviewMaterials, isRecallMaterial, registerAuthorMaterials } from './author-ledger.js';
import { roleProfileMaterials } from '../input/profile-materials.js';
import { chatMetadata, ctx, makeGuard, readRoot, ROOT_KEY } from './context.js';

const ROLE_KEY = 'worldbookRoles';
const EMBEDDED_SOURCE = 'character-card-lore';

function activeCardEntries(context) {
    const cards = Array.isArray(context.characters) ? context.characters : [];
    if (context.groupId != null && context.groupId !== '') {
        const group = context.groups?.find(row => String(row.id) === String(context.groupId));
        const members = new Set(group?.members ?? []);
        return [...cards.entries()].filter(([, card]) => members.has(card?.avatar));
    }
    return context.characterId != null && context.characterId !== '' && cards[context.characterId]
        ? [[context.characterId, cards[context.characterId]]] : [];
}

function activeCards(context) {
    return activeCardEntries(context).map(([, card]) => card);
}

const strings = (values) => Array.isArray(values) ? values.map(value => typeof value === 'string' ? value.trim() : '').filter(Boolean) : [];

function primaryWorldbook(card) {
    return strings([card.data?.extensions?.world, card.extensions?.world])[0];
}

export function characterWorldbookNames(card, settings = {}) {
    const extras = Array.isArray(settings?.charLore) ? settings.charLore : [];
    const filename = String(card.avatar ?? '').replace(/\.[^./]+$/, '');
    const otherBooks = extras.find(row => row?.name === filename)?.extraBooks;
    return [...new Set(strings([primaryWorldbook(card), ...strings(otherBooks)]))];
}

export function associatedWorldbookNames(context, settings = context.worldInfoSettings ?? {}) {
    const cards = activeCards(context);
    return [...new Set(strings([
        context.chatMetadata?.world_info,
        ...strings(context.selected_world_info),
        ...strings(settings?.globalSelect),
        context.powerUserSettings?.persona_description_lorebook,
        ...cards.flatMap(card => characterWorldbookNames(card, settings)),
    ]))];
}

function currentPersona(context, currentUserId) {
    if (typeof currentUserId !== 'string' || !currentUserId.startsWith('persona:')) return null;
    const avatar = currentUserId.slice('persona:'.length);
    if (!avatar) return null;
    const settings = context.powerUserSettings;
    const persona = settings?.persona_descriptions?.[avatar];
    const activeAvatar = context.userAvatar ?? context.user_avatar;
    const granted = !activeAvatar || activeAvatar === avatar;
    return {
        description: persona?.description ?? (granted ? settings?.persona_description : undefined),
        book: persona?.lorebook ?? (granted ? settings?.persona_description_lorebook : undefined),
    };
}

export function currentPersonaMaterial(context, currentUserId) {
    const description = currentPersona(context, currentUserId)?.description;
    if (typeof description !== 'string' || !description.trim()) return null;
    return { playerId: currentUserId, name: context.name1, description };
}

export async function loadPersonaMaterial(context, currentUserId, loadBook) {
    const [book] = strings([currentPersona(context, currentUserId)?.book]);
    const profile = currentPersonaMaterial(context, currentUserId);
    if (!book) return profile;
    const data = await Promise.resolve().then(() => loadBook(book)).catch(() => null);
    const materials = new Set(Object.values(data?.entries ?? {}).flatMap(entry => {
        if (entry?.constant !== true || entry.enabled === false || entry.disable || entry.disabled
            || typeof entry.content !== 'string' || !entry.content.trim()
            || isRecallMaterial(entry.comment ?? entry.title ?? '', entry.content, entry.sourceType)) return [];
        return [entry.content];
    }));
    return materials.size ? { playerId: currentUserId, name: context.name1, ...profile, materials: [...materials] } : profile;
}

export function attachWorldbookMaterials(roles, sources) {
    const byActor = new Map(sources?.map(source => [source.characterId, source]));
    return roles.map(role => {
        const source = byActor.get(role.characterId);
        if (!source?.profiles?.length && !source?.relationshipProfiles?.length) return role;
        const previous = role.materials ?? [];
        const additions = (source.profiles ?? []).filter(text => !previous.includes(text));
        const baselineOnly = new Set(source.baselineOnly);
        const baselineOnlyMaterialIndexes = additions.flatMap((text, index) =>
            baselineOnly.has(text) ? [previous.length + index] : []);
        const relationshipMaterials = role.modules.includes('relationship')
            ? [...new Set([...(role.relationshipMaterials ?? []), ...(source.relationshipProfiles ?? [])])] : [];
        return {
            ...role,
            materials: [...previous, ...additions],
            ...(baselineOnlyMaterialIndexes.length && { baselineOnlyMaterialIndexes }),
            ...(relationshipMaterials.length && { relationshipMaterials }),
        };
    });
}

function embeddedBookName(card) {
    const [name] = strings([card.data?.character_book?.name]);
    const identity = card.name || card.data?.name || card.avatar;
    return name ? name + '（' + identity + ' · 角色卡内嵌）' : identity + '（角色卡内嵌）';
}

/** Author status belongs to the owner card, not a shared/global lore book. */
export async function loadCharacterAuthorSources(context, roles, { settings, loadBook, getContext, isCurrent, signal,
    includeMaterials = false, includeProfiles = false }) {
    const relationship = new Set(roles.filter(role => role.modules.includes('relationship')).map(role => role.characterId));
    const selected = new Set(roles.filter(role => relationship.has(role.characterId)
        || (includeProfiles && role.modules.includes('personality'))).map(role => role.characterId));
    const bookReads = new Map();
    const active = () => !signal.aborted && isCurrent();
    const work = activeCardEntries(context).filter(([, card]) => selected.has(card.avatar));
    const cards = await Promise.allSettled(work.map(async ([index, card]) => {
        if (card.shallow === true && typeof context.unshallowCharacter === 'function') {
            await context.unshallowCharacter(String(index));
            if (!active()) return null;
            card = activeCards(getContext()).find(item => item.avatar === card.avatar);
            if (!card) return null;
        }
        return card;
    }));
    if (!active()) return [];
    const bookOwners = new Map();
    const people = sourceCharacters(getContext(), roles);
    if (includeProfiles) for (const card of activeCards(getContext())) {
        for (const name of characterWorldbookNames(card, settings)) {
            if (!bookOwners.has(name)) bookOwners.set(name, new Set());
            bookOwners.get(name).add(card.avatar);
        }
    }
    const results = await Promise.allSettled(cards.map(async (item, index) => {
        if (item.status === 'rejected') return { characterId: work[index][1].avatar, unavailable: true };
        const card = item.value;
        if (!card) return null;
        const pending = characterWorldbookNames(card, settings).map(name => {
            if (!bookReads.has(name)) {
                bookReads.set(name, Promise.resolve().then(() => loadBook(name)).then(book => ({ name, entries: book?.entries })));
            }
            return bookReads.get(name);
        });
        const reads = await Promise.allSettled(pending);
        if (!active()) return null;
        const linkedBooks = reads.flatMap(result => result.status === 'fulfilled' && result.value.entries ? [result.value] : []);
        const actor = people.find(person => person.characterId === card.avatar);
        const rawMaterials = authorReviewMaterials(card, linkedBooks);
        const roleMaterials = options => actor ? rawMaterials.flatMap(material => {
            const [origin, book, field] = JSON.parse(material.id);
            const common = origin === 'worldbook' && bookOwners.get(book)?.size > 1;
            return roleProfileMaterials([{ ...material, sharedBook: common }], actor, people, options).map((text, part, spans) => ({
                ...material, text, field: origin === 'card-field' ? field : undefined,
                id: spans.length === 1 ? material.id : JSON.stringify([material.id, part]),
            }));
        }) : rawMaterials;
        const materials = roleMaterials({ authorRules: true });
        const profiles = includeProfiles ? roleMaterials() : [];
        const source = relationship.has(card.avatar) ? registerAuthorMaterials(card.avatar,
            materials.map(({ id:sourceId, title, text }) => ({ sourceId, title, text })), context.name1) : null;
        const result = includeMaterials || includeProfiles ? { ...source, characterId:card.avatar,
            ...(includeMaterials && relationship.has(card.avatar) && { materials }),
            ...(includeProfiles && actor && {
                profiles: [...new Set(profiles.filter(record => record.field !== 'scenario').map(({ text }) => text))],
                baselineOnly: [...new Set(profiles.filter(record => !record.field).map(({ text }) => text))],
                relationshipProfiles: profiles.filter(record => record.field === 'scenario').map(({ text }) => text),
            }),
        } : source;
        if (linkedBooks.length < reads.length) {
            return { ...result, characterId:card.avatar,
                ...(materials.length ? { incomplete: true } : { unavailable: true }) };
        }
        return result;
    }));
    if (!active()) return [];
    return results.flatMap((result, index) => result.status === 'rejected'
        ? [{ characterId: work[index][1].avatar, unavailable: true }]
        : result.value ? [result.value] : []);
}

function embeddedBookRows(card) {
    const entries = card.data.character_book.entries;
    if (!Array.isArray(entries)) throw new Error('角色卡内嵌世界书没有可读取的条目。');
    const portable = entries.map(entry => entry && typeof entry === 'object' && {
        ...entry, uid: entry.id, title: entry.title ?? entry.name, disable: !entry.enabled,
    });
    const book = embeddedBookName(card);
    return worldbookRoleRows(card.avatar, { entries: portable }).map(entry => ({
        ...entry,
        book,
        entryId: JSON.stringify([EMBEDDED_SOURCE, ...JSON.parse(entry.entryId)]),
    }));
}

function embeddedAvatar(entryId) {
    try {
        const ref = JSON.parse(entryId);
        return Array.isArray(ref) && ref.length === 3 && ref[0] === EMBEDDED_SOURCE && typeof ref[1] === 'string'
            ? ref[1] : null;
    } catch {
        return null;
    }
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
            aliases: [card.data?.name, card.name, card.data?.nickname, card.nickname],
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
    review,
} = {}) {
    let pending = Promise.resolve();

    async function bookNames(context) {
        const extra = await getAssociatedBooks(context);
        return [...new Set([...associatedWorldbookNames(context), ...strings(extra)])];
    }

    async function standaloneBookRows(name, context) {
        const data = await loadBook(name, context);
        const entries = worldbookRoleRows(name, data);
        // The host returns an empty entries object even for a missing file.
        const knownNames = context.getWorldInfoNames?.();
        if (Object.keys(data.entries).length === 0 && Array.isArray(knownNames) && !knownNames.includes(name)) {
            throw new Error('找不到当前关联的世界书文件。');
        }
        return entries;
    }

    async function fullCard(context, index, card, guard) {
        verifyChat(guard);
        if (card.shallow !== true || card.data?.character_book || typeof context.unshallowCharacter !== 'function') return card;
        await context.unshallowCharacter(String(index));
        verifyChat(guard);
        return activeCards(ctx()).find(active => active.avatar === card.avatar);
    }

    async function list({ knownCharacters = [], analyze = false } = {}) {
        const guard = makeGuard();
        const context = ctx();
        const books = await bookNames(context);
        verifyChat(guard);
        const results = await Promise.allSettled(books.map(book => standaloneBookRows(book, context)));
        verifyChat(guard);
        const entries = [];
        const loadedBooks = [];
        const failedBooks = [];
        results.forEach((result, index) => {
            if (result.status === 'fulfilled') {
                loadedBooks.push(books[index]);
                entries.push(...result.value);
            } else failedBooks.push(books[index]);
        });
        const standaloneLoaded = new Set(loadedBooks);
        const current = ctx();
        const cardSources = activeCardEntries(current).filter(([, card]) =>
            card.avatar && !standaloneLoaded.has(primaryWorldbook(card)));
        const embedded = await Promise.allSettled(cardSources.map(([index, card]) => fullCard(current, index, card, guard)));
        verifyChat(guard);
        embedded.forEach((result, index) => {
            if (result.status === 'rejected') {
                failedBooks.push(embeddedBookName(cardSources[index][1]));
                return;
            }
            const card = result.value;
            if (!card?.data?.character_book || standaloneLoaded.has(primaryWorldbook(card))) return;
            const book = embeddedBookName(card);
            books.push(book);
            try {
                entries.push(...embeddedBookRows(card));
                loadedBooks.push(book);
            } catch {
                failedBooks.push(book);
            }
        });
        const attendees = sourceCharacters(ctx(), knownCharacters);
        const materials = entries.filter(entry => entry.canImport).map(entry => ({
            id:entry.entryId, title:entry.title, text:entry.content,
        }));
        const interpretations = analyze && review ? await review('people', materials,
            { player:ctx().name1, chat:ctx().chatId, cards:activeCards(ctx()).map(card => card.avatar) }, { isCurrent:guard.isValid }) : null;
        verifyChat(guard);
        return {
            entries: worldbookImportCandidates(entries, attendees, readWorldbookRoles(), interpretations),
            books, loadedBooks, failedBooks,
        };
    }

    async function loadConfirmedRows(book, entryId, context, guard) {
        const avatar = embeddedAvatar(entryId);
        if (!avatar) {
            if (!(await bookNames(context)).includes(book)) throw new Error('这本世界书已不关联当前聊天。');
            verifyChat(guard);
            return standaloneBookRows(book, context);
        }
        const source = activeCardEntries(context).find(([, card]) => card.avatar === avatar);
        const card = source && await fullCard(context, ...source, guard);
        if (!card?.data?.character_book || embeddedBookName(card) !== book) {
            throw new Error('这本世界书已不关联当前聊天。');
        }
        const primary = primaryWorldbook(card);
        if (primary) {
            const available = await standaloneBookRows(primary, ctx()).then(() => true, () => false);
            verifyChat(guard);
            if (available) throw new Error('这本内嵌世界书已不关联当前聊天，请刷新后使用已绑定的世界书。');
        }
        const latest = activeCards(ctx()).find(active => active.avatar === avatar);
        if (!latest?.data?.character_book || embeddedBookName(latest) !== book || primaryWorldbook(latest) !== primary) {
            throw new Error('这本世界书已不关联当前聊天。');
        }
        return embeddedBookRows(latest);
    }

    async function saveConfirmed(request, knownCharacters, guard) {
        verifyChat(guard);
        const context = ctx();
        const { book, entryId, characterName, expectedContent, expectedSourceSignature, profileExcerpt } = request;
        const entries = await loadConfirmedRows(book, entryId, context, guard);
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
        const role = prepareWorldbookRole(
            entry, characterName, sourceCharacters(current, knownCharacters), readWorldbookRoles(), { profileExcerpt },
        );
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
        const confirmedRequest = { ...request };
        const result = pending.then(() => saveConfirmed(confirmedRequest, knownCharacters, guard));
        pending = result.catch(() => {});
        return result;
    }

    return { list, confirm };
}
