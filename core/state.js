import { EMOTION_BY_ID, SCHEMA_VERSION } from './constants.js';

export function clamp(value, min, max) {
    const number = Number(value);
    if (!Number.isFinite(number)) return min <= 0 && max >= 0 ? 0 : min;
    return Math.min(max, Math.max(min, number));
}

export function round(value, digits = 2) {
    const factor = 10 ** digits;
    return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function clone(value) {
    return structuredClone(value);
}

export function createEmotionState(definition) {
    return {
        id: definition.id,
        label: definition.label,
        value: 0,
        criticalType: definition.criticalType,
        rootId: '',
        cause: '',
        unresolvedFloor: 0,
        pendingRelease: false,
        aftershock: false,
        lastEventId: '',
    };
}

export function createCharacterState(characterId, characterName = characterId, characterKind = 'card') {
    return {
        characterId,
        characterName,
        characterKind: characterKind === 'npc' ? 'npc' : 'card',
        profile: '',
        profileSource: '',
        pad: { P: 0, A: 0, D: 0 },
        stress: 0,
        fatigue: 0,
        emotions: {},
        processedEvents: [],
        lastChangedTurn: null,
    };
}

export function createChatState() {
    return {
        schemaVersion: SCHEMA_VERSION,
        revision: 0,
        characters: {},
        processedTurns: [],
        snapshots: [],
        eventLog: [],
        injectionLog: [],
        injection: { mode: 'auto', characterIds: [] },
    };
}

function stringArray(value, limit) {
    if (!Array.isArray(value)) return [];
    return value.filter((item) => typeof item === 'string' && item.length > 0).slice(-limit);
}

export function ensureCharacterState(raw, fallbackId = '') {
    const characterId = String(raw?.characterId || fallbackId || 'unknown');
    const characterKind = raw?.characterKind === 'npc' || characterId.startsWith('npc:') ? 'npc' : 'card';
    const base = createCharacterState(characterId, String(raw?.characterName || characterId), characterKind);
    base.profile = String(raw?.profile || '').slice(0, 14000);
    base.profileSource = ['manual', 'narrative'].includes(raw?.profileSource) ? raw.profileSource : '';
    base.pad = {
        P: clamp(raw?.pad?.P ?? 0, -1, 1),
        A: clamp(raw?.pad?.A ?? 0, -1, 1),
        D: clamp(raw?.pad?.D ?? 0, -1, 1),
    };
    base.stress = clamp(raw?.stress ?? 0, 0, 100);
    base.fatigue = clamp(raw?.fatigue ?? 0, 0, 100);
    base.processedEvents = stringArray(raw?.processedEvents, 300);
    base.lastChangedTurn = typeof raw?.lastChangedTurn === 'string' ? raw.lastChangedTurn : null;

    if (raw?.emotions && typeof raw.emotions === 'object') {
        for (const [id, stored] of Object.entries(raw.emotions)) {
            const definition = EMOTION_BY_ID[id];
            if (!definition || !stored || typeof stored !== 'object') continue;
            const emotion = createEmotionState(definition);
            emotion.value = clamp(stored.value ?? 0, 0, 100);
            emotion.rootId = String(stored.rootId || '').slice(0, 160);
            emotion.cause = String(stored.cause || '').slice(0, 500);
            emotion.unresolvedFloor = clamp(stored.unresolvedFloor ?? 0, 0, 100);
            emotion.pendingRelease = definition.criticalType === 'release' && Boolean(stored.pendingRelease);
            emotion.aftershock = Boolean(stored.aftershock);
            emotion.lastEventId = String(stored.lastEventId || '').slice(0, 160);
            if (emotion.pendingRelease) emotion.value = 100;
            base.emotions[id] = emotion;
        }
    }
    return base;
}

export function ensureChatState(raw) {
    const base = createChatState();
    if (!raw || typeof raw !== 'object') return base;
    base.revision = Math.max(0, Math.floor(clamp(raw.revision ?? 0, 0, Number.MAX_SAFE_INTEGER)));
    base.processedTurns = stringArray(raw.processedTurns, 100);
    base.snapshots = Array.isArray(raw.snapshots) ? clone(raw.snapshots).slice(-10) : [];
    base.eventLog = Array.isArray(raw.eventLog) ? clone(raw.eventLog).slice(-100) : [];
    base.injectionLog = Array.isArray(raw.injectionLog) ? clone(raw.injectionLog).slice(-100) : [];
    base.injection = {
        mode: raw.injection?.mode === 'custom' ? 'custom' : 'auto',
        characterIds: stringArray(raw.injection?.characterIds, 100).map((id) => id.slice(0, 200)),
    };
    if (raw.characters && typeof raw.characters === 'object') {
        for (const [id, character] of Object.entries(raw.characters)) {
            base.characters[id] = ensureCharacterState(character, id);
        }
    }
    return base;
}
