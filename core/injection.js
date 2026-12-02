import { EMOTION_BY_ID } from './constants.js';
import { getDriveId, getMotivationView } from './motivation.js';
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
    if (value >= 100) return '强度上限';
    if (value > 80) return '极强';
    if (value > 60) return '强烈';
    if (value > 30) return '明确';
    if (value > 10) return '背景';
    if (value > 0) return '微弱';
    return '未激活';
}

// XML 1.0 permits these scalar values. User-authored text can contain both
// malformed UTF-16 and punctuation that must remain text in the host prompt.
function xmlValue(value) {
    return String(value ?? '').trim()
        .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '�')
        .replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')
        .replace(/"/gu, '&quot;').replace(/'/gu, '&apos;');
}

function attributes(values) {
    return Object.entries(values).filter(([, value]) => value != null && value !== '')
        .map(([key, value]) => ` ${key}="${xmlValue(value)}"`).join('');
}

function field(name, value) {
    return value ? `<${name}>${xmlValue(value)}</${name}>` : '';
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
        slot.fullIntensityDecision = slot.due > 0 && (view.urgency >= 100 || view.impulse >= 100);
    }
    return slots.filter((slot) => slot.weight > 0 || slot.item.strength > 0)
        .sort((a, b) => Number(b.fullIntensityDecision) - Number(a.fullIntensityDecision) || b.due - a.due || Number(a.view.responded) - Number(b.view.responded)
            || b.weight - a.weight || Number(b.recent) - Number(a.recent)
            || (b.item.strength || 0) - (a.item.strength || 0));
}

function intimacyElement(drive, contents = '') {
    const attrs = attributes({
        类型: drive.kind === 'attraction' ? '持续吸引' : '当下性欲',
        对象: drive.target, 强度: emotionWeight(drive.value),
    });
    return contents ? `<亲密感受${attrs}>${contents}</亲密感受>` : `<亲密感受${attrs}/>`;
}

function motivationEntry(character, slot, foreground) {
    const { item, kind, linked, view } = slot;
    const decisionWindow = foreground && character.characterKind !== 'user' ? view.decisionWindow : '';
    const knownResult = item.lastOutcome || (view.response === 'unmet' ? view.responseCause : '');
    const action = view.lastActionCause;
    const change = view.lastFeedbackCause;
    const details = [
        field('已采取行动', action),
        field('已知结果', knownResult !== action ? knownResult : ''),
        field('相关变化', change !== knownResult && change !== action ? change : ''),
        field('决策时机', decisionWindow),
    ].join('');
    let xml;
    if (kind === 'drive' && item.kind !== 'impulse') {
        xml = intimacyElement(item, details);
    } else {
        const period = kind === 'drive' ? '即时' : ({ current: '当前', long: '长期' }[item.horizon] || '未定');
        const attrs = attributes({
            时程: period, 对象: item.target, 迫切: view.urgency > 0 ? emotionWeight(view.urgency) : '',
            冲动: view.impulse > 0 ? emotionWeight(view.impulse) : '',
            机会: view.opportunity === 'blocked' ? '眼下条件受限' : '',
        });
        const impulses = linked.map((drive) => {
            if (drive.kind !== 'impulse') return intimacyElement(drive);
            if (drive.label === item.label && drive.target === item.target) return '';
            return `<关联欲求${attributes({ 对象: drive.target })}>${xmlValue(drive.label)}</关联欲求>`;
        });
        xml = `<欲望${attrs}>${field('所求', item.label)}${impulses.join('')}${details}</欲望>`;
    }
    return { ...slot, decisionWindow, actionGuide: Boolean(decisionWindow), xml };
}

function emotionEntries(character) {
    const slots = new Map();
    function slot(id, rootId) {
        const key = JSON.stringify([id, rootId]);
        if (!slots.has(key)) slots.set(key, { kind: 'emotion', id, label: EMOTION_BY_ID[id].label, rootId });
        return slots.get(key);
    }
    for (const emotion of Object.values(character.emotions)) {
        for (const root of emotion.roots) {
            if (root.value > 0) slot(emotion.id, root.rootId).persistent = root;
        }
    }
    for (const reaction of character.immediateEmotions) {
        if (reaction.value > 0) slot(reaction.emotionId, reaction.rootId).immediate = reaction;
    }
    const rows = [...slots.values()];
    for (const row of rows) {
        // Each channel supplies its own evidence. A missing cause in one
        // channel must not borrow the other channel's reading or evidence.
        const immediate = row.immediate?.cause.trim() ? row.immediate : null;
        const persistent = row.persistent?.cause.trim() ? row.persistent : null;
        row.weight = Math.max(immediate?.value || 0, persistent?.value || 0);
        if (!row.weight) continue;
        const attrs = attributes({ 名称: row.label, 即时: immediate && emotionWeight(immediate.value),
            延续: persistent && emotionWeight(persistent.value) });
        const cause = immediate?.cause || persistent.cause;
        row.xml = `<情绪${attrs}>${xmlValue(cause)}</情绪>`;
    }
    const hasImmediate = (row) => Boolean(row.immediate?.cause.trim());
    return rows.sort((a, b) => b.weight - a.weight || Number(hasImmediate(b)) - Number(hasImmediate(a)));
}

function characterBlock(character, maxEmotions, maxDesires, scene) {
    const knownPresence = scene.explicitPresence || scene.speakers.size > 0 || scene.relevantIds.size > 0;
    const inFocus = scene.relevantIds.has(character.characterId) || scene.speakers.has(character.characterName);
    const foreground = !knownPresence || inFocus || scene.appraised.has(character.characterId);
    if (character.characterKind === 'user' && !character.trackingEnabled) {
        return { character, entries: [], inFocus, foreground, peak: 0, due: 0 };
    }
    const slots = motivationSlots(character, scene, foreground);
    const mandatory = maxDesires > 0 ? slots.filter((slot) => slot.fullIntensityDecision) : [];
    const ordinary = slots.filter((slot) => !slot.fullIntensityDecision).slice(0, maxDesires);
    const motives = [...mandatory, ...ordinary].map((slot) => motivationEntry(character, slot, foreground));
    const allEmotions = emotionEntries(character);
    const emotions = allEmotions.filter((row) => row.xml).slice(0, maxEmotions);
    const newest = scene.events.filter((entry) => entry.characterId === character.characterId);
    const relevantLoad = (value, deltaField) => value > 30 || (value > 0 && newest.some((entry) => entry[deltaField]));
    const load = [
        describePad(character.pad),
        relevantLoad(character.stress, 'stressDelta') && `压力${emotionWeight(character.stress)}`,
        relevantLoad(character.fatigue, 'fatigueDelta') && `疲惫${emotionWeight(character.fatigue)}`,
    ].filter(Boolean).join('，');
    const entries = [...emotions, ...motives];
    if (load) entries.push({ xml: field('身心状态', load) });
    const peak = Math.max(0, ...emotions.map((row) => row.weight), ...slots.map((slot) => slot.weight));
    return { character, allEmotions, entries, inFocus, foreground, peak, due: Math.max(0, ...motives.map((entry) => entry.due)) };
}

function motivationMeta(view) {
    return { baseUrgency: view.baseUrgency, urgency: view.urgency, impulse: view.impulse, rule: view.rule,
        ruleLabel: view.ruleLabel, responded: view.responded, response: view.response, opportunity: view.opportunity };
}

function driveMeta(character, drive, slot) {
    return { driveId: getDriveId(drive), kind: drive.kind, label: drive.label, target: drive.target,
        value: drive.value, goalRef: drive.goalRef, ...motivationMeta(getMotivationView(character, drive, 'drive')),
        decisionWindow: drive.goalRef ? '' : slot.decisionWindow,
        fullIntensityDecision: !drive.goalRef && slot.fullIntensityDecision };
}

function characterPreview(block, emitted, mode, limits) {
    const { character, entries } = block;
    const rows = entries.filter((row) => emitted.has(row));
    const includedItems = new Set(rows.map((row) => row.item));
    const selectedItems = new Set(entries.map((row) => row.item));
    const emotions = rows.filter((row) => row.kind === 'emotion');
    const excludedEmotions = [];
    for (const row of block.allEmotions) {
        for (const [channel, item] of [['延续', row.persistent], ['即时', row.immediate]]) {
            if (!item || (emitted.has(row) && item.cause.trim())) continue;
            const reason = !item.cause.trim() ? '缺少具体起因' : entries.includes(row) ? '超出最终字符上限'
                : `超出每名角色 ${limits.maxEmotions} 条情绪上限`;
            excludedEmotions.push({ emotionId: row.id, label: row.label, rootId: row.rootId, channel,
                value: item.value, reason });
        }
    }
    const emotionMeta = (row, item) => ({ emotionId: row.id, label: row.label, rootId: row.rootId, value: item.value, cause: item.cause });
    return {
        characterId: character.characterId, characterName: character.characterName, characterKind: character.characterKind,
        reason: mode === 'custom' ? '手动勾选' : block.inFocus ? '最近发言角色优先' : '按当前相关性、决策时机与状态强度筛选',
        includedEmotions: emotions.filter((row) => row.persistent?.cause.trim()).map((row) => emotionMeta(row, row.persistent)),
        includedImmediateEmotions: emotions.filter((row) => row.immediate?.cause.trim()).map((row) => emotionMeta(row, row.immediate)),
        includedDesires: rows.filter((row) => row.kind === 'desire').map(({ item, view, decisionWindow, fullIntensityDecision }) => ({
            decisionWindow, fullIntensityDecision, desireId: item.id, label: item.label, strength: item.strength, frustration: item.frustration, ...motivationMeta(view),
        })),
        includedDrives: rows.flatMap((row) => row.kind === 'drive' ? [driveMeta(character, row.item, row)]
            : (row.linked || []).map((drive) => driveMeta(character, drive, row))),
        excludedEmotions,
        excludedDesires: Object.values(character.desires).filter((item) => !includedItems.has(item)).map((item) => ({
            desireId: item.id, label: item.label, reason: item.status !== 'active' ? `生命周期为 ${item.status}，默认不注入`
                : selectedItems.has(item) ? '超出最终字符上限' : `超出每名角色 ${limits.maxDesires} 条常规欲望上限或当前无激活重量`,
        })),
    };
}

const perspective = '每项只描述所属角色自身，多种感受可共存。他人的判断来自可见线索，玩家的选择由玩家决定。';
const decisionGuide = '到了标注的决策时机，写出角色实际作出的选择。让情绪与欲望影响取舍，结合角色性格、价值观、关系与当前认知，权衡各做法的预期代价、风险与主观成功可能。选择可以是主动克制或有具体安排的暂缓。多个目标可以共同影响同一次选择。';

function renderBlocks(blocks, emitted) {
    const actors = [];
    let hasWindow = false;
    for (const block of blocks) {
        const rows = block.entries.filter((row) => emitted.has(row));
        if (!rows.length) continue;
        if (rows.some((row) => row.actionGuide)) hasWindow = true;
        const attrs = attributes({ 名称: block.character.characterName, 身份: block.character.characterKind === 'user' ? '玩家' : '角色' });
        actors.push(`  <角色${attrs}>\n${rows.map((row) => '    ' + row.xml).join('\n')}\n  </角色>`);
    }
    if (!actors.length) return '';
    const guide = hasWindow ? `\n  ${field('决策规则', decisionGuide)}` : '';
    return `<角色状态集>\n  ${field('视角', perspective)}${guide}\n${actors.join('\n')}\n</角色状态集>`;
}

function fitEntries(blocks, maxChars) {
    const entries = blocks.flatMap((block) => block.entries);
    const emitted = new Set(entries);
    const fullText = renderBlocks(blocks, emitted);
    if (fullText.length <= maxChars) return { text: fullText, fullText, emitted };
    emitted.clear();
    // Limited callers only receive whole nodes, including the actor owning
    // each observation and the decision guidance needed to interpret a window.
    for (const row of entries.sort((a, b) => Number(Boolean(b.fullIntensityDecision)) - Number(Boolean(a.fullIntensityDecision)) || (b.due || 0) - (a.due || 0))) {
        emitted.add(row);
        if (renderBlocks(blocks, emitted).length > maxChars) emitted.delete(row);
    }
    return { text: renderBlocks(blocks, emitted), fullText, emitted };
}

export function buildInjectionPlan(rawState, options = {}) {
    const state = ensureChatState(rawState);
    const settledTurn = state.processedTurns.at(-1) || '';
    const currentTurn = options.latestNarrativeTurnId ?? settledTurn;
    const turnId = currentTurn === settledTurn ? settledTurn : '';
    const events = turnId ? state.eventLog.filter((entry) => entry?.turnId === turnId && entry.eventId) : [];
    const scene = {
        events, turnId, explicitPresence: options.latestNarrativeTurnId !== undefined, speakers: new Set(options.currentSpeakerNames || []), relevantIds: new Set(options.relevantCharacterIds || []),
        appraised: new Set(events.map((entry) => entry.characterId)),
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
    const { text, fullText, emitted } = fitEntries(selected, maxChars);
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
