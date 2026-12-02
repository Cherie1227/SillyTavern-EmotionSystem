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
        roots: [],
        rootId: '',
        cause: '',
        unresolvedFloor: 0,
        pendingRelease: false,
        aftershock: false,
        lastEventId: '',
    };
}

// Combine independent causes without letting a collection of weak causes round up
// to a pending release. A single cause retains the original intensity exactly.
function combineRootValues(roots, field) {
    if (roots.some((root) => root[field] >= 100)) return 100;
    const remaining = roots.reduce((fraction, root) => fraction * (1 - root[field] / 100), 1);
    return Math.min(99.99, round(100 * (1 - remaining)));
}

export function refreshEmotionSummary(emotion) {
    emotion.value = combineRootValues(emotion.roots, 'value');
    emotion.unresolvedFloor = combineRootValues(emotion.roots, 'unresolvedFloor');
    emotion.pendingRelease = emotion.roots.some((root) => root.pendingRelease);
    emotion.aftershock = emotion.roots.some((root) => root.aftershock);
    const primary = emotion.roots.reduce((best, root) => !best || root.value > best.value ? root : best, null);
    emotion.rootId = primary?.rootId || '';
    emotion.cause = primary?.cause || '';
    emotion.lastEventId = primary?.lastEventId || '';
}

function readEmotionRoot(raw, definition) {
    const pendingRelease = definition.criticalType === 'release' && raw.pendingRelease === true;
    const value = pendingRelease ? 100 : clamp(raw.value, 0, 100);
    return {
        rootId: String(raw.rootId || 'legacy:' + definition.id).trim().slice(0, 160),
        cause: String(raw.cause || '').slice(0, 500),
        value,
        unresolvedFloor: clamp(raw.unresolvedFloor, 0, value),
        pendingRelease,
        aftershock: definition.criticalType === 'release' && Boolean(raw.aftershock),
        lastEventId: String(raw.lastEventId || '').slice(0, 200),
    };
}

export const DESIRE_DOMAINS = Object.freeze(['relationship', 'work', 'life', 'experience', 'intimacy']);
export const DRIVE_KINDS = Object.freeze(['impulse', 'sexualUrge', 'attraction']);

export function normalizeDesireDomains(value) {
    return Array.isArray(value) ? [...new Set(value.filter((domain) => DESIRE_DOMAINS.includes(domain)))] : [];
}

export function describeDrive(raw) {
    if (!raw || !DRIVE_KINDS.includes(raw.kind)) return null;
    const clean = (text, limit) => String(text || '').normalize('NFKC').trim().replace(/\s+/gu, ' ').slice(0, limit);
    const target = clean(raw.target, 160);
    const cause = clean(raw.cause, 500);
    const label = raw.kind === 'attraction' ? '持续性吸引' : raw.kind === 'sexualUrge' ? '当下性欲' : clean(raw.label, 200);
    if (!label || !cause || (raw.kind === 'attraction' && !target)) return null;
    return { kind: raw.kind, label, target, cause };
}

export function createDesireState(desireId, label = '') {
    return {
        id: desireId,
        label,
        target: '',
        rootId: '',
        polarity: 'constructive',
        direction: 'approach',
        strength: 0,
        urgency: 0,
        urgencyCue: 'ongoing',
        domains: [],
        frustration: 0,
        status: 'active',
        successCriteria: '',
        lastOutcome: '',
        cause: '',
        createdTurn: null,
        lastChangedTurn: null,
    };
}

export function createCharacterState(characterId, characterName = characterId, characterKind = 'card') {
    return {
        characterId,
        characterName,
        characterKind: ['npc', 'user'].includes(characterKind) ? characterKind : 'card',
        profile: '',
        profileSource: '',
        sourceEntryId: '',
        trackingEnabled: characterKind !== 'user',
        pad: { P: 0, A: 0, D: 0 },
        stress: 0,
        fatigue: 0,
        emotions: {},
        immediateEmotions: [],
        desires: {},
        drives: [],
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
        generationInjectionLog: [],
        judgeInputLog: [],
        injection: { mode: 'auto', characterIds: [] },
    };
}

function stringArray(value, limit) {
    if (!Array.isArray(value)) return [];
    return value.filter((item) => typeof item === 'string' && item.length > 0).slice(-limit);
}

export function ensureCharacterState(raw, fallbackId = '') {
    const characterId = String(raw?.characterId || fallbackId || 'unknown');
    const characterKind = raw?.characterKind === 'user' || characterId.startsWith('user:') ? 'user'
        : raw?.characterKind === 'npc' || characterId.startsWith('npc:') ? 'npc' : 'card';
    const base = createCharacterState(characterId, String(raw?.characterName || characterId), characterKind);
    base.profile = String(raw?.profile || '').slice(0, 14000);
    base.profileSource = ['manual', 'narrative', 'world', 'user', 'card'].includes(raw?.profileSource) ? raw.profileSource : '';
    base.sourceEntryId = String(raw?.sourceEntryId || '').slice(0, 100);
    base.trackingEnabled = typeof raw?.trackingEnabled === 'boolean' ? raw.trackingEnabled : characterKind !== 'user';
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
            // v0.2.0 stored one scalar and its last known cause. Keep it as one
            // source so loading a previously accumulated state does not invent history.
            const sources = Array.isArray(stored.roots) && stored.roots.length ? stored.roots : [stored];
            const unique = new Map();
            for (const source of sources) {
                if (!source || typeof source !== 'object') continue;
                const root = readEmotionRoot(source, definition);
                if (root.value > 0) unique.set(root.rootId, root);
            }
            emotion.roots = [...unique.values()];
            refreshEmotionSummary(emotion);
            base.emotions[id] = emotion;
        }
    }
    if (Array.isArray(raw?.immediateEmotions)) {
        const unique = new Map();
        for (const item of raw.immediateEmotions) {
            if (!item || !Object.hasOwn(EMOTION_BY_ID, item.emotionId)) continue;
            const value = clamp(item.value, 0, 100);
            const rootId = String(item.rootId || '').trim().slice(0, 160);
            if (!rootId || !value) continue;
            unique.set(JSON.stringify([item.emotionId, rootId]), {
                emotionId: item.emotionId, rootId, value, cause: String(item.cause || '').trim().slice(0, 500),
            });
        }
        base.immediateEmotions = [...unique.values()];
    }
    if (raw?.desires && typeof raw.desires === 'object') {
        for (const [id, stored] of Object.entries(raw.desires)) {
            const label = String(stored?.label || '').trim().slice(0, 200);
            if (!label || !stored || typeof stored !== 'object') continue;
            if (!['constructive', 'destructive'].includes(stored.polarity)) continue;
            if (!['approach', 'avoidance'].includes(stored.direction)) continue;
            const desire = createDesireState(String(stored.id || id).slice(0, 200), label);
            desire.target = String(stored.target || '').trim().slice(0, 160);
            desire.rootId = String(stored.rootId || '').trim().slice(0, 160);
            desire.polarity = stored.polarity;
            desire.direction = stored.direction;
            desire.strength = clamp(stored.strength ?? 0, 0, 100);
            desire.urgency = clamp(stored.urgency ?? 0, 0, 100);
            desire.frustration = clamp(stored.frustration ?? 0, 0, 100);
            desire.urgencyCue = stored.urgencyCue === 'fading' ? 'fading' : 'ongoing';
            desire.domains = normalizeDesireDomains(stored.domains);
            desire.status = ['active', 'dormant', 'satisfied', 'abandoned'].includes(stored.status) ? stored.status : 'active';
            desire.successCriteria = String(stored.successCriteria || '').trim().slice(0, 500);
            desire.lastOutcome = String(stored.lastOutcome || '').trim().slice(0, 500);
            desire.cause = String(stored.cause || '').trim().slice(0, 500);
            desire.createdTurn = typeof stored.createdTurn === 'string' ? stored.createdTurn.slice(0, 200) : null;
            desire.lastChangedTurn = typeof stored.lastChangedTurn === 'string' ? stored.lastChangedTurn.slice(0, 200) : null;
            if (desire.status === 'satisfied' || desire.status === 'abandoned') {
                desire.urgency = 0;
                desire.frustration = 0;
            }
            base.desires[desire.id] = desire;
        }
    }
    if (Array.isArray(raw?.drives)) {
        for (const stored of raw.drives) {
            const drive = describeDrive(stored);
            const value = clamp(stored?.value, 0, 100);
            if (drive && value > 0) base.drives.push({
                ...drive, value, lastChangedTurn: typeof stored.lastChangedTurn === 'string' ? stored.lastChangedTurn : null,
                lastEventId: String(stored.lastEventId || '').slice(0, 200),
            });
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
    base.generationInjectionLog = Array.isArray(raw.generationInjectionLog) ? clone(raw.generationInjectionLog).slice(-100) : [];
    base.judgeInputLog = Array.isArray(raw.judgeInputLog) ? clone(raw.judgeInputLog).slice(-20) : [];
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
