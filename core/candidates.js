export function readCardFields(character) {
    const data = character?.data || {};
    return Object.fromEntries(['description', 'personality', 'scenario', 'mes_example']
        .map((key) => [key, String(data[key] || character?.[key] || '')])
        .filter(([, value]) => value.trim()));
}

export function discoverCandidates({
    characters = [],
    characterId = null,
    groups = [],
    groupId = null,
    chat = [],
    historyLength = 12,
} = {}) {
    const roster = Array.isArray(characters) ? characters.filter(Boolean) : [];
    const byAvatar = new Map(roster.filter((character) => character.avatar).map((character) => [String(character.avatar), character]));
    const candidates = new Map();
    const add = (character) => {
        if (!character) return;
        const id = String(character.avatar || character.name || '').trim();
        if (!id || candidates.has(id)) return;
        const profileFields = readCardFields(character);
        candidates.set(id, {
            characterId: id,
            characterName: String(character.name || id),
            profile: Object.values(profileFields).join('\n\n'),
            profileFields,
        });
    };
    const addName = (name) => {
        const normalized = String(name || '').trim();
        if (!normalized) return;
        const matches = roster.filter((character) => String(character.name || '') === normalized);
        if (matches.length === 1) add(matches[0]);
    };
    const addReference = (reference) => {
        if (!reference) return;
        if (typeof reference === 'object') {
            add(reference.character || reference);
            return;
        }
        const id = String(reference);
        if (byAvatar.has(id)) add(byAvatar.get(id));
        else addName(id);
    };

    if (groupId !== null && groupId !== undefined) {
        const group = (groups || []).find((item) => String(item?.id) === String(groupId));
        for (const member of group?.members || []) addReference(member);
    }

    if (!candidates.size && characterId !== null && characterId !== undefined) {
        add(roster[characterId] || byAvatar.get(String(characterId)));
    }

    const recentCharacterMessages = (Array.isArray(chat) ? chat : [])
        .filter((message) => !message?.is_user && !message?.is_system && String(message?.mes || '').trim())
        .slice(-Math.max(1, Number(historyLength) || 12))
        .reverse();
    for (const message of recentCharacterMessages) {
        addReference(message?.original_avatar || message?.avatar || message?.extra?.avatar || '');
        if (!candidates.has(String(message?.original_avatar || message?.avatar || message?.extra?.avatar || ''))) {
            addName(message?.name);
        }
    }
    return [...candidates.values()];
}
