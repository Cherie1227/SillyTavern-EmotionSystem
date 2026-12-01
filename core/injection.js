import { ensureChatState, round } from './state.js';

function signedBand(value, negativeLabels, positiveLabels) {
    const absolute = Math.abs(value);
    const index = absolute < 0.2 ? 0 : absolute < 0.4 ? 1 : absolute < 0.6 ? 2 : absolute < 0.8 ? 3 : 4;
    if (index === 0) return null;
    return value < 0 ? negativeLabels[index - 1] : positiveLabels[index - 1];
}

export function describePad(pad) {
    const descriptions = [
        signedBand(pad.P, ['轻微不愉悦', '明确不愉悦', '强烈不愉悦', '极不愉悦'], ['轻微愉悦', '明确愉悦', '强烈愉悦', '极其愉悦']),
        signedBand(pad.A, ['略低唤醒', '明显平静', '很低唤醒', '近乎沉寂'], ['略高唤醒', '明确高唤醒', '强烈高唤醒', '极高唤醒']),
        signedBand(pad.D, ['略感失控', '明显失控', '强烈受控感', '几乎完全失控'], ['略有掌控', '明确掌控', '强烈掌控', '完全掌控']),
    ].filter(Boolean);
    return descriptions.join('、');
}

export function emotionWeight(value) {
    if (value >= 100) return '达到对应临界类型';
    if (value > 80) return '接近临界';
    if (value > 60) return '强烈';
    if (value > 30) return '明确';
    if (value > 10) return '背景';
    if (value > 0) return '微弱';
    return '未激活';
}

function characterPriority(character, relevantIds) {
    const pending = Object.values(character.emotions).some((emotion) => emotion.pendingRelease) ? 1 : 0;
    const relevant = relevantIds.includes(character.characterId) ? 1 : 0;
    const peak = Math.max(0, ...Object.values(character.emotions).map((emotion) => emotion.value));
    return [pending, relevant, peak];
}

function comparePriority(a, b) {
    for (let index = 0; index < a.length; index += 1) {
        if (a[index] !== b[index]) return b[index] - a[index];
    }
    return 0;
}

export function buildInjection(rawState, options = {}) {
    const state = ensureChatState(rawState);
    const maxCharacters = options.maxCharacters ?? 3;
    const maxEmotions = options.maxEmotions ?? 4;
    const maxChars = options.maxChars ?? 3500;
    const relevantIds = Array.isArray(options.relevantCharacterIds) ? options.relevantCharacterIds : [];
    const characters = Object.values(state.characters)
        .filter((character) => {
            const hasEmotion = Object.values(character.emotions).some((emotion) => emotion.value > 0 || emotion.pendingRelease);
            const hasPad = Object.values(character.pad).some((value) => Math.abs(value) >= 0.2);
            return hasEmotion || hasPad || character.stress > 0 || character.fatigue > 0;
        })
        .sort((a, b) => comparePriority(characterPriority(a, relevantIds), characterPriority(b, relevantIds)))
        .slice(0, maxCharacters);

    const header = '[角色当前状态｜仅供理解，不是行动或台词指令]\n数值重量：1–10 微弱；11–30 背景；31–60 明确；61–80 强烈；81–99 接近临界；100 按对应临界类型处理。';
    const footer = '这些状态可共存；结合人物设定、已知事实和当前情境理解其重量。';
    const blocks = [];
    for (const character of characters) {
        const lines = [];
        const pad = describePad(character.pad);
        const psychology = [pad, character.stress > 0 ? `压力 ${round(character.stress, 0)}（当前心理负荷）` : '']
            .filter(Boolean)
            .join('；');
        if (psychology) lines.push(`${character.characterName}｜即时心理：${psychology}。`);
        if (character.fatigue > 0) {
            lines.push(`${character.characterName}｜即时生理：疲惫 ${round(character.fatigue, 0)}（精力约 ${round(100 - character.fatigue, 0)}）。`);
        }
        const emotions = Object.values(character.emotions)
            .filter((emotion) => emotion.value > 0 || emotion.pendingRelease)
            .sort((a, b) => Number(b.pendingRelease) - Number(a.pendingRelease) || b.value - a.value)
            .slice(0, maxEmotions)
            .map((emotion) => {
                const pending = emotion.pendingRelease ? '，下一回合需处理临界释放' : '';
                return `${emotion.label} ${round(emotion.value, 0)}（${emotionWeight(emotion.value)}${pending}）`;
            });
        if (emotions.length) lines.push(`${character.characterName}｜持续情绪：${emotions.join('、')}。`);
        if (lines.length) blocks.push(lines.join('\n'));
    }
    if (!blocks.length) return '';
    return `${header}\n${blocks.join('\n')}\n${footer}`.slice(0, maxChars);
}
