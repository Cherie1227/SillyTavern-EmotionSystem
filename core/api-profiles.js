export const DEFAULT_API_TIMEOUT_MS = 0;
export const SHORT_API_TIMEOUT_MS = 60000;

export const API_MODULES = Object.freeze({ personality: '人格', relationship: '关系', emotion: '情绪', desire: '欲望' });

export function normalizeApiTimeout(value) {
    const ms = Number(value);
    return Number.isFinite(ms) && ms > 0 ? Math.max(1, Math.min(Number.MAX_SAFE_INTEGER, Math.round(ms))) : DEFAULT_API_TIMEOUT_MS;
}

function legacyProfile(settings) {
    return {
        id: 'default',
        name: '默认方案',
        endpoint: String(settings.apiEndpoint || ''),
        model: String(settings.apiModel || ''),
        apiKey: settings.rememberApiKey ? String(settings.apiKey || '') : '',
        rememberApiKey: settings.rememberApiKey === true,
        timeoutMs: normalizeApiTimeout(settings.apiTimeoutMs),
    };
}

function normalizedProfile(profile, index = 0) {
    const rememberApiKey = profile?.rememberApiKey === true;
    return {
        id: String(profile?.id || `profile-${index + 1}`).slice(0, 100),
        name: String(profile?.name || `方案 ${index + 1}`).trim().slice(0, 100) || `方案 ${index + 1}`,
        endpoint: String(profile?.endpoint || '').trim(),
        model: String(profile?.model || '').trim(),
        apiKey: rememberApiKey ? String(profile?.apiKey || '') : '',
        rememberApiKey,
        timeoutMs: normalizeApiTimeout(profile?.timeoutMs),
    };
}

export function ensureApiProfiles(settings) {
    const source = Array.isArray(settings.apiProfiles) && settings.apiProfiles.length
        ? settings.apiProfiles
        : [legacyProfile(settings)];
    const upgrade = settings.apiTimeoutPolicyVersion !== 2;
    const used = new Set();
    settings.apiProfiles = source.map((profile, index) => {
        const normalized = normalizedProfile(profile, index);
        if (upgrade && normalized.timeoutMs === 60000) normalized.timeoutMs = DEFAULT_API_TIMEOUT_MS;
        const baseId = normalized.id;
        let suffix = 2;
        while (used.has(normalized.id)) normalized.id = `${baseId}-${suffix++}`;
        used.add(normalized.id);
        return normalized;
    });
    if (!settings.apiProfiles.some((profile) => profile.id === settings.activeApiProfileId)) {
        settings.activeApiProfileId = settings.apiProfiles[0].id;
    }
    const bindings = settings.moduleApiProfileIds || {};
    settings.moduleApiProfileIds = Object.fromEntries(Object.keys(API_MODULES).map(module =>
        [module, typeof bindings[module] === 'string' && bindings[module] ? bindings[module] : settings.activeApiProfileId]));
    if (upgrade) {
        settings.apiTimeoutPolicyVersion = 2;
        settings.apiTimeoutMs = settings.apiProfiles.find(profile => profile.id === settings.activeApiProfileId).timeoutMs;
    }
    return settings;
}

export function getModuleApiProfileId(settings, module) {
    return settings.moduleApiProfileIds?.[module] || settings.activeApiProfileId;
}

export function getActiveApiProfile(settings, runtimeApiKey, profileId) {
    const configured = ensureApiProfiles(settings);
    const id = profileId ?? configured.activeApiProfileId;
    const profile = configured.apiProfiles.find(item => item.id === id);
    if (!profile) throw new Error('所选 API 方案已不存在，请在「API 与流程 → 模块使用方案」重新选择。');
    return {
        ...profile,
        apiKey: runtimeApiKey === undefined ? profile.apiKey : String(runtimeApiKey || ''),
    };
}

export function syncLegacyApiSettings(settings, profile, runtimeApiKey) {
    settings.apiEndpoint = profile.endpoint;
    settings.apiModel = profile.model;
    settings.apiTimeoutMs = profile.timeoutMs;
    settings.rememberApiKey = profile.rememberApiKey;
    settings.apiKey = profile.rememberApiKey ? String(runtimeApiKey ?? profile.apiKey ?? '') : '';
}
