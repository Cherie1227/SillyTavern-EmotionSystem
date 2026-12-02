function clean(value, maxLength = Infinity) {
    return String(value || '').trim().slice(0, maxLength);
}

export function messagePersonaAvatar(message) {
    if (!message?.is_user) return '';
    const explicit = message.original_avatar || message.avatar;
    if (typeof explicit === 'string' && explicit) return explicit;
    if (typeof message.force_avatar !== 'string' || !message.force_avatar) return '';
    try {
        const url = new URL(message.force_avatar, 'https://localhost/');
        if (url.pathname.endsWith('/thumbnail') && url.searchParams.get('type') === 'persona') return url.searchParams.get('file') || '';
        const direct = url.pathname.match(/\/User(?:%20| )Avatars\/([^/]+)$/iu);
        return direct ? decodeURIComponent(direct[1]) : '';
    } catch { return ''; }
}

export function messageBelongsToPlayer(message, player) {
    if (!message?.is_user || !player?.key) return false;
    const avatar = messagePersonaAvatar(message);
    if (avatar && player.key !== player.name && player.key !== '{{user}}') return avatar === player.key;
    const name = message.name;
    if (!name || !(player.name === name || player.aliases?.includes(name))) return false;
    // An unlabelled historical floor can be attributed by name only when the
    // host identifies that name uniquely, or when the name itself is the key.
    return player.key === name || player.uniqueNames?.includes(name) === true;
}

export function personaIdentity(persona, configured = {}, messages = []) {
    const aliases = new Set(['{{user}}', persona.name].filter(Boolean));
    const owners = new Map();
    function register(name, avatar) {
        if (!name || !avatar) return;
        if (!owners.has(name)) owners.set(name, new Set());
        owners.get(name).add(avatar);
        if (avatar === persona.avatar) aliases.add(name);
    }
    for (const [avatar, name] of Object.entries(configured || {})) register(name,avatar);
    for (const message of messages || []) {
        if (message?.is_user) register(message.name,messagePersonaAvatar(message));
    }
    return { name:persona.name, key:persona.avatar || persona.name || '{{user}}', aliases:[...aliases].sort(),
        uniqueNames:[...aliases].filter(name => owners.get(name)?.size === 1 && owners.get(name).has(persona.avatar)) };
}

export function readUserPersona({ name = '', activeAvatar = '', powerUserSettings = {}, chatMetadata = {} } = {}) {
    const personas = powerUserSettings.personas || {};
    const matching = Object.keys(personas).filter(key => personas[key] === name);
    const candidate = chatMetadata.persona || powerUserSettings.default_persona || '';
    const avatar = (typeof activeAvatar === 'string' && activeAvatar) || chatMetadata.persona || (matching.length === 1 ? matching[0]
        : !matching.length && (!personas[candidate] || personas[candidate] === name) ? candidate : '');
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
