import { ensureChatState } from './state.js';

function safeEndpoint(value) {
    if (!value) return '';
    try {
        const url = new URL(value);
        url.username = '';
        url.password = '';
        url.search = '';
        url.hash = '';
        return url.toString();
    } catch {
        return '[无效地址已省略]';
    }
}

function turnMatches(turnId, messageIndex) {
    return String(turnId || '').startsWith(`m${messageIndex}-s`);
}

function compactSettings(settings, activeProfile) {
    return {
        enabled: settings.enabled === true,
        injectionEnabled: settings.injectionEnabled === true,
        trackNarrativeNpcs: settings.trackNarrativeNpcs === true,
        historyLength: settings.historyLength,
        injectionDepth: settings.injectionDepth,
        maxInjectedCharacters: settings.maxInjectedCharacters,
        maxInjectedEmotions: settings.maxInjectedEmotions,
        maxInjectionChars: settings.maxInjectionChars,
        padHalfLifeMinutes: settings.padHalfLifeMinutes,
        aftershockMultiplier: settings.aftershockMultiplier,
        independentApiEnabled: settings.independentApiEnabled === true,
        activeApiProfile: activeProfile ? {
            name: activeProfile.name,
            endpoint: safeEndpoint(activeProfile.endpoint),
            model: activeProfile.model,
            timeoutMs: activeProfile.timeoutMs,
            rememberApiKey: activeProfile.rememberApiKey === true,
        } : null,
    };
}

function textReport(data) {
    const lines = [
        `长线情绪系统测试日志｜扩展 ${data.extensionVersion}`,
        `导出时间：${data.exportedAt}`,
        `楼层数：${data.floors.length}`,
        `设置：${JSON.stringify(data.settings)}`,
        '',
    ];
    for (const floor of data.floors) {
        lines.push(`===== 第 ${floor.message.index + 1} 条消息｜${floor.message.name}｜${floor.message.isUser ? '用户' : '角色'} =====`);
        lines.push(floor.message.text);
        if (!floor.settlements.length) lines.push('结算：本楼没有已保存的情绪事件。');
        for (const event of floor.settlements) {
            lines.push(`结算：${event.characterName}｜现实结算 ${event.appliedAt}｜剧情推进 ${event.storyTimeAdvanceMinutes} 分钟`);
            for (const change of event.changes || []) {
                lines.push(`  ${change.label} ${change.before} → ${change.after}（${change.delta > 0 ? '+' : ''}${change.delta}）｜${change.type}｜${change.cause || ''}`);
            }
            if (!(event.changes || []).length) lines.push(`  压力 ${event.stressDelta || 0}｜疲劳 ${event.fatigueDelta || 0}｜无数值变化记录`);
        }
        if (floor.injection) {
            lines.push(`注入：${floor.injection.enabled ? '已启用' : '已禁用（仅预览）'}｜${floor.injection.text.length} 字符`);
            lines.push(floor.injection.text || '[空]');
            if (floor.injection.truncated) lines.push(`截断：完整 ${floor.injection.fullLength} 字符`);
        } else {
            lines.push('注入：旧记录未保存本楼注入，无法回溯。');
        }
        lines.push('');
    }
    lines.push('===== 导出时的当前注入预览（不是历史楼层记录） =====');
    lines.push(data.currentInjection?.text || '[空]');
    return lines.join('\n');
}

export function buildTestLog({
    chat = [],
    state,
    settings = {},
    activeApiProfile = null,
    injectionPreview = null,
    extensionVersion,
    recentCount = 10,
    format = 'json',
    exportedAt = new Date().toISOString(),
} = {}) {
    const cleanState = ensureChatState(state);
    const limit = Math.max(1, Math.min(100, Math.floor(Number(recentCount) || 10)));
    const visibleMessages = (Array.isArray(chat) ? chat : [])
        .map((message, index) => ({ message, index }))
        .filter(({ message }) => !message?.is_system && String(message?.mes || '').trim())
        .slice(-limit);
    const floors = visibleMessages.map(({ message, index }) => ({
        message: {
            index,
            name: String(message.name || (message.is_user ? '用户' : '角色')),
            isUser: Boolean(message.is_user),
            swipeId: message.swipe_id ?? 0,
            text: String(message.mes),
        },
        settlements: cleanState.eventLog.filter((event) => turnMatches(event.turnId, index)),
        injection: cleanState.injectionLog.find((entry) => turnMatches(entry.turnId, index)) || null,
    }));
    const data = {
        logFormatVersion: 1,
        extensionVersion: String(extensionVersion || 'unknown'),
        exportedAt,
        settings: compactSettings(settings, activeApiProfile),
        floors,
        currentInjection: injectionPreview,
        currentState: cleanState,
    };
    const isText = format === 'txt';
    const stamp = exportedAt.replace(/[:.]/g, '-');
    return {
        filename: `emotion-test-log-${stamp}-${floors.length}.${isText ? 'txt' : 'json'}`,
        mimeType: isText ? 'text/plain;charset=utf-8' : 'application/json;charset=utf-8',
        content: isText ? textReport(data) : JSON.stringify(data, null, 2),
    };
}
