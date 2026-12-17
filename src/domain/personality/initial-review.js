import { PERSONALITY_LABELS } from '../personality-labels.js';
import { isDescriptiveFacet } from './anchor-values.js';

const codes=Object.keys(PERSONALITY_LABELS).sort();

// A missing reply, rejected fact or unexamined source does not establish absence.
// Report review coverage separately from accepted anchors and from numerical defaults.
export function initialReview(frame, id, records, failed) {
    if (frame.personalityReferenceVersion!==1 || !frame.personalityInitIds?.includes(id)
        || !frame.initializePersonality || frame.personalityEvidenceVersion!==1) return;
    const reviews=records.flatMap(row=>row.factReview?[row.factReview]:[]);
    const card=new Set(frame.personalityInitCodes?.[id]??[]);
    const story=new Set(frame.personalityStoryInitCodes?.[id]??[]);
    const checked=Object.fromEntries(['card','story','conditions'].map(name=>
        [name,new Set(reviews.flatMap(r=>r.checks?.[name]??[]))]));
    const unresolved=new Set(reviews.flatMap(r=>[
        ...[...(r.pending??[]),...(r.auditPending??[])].map(p=>p.code),
        ...(r.leads??[]).filter(l=>!['proved','excluded'].includes(l.gap)).map(l=>l.code)
    ]));
    const partial=reviews.some(r=>r.sources?.story?.state==='partial');
    return Object.fromEntries(codes.map(code=>{
        const missing=failed || !reviews.length || unresolved.has(code)
            || (card.has(code)&&!checked.card.has(code)) || (story.has(code)&&(!checked.story.has(code)||partial))
            || !checked.conditions.has(code);
        return [code,missing?'incomplete':'checked'];
    }));
}

export function reviewStatus(facet, hasCondition=false) {
    if (facet.readingReview?.length) return 'conflict';
    if (facet.anchorEvidence?.quote) {
        if (isDescriptiveFacet(facet.code)) return 'description';
        return facet.precision==='direction'?'direction':'scored';
    }
    if (hasCondition) return 'conditional';
    if (facet.reviewState==='incomplete') return 'incomplete';
    return 'unknown';
}
