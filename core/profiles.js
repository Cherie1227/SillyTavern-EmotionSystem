function clean(value, maxLength = Infinity) {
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
        description: clean(description),
    };
}

export { normalizeWorldInfoEntries } from './worldbooks.js';
