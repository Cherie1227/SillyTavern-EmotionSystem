import { EMOTION_BY_ID } from './constants.js';
import { getHabitRecords } from './personality.js';
import { selectCurrentCommitments, selectCurrentHabits } from './habit-injection.js';
import { getRelationshipView } from './relationship.js';
import { currentRelationshipView, relationshipConditionSubject, relationshipDecision } from './relationship-decision.js';
import { relationshipSubject } from './relationship-direction.js';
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
    const speakerPresent = scene.relevantIds.has(character.characterId) || scene.speakers.has(character.characterName) && !scene.ambiguousNames.has(character.characterName);
    return character.drives.filter((drive) => drive.value > 0 && (drive.kind !== 'attraction'
        || (scene.turnId && drive.lastChangedTurn === scene.turnId)
        || (speakerPresent && scene.speakers.has(drive.target) && !scene.ambiguousNames.has(drive.target))));
}

function motivationSlots(character, scene) {
    const goals = Object.values(character.desires).filter((item) => item.status === 'active' && item.cause.trim());
    const eligibleGoalIds = new Set(goals.map(goal => goal.id));
    const linked = new Map();
    const slots = [];
    for (const drive of currentDrives(character, scene)) {
        if (drive.goalRef) {
            if (!eligibleGoalIds.has(drive.goalRef)) continue;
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
    }
    return slots.filter(slot => slot.weight > 0 || slot.item.strength > 0);
}

function rankMotivations(slots, foreground) {
    for (const slot of slots) {
        slot.due = foreground ? ({ now: 2, impulse: 2, scene: 1 }[slot.view.rule] || 0) : 0;
        const full = slot.view.urgency >= 100 || slot.view.impulse >= 100;
        slot.fullIntensityDecision = foreground && full && (slot.due > 0 || slot.authorRetainsFull === true);
    }
    return slots.sort((a, b) => Number(b.fullIntensityDecision) - Number(a.fullIntensityDecision) || b.due - a.due
        || Number(a.view.responded) - Number(b.view.responded) || b.weight - a.weight || Number(b.recent) - Number(a.recent)
        || (b.item.strength || 0) - (a.item.strength || 0));
}

function relationshipViewForInjection(character, options) {
    const playerKey = options.playerKey;
    if (!playerKey || !character.relationship?.profiles.some(p => p.playerKey === playerKey)) return null;
    const source = options.relationshipSources?.(character.characterId);
    const prior = options.relationshipLastSources?.(character.characterId);
    const currentTurnId = options.relationshipSceneTurnId ?? options.latestNarrativeTurnId;
    return currentRelationshipView(getRelationshipView(character.relationship, playerKey, {currentTurnId}), source, character.characterId, playerKey, prior,
        { characterName: character.characterName, playerName: options.playerName, playerAliases: options.playerAliases });
}

function relationshipEntries(character, scene, slots, options) {
    const playerKey = options.playerKey;
    const view = relationshipViewForInjection(character, options);
    if (!view) return { rows: [], diagnostics: [], view };
    const playerNames = new Set([playerKey, options.playerName, '{{user}}', ...(options.playerAliases || [])].filter(Boolean));
    const playerPresent = options.playerPresent ?? [...scene.speakers].some(name => playerNames.has(name));
    const playerGoals = slots.filter(slot => playerNames.has(slot.item.target));
    if (!playerPresent && !playerGoals.length) return { rows: [], diagnostics: [], view: { ...view, authorApplicableRules: [] } };
    // Away from the player, only rules for a specific player-directed desire
    // can matter. Unbound author style and opportunities belong to the pair.
    const applicable = playerPresent ? view : { ...view, rules:view.rules.filter(rule => rule.goalId || rule.targetGoal) };
    const { entries, diagnostics, applicableRules } = relationshipDecision(applicable, character, playerPresent ? slots : playerGoals, options);
    const focused = playerPresent || playerGoals.length > 0;
    const rows = entries.map(entry => ({ kind: 'author', type: entry.kind, action: entry.action, text: entry.text, goalId: entry.goalId, targetGoal: entry.targetGoal,
        due: entry.kind === '作者触发' ? 2 : 0, actionGuide: entry.kind === '作者触发',
        xml: `<${entry.kind}${attributes({ 对象: options.playerName || '玩家', 做法: entry.action, 相关所求: entry.targetGoal })}>${xmlValue(entry.text)}</${entry.kind}>` }));
    const tests = applicableRules.flatMap(rule => rule.conditions).filter(Boolean);
    const controlKeys = new Set([...applicableRules.flatMap(rule => [rule.opportunityKey, rule.fulfillmentKey, rule.drawKey]),
        ...applicableRules.flatMap(rule => [...rule.conditions, ...rule.exceptions]).filter(t => t?.kind === 'fact').map(t => t.key)]);
    const matchesSource = (row, source) => !source || [row.source, row.owner, row.sourceId, row.authority, row.binding].includes(source);
    const currentScene = options.relationshipSceneTurnId ?? scene.latestTurnId;
    function add(type, label, scope, value) {
        const xml = `<${type}${attributes({ 对象: options.playerName || '玩家', 项目: label, 范围: scope })}>${xmlValue(value)}</${type}>`;
        if (!rows.some(r => r.xml === xml)) rows.push({ kind: 'relationship', type, label, scope, value, xml });
    }
    const directionContext = { actorNames: [character.characterId, character.characterName], playerNames: [...playerNames] };
    for (const item of view.fields) {
        if (relationshipSubject(item) !== 'actor' || item.initialDefault) continue;
        if (item.field === 'romance' && item.awareness !== 'aware') continue;
        const usedHere = tests.some(t => t.kind === 'field' && relationshipConditionSubject(t, directionContext) === relationshipSubject(item)
            && (t.key === item.field || t.key === item.binding) && (t.scope || '') === item.scope
            && matchesSource(item, t.source));
        if (!usedHere && (!(focused && !item.scope) && !(currentScene && currentScene === item.turnId))) continue;
        if (item.value == null || !item.stage || item.stage === '未知') continue;
        add('对玩家关系', item.label, item.scope, item.stage);
    }
    if (focused) {
        for (const item of view.stages) {
            if (item.scope && !tests.some(t => t.kind === 'stage' && (t.key === item.key || t.key === item.id) && t.scope === item.scope
                && matchesSource(item, t.source))) continue;
            if (item.value === false || item.value === '' || item.value == null) continue;
            add(item.stageKind === 'relationship' ? '关系阶段' : '作者玩法阶段', item.label, item.scope,
                item.stageLabel || (item.value === true ? item.label : item.value));
        }
        for (const item of view.facts) {
            if (item.authority === 'external' || controlKeys.has(item.key) || item.scope || !item.label) continue;
            if (!['身份', '关系身份', 'relationship_identity', 'identity'].includes(item.key)) continue;
            if (typeof item.value === 'string' && item.value) add('关系身份', item.label, '', item.value);
        }
    }
    return { rows, diagnostics, view: { ...view, authorEntries: entries, authorApplicableRules: applicableRules } };
}

function intimacyElement(drive, contents = '') {
    const attrs = attributes({
        类型: drive.kind === 'attraction' ? '持续吸引' : '当下性欲',
        对象: drive.target, 强度: emotionWeight(drive.value),
    });
    return contents ? `<亲密感受${attrs}>${contents}</亲密感受>` : `<亲密感受${attrs}/>`;
}

function motivationEntry(character, slot, foreground, clarifyOutcome) {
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
        field('决策条件', view.authorConstraint),
    ].join('');
    let xml;
    if (kind === 'drive' && item.kind !== 'impulse') {
        xml = intimacyElement(item, details);
    } else {
        const period = kind === 'drive' ? '即时' : ({ current: '当前', long: '长期' }[item.horizon] || '未定');
        const attrs = attributes({
            时程: period, 对象: item.target, 方向: kind === 'desire' ? ({ approach: '趋近', avoidance: '回避' })[item.direction] : '', 迫切: view.urgency > 0 ? emotionWeight(view.urgency) : '',
            冲动: view.impulse > 0 ? emotionWeight(view.impulse) : '',
            机会: view.opportunity === 'blocked' ? '眼下条件受限' : '',
        });
        const impulses = linked.map((drive) => {
            if (drive.kind !== 'impulse') return intimacyElement(drive);
            if (drive.label === item.label && drive.target === item.target) return '';
            return `<关联欲求${attributes({ 对象: drive.target })}>${xmlValue(drive.label)}</关联欲求>`;
        });
        xml = `<欲望${attrs}>${field('所求', item.label)}${clarifyOutcome ? field('满足条件', item.successCriteria) : ''}${impulses.join('')}${details}</欲望>`;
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
        const separate = immediate && persistent && immediate.cause.trim() !== persistent.cause.trim();
        const cause = separate ? field('即时起因',immediate.cause) + field('延续起因',persistent.cause)
            : xmlValue(immediate?.cause || persistent.cause);
        row.xml = `<情绪${attrs}>${cause}</情绪>`;
    }
    const hasImmediate = (row) => Boolean(row.immediate?.cause.trim());
    return rows.sort((a, b) => b.weight - a.weight || Number(hasImmediate(b)) - Number(hasImmediate(a)));
}

function characterBlock(character, maxEmotions, maxDesires, scene, options) {
    const knownPresence = scene.explicitPresence || scene.speakers.size > 0 || scene.relevantIds.size > 0;
    const selectedSpeaker = scene.nextSpeakerId === character.characterId;
    const inFocus = selectedSpeaker || scene.relevantIds.has(character.characterId)
        || (scene.speakers.has(character.characterName) && !scene.ambiguousNames.has(character.characterName));
    const foreground = scene.singleSpeaker ? selectedSpeaker : !knownPresence || inFocus || scene.appraised.has(character.characterId);
    if (character.characterKind === 'user' && !character.trackingEnabled) {
        return { character, entries: [], inFocus, foreground, peak: 0, due: 0 };
    }
    const canDecide = foreground && character.characterKind !== 'user';
    const slots = motivationSlots(character, scene);
    const relation = canDecide ? relationshipEntries(character, scene, slots, options) : { rows: [], diagnostics: [] };
    rankMotivations(slots, canDecide);
    const mandatory = maxDesires > 0 ? slots.filter((slot) => slot.fullIntensityDecision) : [];
    const ordinary = slots.filter((slot) => !slot.fullIntensityDecision).slice(0, maxDesires);
    const chosen = [...mandatory, ...ordinary];
    const motives = chosen.map(slot => motivationEntry(character, slot, foreground, slot.kind === 'desire' && chosen.some(other =>
        other !== slot && other.kind === 'desire' && other.item.label === slot.item.label && other.item.target === slot.item.target)));
    const allEmotions = emotionEntries(character);
    const emotions = allEmotions.filter((row) => row.xml).slice(0, maxEmotions);
    const newest = scene.events.filter((entry) => entry.characterId === character.characterId);
    const relevantLoad = (value, deltaField) => value > 30 || (value > 0 && newest.some((entry) => entry[deltaField]));
    const load = [
        describePad(character.pad),
        relevantLoad(character.stress, 'stressDelta') && `压力${emotionWeight(character.stress)}`,
        relevantLoad(character.fatigue, 'fatigueDelta') && `疲惫${emotionWeight(character.fatigue)}`,
    ].filter(Boolean).join('，');
    const selectedGoals = new Set(motives.map(row => row.item.id));
    const applicable = relation.rows.filter(row => !row.goalId || selectedGoals.has(row.goalId) || row.type === '作者触发');
    const entries = [...emotions, ...motives, ...applicable];
    if (load) entries.push({ xml: field('身心状态', load) });
    const context = options.habitContext;
    const canCheckHabits = canDecide || (context?.isUser && character.characterKind !== 'user' &&
        (context.directCharacterId === character.characterId ||
        (!scene.ambiguousNames.has(character.characterName) && context.text?.includes(character.characterName))));
    let hasCurrentRoutine = false;
    if ((!scene.singleSpeaker || selectedSpeaker) && canCheckHabits && options.injectHabits !== false && context?.text) {
        const records = getHabitRecords(character.personality, options.playerKey, [options.playerName, ...(options.playerAliases || [])]);
        const view = !canDecide ? relationshipViewForInjection(character, options) : relation.view;
        for (const habit of selectCurrentHabits(records, character, context, scene, view, options)) {
            hasCurrentRoutine = true;
            const target = habit.target || (habit.audience === 'user' ? options.playerName : '');
            const attrs = attributes({ 对象: target, 情境: habit.displayConditions[0] });
            entries.push({ kind: 'habit', habitId: habit.id, meaning: habit.meaning, target,
                xml: `<习惯${attrs}>${xmlValue(habit.meaning)}</习惯>` });
        }
        for (const commitment of selectCurrentCommitments(view?.commitments || [], character, context, options)) {
            hasCurrentRoutine = true;
            const attrs = attributes({ 对象: options.playerName, 期限: commitment.due });
            const content = [commitment.action, commitment.result].filter(Boolean).join('。');
            entries.push({ kind: 'commitment', commitmentId: commitment.id, action: commitment.action,
                result: commitment.result, xml: `<承诺${attrs}>${xmlValue(content)}</承诺>` });
        }
    }
    const peak = Math.max(0, ...emotions.map((row) => row.weight), ...slots.map((slot) => slot.weight));
    return { character, allEmotions, entries, inFocus, selectedSpeaker, ambiguousName: scene.ambiguousNames.has(character.characterName), foreground: foreground || hasCurrentRoutine, peak, relationshipDiagnostics: relation.diagnostics,
        due: Math.max(0, ...motives.map(entry => entry.due), ...applicable.map(row => row.due || 0)) };
}

function motivationMeta(view) {
    return { baseUrgency: view.baseUrgency, urgency: view.urgency, impulse: view.impulse, rule: view.rule,
        ruleLabel: view.ruleLabel, responded: view.responded, response: view.response, opportunity: view.opportunity };
}

function driveMeta(character, drive, slot) {
    return { driveId: getDriveId(drive), kind: drive.kind, label: drive.label, target: drive.target,
        value: drive.value, goalRef: drive.goalRef, ...motivationMeta(drive.goalRef ? getMotivationView(character, drive, 'drive') : slot.view),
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
        ...(rows.some(row => row.kind === 'habit') ? { includedHabits: rows.filter(row => row.kind === 'habit')
            .map(({ habitId, meaning, target }) => ({ habitId, meaning, target })) } : {}),
        ...(rows.some(row => row.kind === 'commitment') ? { includedCommitments: rows.filter(row => row.kind === 'commitment')
            .map(({ commitmentId, action, result }) => ({ commitmentId, action, result })) } : {}),
        ...(rows.some(row => row.kind === 'relationship') ? { includedRelationship: rows.filter(row => row.kind === 'relationship')
            .map(({ type, label, scope, value }) => ({ type, label, scope, value })) } : {}),
        ...(block.relationshipDiagnostics?.length ? { relationshipDiagnostics: block.relationshipDiagnostics,
            includedAuthorRules: rows.filter(row => row.kind === 'author').map(({ type, action, text, targetGoal }) => ({ type, action, text, targetGoal })) } : {}),
        excludedEmotions,
        excludedDesires: Object.values(character.desires).filter((item) => !includedItems.has(item)).map((item) => ({
            desireId: item.id, label: item.label, reason: item.status !== 'active' ? `生命周期为 ${item.status}，默认不注入`
                : !item.cause.trim() ? '缺少具体起因' : selectedItems.has(item) ? '超出最终字符上限' : `超出每名角色 ${limits.maxDesires} 条常规欲望上限或当前无激活重量`,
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
        const attrs = attributes({ 名称: block.character.characterName, 标识: block.ambiguousName ? block.character.characterId : '', 身份: block.character.characterKind === 'user' ? '玩家' : '角色' });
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
    const names = new Map(), byIdentity = new Map();
    for (const c of [...(options.availableCharacters || []), ...Object.values(state.characters)]) if (c?.characterId) byIdentity.set(c.characterId, c.characterName);
    for (const name of byIdentity.values()) names.set(name, (names.get(name) || 0) + 1);
    const scene = {
        ambiguousNames: new Set([...names].filter(([,count]) => count > 1).map(([name]) => name)),
        nextSpeakerId: options.nextSpeakerId, singleSpeaker: Boolean(options.groupGeneration && options.nextSpeakerId),
        events, turnId, latestTurnId: currentTurn, explicitPresence: options.latestNarrativeTurnId !== undefined, speakers: new Set(options.currentSpeakerNames || []), relevantIds: new Set(options.relevantCharacterIds || []),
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
        [character.characterId, characterBlock(character, maxEmotions, maxDesires, scene, options)]));
    const availableCharacters = [...available.values()].map((character) => ({
        ...character, hasState: byId.has(character.characterId), hasActiveContent: Boolean(byId.get(character.characterId)?.entries.length),
    })).sort((a, b) => a.characterName.localeCompare(b.characterName, 'zh-CN'));
    const active = [...byId.values()].filter((block) => block.entries.length);
    active.sort((a, b) => Number(Boolean(b.selectedSpeaker)) - Number(Boolean(a.selectedSpeaker)) || Number(b.foreground) - Number(a.foreground) || b.due - a.due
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
        const diagnostics = byId.get(character.characterId)?.relationshipDiagnostics;
        return { ...character, reason, ...(diagnostics?.length ? { relationshipDiagnostics: diagnostics } : {}) };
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
