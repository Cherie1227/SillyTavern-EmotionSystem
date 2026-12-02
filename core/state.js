import { classifyStoredSnapshot, normalizeWorldbookPreferences } from './worldbooks.js';
import { readRelationship } from './relationship.js';
import { normalizeRelationshipSettings } from './relationship-sources.js';
import { unpackRelationshipSnapshots } from './relationship-storage.js';
import { readPersonality } from './personality.js';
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
// to full intensity. A single cause retains its original intensity.
function combineRootValues(roots, field) {
    if (roots.some((root) => root[field] >= 100)) return 100;
    const remaining = roots.reduce((fraction, root) => fraction * (1 - root[field] / 100), 1);
    return Math.min(99.99, round(100 * (1 - remaining)));
}

export function refreshEmotionSummary(emotion) {
    emotion.value = combineRootValues(emotion.roots, 'value');
    emotion.unresolvedFloor = combineRootValues(emotion.roots, 'unresolvedFloor');
    emotion.pendingRelease = false;
    emotion.aftershock = emotion.roots.some((root) => root.aftershock);
    const primary = emotion.roots.reduce((best, root) => !best || root.value > best.value ? root : best, null);
    emotion.rootId = primary?.rootId || '';
    emotion.cause = primary?.cause || '';
    emotion.lastEventId = primary?.lastEventId || '';
}

function readEmotionRoot(raw, definition) {
    // v0.3 could lock a saturated root. Keep its saved reading and let it settle normally.
    const value = clamp(raw.value ?? (raw.pendingRelease === true ? 100 : 0), 0, 100);
    return {
        rootId: String(raw.rootId || 'legacy:' + definition.id).trim().slice(0, 160),
        cause: String(raw.cause || '').slice(0, 500),
        value,
        unresolvedFloor: clamp(raw.unresolvedFloor, 0, value),
        pendingRelease: false,
        aftershock: Boolean(raw.aftershock),
        lastEventId: String(raw.lastEventId || '').slice(0, 200),
    };
}

export const DESIRE_DOMAINS = Object.freeze(['relationship', 'work', 'life', 'experience', 'intimacy']);
export const DESIRE_HORIZONS = Object.freeze(['current', 'long', 'unspecified']);
export const DESIRE_POLARITIES = Object.freeze(['constructive', 'destructive', 'neutral', 'undetermined']);
export const DRIVE_KINDS = Object.freeze(['impulse', 'sexualUrge', 'attraction']);

export function normalizeDesireDomains(value) {
    return Array.isArray(value) ? [...new Set(value.filter((domain) => DESIRE_DOMAINS.includes(domain)))] : [];
}

export function describeDrive(raw) {
    if (!raw || !DRIVE_KINDS.includes(raw.kind)) return null;
    const clean = (text, limit) => String(text || '').normalize('NFKC').trim().replace(/\s+/gu, ' ').slice(0, limit);
    const target = clean(raw.target, 160);
    const cause = clean(raw.cause, 500);
    const label = raw.kind === 'attraction' ? '持续性吸引' : clean(raw.label, 200) || (raw.kind === 'sexualUrge' ? '当下性欲' : '');
    if (!label || !cause || (raw.kind === 'attraction' && !target)) return null;
    return { kind: raw.kind, label, target, cause };
}

// Drive IDs survive label edits and a later link to a goal. Old rows acquire
// the same deterministic ID their v0.3 change logs already used.
export function driveKey(drive) {
    const label = drive.kind === 'sexualUrge' ? '当下性欲' : drive.label;
    const parts = [drive.kind, drive.goalRef ? '' : label, drive.target].map((value) => String(value || '').toLocaleLowerCase('en-US'));
    if (drive.goalRef) parts.push(drive.goalRef);
    return JSON.stringify(parts);
}

export function stableHash(text) {
    let hash = 2166136261;
    for (let index = 0; index < text.length; index += 1) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
}

export function getDriveId(drive) {
    return String(drive.id || `drive:${stableHash(driveKey(drive))}`).slice(0, 200);
}

// Retain old decisions separately from the rolling window of contextual cues.
// A replayed choice or outcome must not close or reopen a later decision.
export function retainMotivationEvidence(entries) {
    if (!Array.isArray(entries)) return [];
    const normalized = [...new Set(entries.filter((entry) => typeof entry === 'string' && entry.length > 0)
        .map((entry) => entry.slice(0, 800)))];
    const cutoff = normalized.length - 64;
    return normalized.filter((entry, index) => {
        if (index >= cutoff) return true;
        try {
            const key = JSON.parse(entry);
            return Array.isArray(key) && key.length === 2 && ['action', 'outcome'].includes(key[1]);
        } catch { return false; }
    });
}

export function readMotivation(raw = {}) {
    const text = (value, limit = 200) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
    const sources = new Map();
    for (const row of (Array.isArray(raw?.sources) ? raw.sources : [])) {
        if (!Object.hasOwn(EMOTION_BY_ID, row?.emotionId) || !text(row.rootId, 160)
            || ![0.5, 1].includes(row.relevance)) continue;
        const rootId = text(row.rootId, 160);
        const driveId = text(row.driveId);
        sources.set(JSON.stringify([row.emotionId, rootId, driveId]), {
            ...(driveId ? { driveId } : {}), emotionId: row.emotionId, rootId, relevance: row.relevance, readiness: clamp(row.readiness, 0, 1),
            channel: row.channel === 'immediate' ? 'immediate' : 'persistent',
        });
    }
    const response = ['acted', 'restrained', 'deferred', 'unmet'].includes(raw?.response) ? raw.response : 'none';
    const responseCause = text(raw?.responseCause, 500);
    return {
        sources: [...sources.values()].slice(-12),
        response,
        opportunity: ['available', 'blocked'].includes(raw?.opportunity) ? raw.opportunity : 'unknown',
        cause: text(raw?.cause, 500), responseCause,
        lastActionCause: text(raw?.lastActionCause, 500) || (['acted', 'restrained', 'deferred'].includes(response) ? responseCause : ''),
        lastFeedbackCause: text(raw?.lastFeedbackCause, 500) || (response === 'unmet' ? responseCause : ''),
        lastOutcomeEvidence: text(raw?.lastOutcomeEvidence), lastActionEvidence: text(raw?.lastActionEvidence),
        lastTurnId: text(raw?.lastTurnId), evidenceIds: retainMotivationEvidence(raw?.evidenceIds),
        observedZero: raw?.observedZero === true, observationTurn: text(raw?.observationTurn),
        zeroDriveIds: [...new Set((Array.isArray(raw?.zeroDriveIds) ? raw.zeroDriveIds : []).map(id => text(id)).filter(Boolean))],
    };
}

export function createDesireState(desireId, label = '') {
    return {
        id: desireId,
        label,
        target: '',
        rootId: '',
        polarity: 'undetermined',
        horizon: 'unspecified',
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
        processedFactIds: [],
        processedDesireEvidence: [],
        processedEmotionEvidence: [],
        lastChangedTurn: null,
    };
}

export function createChatState() {
    return {
        schemaVersion: SCHEMA_VERSION,
        revision: 0,
        characters: {},
        processedTurns: [],
        personalityTimeline: [],
        relationshipPreferences: [],
        relationshipSourceSnapshots: [],
        relationshipSeed: '',
        snapshots: [],
        eventLog: [],
        injectionLog: [],
        generationInjectionLog: [],
        worldbookPreferences: normalizeWorldbookPreferences(),
        worldInfoSnapshots: [],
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
    base.profile = String(raw?.profile || '');
    if (raw?.relationship) base.relationship = readRelationship(raw.relationship);
    if (raw?.personality) base.personality = readPersonality(raw.personality);
    if (Array.isArray(raw?.personalityProcessedTurns)) {
        base.personalityProcessedTurns = raw.personalityProcessedTurns.filter((id) => typeof id === 'string');
    }
    base.profileSource = ['manual', 'narrative', 'world', 'user', 'card'].includes(raw?.profileSource) ? raw.profileSource : '';
    base.sourceEntryId = String(raw?.sourceEntryId ?? '');
    base.trackingEnabled = typeof raw?.trackingEnabled === 'boolean' ? raw.trackingEnabled : characterKind !== 'user';
    base.pad = {
        P: clamp(raw?.pad?.P ?? 0, -1, 1),
        A: clamp(raw?.pad?.A ?? 0, -1, 1),
        D: clamp(raw?.pad?.D ?? 0, -1, 1),
    };
    base.stress = clamp(raw?.stress ?? 0, 0, 100);
    base.fatigue = clamp(raw?.fatigue ?? 0, 0, 100);
    base.processedEvents = stringArray(raw?.processedEvents, 300);
    base.processedFactIds = stringArray(raw?.processedFactIds, Infinity);
    base.processedDesireEvidence = stringArray(raw?.processedDesireEvidence, 600);
    base.processedEmotionEvidence = stringArray(raw?.processedEmotionEvidence, 600);
    base.lastChangedTurn = typeof raw?.lastChangedTurn === 'string' ? raw.lastChangedTurn : null;

    if (raw?.emotions && typeof raw.emotions === 'object') {
        for (const [id, stored] of Object.entries(raw.emotions)) {
            if (!Object.hasOwn(EMOTION_BY_ID, id)) continue;
            const definition = EMOTION_BY_ID[id];
            if (!stored || typeof stored !== 'object') continue;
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
            if (!item || item.needsReassessment === true || !Object.hasOwn(EMOTION_BY_ID, item.emotionId)) continue;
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
            if (!['approach', 'avoidance'].includes(stored.direction)) continue;
            const desire = createDesireState(String(stored.id || id).slice(0, 200), label);
            desire.target = String(stored.target || '').trim().slice(0, 160);
            desire.rootId = String(stored.rootId || '').trim().slice(0, 160);
            if (DESIRE_POLARITIES.includes(stored.polarity)) desire.polarity = stored.polarity;
            if (DESIRE_HORIZONS.includes(stored.horizon)) desire.horizon = stored.horizon;
            if (stored.motivation) desire.motivation = readMotivation(stored.motivation);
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
            // Old inferred sexual urges have no verified sexual experience. The
            // original settlements remain in the chat history and backups.
            if (stored?.kind === 'sexualUrge' && stored.inferred) continue;
            const drive = describeDrive(stored);
            const value = clamp(stored?.value, 0, 100);
            if (drive && (value > 0 || (stored.inferred && stored.motivation?.sources?.length))) base.drives.push({
                ...drive, value, id: getDriveId(stored),
                ...(drive.kind === 'sexualUrge' && typeof stored.evidenceQuote === 'string' && stored.evidenceQuote.trim()
                    ? { evidenceQuote: stored.evidenceQuote.trim() } : {}),
                ...(stored.inferred === true ? { inferred: true } : {}),
                ...(Number.isFinite(stored.lastSalience) ? { lastSalience: clamp(stored.lastSalience, 0, 100) } : {}),
                goalRef: drive.kind !== 'attraction' && Object.hasOwn(base.desires, stored.goalRef) ? stored.goalRef : '',
                createdTurn: typeof stored.createdTurn === 'string' ? stored.createdTurn : null,
                ...(stored.motivation ? { motivation: readMotivation(stored.motivation) } : {}),
                lastChangedTurn: typeof stored.lastChangedTurn === 'string' ? stored.lastChangedTurn : null,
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
    if (Array.isArray(raw.messageHistory) && raw.messageHistory.every(id => typeof id === 'string')) {
        base.messageHistory = raw.messageHistory.slice();
    }
    const history = raw.affectHistory;
    if (history?.base && typeof history.base === 'object' && Array.isArray(history.rows)) {
        base.affectHistory = { frames: clone(history.frames || {}), base: clone(history.base), rows: clone(history.rows.filter(r =>
            typeof r?.turnId === 'string' && r.options && (r.pending === true || Array.isArray(r.appraisal?.characters)))) };
    }
    if (Array.isArray(raw.deferredAffectTurns)) base.deferredAffectTurns = raw.deferredAffectTurns
        .filter(row => typeof row?.turnId === 'string' && typeof row?.playerKey === 'string').map(row => ({ ...row }));
    if (Array.isArray(raw.personalityTimeline)) {
        base.personalityTimeline = raw.personalityTimeline.filter((row) => row && typeof row.turnId === 'string').map((row) => ({
            turnId: row.turnId, playerKey: typeof row.playerKey === 'string' ? row.playerKey : '',
            ...(Array.isArray(row.relationshipCharacterIds) ? { relationshipCharacterIds: row.relationshipCharacterIds.filter(id => typeof id === 'string') } : {}),
            minutes: Number.isFinite(row.minutes) && row.minutes > 0 ? row.minutes : 0,
            characterIds: Array.isArray(row.characterIds) ? row.characterIds.filter((id) => typeof id === 'string') : [],
        }));
    }
    base.relationshipSeed = typeof raw.relationshipSeed === 'string' ? raw.relationshipSeed : '';
    if (Array.isArray(raw.relationshipPreferences)) {
        base.relationshipPreferences = raw.relationshipPreferences.filter(row => row && typeof row.characterId === 'string'
            && typeof row.playerKey === 'string').map(({ characterId, playerKey, settings }) =>
            ({ characterId, playerKey, settings: normalizeRelationshipSettings(settings) }));
    }
    base.relationshipSourceSnapshots = unpackRelationshipSnapshots(raw.relationshipSourceSnapshots).filter(row =>
        row && typeof row.turnId === 'string' && typeof row.playerKey === 'string' && Array.isArray(row.pre) && Array.isArray(row.end));
    base.worldbookPreferences = normalizeWorldbookPreferences(raw.worldbookPreferences);
    base.worldInfoSnapshots = Array.isArray(raw.worldInfoSnapshots)
        ? clone(raw.worldInfoSnapshots.filter((row) => row && typeof row.turnId === 'string'
            && Array.isArray(row.entries) && Array.isArray(row.omitted) && row.status === 'captured').slice(-20).map(classifyStoredSnapshot)) : [];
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
