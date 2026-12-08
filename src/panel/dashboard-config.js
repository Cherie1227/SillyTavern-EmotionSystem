import { validatePreprocessRules } from '../input/filter.js';
import { MODEL_FIELDS, SETTING_FIELDS } from '../profiles.js';

/* The API key is returned only by an explicit configuration request. */
const EDITABLE_KEYS = Object.freeze([
    'enabled', 'apiMode', 'apiUrl', 'apiKey', 'model', 'temperature', 'maxTokens', 'stream',
    'judgeEnabled', 'triggerOnRegenerate', 'maxCharactersPerCall', 'contextWindow',
    'judgePromptPrefix', 'preprocessRules', 'excludeVariableUpdates',
    'injectEnabled', 'injectionDepth', 'injectionRoleLimit',
    'injectEmotion', 'injectDesire', 'injectRelationship', 'injectPersonality', 'injectBodyState',
    'authorGameInject', 'authorLedgerEnabled', 'emotionTopN', 'desireTopN',
    'injectionTotalChars', 'injectionRoleChars', 'injectionGuideChars', 'injectionAuthorGameChars',
    'readingGuide', 'authorLedgerEntries', 'authorHintsByCard', 'characterModuleOverrides',
    'modelProfiles', 'settingProfiles', 'activeModelProfile', 'activeSettingProfile', 'modelCache', 'debugLog',
]);
const EDITABLE = new Set(EDITABLE_KEYS);
const booleans = new Set(['enabled', 'stream', 'judgeEnabled', 'triggerOnRegenerate', 'excludeVariableUpdates',
    'injectEnabled', 'injectEmotion', 'injectDesire', 'injectRelationship', 'injectPersonality', 'injectBodyState',
    'authorGameInject', 'authorLedgerEnabled', 'debugLog']);
const strings = new Set(['apiUrl', 'apiKey', 'model', 'judgePromptPrefix', 'activeModelProfile', 'activeSettingProfile']);
const numeric = {
    temperature: [0, 2, false], maxTokens: [64, 32768, true], maxCharactersPerCall: [1, 5, true], contextWindow: [4, 40, true],
    injectionDepth: [0, 12, true], injectionRoleLimit: [1, Number.MAX_SAFE_INTEGER, true],
    emotionTopN: [1, 17, true], desireTopN: [0, Number.MAX_SAFE_INTEGER, true],
    injectionTotalChars: [0, Number.MAX_SAFE_INTEGER, true], injectionRoleChars: [0, Number.MAX_SAFE_INTEGER, true],
    injectionGuideChars: [0, Number.MAX_SAFE_INTEGER, true], injectionAuthorGameChars: [0, Number.MAX_SAFE_INTEGER, true],
};
const injectionKeys = ['injectEmotion', 'injectDesire', 'injectRelationship', 'injectPersonality', 'injectBodyState', 'authorGameInject'];

function copy(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}
function object(value, label) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${label}格式无效`);
    return value;
}
function validateNumber(key, value) {
    const [min, max, integer] = numeric[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isSafeInteger(value))) {
        throw new RangeError(`${key}超出有效范围`);
    }
}
function validateStringMap(value, label, max = 100000) {
    object(value, label);
    return Object.fromEntries(Object.entries(value).map(([key, text]) => {
        if (!key || key === '__proto__' || typeof text !== 'string' || text.length > max) throw new TypeError(`${label}格式无效`);
        return [key, text];
    }));
}
function validateOverrides(value) {
    object(value, '角色模块覆盖');
    return Object.fromEntries(Object.entries(value).map(([id, flags]) => {
        if (!id || id === '__proto__') throw new TypeError('角色模块覆盖格式无效');
        object(flags, `角色 ${id} 的模块覆盖`);
        const clean = Object.fromEntries(Object.entries(flags).map(([key, enabled]) => {
            if (!injectionKeys.includes(key) || typeof enabled !== 'boolean') throw new TypeError(`角色 ${id} 的模块覆盖格式无效`);
            return [key, enabled];
        }));
        return [id, clean];
    }));
}
function validateProfiles(value, kind) {
    if (!Array.isArray(value)) throw new TypeError(`${kind}方案格式无效`);
    const allowed = new Set(kind === '模型' ? MODEL_FIELDS : SETTING_FIELDS);
    const names = new Set();
    return value.map(profile => {
        object(profile, `${kind}方案`);
        const name = typeof profile.name === 'string' ? profile.name.trim() : '';
        if (!name || name.length > 120 || names.has(name)) throw new TypeError(`${kind}方案名称无效或重复`);
        names.add(name);
        const result = { name };
        for (const [key, item] of Object.entries(profile)) {
            if (key === 'name') continue;
            if (!allowed.has(key)) throw new TypeError(`${kind}方案包含不支持的字段 ${key}`);
            result[key] = dashboardPatch({ [key]: item })[key];
        }
        return result;
    });
}
function validateCache(value) {
    object(value, '模型缓存');
    if (typeof value.endpoint !== 'string' || typeof value.fetchedAt !== 'number' || !Number.isFinite(value.fetchedAt)
        || !Array.isArray(value.ids) || value.ids.some(id => typeof id !== 'string')) throw new TypeError('模型缓存格式无效');
    if (Object.keys(value).some(key => !['endpoint', 'fetchedAt', 'ids'].includes(key))) throw new TypeError('模型缓存包含未知字段');
    return { endpoint: value.endpoint, fetchedAt: value.fetchedAt, ids: [...new Set(value.ids)] };
}

export function dashboardConfig(cfg) {
    return Object.fromEntries(EDITABLE_KEYS.map(key => [key, copy(cfg?.[key])]));
}

export function dashboardPatch(patch) {
    object(patch, '配置');
    const result = {};
    for (const [key, value] of Object.entries(patch)) {
        if (!EDITABLE.has(key)) throw new TypeError(`不支持的配置字段：${key}`);
        if (booleans.has(key) && typeof value !== 'boolean') throw new TypeError(`${key}必须是布尔值`);
        else if (strings.has(key) && (typeof value !== 'string' || value.length > 200000)) throw new TypeError(`${key}格式无效`);
        else if (Object.hasOwn(numeric, key)) validateNumber(key, value);
        else if (key === 'apiMode' && !['direct', 'quiet'].includes(value)) throw new TypeError('API 连接方式无效');
        else if (key === 'preprocessRules') result[key] = validatePreprocessRules(value);
        else if (key === 'readingGuide') result[key] = validateStringMap(value, '注入读法', 20000);
        else if (key === 'authorHintsByCard') result[key] = validateStringMap(value, '作者行为清单', 20000);
        else if (key === 'characterModuleOverrides') result[key] = validateOverrides(value);
        else if (key === 'modelProfiles' || key === 'settingProfiles') result[key] = validateProfiles(value, key === 'modelProfiles' ? '模型' : '设定');
        else if (key === 'modelCache') result[key] = validateCache(value);
        else if (key === 'authorLedgerEntries') {
            if (!Array.isArray(value)) throw new TypeError('作者账本格式无效');
            result[key] = copy(value); // writeSettings performs the domain validation atomically.
        }
        if (!Object.hasOwn(result, key)) result[key] = copy(value);
    }
    return result;
}

export function dashboardConfigWithPatch(cfg, patch) {
    return { ...cfg, ...dashboardPatch(patch) };
}
