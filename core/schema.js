import { APPRAISAL_FIELDS, EMOTION_BY_ID, EMOTION_IDS } from './constants.js';
import { clamp } from './state.js';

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

const emotionUpdateSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
        emotionId: { type: 'string', enum: EMOTION_IDS },
        S: { type: 'number', minimum: 0, maximum: 100 },
        R: { type: 'number', minimum: 0, maximum: 100 },
        cause: { type: 'string' },
        rootId: { type: 'string' },
        importantUnresolved: { type: 'boolean' },
    },
    required: ['emotionId', 'S', 'R', 'cause', 'rootId', 'importantUnresolved'],
};

const releaseUpdateSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
        emotionId: { type: 'string', enum: EMOTION_IDS },
        Q: { type: 'number', minimum: 0, maximum: 100 },
        importantUnresolved: { type: 'boolean' },
        note: { type: 'string' },
    },
    required: ['emotionId', 'Q', 'importantUnresolved', 'note'],
};

const characterUpdateSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
        characterId: { type: 'string' },
        characterName: { type: 'string' },
        eventId: { type: 'string' },
        appraisal: appraisalSchema,
        padDelta: padSchema,
        stressDelta: { type: 'number', minimum: -100, maximum: 100 },
        fatigueDelta: { type: 'number', minimum: -100, maximum: 100 },
        emotionUpdates: { type: 'array', items: emotionUpdateSchema },
        releaseUpdates: { type: 'array', items: releaseUpdateSchema },
    },
    required: [
        'characterId',
        'characterName',
        'eventId',
        'appraisal',
        'padDelta',
        'stressDelta',
        'fatigueDelta',
        'emotionUpdates',
        'releaseUpdates',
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
            turnId: { type: 'string' },
            storyTimeAdvanceMinutes: { type: 'number', minimum: 0 },
            sceneTransition: { type: 'boolean' },
            characters: { type: 'array', items: characterUpdateSchema },
        },
        required: ['turnId', 'storyTimeAdvanceMinutes', 'sceneTransition', 'characters'],
    },
};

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

function normalizeEmotionUpdate(update) {
    if (!EMOTION_BY_ID[update?.emotionId]) return null;
    return {
        emotionId: update.emotionId,
        S: clamp(update.S ?? 0, 0, 100),
        R: clamp(update.R ?? 0, 0, 100),
        cause: text(update.cause, '', 500),
        rootId: text(update.rootId, '', 160),
        importantUnresolved: bool(update.importantUnresolved),
    };
}

function normalizeReleaseUpdate(update) {
    if (!EMOTION_BY_ID[update?.emotionId]) return null;
    return {
        emotionId: update.emotionId,
        Q: clamp(update.Q ?? 0, 0, 100),
        importantUnresolved: bool(update.importantUnresolved),
        note: text(update.note, '', 500),
    };
}

export function normalizeAppraisal(input, options = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error('判定结果必须是 JSON 对象。');
    }
    const turnId = text(input.turnId, '', 200);
    if (!turnId) throw new Error('判定结果缺少 turnId。');
    if (!Array.isArray(input.characters)) throw new Error('判定结果缺少 characters 数组。');
    const allowed = options.allowedCharacterIds ? new Set(options.allowedCharacterIds) : null;
    const seen = new Set();
    const characters = input.characters.map((character) => {
        const characterId = text(character?.characterId, '', 200);
        const eventId = text(character?.eventId, '', 200);
        if (!characterId || !eventId) throw new Error('角色更新缺少 characterId 或 eventId。');
        if (allowed && !allowed.has(characterId)) throw new Error(`判定返回了候选范围外的角色：${characterId}`);
        if (seen.has(characterId)) throw new Error(`判定重复返回角色：${characterId}`);
        seen.add(characterId);
        const appraisal = Object.fromEntries(APPRAISAL_FIELDS.map((field) => [field, text(character?.appraisal?.[field])]));
        return {
            characterId,
            characterName: text(character.characterName, characterId, 200),
            eventId,
            appraisal,
            padDelta: {
                P: clamp(character.padDelta?.P ?? 0, -1, 1),
                A: clamp(character.padDelta?.A ?? 0, -1, 1),
                D: clamp(character.padDelta?.D ?? 0, -1, 1),
            },
            stressDelta: clamp(character.stressDelta ?? 0, -100, 100),
            fatigueDelta: clamp(character.fatigueDelta ?? 0, -100, 100),
            emotionUpdates: (Array.isArray(character.emotionUpdates) ? character.emotionUpdates : [])
                .map(normalizeEmotionUpdate)
                .filter(Boolean),
            releaseUpdates: (Array.isArray(character.releaseUpdates) ? character.releaseUpdates : [])
                .map(normalizeReleaseUpdate)
                .filter(Boolean),
        };
    });
    return {
        turnId,
        storyTimeAdvanceMinutes: clamp(input.storyTimeAdvanceMinutes ?? 0, 0, 5256000),
        sceneTransition: bool(input.sceneTransition),
        characters,
    };
}
