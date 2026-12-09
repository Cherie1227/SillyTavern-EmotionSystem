import { bandOf, padIsInjectable, UNIPOLAR_FIELDS } from '../bands/index.js';
import { EMOTION_LABELS as emotions } from '../emotion/roots.js';
import { desirePresentation, responded } from '../desire/values.js';
import { hasDeferredDecisionInLabel, readConcreteGoal } from '../desire/goal.js';
import { CURRENT_DESIRE_TIMING_VERSION } from '../desire/deadline-timing.js';
import { hasPendingDeadline, opportunityClosed } from '../desire/opportunity.js';
import { p } from '../params/index.js';
import { isDescriptiveFacet } from '../personality/index.js';
import { PERSONALITY_LABELS } from '../personality-labels.js';
import { RELATIONSHIP_FIELDS } from '../relationship/values.js';
import { lengthOf, node, printable, xmlText } from './xml.js';
import { injectionLimit } from './limits.js';

const windows = { forced: '必须决定', waiting: '已行动，局面变化可再选择', impulse: '眼前的冲动', now: '下个自主时点',
    scene: '当前相关场景', next: '下次相关机会', background: '背景倾向' };
const priority = { main: 3, secondary: 2, background: 1 };
const finite = Number.isFinite;
const compareText = (a, b) => a < b ? -1 : a > b ? 1 : 0;

export function compareNodes(a, b) {
    return Number(Boolean(b.protected)) - Number(Boolean(a.protected)) || b.score - a.score
        || (priority[b.priority] ?? 0) - (priority[a.priority] ?? 0)
        || Number(Boolean(b.fresh)) - Number(Boolean(a.fresh)) || Number(Boolean(b.todo)) - Number(Boolean(a.todo))
        || (a.creation ?? Infinity) - (b.creation ?? Infinity)
        || compareText(a.characterId, b.characterId) || compareText(a.part, b.part)
        || compareText(a.target ?? '', b.target ?? '') || compareText(a.id, b.id);
}

function trend(value, previous) {
    if (!finite(previous)) return null;
    return value > previous ? 'rising' : value < previous ? 'declining' : 'steady';
}

function emotionNodes(c, previous, cfg, refs) {
    return Object.values(c.emotion?.roots ?? {}).flatMap(root => {
        if (!Object.hasOwn(emotions, root.rootId) || !(root.value >= p('P-INJ-10'))) return [];
        const sources = root.sources ?? [];
        const basis = sources.filter(s => s.evidenceId && printable(s.quote, p('P-INJ-06')))
            .sort((a, b) => b.value - a.value || compareText(a.evidenceId, b.evidenceId))[0];
        const cause = basis ? node('cause', {}, xmlText(basis.quote)) : '';
        const unresolved = sources.some(s => s.resolved === false) ? node('unresolved', {}, '是') : '';
        const xml = node('emotion', { root: emotions[root.rootId], intensity: bandOf('seven', root.value).text,
            trend: trend(root.value, previous?.emotion?.roots?.[root.rootId]?.value) }, cause + unresolved);
        return [{ part: 'emotions', id: root.rootId, score: root.value, fresh: sources.some(s => refs.has(s.messageRef)), xml }];
    }).sort(compareNodes).slice(0, cfg.emotionTopN ?? p('P-INJ-02'));
}

function waitingLabel(record) {
    const motivation = record.motivation;
    if (motivation?.decisionRefused) return '本次机会已关闭';
    if (opportunityClosed(motivation)) return '本次目标已达成';
    if (motivation?.response === 'restrained') return '已克制，等待新机会';
    if (motivation?.response === 'deferred') return hasPendingDeadline(record) ? '已暂缓，等待约定时点' : '已暂缓，等待新机会';
    if (motivation?.response === 'acted' && motivation.lastActionEvidence) return windows.waiting;
    if (motivation?.lastOutcomeStatus === 'success' && motivation.lastOutcomeScope === 'step') return '这一步已完成，等待新机会';
    return '等待新机会';
}

// Numerical story facts belong to the cited text. Calculated readings belong to
// the typed projection and are expressed separately as qualitative labels.
const desireReading = /(?:\b(?:drive|urgency|frustration|rankScore|impulse|readiness|responseStrength|actionImpact)\b|执着度|紧迫度|挫败度|行动强度|冲动值|欲望强度|排名分数)["'”]?\s*(?:[:=]|为|是|达(?:到)?|[升降]至)?\s*[-+]?\d/iu;

function desireText(value, max, sourced, registeredName = false) {
    if (typeof value !== 'string' || !value.trim() || lengthOf(value) > max) return false;
    const normalized = value.normalize('NFKC');
    if (!/\p{Nd}/u.test(normalized)) return true;
    return sourced && !desireReading.test(normalized)
        && (registeredName || /\p{L}/u.test(normalized) || /^\d{1,2}:\d{2}$/u.test(normalized.trim()));
}

function numericGoalIsSourced(record, registeredTarget, currentUserId) {
    const criterion = record.goalCriterion?.quote;
    if (!criterion) return typeof record.anchorQuote === 'string' && record.anchorQuote.includes(record.type);
    return Boolean(readConcreteGoal({ name: record.type, criterionQuote: criterion }, record.anchorQuote, {
        player: record.target === currentUserId, aliases: registeredTarget ? [registeredTarget] : [],
        displayName: registeredTarget,
    }));
}

function desireNodes(c, cfg, names, evidenceById, refs, currentUserId) {
    const projected = new Map((c.desireProjections ?? c.desire?.projections ?? []).map(row => [row.id, row]));
    const nodes = [];
    for (const record of c.desire?.desires ?? []) {
        // Old archives may contain a downstream decision in the display name.
        // Keep the archived evidence and scores; only a verified goal can be offered for action.
        if (!record.goalCriterion && hasDeferredDecisionInLabel(record.type)) continue;
        const proj = desirePresentation(record, projected.get(record.id));
        if (!proj || record.lifecycle !== 'active') continue;
        const currentRules = proj.desireTimingVersion === CURRENT_DESIRE_TIMING_VERSION;
        const textAllowed = currentRules ? desireText : printable;
        const goalLimit = record.goalCriterion ? Infinity : p('P-INJ-07');
        const registeredTarget = names.get(record.target);
        const sourced = currentRules && typeof record.type === 'string' && /\p{Nd}/u.test(record.type)
            && numericGoalIsSourced(record, registeredTarget, currentUserId);
        if (!textAllowed(record.type, goalLimit, sourced)) continue;
        const window = responded(record.motivation?.response) && proj.window === 'forced' ? 'waiting' : proj.window;
        if (!Object.hasOwn(windows, window)) continue;
        const forced = window === 'forced';
        const background = window === 'background';
        if (!proj.intensityLabel || !finite(proj.rankScore) || (!forced && !proj.meetsThreshold)) continue;
        const target = registeredTarget ?? record.target;
        const targetXml = textAllowed(target, Infinity, Boolean(registeredTarget), true) ? node('target', {}, xmlText(target)) : '';
        const frustration = record.frustration;
        const frustrationXml = frustration >= p('P-INJ-12') ? node('frustration', {},
            frustration > 80 ? '接近临界' : frustration > 50 ? '长期未满足' : '略有累积') : '';
        const last = record.motivation?.lastActionEvidence
            ? record.motivation.lastAction ?? evidenceById?.[record.motivation.lastActionEvidence] : null;
        const action = textAllowed(last?.quote, p('P-INJ-08'), Boolean(last?.messageRef)) ? node('last_action', {}, xmlText(last.quote)) : '';
        const label = window === 'waiting' && currentRules
            ? waitingLabel(record) : windows[window];
        const xml = node('desire', { type: record.type, intensity: proj.intensityLabel,
            window: label, must: forced ? 'true' : null }, targetXml + frustrationXml + action);
        nodes.push({ part: 'desires', id: record.id, target: record.target, score: proj.rankScore,
            priority: record.priority, fresh: refs.has(record.messageRef) || refs.has(last?.messageRef),
            todo: Boolean(record.todo || record.target), creation: record.createdAtMinute, forced,
            protected: forced || proj.intensityLabel === '满值', background, xml });
    }
    nodes.sort(compareNodes);
    const regular = nodes.filter(row => !row.background);
    const slots = injectionLimit(cfg, 'desireTopN');
    return regular.slice(0, Math.max(slots, regular.filter(row => row.protected).length)).concat(nodes.filter(row => row.background).slice(0, 1));
}

function realtimeNodes(c, cfg) {
    const result = [];
    for (const tag of ['mood', 'load']) {
        const attrs = {};
        let score = 0;
        const mood = tag === 'mood';
        const values = mood ? c.realtime?.pad : c.realtime?.load;
        for (const field of mood ? ['p', 'a', 'd'] : ['stress', 'fatigue']) {
            const value = values?.[field];
            if (!finite(value)) continue;
            if (mood && !padIsInjectable(value)) continue;
            if (!mood && ((cfg.loadEnabled ?? p('P-LOAD-10')) === false
                || !(value > p('P-LOAD-07') || (finite(c.loadChanges?.[field]) && c.loadChanges[field] !== 0)))) continue;
            const label = bandOf(mood ? 'bipolar' : 'seven', value);
            attrs[field] = label.text;
            score = Math.max(score, Math.abs(value));
        }
        if (Object.keys(attrs).length) result.push({ part: tag, id: tag, score, xml: node(tag, attrs) });
    }
    return result;
}

function relationshipNodes(c, previous, currentUserId, currentUserName) {
    if (!currentUserId || c.characterId === currentUserId || !printable(currentUserName)) return [];
    const native = c.relationship?.targetId === currentUserId
        && (c.relationship.characterId === undefined || c.relationship.characterId === c.characterId) ? c.relationship : null;
    const author = c.authorRelationship?.state?.targetId === currentUserId
        && c.authorRelationship.state.characterId === c.characterId ? c.authorRelationship : null;
    const mapped = new Set(author?.mappedFields ?? []);
    const nodes = [];
    const currentStage = c.relationshipPresentation?.author;
    if (currentStage?.targetId === currentUserId && currentStage.characterId === c.characterId
        && printable(currentStage.stageName) && !/\p{Decimal_Number}/u.test(currentStage.stageName)) {
        nodes.push({ part: 'relationship', id: 'stage', target: currentUserId, score: 0,
            xml: node('relationship', { target: currentUserName, field: 'stage', level: currentStage.stageName }) });
    }
    for (const field of RELATIONSHIP_FIELDS) {
        const alternate = mapped.has(field);
        if (!alternate && native?.unobservedFields?.includes(field)) continue;
        const value = alternate ? author?.fields?.[field] : native?.fields?.[field];
        const level = alternate ? author.state.entries.find(item => item.field === field && !item.stageAmbiguous)?.stageName
            : finite(value) ? bandOf(UNIPOLAR_FIELDS.includes(field) ? 'unipolar' : 'bipolar', value, field).text : null;
        if (!printable(level)) continue;
        const prior = previous?.relationship?.targetId === currentUserId && !previous.relationship.unobservedFields?.includes(field)
            ? previous.relationship.fields?.[field] : undefined;
        const xml = node('relationship', { target: currentUserName, field, level, trend: alternate ? null : trend(value, prior) });
        nodes.push({ part: 'relationship', id: field, target: currentUserId,
            score: alternate && author.authorScale ? 0 : finite(value) ? Math.abs(value) : 0,
            fresh: native?.changes?.some(e => e.field === field && e.kind === 'event'), xml });
    }
    const stage = nodes.find(item => item.id === 'stage');
    return [...(stage ? [stage] : []), ...nodes.filter(item => item !== stage).sort(compareNodes)]
        .slice(0, p('P-INJ-03'));
}

function personalityNodes(c, previous) {
    const nodes = [];
    for (const [code, facet] of Object.entries(c.personality?.facets ?? {})) {
        if (!Object.hasOwn(PERSONALITY_LABELS, code) || isDescriptiveFacet(code)
            || facet.scope === 'conditional' || !finite(facet.current) || !finite(facet.baseline)) continue;
        const offset = facet.current - facet.baseline;
        if (offset === 0) continue;
        const prior = previous?.personality?.facets?.[code];
        const priorOffset = finite(prior?.current) && finite(prior?.baseline) ? prior.current - prior.baseline : 0;
        const name = code === '13' ? (offset < 0 ? '报复倾向' : '宽恕倾向') : PERSONALITY_LABELS[code];
        const level = offset > 0 || code === '13' ? '较平常更强' : '较平常更弱';
        nodes.push({ part: 'personality', id: code, score: Math.abs(offset), fresh: priorOffset !== offset,
            xml: node('trait', { name, level }) });
    }
    return nodes.sort(compareNodes).slice(0, p('P-INJ-05'));
}

export function characterNodes({ character, previous, modules, settings, names, currentUserId, currentUserName, evidenceById, refs }) {
    const nodes = [];
    if (modules.includes('emotion')) nodes.push(...emotionNodes(character, previous, settings, refs));
    if (modules.includes('desire')) nodes.push(...desireNodes(character, settings, names, evidenceById, refs, currentUserId));
    if (modules.includes('state')) nodes.push(...realtimeNodes(character, settings));
    if (modules.includes('relation')) nodes.push(...relationshipNodes(character, previous, currentUserId, currentUserName));
    if (modules.includes('personality')) nodes.push(...personalityNodes(character, previous));
    return nodes.map(item => ({ ...item, characterId: character.characterId }));
}
