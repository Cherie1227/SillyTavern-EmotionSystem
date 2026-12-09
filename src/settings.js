/*
 * 设置：默认值 + 读写 + 迁移占位
 *
 * 落在 extensionSettings['emotion_system_v2']。
 * 只有全局配置进这里；每聊天的状态走 chat_metadata（存档层负责）。
 * STORAGE_KEY 已按重构口径换成 v2：旧数据物理保留、不读、不迁移、不给映射表。
 */

import { p } from './domain/params/index.js';
import { normalizePreprocessRules } from './input/filter.js';
import { buildGuides, defaultGuideText } from './domain/injection/guides.js';
import { INJECTION_LIMIT_DEFAULTS, injectionLimit } from './domain/injection/limits.js';
import { validateAuthorEntries } from './domain/author-relationship.js';
import { EMOTION_ROOT_IDS } from './domain/emotion/index.js';

export const MODULE_KEY = 'emotion_system_v2';
export const SCHEMA_VERSION = 10;

/** 面板可配置项：只留"用户真要调"的，其余给计数 */
export const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,

    // ——— 判定 API（独立于酒馆当前连接）———
    apiMode: 'direct',            // direct = 面板自配；quiet = 沿用酒馆当前连接
    apiUrl: '',                   // 例：https://api.deepseek.com/v1
    apiKey: '',
    model: '',
    temperature: 0.3,
    stream: false,
    maxTokens: p('P-CALL-01'),

    // ——— 判定调度 ———
    judgeEnabled: true,
    judgePromptPrefix: '',
    maxCharactersPerCall: p('P-JUDGE-02'),
    contextWindow: p('P-INP-01'), // 面板 4–40
    triggerOnRegenerate: false,
    preprocessRules: [],
    excludeVariableUpdates: true,

    // ——— 注入 ———
    injectEnabled: true,
    injectionDepth: p('P-INP-02'), // 倒数第几条
    injectEmotion: true,          // P-INJ-20
    injectDesire: true,           // P-INJ-21
    injectRelationship: true,     // P-INJ-22
    injectPersonality: true,      // P-INJ-23
    injectBodyState: true,        // P-INJ-26
    loadEnabled: true,            // P-LOAD-10
    injectionRoleLimit: p('P-INJ-01'),
    readingGuide: {},
    emotionTopN: p('P-INJ-02'),
    ...INJECTION_LIMIT_DEFAULTS,

    // ——— 按角色覆盖（全局配置，不进存档、不参与重放哈希）———
    // key = 角色卡 avatar 文件名（稳定）；value = { injectEmotion?, injectDesire?, ... }
    // 缺省键 = 跟随全局。用户角色用 '__user__'。
    characterModuleOverrides: {},

    // ——— 作者玩法 ———
    authorGameInject: false,      // P-INJ-17（ledger.inject），默认关闭
    authorLedgerEnabled: false,
    authorLedgerEntries: [],
    authorHintsByCard: {},

    // ——— 首次启用只问一次，写进存档后不可改 ———
    initMode: null,               // 'fromNow' | 'backfill'

    debugLog: true,

    // ——— 方案：两套互相独立 ———
    // 模型档案只管 API（换着试模型时不该动注入设定）
    modelProfiles: [],
    activeModelProfile: '',
    // 设定档案管判定调度与注入（换设定时不该动 API）
    settingProfiles: [],
    activeSettingProfile: '',
    // 拉取回来的模型名缓存，连同来源与时间一起存，换端点后自动作废
    modelCache: { endpoint: '', fetchedAt: 0, ids: [] },
});

/** 深拷贝。不用 structuredClone：手机端的 WebView 版本可能太旧 */
function cloneDefaults() {
    return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
}

/** 深合并默认值，防老配置缺字段导致 undefined 扩散 */
export function withDefaults(raw) {
    const base = cloneDefaults();
    if (!raw || typeof raw !== 'object') return base;
    for (const [key, value] of Object.entries(raw)) {
        if (!(key in base)) continue;
        if (value === null) continue;
        const expect = typeof base[key];
        if (expect !== 'object' && typeof value !== expect) continue;
        base[key] = value;
    }
    // 数值型夹取：面板能填任何数，运行时按规范量程收口
    base.maxCharactersPerCall = clampInt(base.maxCharactersPerCall, 1, 5, DEFAULT_SETTINGS.maxCharactersPerCall);
    base.contextWindow = clampInt(base.contextWindow, 4, 40, DEFAULT_SETTINGS.contextWindow);
    base.injectionDepth = clampInt(base.injectionDepth, 0, 12, DEFAULT_SETTINGS.injectionDepth);
    if (!Number.isSafeInteger(base.injectionRoleLimit) || base.injectionRoleLimit < 1) base.injectionRoleLimit = p('P-INJ-01');
    if (raw.authorLedgerEnabled === undefined && raw.authorGameInject === true) base.authorLedgerEnabled = true;
    if (Array.isArray(base.modelProfiles)) {
        base.modelProfiles = base.modelProfiles.map(profile => profile && typeof profile === 'object' && typeof profile.stream !== 'boolean'
            ? { ...profile, stream: false } : profile);
    }
    if (Array.isArray(base.settingProfiles)) {
        base.settingProfiles = base.settingProfiles.map(profile => {
            if (!profile || typeof profile !== 'object') return profile;
            // Old profiles used the original budgets, even when switching back from a newer profile.
            return { ...INJECTION_LIMIT_DEFAULTS, ...profile,
                ...(profile.authorGameInject === true && profile.authorLedgerEnabled === undefined && { authorLedgerEnabled: true }) };
        });
    }
    base.emotionTopN = clampInt(base.emotionTopN, 1, EMOTION_ROOT_IDS.length, p('P-INJ-02'));
    for (const key of Object.keys(INJECTION_LIMIT_DEFAULTS)) base[key] = injectionLimit(base, key);
    base.temperature = clampNum(base.temperature, 0, 2, 0.3);
    base.maxTokens = clampInt(base.maxTokens, 64, 32768, DEFAULT_SETTINGS.maxTokens);
    base.preprocessRules = normalizePreprocessRules(base.preprocessRules);
    return base;
}

function clampInt(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
}

function clampNum(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
}

/** 从 extension_settings 取一份可用配置（不修改入参） */
export function readSettings(extensionSettings) {
    const stored = extensionSettings?.[MODULE_KEY] ?? {};
    return withDefaults(stored);
}

/** 写回。调用方负责随后 saveSettingsDebounced() */
export function writeSettings(extensionSettings, patch) {
    const current = extensionSettings[MODULE_KEY] ?? {};
    const next = withDefaults({ ...withDefaults(current), ...patch });
    if (next.authorGameInject && !next.authorLedgerEnabled) throw new RangeError('开启作者玩法注入前须启用记账');
    if (Object.hasOwn(patch, 'authorLedgerEntries')) validateAuthorEntries(next.authorLedgerEntries);
    if (Object.hasOwn(patch, 'readingGuide')) buildGuides(next, true);
    extensionSettings[MODULE_KEY] = Object.assign(current, next);
    return extensionSettings[MODULE_KEY];
}

export function authorEntriesForTurn(config, characterIds, currentUserId) {
    if (config?.authorLedgerEnabled !== true || !Array.isArray(config.authorLedgerEntries) || !currentUserId) return [];
    const ids = new Set(characterIds);
    return config.authorLedgerEntries.filter(row => ids.has(row.characterId) && row.characterId !== currentUserId
        && row.targetId === currentUserId && row.enabled !== false).map(row => {
            const result = Object.fromEntries(['key', 'characterId', 'targetId', 'kind', 'mapsTo', 'inverted', 'frozenAt', 'stageFloorAfter']
                .filter(key => ['string', 'number', 'boolean'].includes(typeof row[key])).map(key => [key, row[key]]));
            result.stages = (row.stages ?? []).map(stage => Object.fromEntries(['name', 'from', 'to', 'behavior']
                .filter(key => typeof stage[key] === 'string' || Number.isFinite(stage[key])).map(key => [key, stage[key]])));
            if (row.range) result.range = row.range.slice(0, 2).map(Number);
            if (row.stepRule) result.stepRule = { min: row.stepRule.min, max: row.stepRule.max };
            if (row.stageMap) result.stageMap = Object.fromEntries(result.stages.filter(s =>
                Object.hasOwn(row.stageMap, s.name)).map(s => [s.name, row.stageMap[s.name]]));
            return result;
        });
}

// Explicit allowlist: API credentials, model profiles, connection endpoints and unrelated host settings never leave settings.
export function turnSettingsSnapshot(config, roles = []) {
    const keys = ['enabled', 'injectEnabled', 'injectionDepth', 'injectionRoleLimit', 'emotionTopN', ...Object.keys(INJECTION_LIMIT_DEFAULTS),
        'injectEmotion', 'injectDesire', 'injectRelationship', 'injectPersonality', 'injectBodyState', 'authorGameInject',
        'authorLedgerEnabled', 'loadEnabled'];
    const resolved = withDefaults(config);
    const snapshot = Object.fromEntries(keys.map(key => [key, resolved[key]]));
    snapshot.readingGuide = Object.fromEntries(Object.keys(defaultGuideText()).filter(key =>
        typeof resolved.readingGuide?.[key] === 'string').map(key => [key, resolved.readingGuide[key]]));
    snapshot.characterModuleOverrides = Object.fromEntries(Object.entries(resolved.characterModuleOverrides ?? {}).map(([id, flags]) =>
        [id, Object.fromEntries(['injectEmotion', 'injectDesire', 'injectRelationship', 'injectPersonality', 'injectBodyState', 'authorGameInject']
            .filter(key => typeof flags?.[key] === 'boolean').map(key => [key, flags[key]]))]));
    const hints = Object.fromEntries(roles.filter(role => role.role === 'char')
        .map(({ characterId }) => [characterId, resolved.authorHintsByCard?.[characterId]]).filter(([, hint]) => typeof hint === 'string' && hint));
    if (Object.keys(hints).length) snapshot.authorHintsByCard = hints;
    return snapshot;
}

/** API 配置是否填齐（面板要能一眼看出配没配好） */
export function checkApiConfig(cfg) {
    if (cfg.apiMode === 'quiet') return { ok: true, message: '沿用酒馆当前连接' };
    const missing = [];
    if (!String(cfg.apiUrl ?? '').trim()) missing.push('API 地址');
    if (!String(cfg.apiKey ?? '').trim()) missing.push('API Key');
    if (!String(cfg.model ?? '').trim()) missing.push('模型名');
    if (missing.length) return { ok: false, message: `还缺：${missing.join('、')}` };
    try {
        const endpoint = new URL(cfg.apiUrl);
        if (!['https:', 'http:'].includes(endpoint.protocol)) return { ok: false, message: 'API 地址须用 HTTP 或 HTTPS' };
        return { ok: true, message: `${cfg.model} @ ${endpoint.host}` };
    } catch {
        return { ok: false, message: 'API 地址格式无效' };
    }
}
