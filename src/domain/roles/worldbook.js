import { ROLE_MODULES, createRoleSwitch, suggestRoleImport } from './index.js';
import { sha256 } from '../history/digest.js';

const dateDigits = '[0-9〇零一二三四五六七八九十两]';
const declaredDate = new RegExp(
    `^(?:${dateDigits}{1,4}年(?:${dateDigits}{1,3}月(?:${dateDigits}{1,3}[日号])?)?|${dateDigits}{1,3}月${dateDigits}{1,3}[日号])$`,
    'u',
);
const explicitName = /^(?:角色姓名|角色名|真实姓名|姓名|本名|character name)\s*:\s*(.*)$/iu;
const characterTitle = /^(?:人物档案|角色档案|人物信息|角色信息|人物|角色|character|npc)\s*[:|]\s*(.+)$/iu;
const profileField = /^(年龄|年纪|性别|职业|职务|身份|外貌|性格)\s*:\s*(\S.*)$/u;
const humanAge = /^(?:\d+|[〇零一二三四五六七八九十两百]+)\s*[岁歲]?$/u;
const gender = /^(?:男|女|男性|女性|非二元|male|female|non-binary|nonbinary)$/iu;

function normalizeName(value) {
    return typeof value === 'string' ? value.normalize('NFKC').trim().replace(/\s+/gu, ' ') : '';
}

function nameKey(value) {
    return normalizeName(value).toLowerCase();
}

function validCharacterName(name) {
    return Boolean(name && name.length <= 80 && /^[\p{L}\p{M}\p{N} .·・'’_-]+$/u.test(name)
        && /\p{L}/u.test(name) && !declaredDate.test(name));
}

function unstyle(line) {
    const text = line.normalize('NFKC').trim().replace(/^(?:#{1,6}|[-*+•])\s+/u, '');
    return text.replace(/^(\*\*|__)(.+?)\1(?=[:\s]|$)/u, '$2');
}

function profileGroup(field, value) {
    if (field === '年龄' || field === '年纪') return humanAge.test(value) ? 'age' : '';
    if (field === '性别') return gender.test(value) ? 'gender' : '';
    if (field === '职业' || field === '职务') return 'occupation';
    return field;
}

function hasCharacterProfile(lines) {
    const groups = new Set();
    for (const line of lines) {
        const field = profileField.exec(line);
        if (!field) break;
        const group = profileGroup(field[1], field[2]);
        if (group) groups.add(group);
    }
    return groups.size >= 2 && ['age', 'gender', 'occupation'].some(group => groups.has(group));
}

function proposedCharacterName(content, { title, keys, keysAreRegex }) {
    const lines = content.split(/\r?\n/u).map(unstyle).filter(Boolean);
    let declared = '';
    for (const line of lines) {
        const field = explicitName.exec(line);
        if (!field) continue;
        const candidate = normalizeName(unstyle(field[1]));
        if (!validCharacterName(candidate) || (declared && nameKey(declared) !== nameKey(candidate))) return '';
        declared ||= candidate;
    }

    // A label, keyword or bare name-like line can also describe a place or item.
    // Only suggest a bare heading when the keyword and person framing agree.
    const heading = normalizeName(lines[0]);
    if (keysAreRegex || !validCharacterName(heading) || !keys.some(key => nameKey(key) === nameKey(heading))) return declared;
    const titleName = characterTitle.exec(normalizeName(title))?.[1];
    if (titleName && nameKey(titleName) !== nameKey(heading)) return '';
    if (!titleName && !hasCharacterProfile(lines.slice(1))) return declared;
    if (declared && nameKey(declared) !== nameKey(heading)) return '';
    return declared || heading;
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
        const explicitTitle = String(entry.comment || entry.title || '').trim();
        const title = explicitTitle || keys.join('、') || '未命名条目';
        const content = String(entry.content ?? '').trim();
        const keysAreRegex = [entry.keysAreRegex, entry.use_regex, entry.useRegex, entry.isRegex].includes(true);
        const disabled = Boolean(entry.disable || entry.disabled);
        const markers = [title, ...keys, content].join('\n');
        const narrativeArchive = entry.sourceType === 'anima-history' || entry.sourceType === 'anima-knowledge'
            || /[<\[]\/?ANIMA_(?:Chat_History|Knowledge)_Container(?=[\s>\]])|<\/?(?:recalledMemories|immediateHistory)\b/iu.test(markers);
        const entryId = JSON.stringify([book, String(uid)]);
        return [{
            entryId, book, title, keys, content, keysAreRegex, disabled,
            declaredName: proposedCharacterName(content, { title: explicitTitle, keys, keysAreRegex }),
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

export function worldbookImportCandidates(entries, knownCharacters, importedRoles = [], interpretations) {
    const characters = normalizeKnownCharacters([...knownCharacters, ...importedRoles]);
    const known = characters.filter(character => character.characterKind !== 'user');
    const { otherEntries } = suggestRoleImport({
        cards: known,
        worldEntries: entries.map(entry => ({ ...entry, isRegex: entry.keysAreRegex })),
        limit: 0,
    });
    const importedEntries = new Map();
    for (const role of importedRoles) {
        if (!importedEntries.has(role.sourceEntryId)) importedEntries.set(role.sourceEntryId, []);
        importedEntries.get(role.sourceEntryId).push({ characterId: role.characterId, characterName: role.characterName });
    }
    return otherEntries.map(entry => {
        const hint = entry.sourceMatch;
        const person = interpretations?.get(entry.entryId)?.person;
        const attested = entry.canImport && typeof person?.reason === 'string' && person.reason.trim()
            && typeof person.quote === 'string' && person.quote.trim() && entry.content.includes(person.quote);
        const excluded = attested && person.excluded === true;
        const semanticName = attested && !excluded && typeof person.name === 'string'
            && person.name.trim() === person.name && person.name.length > 0 && person.name.length <= 80
            && !/[\u0000-\u001f\u007f]/u.test(person.name) && person.quote.includes(person.name) && person.quote.trim() !== person.name;
        const declaredName = excluded ? '' : semanticName ? person.name : entry.declaredName;
        const matched = !excluded && !semanticName && hint.status === 'matched' && known.find(role => role.characterId === hint.characterId);
        const declaredKey = nameKey(declaredName);
        const declared = declaredKey ? characters.filter(role => matchesKnownName(role, declaredKey)) : [];
        const conflicting = (!semanticName && !excluded && hint.status === 'ambiguous') || declared.length > 1
            || Boolean(declaredKey && matched && !matchesKnownName(matched, declaredKey));
        const existing = conflicting ? null : declared[0] || matched;
        const confirmedRoles = importedEntries.get(entry.entryId) ?? [];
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
            imported: confirmedRoles.length > 0,
            importedRoles: confirmedRoles,
            canImport: entry.canImport,
        };
    });
}

function editorText(text) {
    return text.replace(/\r\n?/gu, '\n');
}

function verbatimExcerpt(content, excerpt) {
    const selected = editorText(excerpt);
    const start = editorText(content).indexOf(selected);
    if (start < 0) throw new Error('角色资料必须是条目中的一段连续原文。');
    const end = start + selected.length;
    let sourceStart = start;
    let sourceEnd = end;
    let removed = 0;
    // HTML textareas expose LF for CRLF. Restore the original span before storing.
    for (const match of content.matchAll(/\r\n/gu)) {
        const editorIndex = match.index - removed;
        if (editorIndex >= end) break;
        if (editorIndex < start) sourceStart++;
        sourceEnd++;
        removed++;
    }
    return content.slice(sourceStart, sourceEnd);
}

/** A legacy import may contain the full entry selected for the first person.
 * Later, individually confirmed passages in that entry belong to their owner.
 * Only remove uniquely located whole lines; retain the user's stored original. */
export function importedProfileMaterials(characterId, importedRoles) {
    const role = importedRoles.find(person => person.characterId === characterId);
    const text = role?.profile;
    if (typeof text !== 'string' || !text.trim()) return [];
    if (!role.sourceEntryId || role.profileSelection === 'excerpt') return [text];
    const ranges = [];
    let sourceDigest = role.sourceEntryDigest;
    for (const peer of importedRoles) {
        if (peer.characterId === characterId || peer.sourceEntryId !== role.sourceEntryId || peer.profileSelection !== 'excerpt'
            || typeof peer.profile !== 'string' || !peer.sourceEntryDigest) continue;
        // If an older record has no selection flag, strict containment alone
        // cannot tell a complete entry from deliberately overlapping excerpts.
        sourceDigest ??= sha256(text);
        if (sourceDigest !== peer.sourceEntryDigest) continue;
        const part = peer.profile.trim();
        if (!part || part.length >= text.trim().length) continue;
        const start = text.indexOf(part), end = start + part.length;
        if (start < 0 || start !== text.lastIndexOf(part) || !/(?:^|\n)[\t ]*$/u.test(text.slice(0,start))
            || !/^[\t ]*(?:\r?\n|$)/u.test(text.slice(end))) continue;
        ranges.push([start,end]);
    }
    const passages = [];
    let start = 0;
    for (const [left,right] of ranges.sort((a,b)=>a[0]-b[0])) {
        if (left > start && text.slice(start,left).trim()) passages.push(text.slice(start,left));
        start = Math.max(start,right);
    }
    if (text.slice(start).trim()) passages.push(text.slice(start));
    return passages;
}

export function prepareWorldbookRole(entry, characterName, knownCharacters, importedRoles = [], { profileExcerpt } = {}) {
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
    const confirmedRoles = importedRoles.filter(role => role.sourceEntryId === entry.entryId);
    if (profileExcerpt !== undefined && typeof profileExcerpt !== 'string') {
        throw new Error('角色资料必须是条目中的一段连续原文。');
    }
    const explicitExcerpt = Boolean(profileExcerpt?.trim());
    if (!explicitExcerpt && confirmedRoles.length) throw new Error('这个世界书条目已收录角色。请为新角色选取一段专属原文。');
    const profile = explicitExcerpt ? verbatimExcerpt(entry.content, profileExcerpt) : entry.content;
    const selectedText = editorText(profile).trim();
    if (confirmedRoles.some(role => typeof role.profile === 'string' && editorText(role.profile).trim() === selectedText)) {
        throw new Error('这段角色资料已被同一条目的其他角色收录。');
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
        profile,
        profileSelection: explicitExcerpt ? 'excerpt' : 'entry',
        sourceEntryDigest: sha256(entry.content),
        profileSource: 'world',
        sourceEntryId: entry.entryId,
        trackingEnabled: false,
    };
}
