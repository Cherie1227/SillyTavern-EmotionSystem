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
    const peak = Math.max(
        0,
        ...Object.values(character.emotions).map((emotion) => emotion.value),
        ...Object.values(character.desires).filter((desire) => desire.status === 'active')
            .flatMap((desire) => [desire.urgency, desire.frustration]),
    );
    return [pending, relevant, peak];
}

function comparePriority(a, b) {
    for (let index = 0; index < a.length; index += 1) {
        if (a[index] !== b[index]) return b[index] - a[index];
    }
    return 0;
}

function hasActiveDesire(character) {
    return Object.values(character.desires).some((desire) => desire.status === 'active'
        && (desire.strength > 0 || desire.urgency > 0 || desire.frustration > 0));
}

function hasActiveContent(character) {
    const hasEmotion = Object.values(character.emotions).some((emotion) => emotion.value > 0 || emotion.pendingRelease);
    const hasPad = Object.values(character.pad).some((value) => Math.abs(value) >= 0.2);
    return hasEmotion || hasPad || hasActiveDesire(character) || character.stress > 0 || character.fatigue > 0;
}

function characterBlock(character, maxEmotions, maxDesires) {
    const lines = [];
    const pad = describePad(character.pad);
    const psychology = [pad, character.stress > 0 ? `压力 ${round(character.stress, 0)}（当前心理负荷）` : '']
        .filter(Boolean)
        .join('；');
    if (psychology) lines.push(`${character.characterName}｜即时心理：${psychology}。`);
    if (character.fatigue > 0) {
        lines.push(`${character.characterName}｜即时生理：疲惫 ${round(character.fatigue, 0)}（精力约 ${round(100 - character.fatigue, 0)}）。`);
    }
    const activeEmotions = Object.values(character.emotions)
        .filter((emotion) => emotion.value > 0 || emotion.pendingRelease)
        .sort((a, b) => Number(b.pendingRelease) - Number(a.pendingRelease) || b.value - a.value);
    const includedEmotions = activeEmotions.slice(0, maxEmotions);
    const excludedEmotions = activeEmotions.slice(maxEmotions).map((emotion) => ({
        emotionId: emotion.id,
        label: emotion.label,
        value: emotion.value,
        reason: `超出每名角色 ${maxEmotions} 条情绪上限`,
    }));
    if (includedEmotions.length) {
        const emotions = includedEmotions.map((emotion) => {
            const pending = emotion.pendingRelease ? '，下一回合需处理临界释放' : '';
            return `${emotion.label} ${round(emotion.value, 0)}（${emotionWeight(emotion.value)}${pending}）`;
        });
        lines.push(`${character.characterName}｜持续情绪：${emotions.join('、')}。`);
    }

    const allDesires = Object.values(character.desires);
    const activeDesires = allDesires
        .filter((desire) => desire.status === 'active'
            && (desire.strength > 0 || desire.urgency > 0 || desire.frustration > 0))
        .sort((a, b) => Number(b.lastChangedTurn === character.lastChangedTurn) - Number(a.lastChangedTurn === character.lastChangedTurn)
            || Math.max(b.urgency, b.frustration) - Math.max(a.urgency, a.frustration)
            || b.strength - a.strength);
    const includedDesires = activeDesires.slice(0, maxDesires);
    const excludedDesires = allDesires.filter((desire) => !includedDesires.includes(desire)).map((desire) => ({
        desireId: desire.id,
        label: desire.label,
        reason: desire.status !== 'active'
            ? `生命周期为 ${desire.status}，默认不注入`
            : `超出每名角色 ${maxDesires} 条欲望上限或当前无激活重量`,
    }));
    if (includedDesires.length) {
        const polarity = { constructive: '建设性', destructive: '破坏性' };
        const direction = { approach: '趋近', avoidance: '回避' };
        const desires = includedDesires.map((desire) => `${desire.label}（对象：${desire.target}；${polarity[desire.polarity]}·${direction[desire.direction]}）：执着 ${round(desire.strength, 0)}，迫切 ${round(desire.urgency, 0)}，受挫 ${round(desire.frustration, 0)}`);
        lines.push(`${character.characterName}｜持续欲望：${desires.join('；')}。`);
    }
    return { text: lines.join('\n'), includedEmotions, excludedEmotions, includedDesires, excludedDesires };
}

export function buildInjectionPlan(rawState, options = {}) {
    const state = ensureChatState(rawState);
    const maxCharacters = Math.max(0, Number(options.maxCharacters ?? 3));
    const maxEmotions = Math.max(0, Number(options.maxEmotions ?? 4));
    const maxDesires = Math.min(3, Math.max(0, Number(options.maxDesires ?? 2)));
    const maxChars = Math.max(0, Number(options.maxChars ?? 3500));
    const relevantIds = Array.isArray(options.relevantCharacterIds) ? options.relevantCharacterIds : [];
    const preferences = options.injection || state.injection;
    const mode = preferences?.mode === 'custom' ? 'custom' : 'auto';
    const requestedCharacterIds = mode === 'custom' && Array.isArray(preferences?.characterIds)
        ? [...new Set(preferences.characterIds.map(String))]
        : [];
    const availableMap = new Map();
    for (const candidate of options.availableCharacters || []) {
        if (candidate?.characterId) availableMap.set(String(candidate.characterId), {
            characterId: String(candidate.characterId),
            characterName: String(candidate.characterName || candidate.characterId),
            characterKind: ['npc', 'user'].includes(candidate.characterKind) ? candidate.characterKind : 'card',
        });
    }
    for (const character of Object.values(state.characters)) {
        availableMap.set(character.characterId, {
            characterId: character.characterId,
            characterName: character.characterName,
            characterKind: character.characterKind,
        });
    }
    const availableCharacters = [...availableMap.values()].map((character) => ({
        ...character,
        hasState: Boolean(state.characters[character.characterId]),
        hasActiveContent: Boolean(state.characters[character.characterId] && hasActiveContent(state.characters[character.characterId])),
    })).sort((a, b) => a.characterName.localeCompare(b.characterName, 'zh-CN'));

    const autoCharacters = Object.values(state.characters)
        .filter(hasActiveContent)
        .sort((a, b) => comparePriority(characterPriority(a, relevantIds), characterPriority(b, relevantIds)));
    const selectedCharacters = mode === 'custom'
        ? requestedCharacterIds.map((id) => state.characters[id]).filter(Boolean)
        : autoCharacters.slice(0, maxCharacters);
    const selectedIds = new Set(selectedCharacters.map((character) => character.characterId));
    const excludedCharacters = [];
    for (const character of availableCharacters) {
        if (selectedIds.has(character.characterId) && character.hasActiveContent) continue;
        let reason = '没有可注入的活跃状态';
        if (character.hasActiveContent && mode === 'custom') reason = '未勾选手动注入';
        else if (character.hasActiveContent) reason = `超出自动筛选 ${maxCharacters} 名角色上限`;
        excludedCharacters.push({ ...character, reason });
    }
    for (const characterId of requestedCharacterIds) {
        if (!availableMap.has(characterId)) {
            excludedCharacters.push({ characterId, characterName: characterId, characterKind: 'card', hasState: false, hasActiveContent: false, reason: '当前聊天没有这名角色的状态' });
        }
    }

    const includeDesireGuide = selectedCharacters.some(hasActiveDesire);
    const header = '[角色当前状态｜仅供理解，不是行动或台词指令]\n情绪数值重量：1–10 微弱；11–30 背景；31–60 明确；61–80 强烈；81–99 接近临界；100 按对应临界类型处理。'
        + (includeDesireGuide ? '\n欲望指南：执着=长期重要性；迫切=当前激活；受挫=实际受阻压力。1–30 弱／背景；31–60 明确；61–80 强烈；81–99 极重；100 为该维度上限。建设性／破坏性描述目标；趋近／回避与之独立。' : '');
    const footer = '这些状态与目标可共存、彼此冲突而不抵消；结合人物设定、性格、价值观、已知事实和当前情境理解其重量。'
        + (includeDesireGuide ? '高分不决定外在行为，也不代表必然成功；应结合角色性格、价值观、关系与当前认知，权衡具体手段的预期代价、风险与主观成功可能。' : '');
    const includedCharacters = [];
    const blocks = [];
    for (const character of selectedCharacters) {
        if (!hasActiveContent(character)) continue;
        const block = characterBlock(character, maxEmotions, maxDesires);
        if (!block.text) continue;
        blocks.push(block.text);
        includedCharacters.push({
            characterId: character.characterId,
            characterName: character.characterName,
            characterKind: character.characterKind,
            reason: mode === 'custom' ? '手动勾选' : relevantIds.includes(character.characterId) ? '最近发言角色优先' : '按待释放与状态强度自动筛选',
            includedEmotions: block.includedEmotions.map((emotion) => ({ emotionId: emotion.id, label: emotion.label, value: emotion.value })),
            excludedEmotions: block.excludedEmotions,
            includedDesires: block.includedDesires.map((desire) => ({
                desireId: desire.id,
                label: desire.label,
                strength: desire.strength,
                urgency: desire.urgency,
                frustration: desire.frustration,
            })),
            excludedDesires: block.excludedDesires,
        });
    }
    const fullText = blocks.length ? `${header}\n${blocks.join('\n')}\n${footer}` : '';
    return {
        text: fullText.slice(0, maxChars),
        fullText,
        truncated: fullText.length > maxChars,
        fullLength: fullText.length,
        maxChars,
        maxEmotions,
        maxDesires,
        mode,
        requestedCharacterIds,
        availableCharacters,
        includedCharacters,
        excludedCharacters,
    };
}

export function buildInjection(rawState, options = {}) {
    return buildInjectionPlan(rawState, options).text;
}
