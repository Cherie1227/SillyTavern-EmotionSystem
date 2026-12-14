import { PERSONALITY_LABELS } from '../domain/personality-labels.js';
import { EMOTION_LABELS as EMOTIONS } from '../domain/emotion/roots.js';
import { isDescriptiveFacet } from '../domain/personality/index.js';
import { acceptedLoadAmount, projectCharacterVitals, reduceRealtimeTurn } from '../domain/realtime/index.js';
import { motionReadingLabel, padReadingLabel } from '../domain/realtime/scales.js';
import { relationshipStateLabel } from './relationship-state-label.js';

import { baselineCitations } from '../domain/relationship/evidence.js';

export const JUDGEMENT_SECTION_LABELS = Object.freeze({
    emotion: '情绪',
    desire: '欲望与行动',
    state: '实时状态',
    relationship: '关系',
    personality: '人格',
    external: '作者账本',
});

// Labels from E-EMO-ROOT and the relationship definitions in the v2 specification.
const PAD_LABELS = { p: '愉悦度', a: '唤醒度', d: '掌控感' };
export const RELATIONSHIP_LABELS = {
    liking: '好感', trust: '信任', respect: '尊重', attachment: '依恋', tension: '紧张', resentment: '积怨',
};
const RELATIONSHIP_GRADES = { daily: '日常', light: '轻微', meaningful: '有意义', major: '重大', decisive: '决定性' };
const RELATIONSHIP_STAGES = ['陌生', '初识', '熟识', '亲近', '亲密'];
const stageNumberFormat = new Intl.NumberFormat('zh-Hans-u-nu-hanidec');
const RESPONSE_LABELS = {
    acted: '已行动', restrained: '已克制', deferred: '已安排暂缓', opportunity: '机会变化', unmet: '未达成',
};
const OUTCOME_LABELS = { success: '成功', failure: '失败', partial: '部分达成', unknown: '结果未定' };
const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });

function element(doc, tag, text, className) {
    const node = doc.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
}

function number(value) {
    return numberFormat.format(Object.is(value, -0) ? 0 : value);
}

function metric(label, value, suffix = '') {
    return Number.isFinite(value) ? [label, number(value) + suffix] : null;
}

function desireCategory({ rootCategory, polarity }) {
    if (rootCategory === 'giveTake') return polarity === 1 ? '给予' : '索取';
    return rootCategory || '已有欲望';
}

function evidenceList(doc, evidence) {
    const quotes = [...new Set(evidence.filter(item => item?.quote)
        .map(({ quote, label }) => label ? `${label} · ${quote}` : quote))];
    if (!quotes.length) return null;
    const details = element(doc, 'details', undefined, 'emov2-result-evidence');
    const list = element(doc, 'ul', undefined, 'emov2-result-list');
    for (const quote of quotes) list.append(element(doc, 'li', quote));
    details.append(element(doc, 'summary', `查看原文依据（${quotes.length}）`), list);
    return details;
}

function renderMetrics(doc, values) {
    const list = element(doc, 'dl', undefined, 'emov2-result-metrics');
    for (const [label, value] of values) {
        const item = element(doc, 'div');
        item.append(element(doc, 'dt', label), element(doc, 'dd', value));
        list.append(item);
    }
    return list;
}

function renderSection(doc, name, {
    lines = [], metrics = [], otherMetrics = [], evidence = [], primary, note, failed, vitals = [], heartFactors,
}) {
    const section = element(doc, 'section', undefined, 'emov2-result-block');
    section.append(element(doc, 'h5', name));
    if (primary) section.append(element(doc, 'p', primary, 'emov2-result-stage'));
    if (!primary && (failed || (!lines.length && !metrics.length && !otherMetrics.length))) {
        const message = failed ? '该区未通过校验。' : '本轮没有可显示的观察。';
        section.append(element(doc, 'p', message, 'emov2-result-muted'));
        return section;
    }
    if (metrics.length) section.append(renderMetrics(doc, metrics));
    if (otherMetrics.length) {
        const details = element(doc, 'details', undefined, 'emov2-result-technical');
        details.append(element(doc, 'summary', `${metrics.length ? '其余' : '全部'}${name}读数（${otherMetrics.length}）`), renderMetrics(doc, otherMetrics));
        section.append(details);
    }
    if (note) section.append(element(doc, 'p', note, 'emov2-result-muted'));
    if (lines.length) {
        const list = element(doc, 'ul', undefined, 'emov2-result-list');
        for (const line of lines) list.append(element(doc, 'li', line));
        section.append(list);
    }
    const details = evidenceList(doc, evidence);
    if (details) section.append(details);
    if (vitals.length) {
        const readings = element(doc, 'details', undefined, 'emov2-result-technical');
        readings.append(element(doc, 'summary', '生理读数'), renderMetrics(doc, vitals));
        if (heartFactors) {
            const factors = element(doc, 'details');
            const signed = value => (value > 0 ? '+' : '') + number(value);
            factors.append(element(doc, 'summary', '心率计算依据'), renderMetrics(doc, [
                ['静息基线', number(heartFactors.baseline)], ['唤醒影响', signed(heartFactors.arousal)],
                ['运动影响', signed(heartFactors.motion)], ['压力影响', signed(heartFactors.load)],
            ]));
            readings.append(factors);
        }
        section.append(readings);
    }
    return section;
}

function emotionData(rows, computation, targetName) {
    const roots = rows.flatMap(row => row.roots ?? []);
    const metrics = [...new Set(roots.map(root => root.rootId))]
        .map(rootId => metric(EMOTIONS[rootId], computation?.roots?.[rootId]?.value)).filter(Boolean);
    const lines = [];
    const evidence = [];
    for (const { rootId, stimulus = [], repair = [] } of roots) {
        for (const [operation, observations] of [['刺激', stimulus], ['修复', repair]]) {
            for (const observation of observations) {
                const { strength, sourceId, targetId, targetEvidence } = observation;
                lines.push([
                    `${EMOTIONS[rootId]} · ${operation}强度 ${number(strength)}`,
                    sourceId,
                    targetId && `对象 ${targetName(targetId)}`,
                ].filter(Boolean).join(' · '));
                evidence.push(observation, targetEvidence);
            }
        }
    }
    const observed = new Set(roots.map(root => root.rootId));
    const otherMetrics = Object.entries(computation?.roots ?? {}).filter(([id]) => !observed.has(id) && Object.hasOwn(EMOTIONS, id))
        .map(([id, root]) => metric(EMOTIONS[id], root.value)).filter(Boolean);
    return { lines, metrics, otherMetrics, evidence };
}

function stateData(rows, computation, committedVitals) {
    const state = computation ? reduceRealtimeTurn(computation)
        : reduceRealtimeTurn(undefined, { observation: rows.length === 1 ? rows[0] : undefined });
    const lines = [];
    const evidence = [];
    function recordReading(label, observation, calculated, describe) {
        const value = Number.isFinite(calculated) ? calculated : observation;
        const band = describe(typeof observation === 'string' ? observation : value);
        if (band) lines.push(`${label} · ${band}`);
    }
    for (const { pad, motion, motionEvidence, stressDelta, fatigueDelta, recovery } of rows) {
        if (recovery?.quote) evidence.push({ quote: recovery.quote, label: recovery.kind === 'sleep' ? '睡眠恢复' : '场景结束' });
        for (const [key, label] of Object.entries(PAD_LABELS)) {
            if (pad?.[key] === undefined) continue;
            recordReading(label, pad[key], state.pad[key], value => padReadingLabel(key, value));
            const basis = pad.evidenceByAxis?.[key];
            evidence.push(basis ? { quote: basis.quote, label } : pad);
        }
        if (motion !== undefined) {
            recordReading('运动强度', motion, state.motion, motionReadingLabel);
            evidence.push(motionEvidence);
        }
        for (const [key, label, delta] of [['stress', '压力', stressDelta], ['fatigue', '疲劳', fatigueDelta]]) {
            const amount = acceptedLoadAmount(delta);
            if (amount === undefined) continue;
            const signedAmount = amount > 0 ? `+${number(amount)}` : number(amount);
            lines.push(`${label}变化观察 ${signedAmount} · ${delta.cause}`);
            evidence.push(delta);
        }
    }
    const metrics = [...Object.entries(PAD_LABELS).map(([key, label]) => [label, state.pad[key]]),
        ['运动强度', state.motion], ['压力', state.load.stress], ['疲劳', state.load.fatigue]];
    const readings = committedVitals ?? projectCharacterVitals(state);
    return {
        lines, evidence,
        metrics: metrics.map(([label, value]) => [label, number(value)]),
        heartFactors: readings.heartRate.breakdown,
        vitals: [
            ['心率', number(readings.heartRate.bpm) + ' 次/分'],
            ['呼吸', number(readings.breath) + ' 次/分'],
            ['面色', readings.complexion], ['指尖温度', readings.fingertips],
            ['剩余精力', number(readings.energy)],
        ],
    };
}

function desireData(rows, computation, targetName) {
    const computed = computation?.desires ?? [];
    const lines = computed.map(desire => [
        desire.type,
        desire.target && `对象 ${targetName(desire.target)}`,
        desire.lifecycle === 'fulfilled' ? '已达成' : RESPONSE_LABELS[desire.motivation.response],
        `执着度 ${number(desire.drive)}`, `紧迫度 ${number(desire.urgency)}`,
        `挫败度 ${number(desire.frustration)}`,
    ].filter(Boolean).join(' · '));
    const hasComputedKey = row => computed.some(desire => desire.id === row.id || (
        desire.rootCategory === row.rootCategory && desire.polarity === row.polarity && desire.target === row.target));
    const evidence = computed.flatMap(desire => desire.fulfillmentEvidence ? [desire.fulfillmentEvidence] : []);
    for (const { inferredCandidates = [], desires = [] } of rows) {
        for (const candidate of inferredCandidates) {
            if (!hasComputedKey(candidate)) {
                lines.push(`候选 · ${desireCategory(candidate)} · 对象 ${targetName(candidate.target)} · 源于${EMOTIONS[candidate.rootId]}`);
            }
            evidence.push(candidate);
        }
        for (const desire of desires) {
            if (!hasComputedKey(desire)) {
                lines.push([
                    desireCategory(desire),
                    desire.target && `对象 ${targetName(desire.target)}`,
                    RESPONSE_LABELS[desire.response],
                    desire.outcome && OUTCOME_LABELS[desire.outcome.status],
                    desire.silenceKind === 'restrained' && '已证实克制',
                    desire.silenceKind === 'ignored' && '未回应',
                ].filter(Boolean).join(' · '));
            }
            evidence.push(desire, desire.responseEvidence, desire.outcome, desire.driveDelta,
                desire.readinessEvidence, desire.silenceEvidence, desire.replySignal);
        }
    }
    return { lines, evidence, note: lines.length && !computed.length ? '本轮观察与候选' : undefined };
}

function relationshipData(rows, computation, status, currentUserId, targetName, failed) {
    const lines = [];
    const evidence = rows.flatMap(row => [
        row.initialization && { ...row.initialization, label: '阶段依据' },
        ...(row.baselines ?? []).flatMap(baselineCitations).map(item => ({ ...item, label: RELATIONSHIP_LABELS[item.field] + '建档依据' })),
        ...(row.effects ?? []),
    ]);
    const metrics = [];
    const { author, assessment } = status ?? {};
    const explicitStates = assessment?.states ?? [];
    const stateLabels = explicitStates.map(relationshipStateLabel);
    let stage;
    if (status?.authorDefinesStage && status.authorEnabled !== false) {
        if (author?.stageName) {
            const numberText = Number.isSafeInteger(author.stageNumber) ? `阶段${stageNumberFormat.format(author.stageNumber)} · ` : '';
            stage = numberText + author.stageName;
        } else stage = '作者阶段待确认';
        for (const [index, row] of explicitStates.entries()) {
            if (row.line === 'acquaintance') continue;
            lines.push(stateLabels[index]);
            evidence.push(row);
        }
    } else if (explicitStates.length) {
        stage = stateLabels.join(' / ');
        evidence.push(...explicitStates);
    } else if (status?.authorUnavailable && status.authorEnabled !== false) {
        stage = '作者阶段待确认';
    } else if (computation) {
        stage = RELATIONSHIP_STAGES[computation.stage];
    }
    for (const reading of author?.readings ?? []) {
        if (reading.rawText !== undefined) metrics.push([reading.key, reading.rawText]);
        evidence.push(reading);
    }
    const primary = currentUserId && (stage || status)
        ? `对${targetName(currentUserId)} · ${stage ?? '阶段待判断'}` : undefined;
    if (computation) {
        const { fields, changes } = computation;
        for (const change of changes) {
            const label = RELATIONSHIP_LABELS[change.field];
            if (change.reason === 'weak-pending') {
                lines.push(`${label} · 日常线索 ${change.weakCount}/3`);
            } else if (change.delta !== 0) {
                const signed = (change.delta > 0 ? '+' : '') + number(change.delta);
                const grade = change.kind === 'decay' ? '久别回落' : RELATIONSHIP_GRADES[change.grade];
                lines.push(`${label} ${signed} · ${grade}`);
            } else {
                const reason = { 'window-budget': '窗口额度已用完', 'window-count': '窗口次数已用完',
                    'incomplete-budget': '窗口历史不完整', 'field-endpoint': '已到量表端点' }[change.reason];
                if (reason) lines.push(`${label} · ${reason}`);
            }
        }
        metrics.push(...Object.entries(RELATIONSHIP_LABELS).map(([key, label]) => metric(label, fields[key])).filter(Boolean));
        return { lines, evidence, primary, metrics };
    }
    for (const { targetId, effects = [] } of rows) {
        for (const effect of effects) {
            lines.push([
                `对${targetName(targetId)}：${RELATIONSHIP_LABELS[effect.field]}${effect.direction > 0 ? '上升' : '下降'}倾向`,
                `观察强度 ${number(effect.strength)}`,
                RELATIONSHIP_GRADES[effect.grade],
                effect.matter,
            ].filter(Boolean).join(' · '));
        }
    }
    return { lines, evidence, primary, metrics,
        note: failed ? '模型返回的关系观察未通过校验。'
            : rows.some(row => row.effects?.length) ? '缺少可核验的关系起点，本轮仅展示观察。' : undefined };
}

function personalityData(rows, computation, targetName, currentUserId) {
    const observations = rows.flatMap(row => row.observations ?? []);
    const anchors = rows.flatMap(row => row.anchors ?? []);
    const profiles = (computation?.relationshipProfiles ?? []).filter(profile => !profile.targetId || profile.targetId === currentUserId);
    const generalAnchors = anchors.filter(anchor => !anchor.contextId && !anchor.targetId);
    const codes = new Set([...observations, ...generalAnchors].map(item => item.code));
    const metrics = [...codes].filter(code => !isDescriptiveFacet(code))
        .map(code => metric(PERSONALITY_LABELS[code], computation?.facets?.[code]?.current)).filter(Boolean);
    const lines = observations.map(item => [
        PERSONALITY_LABELS[item.code] ?? `维度 ${item.code}`,
        item.direction === 0 ? '情境观察' : item.direction > 0 ? '正向观察' : '负向观察',
        item.contextId,
    ].filter(Boolean).join(' · '));
    for (const profile of profiles) {
        const condition = profile.targetId ? `对${targetName(profile.targetId)}` : profile.contextId;
        const label = PERSONALITY_LABELS[profile.code];
        if (!condition || !label) continue;
        if (isDescriptiveFacet(profile.code)) lines.push(`${label} · ${condition}`);
        else {
            const value = metric(`${label} · ${condition}`, profile.baseline);
            if (value) metrics.push(value);
        }
    }
    for (const code of codes) {
        if (isDescriptiveFacet(code) && !observations.some(item => item.code === code)) lines.push(PERSONALITY_LABELS[code]);
    }
    const otherMetrics = Object.keys(PERSONALITY_LABELS).sort().filter(code => !codes.has(code) && !isDescriptiveFacet(code))
        .map(code => metric(PERSONALITY_LABELS[code], computation?.facets?.[code]?.current)).filter(Boolean);
    return { lines, metrics, otherMetrics, evidence: [...anchors, ...profiles, ...observations] };
}

export function renderJudgementCards(container, {
    participants = [], observations = {}, calculation, currentUserId, currentUserName, failedSections = [],
    relationshipStatuses = [], vitals,
} = {}) {
    const doc = container.ownerDocument;
    const names = new Map(participants.map(role => [role.characterId, role.name || role.characterId]));
    if (currentUserId) names.set(currentUserId, currentUserName || '当前用户');
    const targetName = target => names.get(target) ?? target;
    const computed = new Map(calculation?.characters?.map(row => [row.characterId, row]) ?? []);
    const relation = new Map(relationshipStatuses.map(row => [row.characterId, row]));
    const failed = new Set(failedSections);
    const cards = [];

    for (const { characterId, modules } of participants) {
        const requested = new Set(modules);
        const read = key => (observations[key]?.characters ?? []).filter(row => row.characterId === characterId);
        const ledger = (observations.external?.ledgerReadings ?? []).filter(row => row.characterId === characterId);
        if (!requested.size && !ledger.length) continue;
        const card = element(doc, 'article', undefined, 'emov2-result-card');
        card.append(element(doc, 'h4', names.get(characterId), 'emov2-result-heading'));
        for (const [key, label] of Object.entries(JUDGEMENT_SECTION_LABELS)) {
            if (key === 'external') {
                if (ledger.length) card.append(renderSection(doc, label, {
                    lines: ledger.map(item => `${item.key} · ${item.stageName ?? item.rawText}`),
                    evidence: ledger,
                }));
                continue;
            }
            if (!requested.has(key)) continue;
            const status = relation.get(characterId);
            const character = computed.get(characterId);
            const acceptedRelationship = currentUserId && character?.relationship?.targetId === currentUserId;
            if (failed.has(key) && !(key === 'relationship' && (acceptedRelationship || status?.authorDefinesStage || status?.author || status?.assessment))
                && !(calculation?.baseline === 'committed' && character?.[key === 'state' ? 'realtime' : key] && key !== 'relationship')) {
                card.append(renderSection(doc, label, { failed: true }));
                continue;
            }
            const rows = failed.has(key) ? [] : read(key);
            const data = {
                emotion: () => emotionData(rows, character?.emotion, targetName),
                desire: () => desireData(rows, character?.desire, targetName),
                state: () => stateData(rows, character?.realtime, vitals?.[characterId]),
                relationship: () => relationshipData(rows, acceptedRelationship ? character.relationship : undefined,
                    status, currentUserId, targetName, failed.has(key)),
                personality: () => personalityData(rows, character?.personality, targetName, currentUserId),
            }[key]();
            if (failed.has(key)) data.note = '本轮观察未通过校验。';
            card.append(renderSection(doc, label, data));
        }
        cards.push(card);
    }

    container.replaceChildren(...cards);
}
