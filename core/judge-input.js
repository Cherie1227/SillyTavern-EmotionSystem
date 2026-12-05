import { filterJudgeText } from './input-filter.js';
import { p } from '../src/domain/params/index.js';
import { parseTimestamps } from '../src/domain/time/index.js';

export const FLOOR_HISTORY_MODE = 'floor-v2';
export const SAVED_READABLE_HISTORY_MODE = 'readable-v1';
export const MIN_JUDGE_BODY_LENGTH = 20;

function isReadable(message) {
    return message && !message.is_system && String(message.mes || '').trim();
}

function toJudgeMessage(message, index, options) {
    const filtered = filterJudgeText(message.mes, options);
    return {
        message: {
            messageIndex: index,
            name: String(message.name || (message.is_user ? '用户' : '角色')),
            isUser: Boolean(message.is_user),
            text: filtered.text,
        },
        report: filtered.report,
        clockBody: filtered.clockBody,
    };
}

export function buildJudgeInput({
    chat = [],
    targetMessageIndex = -1,
    historyLength = p('P-INP-01'),
    historyMode = FLOOR_HISTORY_MODE,
    preprocessRules = [],
    expandReadMacro,
    excludeVariableUpdates,
    preprocessingVersion = historyMode === SAVED_READABLE_HISTORY_MODE ? 'v1' : 'v2',
} = {}) {
    if (!Array.isArray(chat) || !Number.isInteger(targetMessageIndex) || !isReadable(chat[targetMessageIndex])) {
        throw new Error('找不到本轮需要判定的角色正文。');
    }
    const savedReadableWindow = historyMode === SAVED_READABLE_HISTORY_MODE;
    const count = Number(historyLength);
    const floorCount = Number.isFinite(count) && count > 0 ? Math.floor(count) : p('P-INP-01');
    const contextSize = savedReadableWindow ? Math.max(0, floorCount - 1) : floorCount;
    const firstPosition = savedReadableWindow ? 0 : Math.max(0, targetMessageIndex - floorCount);
    const options = { preprocessRules, expandReadMacro, excludeVariableUpdates, preprocessingVersion };
    const target = toJudgeMessage(chat[targetMessageIndex], targetMessageIndex, { ...options, includeClockBody: true });
    const storyTimeInput = target.clockBody ?? target.message.text;
    const clockReading = parseTimestamps(storyTimeInput);
    const hasMinimumBody = [...target.message.text].length >= MIN_JUDGE_BODY_LENGTH;
    const contextMessages = [];
    let unresolvedContextMacros = 0;
    for (let position = targetMessageIndex - 1; position >= firstPosition && contextMessages.length < contextSize; position--) {
        const source = chat[position];
        if (!isReadable(source)) continue;
        const { message, report } = toJudgeMessage(source, position, options);
        unresolvedContextMacros += report.unresolvedReadMacros ?? 0;
        if (message.text) contextMessages.push(message);
    }
    contextMessages.reverse();

    return {
        targetMessage: target.message,
        contextMessages,
        storyTimeInput,
        hasMinimumBody,
        filterReport: {
            ...target.report,
            contextCount: contextMessages.length,
            firstContextMessageIndex: contextMessages[0]?.messageIndex ?? null,
            unresolvedContextMacros,
            absoluteTimePoints: clockReading.points.length,
        },
    };
}
