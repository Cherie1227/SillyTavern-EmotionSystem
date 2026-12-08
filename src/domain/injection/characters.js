import { bandOf, padIsInjectable, UNIPOLAR_FIELDS } from '../bands/index.js';
import { desirePresentation, responded } from '../desire/values.js';
import { hasDeferredDecisionInLabel } from '../desire/goal.js';
import { p } from '../params/index.js';
import { isDescriptiveFacet } from '../personality/index.js';
import { PERSONALITY_LABELS } from '../personality-labels.js';
import { RELATIONSHIP_FIELDS } from '../relationship/values.js';
import { node, printable, xmlText } from './xml.js';
import { injectionLimit } from './limits.js';

const emotions = { anger: '愤怒', disgust: '厌恶', contempt: '轻蔑', envy: '嫉妒', sadness: '悲伤', disappointment: '失望',
    loneliness: '孤独', resignation: '认命', fear: '恐惧', anxiety: '焦虑', joy: '喜悦', relief: '宽慰',
    pride: '自豪', hope: '期待', attraction: '心动', shame: '羞耻', guilt: '内疚' };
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

function desireNodes(c, cfg, names, evidenceById, refs) {
    const projected = new Map((c.desireProjections ?? c.desire?.projections ?? []).map(row => [row.id, row]));
    const nodes = [];
    for (const record of c.desire?.desires ?? []) {
        // Old archives may contain a downstream decision in the display name.
        // Keep the archived evidence and scores; only a verified goal can be offered for action.
        if (!record.goalCriterion && hasDeferredDecisionInLabel(record.type)) continue;
        const proj = desirePresentation(record, projected.get(record.id));
        if (!proj || record.lifecycle !== 'active' || !printable(record.type, record.goalCriterion ? Infinity : p('P-INJ-07'))) continue;
        const window = responded(record.motivation?.response) && proj.window === 'forced' ? 'waiting' : proj.window;
        if (!Object.hasOwn(windows, window)) continue;
        const forced = window === 'forced';
        const background = window === 'background';
        if (!proj.intensityLabel || !finite(proj.rankScore) || (!forced && !proj.meetsThreshold)) continue;
        const target = names.get(record.target) ?? record.target;
        const targetXml = printable(target) ? node('target', {}, xmlText(target)) : '';
        const frustration = record.frustration;
        const frustrationXml = frustration >= p('P-INJ-12') ? node('frustration', {},
            frustration > 80 ? '接近临界' : frustration > 50 ? '长期未满足' : '略有累积') : '';
        const last = record.motivation?.lastActionEvidence
            ? record.motivation.lastAction ?? evidenceById?.[record.motivation.lastActionEvidence] : null;
        const action = printable(last?.quote, p('P-INJ-08')) ? node('last_action', {}, xmlText(last.quote)) : '';
        const xml = node('desire', { type: record.type, intensity: proj.intensityLabel,
            window: windows[window], must: forced ? 'true' : null }, targetXml + frustrationXml + action);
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
        nodes.push({ part: 'relationship', id: field, target: currentUserId, score: finite(value) ? Math.abs(value) : 0,
            fresh: native?.changes?.some(e => e.field === field && e.kind === 'event'), xml });
    }
    return nodes.sort(compareNodes).slice(0, p('P-INJ-03'));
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
    if (modules.includes('desire')) nodes.push(...desireNodes(character, settings, names, evidenceById, refs));
    if (modules.includes('state')) nodes.push(...realtimeNodes(character, settings));
    if (modules.includes('relation')) nodes.push(...relationshipNodes(character, previous, currentUserId, currentUserName));
    if (modules.includes('personality')) nodes.push(...personalityNodes(character, previous));
    return nodes.map(item => ({ ...item, characterId: character.characterId }));
}
