import { verifyAppraisalEvidence } from './evidence.js';
import { APPRAISAL_FIELDS, EMOTION_BY_ID, EMOTION_IDS } from './constants.js';
import { clamp, DESIRE_DOMAINS, DESIRE_HORIZONS, DRIVE_KINDS, describeDrive, normalizeDesireDomains } from './state.js';
import { DESIRE_DIRECTIONS, DESIRE_EVENT_TYPES, DESIRE_POLARITIES, DESIRE_ROOT_CATEGORIES, DESIRE_STATUSES } from './desire.js';

const padSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
        P: { type: 'number', minimum: -1, maximum: 1 },
        A: { type: 'number', minimum: -1, maximum: 1 },
        D: { type: 'number', minimum: -1, maximum: 1 },
    },
    required: ['P', 'A', 'D'],
};

const appraisalSchema = {
    type: 'object',
    additionalProperties: false,
    properties: Object.fromEntries(APPRAISAL_FIELDS.map((field) => [field, { type: 'string' }])),
    required: [...APPRAISAL_FIELDS],
};

const emotionSequenceSchema = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const elapsedMinutesSchema = { type: ['number', 'null'], minimum: 0 };

const emotionUpdateSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
        emotionId: { type: 'string', enum: EMOTION_IDS },
        S: { type: 'number', minimum: 0, maximum: 100 },
        R: { type: 'number', minimum: 0, maximum: 100 },
        cause: { type: 'string' },
        rootId: { type: 'string' },
        evidenceId: { type: 'string' },
        sequence: emotionSequenceSchema,
        elapsedMinutes: elapsedMinutesSchema,
        importantUnresolved: { type: 'boolean' },
    },
    required: ['emotionId', 'S', 'R', 'cause', 'rootId', 'evidenceId', 'sequence', 'elapsedMinutes', 'importantUnresolved'],
};

const immediateEmotionUpdateSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
        emotionId: { type: 'string', enum: EMOTION_IDS },
        rootId: { type: 'string' },
        cause: { type: 'string' },
        value: { type: 'number', minimum: 0, maximum: 100 },
    },
    required: ['emotionId', 'rootId', 'cause', 'value'],
};

const releaseUpdateSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
        emotionId: { type: 'string', enum: EMOTION_IDS },
        rootId: { type: 'string' },
        evidenceId: { type: 'string' },
        sequence: emotionSequenceSchema,
        elapsedMinutes: elapsedMinutesSchema,
        Q: { type: 'number', minimum: 0, maximum: 100 },
        importantUnresolved: { type: 'boolean' },
        note: { type: 'string' },
    },
    required: ['emotionId', 'rootId', 'evidenceId', 'sequence', 'elapsedMinutes', 'Q', 'importantUnresolved', 'note'],
};

const desireUpdateSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
        operation: { type: 'string', enum: ['create', 'update'] },
        evidenceId: { type: 'string' },
        desireId: { type: 'string' },
        eventTypes: {
            type: 'array',
            items: { type: 'string', enum: DESIRE_EVENT_TYPES },
            minItems: 1,
        },
        label: { type: 'string' },
        target: { type: 'string' },
        rootId: { type: 'string', enum: DESIRE_ROOT_CATEGORIES },
        successCriteria: { type: 'string' },
        observedOutcome: { type: 'string' },
        domains: { type: 'array', items: { type: 'string', enum: DESIRE_DOMAINS } },
        urgencyCue: { type: 'string', enum: ['ongoing', 'fading', 'unchanged'] },
        deltaMode: { type: 'string', enum: ['relative'] },
        cause: { type: 'string' },
        polarity: { type: 'string', enum: DESIRE_POLARITIES },
        horizon: { type: 'string', enum: DESIRE_HORIZONS },
        direction: { type: 'string', enum: DESIRE_DIRECTIONS },
        status: { type: 'string', enum: DESIRE_STATUSES },
        delta: {
            type: 'object',
            additionalProperties: false,
            properties: {
                strength: { type: 'number', minimum: -100, maximum: 100 },
                urgency: { type: 'number', minimum: -100, maximum: 100 },
                frustration: { type: 'number', minimum: -100, maximum: 100 },
            },
            required: ['strength', 'urgency', 'frustration'],
        },
    },
    required: [
        'operation', 'evidenceId', 'desireId', 'eventTypes', 'label', 'target', 'rootId',
        'successCriteria', 'observedOutcome', 'cause', 'polarity', 'horizon', 'direction', 'status', 'delta', 'domains', 'urgencyCue', 'deltaMode',
    ],
};

const driveUpdateSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
        kind: { type: 'string', enum: DRIVE_KINDS },
        evidenceId: { type: 'string' },
        origin: { type: 'string', enum: ['observed', 'inferred'] },
        label: { type: 'string' },
        target: { type: 'string' },
        desireId: { type: 'string' },
        salience: { type: ['number', 'null'], minimum: 0, maximum: 100 },
        delta: { type: 'number', minimum: -100, maximum: 100 },
        cause: { type: 'string' },
    },
    required: ['kind', 'evidenceId', 'origin', 'label', 'target', 'desireId', 'salience', 'delta', 'cause'],
};

const OPPORTUNITIES = ['unknown', 'available', 'blocked'];
const RESPONSES = ['none', 'acted', 'restrained', 'deferred', 'opportunity', 'unmet'];

const motivationUpdateSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
        desireId: { type: 'string' },
        driveId: { type: 'string' },
        label: { type: 'string' },
        target: { type: 'string' },
        emotionId: { type: 'string', enum: ['', ...EMOTION_IDS] },
        rootId: { type: 'string' },
        relevance: { type: 'number', enum: [0, 0.5, 1] },
        readiness: { type: 'number', minimum: 0, maximum: 1 },
        opportunity: { type: 'string', enum: OPPORTUNITIES },
        response: { type: 'string', enum: RESPONSES },
        evidenceId: { type: 'string' },
        cause: { type: 'string' },
    },
    required: ['desireId', 'driveId', 'label', 'target', 'emotionId', 'rootId',
        'relevance', 'readiness', 'opportunity', 'response', 'evidenceId', 'cause'],
};

export const EVIDENCE_CONTRACT = 'evidence.v1';

const factSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
        evidenceId: { type: 'string' },
        type: { type: 'string', enum: ['present', 'recall', 'reinterpretation', 'first_learning', 'background'] },
        subjectId: { type: 'string' },
        awareness: { type: 'string', enum: ['self', 'witnessed', 'learned', 'unknown'] },
        anchorQuote: { type: 'string' },
        reactionQuote: { type: 'string' },
        connection: { type: 'string' },
    },
    required: ['evidenceId', 'type', 'subjectId', 'awareness', 'anchorQuote', 'reactionQuote', 'connection'],
};

function groundedRow(schema) {
    return {
        ...schema,
        properties: { ...schema.properties, evidenceId: { type: 'string' }, evidenceQuote: { type: 'string' } },
        required: [...new Set([...schema.required, 'evidenceId', 'evidenceQuote'])],
    };
}

const characterUpdateSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
        characterId: { type: 'string' },
        characterName: { type: 'string' },
        characterKind: { type: 'string', enum: ['card', 'npc', 'user'] },
        eventId: { type: 'string' },
        facts: { type: 'array', items: factSchema },
        stateEvidenceId: { type: 'string' },
        stateEvidenceQuote: { type: 'string' },
        appraisal: appraisalSchema,
        padDelta: padSchema,
        stressDelta: { type: 'number', minimum: -100, maximum: 100 },
        fatigueDelta: { type: 'number', minimum: -100, maximum: 100 },
        emotionUpdates: { type: 'array', items: groundedRow(emotionUpdateSchema) },
        immediateEmotionUpdates: { type: 'array', items: groundedRow(immediateEmotionUpdateSchema) },
        releaseUpdates: { type: 'array', items: groundedRow(releaseUpdateSchema) },
        desireUpdates: { type: 'array', items: groundedRow(desireUpdateSchema) },
        driveUpdates: { type: 'array', items: groundedRow(driveUpdateSchema) },
        motivationUpdates: { type: 'array', items: groundedRow(motivationUpdateSchema) },
    },
    required: [
        'characterId',
        'characterName',
        'characterKind',
        'eventId',
        'facts', 'stateEvidenceId', 'stateEvidenceQuote',
        'appraisal',
        'padDelta',
        'stressDelta',
        'fatigueDelta',
        'emotionUpdates',
        'immediateEmotionUpdates',
        'releaseUpdates',
        'desireUpdates',
        'driveUpdates',
        'motivationUpdates',
    ],
};

export const EMOTION_APPRAISAL_SCHEMA = {
    name: 'EmotionAppraisal',
    description: 'Per-character narrative emotion appraisal with idempotent event settlement.',
    strict: true,
    value: {
        $schema: 'http://json-schema.org/draft-04/schema#',
        type: 'object',
        additionalProperties: false,
        properties: {
            contractVersion: { type: 'string', enum: [EVIDENCE_CONTRACT] },
            turnId: { type: 'string' },
            timeQuote: { type: 'string' },
            sceneQuote: { type: 'string' },
            storyTimeAdvanceMinutes: { type: 'number', minimum: 0 },
            sceneTransition: { type: 'boolean' },
            characters: { type: 'array', items: characterUpdateSchema },
        },
        required: ['contractVersion', 'turnId', 'timeQuote', 'sceneQuote', 'storyTimeAdvanceMinutes', 'sceneTransition', 'characters'],
    },
};

// Saved tags that have left the catalog may be settled only on their original character and root.
function hasSavedRoot(state, emotionId, rootId, immediate) {
    if (immediate && (state?.immediateEmotions || []).some(
        (entry) => entry.emotionId === emotionId && entry.rootId === rootId && entry.value > 0,
    )) return true;
    return (state?.emotions?.[emotionId]?.roots || []).some((root) => root.rootId === rootId && root.value > 0);
}

export function getEmotionAppraisalSchema(currentStates = {}) {
    const legacyIds = new Set();
    for (const state of Object.values(currentStates)) {
        for (const [id, emotion] of Object.entries(state?.emotions || {})) {
            if (Object.hasOwn(EMOTION_BY_ID, id) && EMOTION_BY_ID[id].legacy && emotion?.value > 0) legacyIds.add(id);
        }
        for (const item of state?.immediateEmotions || []) {
            if (Object.hasOwn(EMOTION_BY_ID, item.emotionId) && EMOTION_BY_ID[item.emotionId].legacy
                && item.value > 0) legacyIds.add(item.emotionId);
        }
    }
    if (!legacyIds.size) return EMOTION_APPRAISAL_SCHEMA;
    const schema = structuredClone(EMOTION_APPRAISAL_SCHEMA);
    const fields = schema.value.properties.characters.items.properties;
    for (const name of ['emotionUpdates', 'immediateEmotionUpdates', 'releaseUpdates']) {
        fields[name].items.properties.emotionId.enum = [...EMOTION_IDS, ...legacyIds];
    }
    return schema;
}

export function parseAppraisalJson(raw) {
    if (typeof raw !== 'string' || !raw.trim()) throw new Error('判定模型没有返回 JSON 文本。');
    let text = raw.trim();
    const fence = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
    if (fence) text = fence[1].trim();
    try {
        return JSON.parse(text);
    } catch (firstError) {
        const start = text.indexOf('{');
        const end = text.lastIndexOf('}');
        if (start >= 0 && end > start) {
            try {
                return JSON.parse(text.slice(start, end + 1));
            } catch {
                // Fall through to a stable, user-readable error.
            }
        }
        throw new Error(`无法解析判定 JSON：${firstError.message}`);
    }
}

function text(value, fallback = '', maxLength = 1000) {
    return String(value ?? fallback).slice(0, maxLength);
}

function bool(value) {
    return value === true;
}

function isIntensity(value) {
    return Number.isFinite(value) && value >= 0 && value <= 100;
}

function validEmotionEvidence(update) {
    if (update.rootId !== undefined && typeof update.rootId !== 'string') return false;
    if (update.evidenceId !== undefined && typeof update.evidenceId !== 'string') return false;
    // Unnumbered legacy responses may identify an unambiguous cause through the event.
    if (update.sequence === undefined) return true;
    return Number.isSafeInteger(update.sequence) && update.sequence > 0
        && Boolean(update.rootId?.trim() && update.evidenceId?.trim());
}

function emotionTiming(update) {
    if (update.sequence === undefined) return {};
    const result = { sequence: update.sequence };
    if (update.elapsedMinutes !== undefined) {
        // A malformed anchor invalidates the timing, while the observed change remains usable.
        const minutes = update.elapsedMinutes;
        result.elapsedMinutes = minutes === null || (Number.isFinite(minutes) && minutes >= 0) ? minutes : -1;
    }
    return result;
}

export function normalizeEmotionUpdate(update) {
    if (!Object.hasOwn(EMOTION_BY_ID, update?.emotionId)) return null;
    if (!validEmotionEvidence(update)) return null;
    const cause = typeof update.cause === 'string' ? update.cause.trim().slice(0, 500) : '';
    const S = update.S === undefined ? 0 : update.S;
    const R = update.R === undefined ? 0 : update.R;
    if (!cause || !isIntensity(S) || !isIntensity(R)) return null;
    return {
        emotionId: update.emotionId,
        S,
        R,
        cause,
        rootId: text(update.rootId, '', 160).trim(),
        evidenceId: text(update.evidenceId, '', 200).trim(),
        ...emotionTiming(update),
        importantUnresolved: bool(update.importantUnresolved),
    };
}

export function normalizeImmediateEmotion(update) {
    if (!update || !Object.hasOwn(EMOTION_BY_ID, update.emotionId)) return null;
    const rootId = typeof update.rootId === 'string' ? update.rootId.trim().slice(0, 160) : '';
    const cause = typeof update.cause === 'string' ? update.cause.trim().slice(0, 500) : '';
    if (!rootId || !cause || !isIntensity(update.value)) return null;
    return { emotionId: update.emotionId, rootId, cause, value: update.value };
}

export function normalizeReleaseUpdate(update) {
    if (!Object.hasOwn(EMOTION_BY_ID, update?.emotionId) || !isIntensity(update.Q)) return null;
    if (!validEmotionEvidence(update)) return null;
    const note = typeof update.note === 'string' ? update.note.trim().slice(0, 500) : '';
    if (!note) return null;
    return {
        emotionId: update.emotionId,
        rootId: text(update.rootId, '', 160).trim(),
        evidenceId: text(update.evidenceId, '', 200).trim(),
        ...emotionTiming(update),
        Q: update.Q,
        importantUnresolved: bool(update.importantUnresolved),
        note,
    };
}

function normalizeDesireUpdate(update, live = false) {
    if (!update || typeof update !== 'object' || (live && update.deltaMode !== 'relative')) return null;
    const operation = update.operation === 'create' ? 'create' : 'update';
    const eventTypes = [...new Set((Array.isArray(update.eventTypes) ? update.eventTypes : [])
        .filter((type) => DESIRE_EVENT_TYPES.includes(type)))];
    if (!eventTypes.length) return null;
    const rootId = DESIRE_ROOT_CATEGORIES.includes(update.rootId) ? update.rootId : '';
    const polarity = DESIRE_POLARITIES.includes(update.polarity) ? update.polarity : 'undetermined';
    const direction = DESIRE_DIRECTIONS.includes(update.direction) ? update.direction : '';
    const status = DESIRE_STATUSES.includes(update.status) ? update.status : '';
    return {
        operation,
        evidenceId: typeof update.evidenceId === 'string' ? update.evidenceId.trim().slice(0, 200) : '',
        desireId: text(update.desireId, '', 200),
        eventTypes,
        label: text(update.label, '', 200).trim(),
        target: text(update.target, '', 160).trim(),
        rootId,
        successCriteria: text(update.successCriteria, '', 500).trim(),
        ...(Object.hasOwn(update, 'observedOutcome') ? { observedOutcome: text(update.observedOutcome, '', 500).trim() } : {}),
        cause: text(update.cause, '', 500).trim(),
        polarity,
        horizon: DESIRE_HORIZONS.includes(update.horizon) ? update.horizon : 'unspecified',
        direction,
        status,
        domains: normalizeDesireDomains(update.domains),
        urgencyCue: ['ongoing', 'fading'].includes(update.urgencyCue) ? update.urgencyCue : 'unchanged',
        deltaMode: update.deltaMode === 'relative' ? 'relative' : 'points',
        delta: Object.fromEntries(['strength', 'urgency', 'frustration']
            .map((field) => [field, clamp(update.delta?.[field] ?? 0, -100, 100)])),
    };
}

function normalizeDriveUpdate(update) {
    const drive = describeDrive(update);
    if (!drive) return null;
    const delta = clamp(update.delta, -100, 100);
    const desireId = text(update.desireId, '', 200).trim();
    if (update.salience != null && !isIntensity(update.salience)) return null;
    const salience = update.salience ?? null;
    const origin = update.origin ?? 'observed';
    if (origin === 'inferred') {
        if (drive.kind !== 'impulse' || salience !== null || delta !== 0) return null;
    } else if (origin !== 'observed' || (!delta && (salience === null || drive.kind === 'attraction'))) return null;
    const evidenceId = typeof update.evidenceId === 'string' ? update.evidenceId.trim().slice(0, 200) : '';
    const legacyGoalCue = update.legacyGoalCue === true
        || (!Object.hasOwn(update, 'salience') && !Object.hasOwn(update, 'origin') && !evidenceId);
    return { ...drive, origin, delta, desireId, salience, evidenceId, legacyGoalCue };
}

export function normalizeMotivationUpdate(update) {
    if (!update || typeof update !== 'object') return null;
    const field = (key, limit) => typeof update[key] === 'string' ? update[key].trim().slice(0, limit) : '';
    const desireId = field('desireId', 200);
    const driveId = field('driveId', 200);
    const label = field('label', 200);
    const target = field('target', 160);
    const emotionId = field('emotionId', 80);
    const rootId = field('rootId', 160);
    const evidenceId = field('evidenceId', 200);
    const cause = field('cause', 500);
    const { relevance, readiness, opportunity, response } = update;
    if ((desireId && driveId) || (!desireId && !driveId && !label) || !evidenceId || !cause) return null;
    if (!OPPORTUNITIES.includes(opportunity) || !RESPONSES.includes(response)) return null;
    if (![0, 0.5, 1].includes(relevance) || !Number.isFinite(readiness) || readiness < 0 || readiness > 1) return null;
    if (emotionId || rootId) {
        if (!EMOTION_IDS.includes(emotionId) || !rootId) return null;
    } else if (relevance || readiness || (opportunity === 'unknown' && response === 'none')) return null;
    return { desireId, driveId, label, target, emotionId, rootId, relevance, readiness,
        opportunity, response, evidenceId, cause };
}

export function normalizeCharacterName(value) {
    return text(value, '', 80).normalize('NFKC').trim().replace(/\s+/gu, ' ');
}

export function npcCharacterId(value) {
    return `npc:${normalizeCharacterName(value).toLocaleLowerCase('en-US')}`;
}

function knownCharacterMaps(options, allowed) {
    const fallback = [...(allowed || [])].map((characterId) => ({
        characterId,
        characterName: characterId,
        characterKind: characterId.startsWith('npc:') ? 'npc' : characterId.startsWith('user:') ? 'user' : 'card',
    }));
    const known = options.knownCharacters || fallback;
    const byId = new Map();
    const knownByName = new Map();
    for (const character of known) {
        if (!character?.characterId) continue;
        const entry = {
            characterId: String(character.characterId),
            characterName: String(character.characterName || character.characterId),
            characterKind: ['npc', 'user'].includes(character.characterKind) ? character.characterKind
                : String(character.characterId).startsWith('npc:') ? 'npc'
                    : String(character.characterId).startsWith('user:') ? 'user' : 'card',
        };
        byId.set(entry.characterId, entry);
        if (entry.characterKind === 'npc') continue;
        const key = normalizeCharacterName(entry.characterName).toLocaleLowerCase('en-US');
        const matches = knownByName.get(key) || [];
        matches.push(entry);
        knownByName.set(key, matches);
    }
    return { byId, knownByName };
}

// Validate the live wire shape before any tolerant normalizers or legacy save adapters.
function requireLiveShape(value, schema, path) {
    const kinds = [].concat(schema.type);
    const kind = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    if (!kinds.includes(kind) && !(kinds.includes('integer') && Number.isInteger(value))) {
        throw new Error(`判定格式不符：${path} 应为 ${kinds.join('/')}。`);
    }
    if (kind === 'object') {
        for (const key of schema.required || []) {
            // Earlier evidence.v1 facts have the same five proof fields but no explicit attribution pair.
            if (schema === factSchema && (key === 'subjectId' || key === 'awareness')
                && !Object.hasOwn(value, 'subjectId') && !Object.hasOwn(value, 'awareness')) continue;
            if (!Object.hasOwn(value, key)) throw new Error(`判定格式不完整：缺少 ${path}.${key}。`);
        }
        for (const key of Object.keys(value)) {
            if (!Object.hasOwn(schema.properties, key)) throw new Error(`判定格式不符：未知字段 ${path}.${key}。`);
            requireLiveShape(value[key], schema.properties[key], path + '.' + key);
        }
    } else if (kind === 'array') {
        value.forEach((item, index) => requireLiveShape(item, schema.items, `${path}[${index}]`));
    }
}

export function normalizeAppraisal(input, options = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error('判定结果必须是 JSON 对象。');
    }
    const live = Object.hasOwn(options, 'targetText');
    if (live && input.contractVersion !== EVIDENCE_CONTRACT) {
        throw new Error('判定返回了缺少本楼逐项证据的旧格式，已取消结算；请用当前判定模板重试。');
    }
    if (live) requireLiveShape(input, EMOTION_APPRAISAL_SCHEMA.value, 'result');
    const proofText = (value) => typeof value === 'string' ? value.trim() : '';
    const turnId = text(input.turnId, '', 200);
    if (!turnId) throw new Error('判定结果缺少 turnId。');
    if (!Array.isArray(input.characters)) throw new Error('判定结果缺少 characters 数组。');
    const allowed = options.allowedCharacterIds ? new Set(options.allowedCharacterIds) : null;
    const { byId, knownByName } = knownCharacterMaps(options, allowed);
    const excludedNames = new Set((options.excludedCharacterNames || [])
        .map((name) => normalizeCharacterName(name).toLocaleLowerCase('en-US'))
        .filter(Boolean));
    const maxNewNpcs = Math.max(0, Number(options.maxNewNpcs ?? 4));
    let newNpcCount = 0;
    const seen = new Set();
    const characters = input.characters.map((character) => {
        let characterId = text(character?.characterId, '', 200);
        let characterName = normalizeCharacterName(character?.characterName) || characterId;
        let characterKind = character?.characterKind === 'user' || characterId.startsWith('user:') ? 'user'
            : character?.characterKind === 'npc' || characterId.startsWith('npc:') ? 'npc' : 'card';
        let isNewNpc = false;
        const eventId = text(character?.eventId, '', 200);
        if (!characterId || !eventId) throw new Error('角色更新缺少 characterId 或 eventId。');

        const known = byId.get(characterId);
        if (known) {
            characterKind = known.characterKind;
            characterName = known.characterName;
        } else if (characterKind === 'npc') {
            if (!options.allowNarrativeNpcs) throw new Error(`判定返回了候选范围外的角色：${characterId}`);
            const normalizedName = normalizeCharacterName(characterName);
            if (!normalizedName || npcCharacterId(normalizedName) !== characterId) {
                throw new Error(`NPC ID 与规范名称不一致：${characterId}`);
            }
            const nameKey = normalizedName.toLocaleLowerCase('en-US');
            const matchingKnown = knownByName.get(nameKey) || [];
            if (excludedNames.has(nameKey) && !matchingKnown.length) throw new Error(`不能为玩家或排除姓名建立 NPC：${normalizedName}`);
            if (matchingKnown.length === 1) {
                characterId = matchingKnown[0].characterId;
                characterName = matchingKnown[0].characterName;
                characterKind = matchingKnown[0].characterKind;
            } else if (matchingKnown.length > 1) {
                throw new Error(`存在多个同名角色卡或用户角色，无法安全归并 NPC：${normalizedName}`);
            } else {
                newNpcCount += 1;
                if (newNpcCount > maxNewNpcs) throw new Error(`本轮新 NPC 超过 ${maxNewNpcs} 名上限。`);
                characterName = normalizedName;
                isNewNpc = true;
            }
        }
        if (allowed && !allowed.has(characterId) && !isNewNpc) throw new Error(`判定返回了候选范围外的角色：${characterId}`);
        if (seen.has(characterId)) throw new Error(`判定重复返回角色：${characterId}`);
        seen.add(characterId);
        const state = options.currentStates?.[characterId];
        const supported = (update, immediate = false) => update && (
            !EMOTION_BY_ID[update.emotionId].legacy || hasSavedRoot(state, update.emotionId, update.rootId, immediate)
        );
        function rows(key, normalize) {
            return (Array.isArray(character[key]) ? character[key] : []).map((raw) => {
                const item = normalize(raw);
                if (!item || !live) return item;
                return { ...item, evidenceId: text(raw.evidenceId, '', 200), evidenceQuote: proofText(raw.evidenceQuote) };
            });
        }
        const appraisal = Object.fromEntries(APPRAISAL_FIELDS.map((field) => [field, text(character?.appraisal?.[field])]));
        return {
            characterId,
            characterName,
            characterKind,
            eventId,
            ...(live ? {
                facts: (Array.isArray(character.facts) ? character.facts : [])
                    .filter((fact) => fact && typeof fact === 'object' && typeof fact.evidenceId === 'string' && fact.evidenceId.trim().length <= 200)
                    .map(fact => fact.subjectId === character.characterId && characterId !== character.characterId
                        ? { ...fact, subjectId: characterId } : fact),
                stateEvidenceId: text(character.stateEvidenceId, '', 200),
                stateEvidenceQuote: proofText(character.stateEvidenceQuote),
            } : {}),
            appraisal,
            padDelta: {
                P: clamp(character.padDelta?.P ?? 0, -1, 1),
                A: clamp(character.padDelta?.A ?? 0, -1, 1),
                D: clamp(character.padDelta?.D ?? 0, -1, 1),
            },
            stressDelta: clamp(character.stressDelta ?? 0, -100, 100),
            fatigueDelta: clamp(character.fatigueDelta ?? 0, -100, 100),
            emotionUpdates: rows('emotionUpdates', normalizeEmotionUpdate)
                .filter((item) => supported(item) && (!options.currentStates || (item.rootId && item.evidenceId))),
            immediateEmotionUpdates: rows('immediateEmotionUpdates', normalizeImmediateEmotion)
                .filter((item) => supported(item, true)),
            releaseUpdates: rows('releaseUpdates', normalizeReleaseUpdate)
                // An ordered release can address a root established earlier in this message.
                // Its existence is checked against the live state when the step is reached.
                .filter((item) => supported(item) && (!options.currentStates || item.sequence !== undefined
                    || hasSavedRoot(state, item.emotionId, item.rootId, false))),
            desireUpdates: rows('desireUpdates', row => normalizeDesireUpdate(row, live))
                .filter(Boolean),
            driveUpdates: rows('driveUpdates', normalizeDriveUpdate)
                .filter(Boolean),
            motivationUpdates: rows('motivationUpdates', normalizeMotivationUpdate)
                .filter(Boolean),
        };
    });
    const appraisal = {
        turnId,
        storyTimeAdvanceMinutes: clamp(input.storyTimeAdvanceMinutes ?? 0, 0, 5256000),
        sceneTransition: bool(input.sceneTransition),
        characters,
        ...(live ? { contractVersion: EVIDENCE_CONTRACT, timeQuote: proofText(input.timeQuote), sceneQuote: proofText(input.sceneQuote) } : {}),
    };
    const verified = live ? verifyAppraisalEvidence(appraisal, options) : appraisal;
    const limit = Math.max(1, Math.min(20, Math.floor(Number(options.maxUpdatedCharacters ?? 20) || 20)));
    return { ...verified, characters: verified.characters.slice(0, limit) };
}
