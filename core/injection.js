import { EMOTION_BY_ID } from './constants.js';
import { getDriveId, getMotivationView } from './motivation.js';
import { ensureChatState, refreshEmotionSummary, round } from './state.js';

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
    if (value >= 100) return '强度上限';
    if (value > 80) return '极强';
    if (value > 60) return '强烈';
    if (value > 30) return '明确';
    if (value > 10) return '背景';
    if (value > 0) return '微弱';
    return '未激活';
}

function stateText(value) {
    return JSON.stringify(String(value || '').replace(/\s+/gu, ' ').trim());
}

function clip(value, limit) {
    const text = String(value || '').trim();
    return text.length > limit ? text.slice(0, limit - 1) + '…' : text;
}

function currentDrives(character, scene) {
    const speakerPresent = scene.speakers.has(character.characterName);
    return character.drives.filter((drive) => drive.value > 0 && (drive.kind !== 'attraction'
        || (scene.turnId && drive.lastChangedTurn === scene.turnId) || (speakerPresent && scene.speakers.has(drive.target))));
}

function motivationSlots(character, scene, foreground) {
    const goals = Object.values(character.desires).filter((item) => item.status === 'active');
    const linked = new Map();
    const slots = [];
    for (const drive of currentDrives(character, scene)) {
        if (drive.goalRef) {
            if (character.desires[drive.goalRef]?.status !== 'active') continue;
            const group = linked.get(drive.goalRef) || [];
            group.push(drive);
            linked.set(drive.goalRef, group);
        } else {
            slots.push({ item: drive, kind: 'drive', linked: [] });
        }
    }
    for (const goal of goals) slots.push({ item: goal, kind: 'desire', linked: linked.get(goal.id) || [] });
    for (const slot of slots) {
        const { item, kind } = slot;
        const view = getMotivationView(character, item, kind);
        slot.view = view;
        slot.weight = Math.max(view.urgency, view.impulse, item.frustration || 0, item.value || 0);
        slot.recent = Boolean(scene.turnId && item.lastChangedTurn === scene.turnId);
        // Player choices and off-scene actors can supply background, never an action deadline.
        slot.due = foreground && character.characterKind !== 'user'
            ? ({ now: 2, impulse: 2, scene: 1 }[view.rule] || 0) : 0;
    }
    return slots.filter((slot) => slot.weight > 0 || slot.item.strength > 0)
        .sort((a, b) => b.due - a.due || Number(a.view.responded) - Number(b.view.responded)
            || b.weight - a.weight || Number(b.recent) - Number(a.recent)
            || (b.item.strength || 0) - (a.item.strength || 0));
}

function driveDescription(drive) {
    const target = drive.target ? `（对象 ${stateText(clip(drive.target, 80))}）` : '';
    if (drive.kind === 'attraction') return `持续性吸引${target} ${round(drive.value)}，仅属本人的感受`;
    if (drive.kind === 'sexualUrge') return `当下性欲${target} ${round(drive.value)}，只反映本人状态，亲密互动取决于双方意愿`;
    return `此刻想要 ${stateText(clip(drive.label, 120))}${target}`;
}

function motivationEntry(character, slot, foreground) {
    const { item, view, kind, linked } = slot;
    const target = item.target ? `（对象 ${stateText(clip(item.target, 80))}）` : '';
    const horizon = { current: '当前目标', long: '长期欲望' }[item.horizon] || '持续目标';
    const title = kind === 'desire'
        ? `${horizon}：希望 ${stateText(clip(item.label, 120))}${target}` : `主观欲求：${driveDescription(item)}`;
    const parts = [`${character.characterName}｜${title}`];
    const isAttraction = kind === 'drive' && item.kind === 'attraction';
    if (!isAttraction) {
        parts.push(`迫切 ${round(view.urgency)}，冲动 ${round(view.impulse)}`);
        if (character.characterKind === 'user') parts.push('由玩家决定回应');
        else if (view.responded) parts.push(view.ruleText);
        else if (!foreground) parts.push('背景状态，待该人物再次进入相关叙事');
        else parts.push(`在该角色有自主选择的相关情境中，${view.ruleText}`);
    }
    const combine = () => parts.filter(Boolean).map((part) => part.replace(/。$/u, '')).join('；') + '。';
    const shortText = combine();
    if (kind === 'desire') parts.push(`执着 ${round(item.strength)}，受挫 ${round(item.frustration)}`);
    for (const drive of linked) parts.push(driveDescription(drive));
    const cause = view.responded || view.response === 'unmet' ? view.responseCause || view.cause : view.cause || item.cause;
    if (cause) parts.push(`已发生的依据 ${stateText(clip(cause, 90))}`);
    const text = combine();
    const actionGuide = !isAttraction && !view.responded && foreground && character.characterKind !== 'user';
    return { kind, item, linked, view, due: slot.due, actionGuide, text, shortText };
}

function evidencedEmotion(item) {
    const roots = item.roots.filter((root) => root.value > 0 && root.cause.trim());
    if (!roots.length) return null;
    if (roots.length === item.roots.length) return item;
    // Keep the saved reading intact while excluding unsupported roots from the prompt's intensity.
    const supported = { ...item, roots };
    refreshEmotionSummary(supported);
    return supported;
}

function emotionEntries(character, maxEmotions) {
    const slots = [
        ...Object.values(character.emotions).map(evidencedEmotion).filter(Boolean).map((item) => ({ item, kind: 'emotion' })),
        ...character.immediateEmotions.filter((item) => item.value > 0 && item.cause.trim()).map((item) => ({ item, kind: 'immediate' })),
    ].sort((a, b) => b.item.value - a.item.value || Number(b.kind === 'immediate') - Number(a.kind === 'immediate'));
    return slots.slice(0, maxEmotions).map(({ kind, item }) => {
        if (kind === 'immediate') {
            const shortText = `${character.characterName}｜即时感受：${EMOTION_BY_ID[item.emotionId].label} ${round(item.value)}`;
            return { kind, item, shortText, text: `${shortText}（起因 ${stateText(clip(item.cause, 80))}）。` };
        }
        const shortText = `${character.characterName}｜持续情绪：${item.label} ${round(item.value)}（${emotionWeight(item.value)}）`;
        const causes = [...item.roots]
            .sort((a, b) => b.value - a.value).slice(0, 2).map((root) => stateText(clip(root.cause, 80)));
        return { kind, item, shortText, text: `${shortText}〔起因 ${causes.join('、')}〕。` };
    });
}

function characterBlock(character, maxEmotions, maxDesires, scene) {
    const knownPresence = scene.explicitPresence || scene.speakers.size > 0 || scene.relevantIds.size > 0;
    const inFocus = scene.relevantIds.has(character.characterId) || scene.speakers.has(character.characterName);
    const foreground = !knownPresence || inFocus || scene.appraised.has(character.characterId);
    if (character.characterKind === 'user' && !character.trackingEnabled) {
        return { character, entries: [], inFocus, foreground, peak: 0, due: 0 };
    }
    const slots = motivationSlots(character, scene, foreground);
    const motives = slots.slice(0, maxDesires).map((slot) => motivationEntry(character, slot, foreground));
    const emotions = emotionEntries(character, maxEmotions);
    const states = [];
    const pad = describePad(character.pad);
    const psychology = [pad, character.stress > 0 ? `压力 ${round(character.stress, 0)}（当前心理负荷）` : ''].filter(Boolean);
    if (psychology.length) states.push({ text: `${character.characterName}｜即时心理：${psychology.join('；')}。` });
    if (character.fatigue > 0) states.push({ text: `${character.characterName}｜即时生理：疲惫 ${round(character.fatigue, 0)}（精力约 ${round(100 - character.fatigue, 0)}）。` });
    const entries = [...motives.filter((row) => row.due), ...emotions, ...motives.filter((row) => !row.due), ...states];
    const peak = Math.max(0, ...emotions.map((row) => row.item.value), ...slots.map((slot) => slot.weight));
    return { character, entries, inFocus, foreground, peak, due: Math.max(0, ...motives.map((entry) => entry.due)) };
}

function motivationMeta(view) {
    return { baseUrgency: view.baseUrgency, urgency: view.urgency, impulse: view.impulse, rule: view.rule,
        ruleLabel: view.ruleLabel, responded: view.responded, response: view.response, opportunity: view.opportunity };
}

function driveMeta(character, drive) {
    return { driveId: getDriveId(drive), kind: drive.kind, label: drive.label, target: drive.target,
        value: drive.value, goalRef: drive.goalRef, ...motivationMeta(getMotivationView(character, drive, 'drive')) };
}

function characterPreview(block, emitted, mode, limits) {
    const { character, entries } = block;
    const rows = entries.filter((row) => emitted.has(row));
    const includedItems = new Set(rows.map((row) => row.item));
    const selectedItems = new Set(entries.map((row) => row.item));
    const selectedEmotionIds = new Set(entries.filter((row) => row.kind === 'emotion').map((row) => row.item.id));
    const includedEmotionIds = new Set(rows.filter((row) => row.kind === 'emotion').map((row) => row.item.id));
    return {
        characterId: character.characterId, characterName: character.characterName, characterKind: character.characterKind,
        reason: mode === 'custom' ? '手动勾选' : block.inFocus ? '最近发言角色优先' : '按当前相关性、回应时机与状态强度筛选',
        includedEmotions: rows.filter((row) => row.kind === 'emotion').map(({ item }) => ({ emotionId: item.id, label: item.label, value: item.value })),
        includedImmediateEmotions: rows.filter((row) => row.kind === 'immediate').map(({ item }) => ({ emotionId: item.emotionId, value: item.value })),
        includedDesires: rows.filter((row) => row.kind === 'desire').map(({ item, view }) => ({
            desireId: item.id, label: item.label, strength: item.strength, frustration: item.frustration, ...motivationMeta(view),
        })),
        includedDrives: rows.flatMap((row) => row.kind === 'drive' ? [driveMeta(character, row.item)]
            : (row.linked && emitted.get(row) === row.text ? row.linked.map((drive) => driveMeta(character, drive)) : [])),
        excludedEmotions: Object.values(character.emotions).filter((item) => item.value > 0 && !includedEmotionIds.has(item.id)).map((item) => ({
            emotionId: item.id, label: item.label, value: item.value,
            reason: !evidencedEmotion(item) ? '缺少具体起因' : selectedEmotionIds.has(item.id) ? '超出最终字符上限' : `超出每名角色 ${limits.maxEmotions} 条情绪上限`,
        })),
        excludedDesires: Object.values(character.desires).filter((item) => !includedItems.has(item)).map((item) => ({
            desireId: item.id, label: item.label, reason: item.status !== 'active' ? `生命周期为 ${item.status}，默认不注入`
                : selectedItems.has(item) ? '超出最终字符上限' : `超出每名角色 ${limits.maxDesires} 条欲望上限或当前无激活重量`,
        })),
    };
}

function fitEntries(entries, maxChars, preserveOrder) {
    const hasActionGuide = entries.some((row) => row.actionGuide);
    const header = '[角色主观状态] 多种感受可共存。每条只描述该人物自身，其他人只能根据可见线索判断。'
        + (hasActionGuide ? '结合角色性格、价值观、关系与当前认知，权衡不同回应的预期代价、风险与主观成功可能。' : '');
    const fullText = entries.length ? [header, ...entries.map((row) => row.text)].join('\n') : '';
    const emitted = new Map();
    if (fullText.length <= maxChars) {
        for (const row of entries) emitted.set(row, row.text);
        return { text: fullText, fullText, emitted };
    }
    // Keep complete, attributed observations and their response conditions under tight settings.
    const priorityOrder = preserveOrder ? [...entries].sort((a, b) => (b.due || 0) - (a.due || 0)) : entries;
    const first = priorityOrder[0];
    const lines = first && header.length + 1 + (first.shortText || first.text).length <= maxChars ? [header] : [];
    let length = lines.join('').length;
    for (const row of priorityOrder) {
        const remaining = maxChars - length - (lines.length ? 1 : 0);
        const line = row.text.length <= remaining ? row.text : row.shortText;
        if (!line || line.length > remaining) continue;
        length += line.length + (lines.length ? 1 : 0);
        lines.push(line);
        emitted.set(row, line);
    }
    const actualLines = preserveOrder
        ? [...(lines[0] === header ? [header] : []), ...entries.filter((row) => emitted.has(row)).map((row) => emitted.get(row))]
        : lines;
    return { text: emitted.size ? actualLines.join('\n') : '', fullText, emitted };
}

export function buildInjectionPlan(rawState, options = {}) {
    const state = ensureChatState(rawState);
    const settledTurn = state.processedTurns.at(-1) || '';
    const currentTurn = options.latestNarrativeTurnId ?? settledTurn;
    const turnId = currentTurn === settledTurn ? settledTurn : '';
    const scene = {
        turnId, explicitPresence: options.latestNarrativeTurnId !== undefined, speakers: new Set(options.currentSpeakerNames || []), relevantIds: new Set(options.relevantCharacterIds || []),
        appraised: new Set(state.eventLog.filter((entry) => turnId && entry?.turnId === turnId && entry.eventId).map((entry) => entry.characterId)),
    };
    const maxCharacters = Math.max(0, Number(options.maxCharacters ?? 3));
    const maxEmotions = Math.max(0, Number(options.maxEmotions ?? 4));
    const maxDesires = Math.min(3, Math.max(0, Number(options.maxDesires ?? 2)));
    const maxChars = options.maxChars == null ? Infinity : Math.max(0, Number(options.maxChars));
    const preferences = options.injection || state.injection;
    const mode = preferences?.mode === 'custom' ? 'custom' : 'auto';
    const requestedCharacterIds = mode === 'custom' && Array.isArray(preferences?.characterIds)
        ? [...new Set(preferences.characterIds.map(String))] : [];
    const available = new Map();
    for (const item of [...(options.availableCharacters || []), ...Object.values(state.characters)]) {
        if (item?.characterId) available.set(String(item.characterId), {
            characterId: String(item.characterId), characterName: String(item.characterName || item.characterId),
            characterKind: ['npc', 'user'].includes(item.characterKind) ? item.characterKind : 'card',
        });
    }
    const byId = new Map(Object.values(state.characters).map((character) =>
        [character.characterId, characterBlock(character, maxEmotions, maxDesires, scene)]));
    const availableCharacters = [...available.values()].map((character) => ({
        ...character, hasState: byId.has(character.characterId), hasActiveContent: Boolean(byId.get(character.characterId)?.entries.length),
    })).sort((a, b) => a.characterName.localeCompare(b.characterName, 'zh-CN'));
    const active = [...byId.values()].filter((block) => block.entries.length);
    active.sort((a, b) => Number(b.foreground) - Number(a.foreground) || b.due - a.due
        || Number(b.inFocus) - Number(a.inFocus) || b.peak - a.peak);
    const selected = mode === 'custom' ? requestedCharacterIds.map((id) => byId.get(id)).filter((block) => block?.entries.length)
        : active.slice(0, maxCharacters);
    const entries = selected.flatMap((block) => block.entries);
    // Keep manual selection order in the panel. Reserve prompt space for due responses across all selected characters.
    if (mode === 'auto') entries.sort((a, b) => (b.due || 0) - (a.due || 0));
    const { text, fullText, emitted } = fitEntries(entries, maxChars, mode === 'custom');
    const included = selected.filter((block) => block.entries.some((row) => emitted.has(row)));
    const includedIds = new Set(included.map((block) => block.character.characterId));
    const selectedIds = new Set(selected.map((block) => block.character.characterId));
    const includedCharacters = included.map((block) => characterPreview(block, emitted, mode, { maxEmotions, maxDesires }));
    const excludedCharacters = availableCharacters.filter((character) => !includedIds.has(character.characterId)).map((character) => {
        const stored = byId.get(character.characterId)?.character;
        const reason = stored?.characterKind === 'user' && !stored.trackingEnabled ? '玩家状态追踪已关闭'
            : !character.hasActiveContent ? '没有具备依据的可注入状态' : selectedIds.has(character.characterId)
            ? '超出最终字符上限' : mode === 'custom' ? '未勾选手动注入' : `超出自动筛选 ${maxCharacters} 名角色上限`;
        return { ...character, reason };
    });
    for (const characterId of requestedCharacterIds) {
        if (!available.has(characterId)) excludedCharacters.push({ characterId, characterName: characterId, characterKind: 'card',
            hasState: false, hasActiveContent: false, reason: '当前聊天没有这名角色的状态' });
    }
    return { text, fullText, truncated: fullText.length > maxChars, fullLength: fullText.length,
        maxChars: Number.isFinite(maxChars) ? maxChars : null, maxEmotions, maxDesires, mode, requestedCharacterIds, availableCharacters, includedCharacters, excludedCharacters };
}

export function buildInjection(rawState, options = {}) {
    return buildInjectionPlan(rawState, options).text;
}
