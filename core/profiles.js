function clean(value, maxLength) {
    return String(value || '').trim().slice(0, maxLength);
}

export function readUserPersona({ name = '', powerUserSettings = {}, chatMetadata = {} } = {}) {
    const avatar = String(chatMetadata.persona || powerUserSettings.default_persona || '');
    const stored = powerUserSettings.persona_descriptions?.[avatar];
    const storedDescription = typeof stored === 'string' ? stored : stored?.description || '';
    const description = powerUserSettings.persona_description || storedDescription;
    return {
        name: clean(name, 200),
        avatar,
        description: clean(description, 8000),
    };
}

export function normalizeWorldInfoEntries(entries, options = {}) {
    if (!Array.isArray(entries)) return [];
    const maxEntries = Math.max(0, Number(options.maxEntries ?? 20));
    const maxChars = Math.max(0, Number(options.maxChars ?? 16000));
    const normalized = [];
    let total = 0;
    for (const entry of entries) {
        if (normalized.length >= maxEntries || total >= maxChars) break;
        const content = clean(entry?.content, Math.min(4000, maxChars - total));
        if (!content) continue;
        const keys = Array.isArray(entry.key) ? entry.key.map(String).filter(Boolean).slice(0, 20) : [];
        normalized.push({
            entryId: clean(entry.uid ?? entry.id ?? normalized.length, 100),
            title: clean(entry.comment || keys.join('、') || '未命名条目', 200),
            keys,
            content,
        });
        total += content.length;
    }
    return normalized;
}
