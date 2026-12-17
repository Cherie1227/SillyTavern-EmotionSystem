import { reviewStatus } from '../domain/personality/initial-review.js';
import { isDefaultReference } from '../domain/personality/effect-profile.js';
import { isDescriptiveFacet } from '../domain/personality/anchor-values.js';
import { RELATIONSHIP_LABELS } from './judgement-cards.js';

function evidenceNotes(ref) {
    const fact=ref?.basis?.fact;
    if (!fact) return [];
    return [
        Number.isSafeInteger(ref.materialIndex)?'卡设条目 '+(ref.materialIndex+1):'历史依据',
        fact.corroboratedBy?.length && '多个独立事件共同支持',
        fact.proofQuote && '关键原文「'+fact.proofQuote+'」',
        fact.motiveQuote && fact.motiveQuote!==fact.proofQuote && '动机「'+fact.motiveQuote+'」',
        fact.habitQuote && fact.habitQuote!==fact.proofQuote && '惯常性「'+fact.habitQuote+'」',
    ].filter(Boolean);
}

function statusText(facet) {
    if (facet.readingReview?.length) return '证据有分歧，当前保留原基线';
    if (facet.precision === 'descriptive') return '时间描述';
    if (facet.precision === 'direction') return facet.direction > 0 ? '仅能判向 · 偏高' : '仅能判向 · 偏低';
    if (facet.precision === 'estimate') return '档内估分';
    if (facet.precision === 'degree-range') return '程度有分歧';
    if (facet.precision === 'band') return facet.level === 0 ? '有据中性' : '仅能定档';
    if (facet.anchorEvidence?.quote) return '存档中的人格依据';
    return facet.level == null || isDescriptiveFacet(facet.code) ? '尚无读数' : '规则兜底';
}

/** Display-only interpretation of the accepted head. Consumers still get the original numeric state. */
export function presentPersonality(profile, { currentUserId, currentUserName, turnId, relationshipEntries = [], initialized = true } = {}) {
    if (!profile?.facets) return profile;
    const scoped = [...(profile.relationshipProfiles ?? []), ...(profile.conditionalEvidence ?? [])];
    const matched = relationshipEntries.filter(row => turnId && row.turnId === turnId && row.targetId === currentUserId);
    const facets = Object.fromEntries(Object.entries(profile.facets).map(([code, facet]) => {
        const label = initialized ? statusText(facet) : '尚未建档';
        const details = [];
        const source = facet.anchorEvidence;
        const fallback = initialized && isDefaultReference(facet);
        const referenceOnly = profile.referenceVersion!==1 && fallback && facet.current === facet.baseline;
        const category = !initialized ? 'unknown' : source?.quote ? 'evidence'
            : scoped.some(item => item.code === code && item.quote && !item.readingReview?.length) ? 'conditional'
            : fallback ? 'default' : 'unknown';
        const interval = facet.range?.length === 2 && facet.range[0] !== facet.range[1] ? facet.range.join('–') : '';
        let summary = interval ? label + ' · ' + interval : label;
        if (facet.stabilityDisputed) summary += ' · 稳定程度待核';
        if (label === '规则兜底') summary += ' · 等待本人证据';
        if (interval && facet.precision !== 'estimate') summary += ' · 计算采用 ' + facet.baseline;
        function cite(ref, title) {
            if (!ref?.quote) return;
            const notes = [title,...evidenceNotes(ref),ref.basis?.reason,ref.scoreReason,ref.scoreQuote && ref.scoreQuote !== ref.quote && '选分原文「'+ref.scoreQuote+'」'].filter(Boolean);
            details.push({ quote:ref.quote,label:notes.join(' · ') });
        }
        for (const ref of source?.basis?.observations ?? []) {
            if (ref.evidenceId!==source.evidenceId) cite(ref,'补建时的独立观察');
        }
        for (const ref of source?.supportingEvidence ?? []) cite(ref,'其他建档依据');
        for (const ref of facet.readingReview ?? []) cite(ref,'待核分歧');
        for (const item of scoped.filter(reading => reading.code === code)) {
            const scope = [item.targetId && (item.targetId === currentUserId ? currentUserName || '当前玩家' : item.targetId),
                item.stageQuote,item.contextId].filter(Boolean).join(' · ');
            const used = [...new Set(matched.filter(row => row.matchedProfiles?.some(ref =>
                ref.code === code && ref.evidenceId === item.evidenceId)).map(row => RELATIONSHIP_LABELS[row.field] ?? row.field))];
            const use = used.length ? '本楼用于' + used.join('、') : '本楼无采用记录';
            if (item.readingReview?.length) for (const ref of item.readingReview) cite(ref,scope+' · 条件证据待核');
            else {
                cite(item,scope+' · '+use);
                for (const ref of item.supportingEvidence ?? []) cite(ref,scope+' · 补充依据');
            }
        }
        const noNumber = !initialized || isDescriptiveFacet(code) || (profile.referenceVersion!==1 && code > '29' && facet.level == null);
        return [code,{ ...facet, ...(noNumber && {baseline:null,current:null}),
            ...(source?.quote && { anchorEvidence:{...source,label:[summary,...evidenceNotes(source),source.basis?.reason,source.scoreReason,
                source.scoreQuote && source.scoreQuote !== source.quote && '选分原文「'+source.scoreQuote+'」'].filter(Boolean).join(' · ')} }),
            readingDisplay:{summary,details,category,referenceOnly,
                review:initialized ? reviewStatus(facet,category==='conditional') : 'unknown'} }];
    }));
    return { ...profile,facets };
}
