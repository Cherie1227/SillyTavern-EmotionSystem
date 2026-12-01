function legacyProfile(settings) {
    return {
        id: 'default',
        name: '默认方案',
        endpoint: String(settings.apiEndpoint || ''),
        model: String(settings.apiModel || ''),
        apiKey: settings.rememberApiKey ? String(settings.apiKey || '') : '',
        rememberApiKey: settings.rememberApiKey === true,
        timeoutMs: Number(settings.apiTimeoutMs) || 60000,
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
        timeoutMs: Math.max(1000, Math.min(300000, Number(profile?.timeoutMs) || 60000)),
    };
}

export function ensureApiProfiles(settings) {
    const source = Array.isArray(settings.apiProfiles) && settings.apiProfiles.length
        ? settings.apiProfiles
        : [legacyProfile(settings)];
    const used = new Set();
    settings.apiProfiles = source.map((profile, index) => {
        const normalized = normalizedProfile(profile, index);
        const baseId = normalized.id;
        let suffix = 2;
        while (used.has(normalized.id)) normalized.id = `${baseId}-${suffix++}`;
        used.add(normalized.id);
        return normalized;
    });
    if (!settings.apiProfiles.some((profile) => profile.id === settings.activeApiProfileId)) {
        settings.activeApiProfileId = settings.apiProfiles[0].id;
    }
    return settings;
}

export function getActiveApiProfile(settings, runtimeApiKey) {
    const configured = ensureApiProfiles(settings);
    const profile = configured.apiProfiles.find((item) => item.id === configured.activeApiProfileId) || configured.apiProfiles[0];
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
