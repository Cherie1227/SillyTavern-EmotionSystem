import { normalizeCharacterName, npcCharacterId } from './schema.js';
import { createCharacterState, ensureChatState } from './state.js';

function hashString(text) {
    let hash = 2166136261;
    for (let index = 0; index < text.length; index += 1) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
}

export function userRosterEntry(persona) {
    const characterName = normalizeCharacterName(persona?.name);
    if (!characterName) return null;
    const identity = String(persona?.avatar || characterName.toLocaleLowerCase('en-US'));
    return {
        characterId: `user:${hashString(identity)}`,
        characterName,
        characterKind: 'user',
        profile: String(persona?.description || ''),
        profileSource: 'user',
        trackingEnabled: false,
        sourceLabel: '用户人设',
    };
}

function sourceLabel(character) {
    if (character.characterKind === 'user') return '用户人设';
    if (character.profileSource === 'manual') return '手动建档';
    if (character.profileSource === 'world') return '世界书';
    if (character.profileSource === 'narrative') return '正文 NPC';
    return '角色卡';
}

export function buildCharacterRoster({ state, candidates = [], userPersona = null, worldInfoEntries = [] } = {}) {
    const clean = ensureChatState(state);
    const characters = new Map();
    const add = (entry) => {
        if (!entry?.characterId || !entry.characterName) return;
        const previous = characters.get(entry.characterId);
        characters.set(entry.characterId, {
            ...previous,
            ...entry,
            profile: entry.profileFields ? entry.profile : entry.profile || previous?.profile || '',
            profileSource: entry.profileSource || previous?.profileSource || '',
            trackingEnabled: typeof previous?.trackingEnabled === 'boolean'
                ? previous.trackingEnabled
                : entry.trackingEnabled !== false,
            sourceLabel: entry.sourceLabel || previous?.sourceLabel || sourceLabel(entry),
        });
    };
    for (const stored of Object.values(clean.characters)) add({ ...stored, sourceLabel: sourceLabel(stored) });
    for (const candidate of candidates) add({ ...candidate, characterKind: 'card', sourceLabel: '角色卡' });
    add(userRosterEntry(userPersona));

    const byName = new Map();
    const byWorldEntry = new Map();
    for (const character of characters.values()) {
        const name = normalizeCharacterName(character.characterName).toLocaleLowerCase('en-US');
        const matches = byName.get(name) || [];
        matches.push(character.characterId);
        byName.set(name, matches);
        if (character.sourceEntryId) {
            const current = byWorldEntry.get(character.sourceEntryId);
            byWorldEntry.set(character.sourceEntryId, current === undefined ? character.characterId : '');
        }
    }
    const worldEntries = (worldInfoEntries || []).map((entry) => {
        const name = normalizeCharacterName(entry.title);
        const matches = byName.get(name.toLocaleLowerCase('en-US')) || [];
        return {
            entryId: String(entry.entryId),
            book: entry.book || '', uid: String(entry.uid ?? ''),
            name,
            content: entry.content,
            matchedCharacterId: byWorldEntry.get(String(entry.entryId)) ?? (matches.length === 1 ? matches[0] : ''),
        };
    });
    return {
        characters: [...characters.values()].sort((a, b) => a.characterName.localeCompare(b.characterName, 'zh-CN')),
        worldEntries,
    };
}

export function synchronizeCharacterRoster(rawState, options = {}) {
    const state = ensureChatState(rawState);
    const roster = buildCharacterRoster({ ...options, state });
    const addedCharacterIds = [];
    let changed = false;
    for (const entry of roster.characters) {
        const existing = state.characters[entry.characterId];
        const character = existing || createCharacterState(entry.characterId, entry.characterName, entry.characterKind);
        const before = [character.characterName, character.profile, character.profileSource];
        if (!existing) {
            character.trackingEnabled = entry.trackingEnabled !== false;
            addedCharacterIds.push(entry.characterId);
        }
        character.characterName = entry.characterName;
        if ((entry.profileFields || entry.profile) && !['manual', 'world', 'narrative'].includes(character.profileSource)) {
            character.profile = entry.profile;
            character.profileSource = entry.profileSource || entry.characterKind;
        }
        if (!existing || character.characterName !== before[0] || character.profile !== before[1]
            || character.profileSource !== before[2]) changed = true;
        state.characters[entry.characterId] = character;
    }
    if (changed) state.revision += 1;
    return { state, roster, addedCharacterIds, changed };
}

export function createWorldCharacter(state, entryId, worldInfoEntries = [], {
    characterName: confirmedName, trackingEnabled = true, knownCharacters = [],
} = {}) {
    const matches = (worldInfoEntries ?? []).filter(item => item && String(item.entryId) === String(entryId));
    if (matches.length !== 1) throw new Error('世界书条目已失效或身份不唯一，请刷新角色来源后重试。');
    const [entry] = matches;
    if (entry.disabled || entry.disable || (entry.sourceType && entry.sourceType !== 'world')) {
        throw new Error('这个世界书条目已停用或不能收录为角色。');
    }
    const enteredName = typeof confirmedName === 'string' ? confirmedName.trim() : confirmedName;
    if (enteredName !== undefined && (typeof enteredName !== 'string' || enteredName.length > 80
        || enteredName.normalize('NFKC').length > 80 || /[\u0000-\u001F\u007F]/u.test(enteredName))) {
        throw new Error('角色名应为不超过 80 字的一行文本。');
    }
    const characterName = normalizeCharacterName(enteredName === undefined ? entry.title : enteredName);
    if (!characterName) {
        throw new Error(confirmedName === undefined ? '这个世界书条目没有可作为角色名的标题。' : '请填写需要收录的角色名。');
    }
    const characterId = npcCharacterId(characterName);
    const known = [...Object.values(state.characters), ...(knownCharacters ?? [])].filter(Boolean);
    if (known.some(character => npcCharacterId(character.characterName) === characterId || character.characterId === characterId)) {
        throw new Error(`名单中已有同名角色“${characterName}”，无需重复收录。`);
    }
    if (known.some(character => character.sourceEntryId === String(entry.entryId))) {
        throw new Error('这个世界书条目已收录，无需重复建档。');
    }
    const character = createCharacterState(characterId, characterName, 'npc');
    character.profile = String(entry.content || '');
    character.profileSource = 'world';
    character.sourceEntryId = String(entry.entryId);
    character.trackingEnabled = trackingEnabled === true;
    return character;
}
