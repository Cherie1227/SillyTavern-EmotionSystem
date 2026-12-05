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
        injectHabits: settings.injectHabits !== false,
        trackNarrativeNpcs: settings.trackNarrativeNpcs === true,
        historyLength: settings.historyLength,
        maxUpdatedCharacters: settings.maxUpdatedCharacters,
        judgePreprocessRules: (Array.isArray(settings.judgePreprocessRules) ? settings.judgePreprocessRules : []).map((rule) => ({
            id: String(rule?.id || ''),
            mode: rule?.mode === 'extract' ? 'extract' : 'exclude',
            format: rule?.format === 'tag' ? 'tag' : 'regex',
            pattern: String(rule?.pattern || ''),
            enabled: rule?.enabled !== false,
        })),
        injectionDepth: settings.injectionDepth,
        maxInjectedCharacters: settings.maxInjectedCharacters,
        maxInjectedEmotions: settings.maxInjectedEmotions,
        maxInjectedDesires: settings.maxInjectedDesires,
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

function appendInjection(lines, label, injection, missing) {
    if (!injection) {
        lines.push(`${label}：${missing}`);
        return;
    }
    const text = String(injection.text || '');
    lines.push(`${label}：${injection.enabled ? '已启用' : '已禁用（未发送，仅保存预览）'}｜${text.length} 字符`);
    lines.push(text || '[空]');
    if (injection.truncated) lines.push(`截断：完整 ${injection.fullLength} 字符`);
}

function textReport(data) {
    const lines = [
        `长线情绪系统测试日志｜扩展 ${data.extensionVersion}｜日志格式 ${data.logFormatVersion}`,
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
            lines.push(`结算：${event.characterName}｜eventId ${event.eventId || '[旧记录未保存]'}｜现实结算 ${event.appliedAt}｜剧情推进 ${event.storyTimeAdvanceMinutes} 分钟`);
            for (const change of event.changes || []) {
                if (change.after === null) {
                    lines.push(`  ${change.label}｜起因已解决，旧即时读数已结束｜${change.cause || ''}`);
                    continue;
                }
                const appraisal = change.type === 'emotion' ? `｜S ${change.S ?? 0}／R ${change.R ?? 0}` : '';
                lines.push(`  ${change.label} ${change.before} → ${change.after}（${change.delta > 0 ? '+' : ''}${change.delta}）｜${change.type}${appraisal}｜${change.cause || ''}`);
            }
            for (const change of event.desireChanges || []) {
                const delta = Number.isFinite(change.before) && Number.isFinite(change.after) && Number.isFinite(change.delta)
                    ? `（${change.delta > 0 ? '+' : ''}${change.delta}）` : '';
                const before = change.before === '' || change.before == null ? '新建' : change.before;
                const unit = Number.isFinite(change.inputDelta) ? `｜输入 ${change.inputDelta}${change.deltaMode === 'relative' ? '%（相对）' : ' 点（旧协议）'}` : '';
                lines.push(`  欲望｜${change.label}｜${change.field} ${before} → ${change.after ?? '已结束'}${delta}${unit}｜${(change.eventTypes || []).join('／')}｜${change.cause || ''}`);
            }
            if (!(event.changes || []).length && !(event.desireChanges || []).length) {
                const note = event.stressDelta || event.fatigueDelta ? '' : '｜无数值变化记录';
                lines.push(`  压力 ${event.stressDelta || 0}｜疲劳 ${event.fatigueDelta || 0}${note}`);
            }
        }
        appendInjection(
            lines,
            '生成前实际注入（插件在本次生成准备期间注册的文本）',
            floor.inputInjection,
            '未捕获，或旧版本未保存；无法回溯。',
        );
        appendInjection(
            lines,
            '结算后下一楼预览（不是本楼生成前输入）',
            floor.nextInjection,
            '旧版本未保存；无法回溯。',
        );
        if (floor.judgeInput) {
            const report = floor.judgeInput.filterReport || {};
            const target = floor.judgeInput.targetMessage || {};
            const targetText = String(target.text || '');
            const contextCount = report.contextCount ?? floor.judgeInput.contextMessages?.length ?? 0;
            lines.push(`判定读取（过滤后的最新目标正文）：原始 ${report.originalLength ?? '?'} → 过滤后 ${report.filteredLength ?? targetText.length} 字符｜上下文 ${contextCount} 条｜提取回退 ${report.fallback ? '是' : '否'}`);
            if (Number.isInteger(report.unresolvedReadMacros)) {
                const unresolved = report.unresolvedReadMacros + (report.unresolvedContextMacros ?? 0);
                lines.push(`  未展开的读取宏 ${unresolved} 个｜本楼可解析的绝对时间点 ${report.absoluteTimePoints ?? 0} 个`);
            }
            for (const [index, rule] of (report.rules || []).entries()) {
                lines.push(`  规则 ${index + 1}｜${rule.mode === 'extract' ? '提取' : '排除'}｜${rule.format === 'tag' ? '标签名' : '正则'}｜${rule.enabled ? '启用' : '停用'}｜命中 ${rule.matchCount || 0} 次｜${rule.pattern}`);
            }
            const rejected = floor.judgeInput.evidenceDiagnostics || [];
            for (const row of rejected) {
                lines.push(`  未通过｜${row.characterName || row.characterId}｜${row.item || row.field}｜${row.reason}`);
            }
            lines.push(targetText || '[空]');
        } else {
            lines.push('判定读取：旧版本未保存过滤后的目标正文；无法回溯。');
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
        inputInjection: cleanState.generationInjectionLog.find((entry) => turnMatches(entry.turnId, index)) || null,
        nextInjection: cleanState.injectionLog.find((entry) => turnMatches(entry.turnId, index)) || null,
        judgeInput: cleanState.judgeInputLog.find((entry) => turnMatches(entry.turnId, index)) || null,
    }));
    const data = {
        logFormatVersion: 2,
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
