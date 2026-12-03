import { filterJudgeText } from './input-filter.js';

function readableMessages(chat) {
    return (Array.isArray(chat) ? chat : [])
        .map((message, index) => ({ message, index }))
        .filter(({ message }) => !message?.is_system && String(message?.mes || '').trim());
}

function toJudgeMessage({ message, index }, options) {
    const filtered = filterJudgeText(message.mes, options);
    return {
        message: {
            messageIndex: index,
            name: String(message.name || (message.is_user ? '用户' : '角色')),
            isUser: Boolean(message.is_user),
            text: filtered.text,
        },
        report: filtered.report,
    };
}

export function buildJudgeInput({
    chat = [],
    targetMessageIndex = -1,
    historyLength = 12,
    preprocessRules = [],
} = {}) {
    const messages = readableMessages(chat);
    const targetPosition = messages.findIndex(({ index }) => index === targetMessageIndex);
    if (targetPosition < 0) throw new Error('找不到本轮需要判定的角色正文。');

    const contextSize = Math.max(0, Math.floor(Number(historyLength) || 12) - 1);
    const options = { preprocessRules };
    const target = toJudgeMessage(messages[targetPosition], options);
    const contextMessages = [];
    for (let position = targetPosition - 1; position >= 0 && contextMessages.length < contextSize; position--) {
        const { message } = toJudgeMessage(messages[position], options);
        if (message.text) contextMessages.push(message);
    }
    contextMessages.reverse();

    return {
        targetMessage: target.message,
        contextMessages,
        filterReport: {
            ...target.report,
            contextCount: contextMessages.length,
            firstContextMessageIndex: contextMessages[0]?.messageIndex ?? null,
        },
    };
}
