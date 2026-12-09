import { filterJudgeText } from './filter.js';
import { p } from '../domain/params/index.js';
import { parseTimestamps } from '../domain/time/index.js';
import { activeSwipeText } from '../platform/anchor.js';

export const MIN_JUDGE_BODY_LENGTH = 20;

function readableText(message) {
    if (!message || message.is_system || message.is_hidden) return '';
    const rawText = activeSwipeText(message);
    return rawText.trim() ? rawText : '';
}

/** Find the latest visible role reply for a manual input preview. */
export function latestJudgeTargetIndex(chat) {
    if (!Array.isArray(chat)) return -1;
    for (let position = chat.length - 1; position >= 0; position--) {
        const source = chat[position];
        if (!source?.is_user && readableText(source)) return position;
    }
    return -1;
}

function formatMessage(source, index, rawText, options) {
    const filtered = filterJudgeText(rawText, options);
    return {
        body: {
            messageIndex: index,
            name: String(source.name || (source.is_user ? '用户' : '角色')),
            isUser: Boolean(source.is_user),
            text: filtered.text,
            ...(filtered.privateSpans && {privateSpans: filtered.privateSpans}),
        },
        report: filtered.report,
        clockBody: filtered.clockBody,
        authorMarkup: filtered.authorMarkup,
    };
}

export function buildJudgeInput({
    chat = [],
    targetMessageIndex = -1,
    contextWindow = p('P-INP-01'),
    preprocessRules = [],
    expandReadMacro,
    excludeVariableUpdates,
    includeAuthorMarkup = false,
    currentOnly = false,
} = {}) {
    const targetSource = Array.isArray(chat) && Number.isInteger(targetMessageIndex) && targetMessageIndex >= 0
        ? chat[targetMessageIndex] : null;
    const targetRaw = readableText(targetSource);
    if (!targetRaw) throw new Error('找不到本轮需要判定的角色正文。');

    const requestedFloors = Number(contextWindow);
    const floorCount = Number.isFinite(requestedFloors) && requestedFloors >= 1
        ? Math.floor(requestedFloors)
        : p('P-INP-01');
    const firstPosition = currentOnly ? targetMessageIndex : Math.max(0, targetMessageIndex - floorCount);
    const options = { preprocessRules, expandReadMacro, excludeVariableUpdates };
    const target = formatMessage(targetSource, targetMessageIndex, targetRaw, {
        ...options, includeClockBody: true, includeAuthorMarkup,
    });
    const storyTimeInput = target.clockBody;
    const clockReading = parseTimestamps(storyTimeInput);
    const hasMinimumBody = [...target.body.text].length >= MIN_JUDGE_BODY_LENGTH;
    const contextMessages = [];
    let unresolvedContextMacros = 0;
    for (let position = firstPosition; position < targetMessageIndex; position++) {
        const source = chat[position];
        const rawText = readableText(source);
        if (!rawText) continue;
        const { body, report } = formatMessage(source, position, rawText, options);
        unresolvedContextMacros += report.unresolvedReadMacros;
        if (body.text) contextMessages.push(body);
    }

    return {
        targetMessage: target.body,
        ...(includeAuthorMarkup ? { authorMarkup: target.authorMarkup } : {}),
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
