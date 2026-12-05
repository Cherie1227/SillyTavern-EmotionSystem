import { ROLE_MODULES, createRoleSwitch, suggestRoleImport } from './index.js';

const dateDigits = '[0-9〇零一二三四五六七八九十两]';
const declaredDate = new RegExp(
    `^(?:${dateDigits}{1,4}年(?:${dateDigits}{1,3}月(?:${dateDigits}{1,3}[日号])?)?|${dateDigits}{1,3}月${dateDigits}{1,3}[日号])$`,
    'u',
);

function normalizeName(value) {
    return typeof value === 'string' ? value.normalize('NFKC').trim().replace(/\s+/gu, ' ') : '';
}

function nameKey(value) {
    return normalizeName(value).toLowerCase();
}

function declaredCharacterName(content) {
    let name = '';
    const fields = /^[ \t\u3000]*(?:角色名|姓名)[ \t\u3000]*[：:][ \t\u3000]*([^\r\n]*)$/gmu;
    for (const [, field] of content.matchAll(fields)) {
        const candidate = normalizeName(field);
        if (!candidate || candidate.length > 80 || !/^[\p{L}\p{M}\p{N} .·・'’_-]+$/u.test(candidate)
            || !/\p{L}/u.test(candidate) || declaredDate.test(candidate)) return '';
        if (name && nameKey(name) !== nameKey(candidate)) return '';
        name ||= candidate;
    }
    return name;
}

export function worldbookRoleRows(book, data) {
    if (!data?.entries || typeof data.entries !== 'object') throw new Error('世界书没有可读取的条目。');
    return Object.entries(data.entries).flatMap(([fallbackId, entry]) => {
        if (!entry || typeof entry !== 'object') return [];
        const uid = entry.uid ?? entry.id ?? fallbackId;
        if (uid === '') return [];
        const rawKeys = entry.key ?? entry.keys;
        const keys = Array.isArray(rawKeys)
            ? rawKeys.filter(key => typeof key === 'string').map(key => key.trim()).filter(Boolean)
            : [];
        const title = String(entry.comment || entry.title || keys.join('、')).trim() || '未命名条目';
        const content = String(entry.content ?? '').trim();
        const keysAreRegex = [entry.keysAreRegex, entry.use_regex, entry.useRegex, entry.isRegex].includes(true);
        const disabled = Boolean(entry.disable || entry.disabled);
        const markers = [title, ...keys, content].join('\n');
        const narrativeArchive = entry.sourceType === 'anima-history' || entry.sourceType === 'anima-knowledge'
            || /[<\[]\/?ANIMA_(?:Chat_History|Knowledge)_Container(?=[\s>\]])/iu.test(markers);
        const entryId = JSON.stringify([book, String(uid)]);
        return [{
            entryId, book, title, keys, content, keysAreRegex, disabled,
            declaredName: declaredCharacterName(content),
            canImport: Boolean(content) && !disabled && !narrativeArchive,
            sourceSignature: JSON.stringify([title, keys, keysAreRegex, disabled, narrativeArchive]),
        }];
    });
}

function normalizeKnownCharacters(roles) {
    return roles.filter(Boolean).map(role => ({
        characterId: role.characterId ?? role.key,
        characterName: role.characterName ?? role.name,
        characterKind: role.characterKind ?? role.kind,
        aliases: role.aliases,
    }));
}

function matchesKnownName(role, key) {
    return nameKey(role.characterName) === key
        || (Array.isArray(role.aliases) && role.aliases.some(alias => nameKey(alias) === key));
}

export function worldbookImportCandidates(entries, knownCharacters, importedRoles = []) {
    const characters = normalizeKnownCharacters([...knownCharacters, ...importedRoles]);
    const known = characters.filter(character => character.characterKind !== 'user');
    const { otherEntries } = suggestRoleImport({
        cards: known,
        worldEntries: entries.map(entry => ({ ...entry, isRegex: entry.keysAreRegex })),
        limit: 0,
    });
    const importedEntries = new Set(importedRoles.map(role => role.sourceEntryId));
    return otherEntries.map(entry => {
        const hint = entry.sourceMatch;
        const declaredName = entry.declaredName;
        const matched = hint.status === 'matched' && known.find(role => role.characterId === hint.characterId);
        const declaredKey = nameKey(declaredName);
        const declared = declaredKey ? characters.filter(role => matchesKnownName(role, declaredKey)) : [];
        const conflicting = hint.status === 'ambiguous' || declared.length > 1
            || Boolean(declaredKey && matched && !matchesKnownName(matched, declaredKey));
        const existing = conflicting ? null : declared[0] || matched;
        return {
            entryId: entry.entryId,
            book: entry.book,
            title: entry.title,
            content: entry.content,
            sourceSignature: entry.sourceSignature,
            suggestedName: conflicting ? '' : declaredName || existing?.characterName || '',
            matchedKeyword: hint.matchedKeyword,
            existingName: existing?.characterName,
            conflicting,
            imported: importedEntries.has(entry.entryId),
            canImport: entry.canImport,
        };
    });
}

export function prepareWorldbookRole(entry, characterName, knownCharacters, importedRoles = []) {
    if (!entry?.canImport) throw new Error('这个世界书条目已停用或不能收录为角色。');
    const name = normalizeName(characterName);
    if (!name) throw new Error('请填写需要收录的角色名。');
    if (name.length > 80 || /[\u0000-\u001F\u007F]/u.test(characterName.trim())) {
        throw new Error('角色名应为不超过 80 字的一行文本。');
    }
    const key = nameKey(name);
    const characterId = `npc:${key}`;
    if (normalizeKnownCharacters([...knownCharacters, ...importedRoles]).some(
        role => matchesKnownName(role, key) || role.characterId === characterId,
    )) throw new Error(`名单中已有同名角色或登记别名“${name}”。`);
    if (importedRoles.some(role => role.sourceEntryId === entry.entryId)) {
        throw new Error('这个世界书条目已收录。');
    }
    const switches = createRoleSwitch({
        characterId,
        role: 'npc',
        modules: Object.fromEntries(ROLE_MODULES.map(module => [module, { analyze: false, inject: false }])),
    }).characterSwitch;
    return {
        ...switches,
        characterName: name,
        characterKind: 'npc',
        profile: entry.content,
        profileSource: 'world',
        sourceEntryId: entry.entryId,
        trackingEnabled: false,
    };
}
