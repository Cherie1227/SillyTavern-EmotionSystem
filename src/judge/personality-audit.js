import { PERSONALITY_LABELS } from '../domain/personality-labels.js';
import { reconcilePersonalityAnchors } from './personality.js';

/** Only first-build materials already authorized for this actor may enter the follow-up. */
export function pendingPersonalityAudit(frame, parsed, { checkNamedTraits = true } = {}) {
    if (frame.allowPersonalityAudit !== true || !(frame.personalityAnchorValueVersion >= 3)
        || !frame.initializePersonality || !parsed?.ok || parsed.truncated) return null;
    const codesById = {};
    const roles = [];
    const rejected = (parsed.diagnostics ?? []).filter(issue =>
        ['invalid-personality-condition','unverified-personality-basis'].includes(issue.code));
    for (const role of frame.roles) {
        const id = role.characterId;
        if (!role.modules.includes('personality') || (frame.personalityInitIds && !frame.personalityInitIds.includes(id))) continue;
        if (parsed.failedSections?.includes('personality') || parsed.failedCharacterSections?.some(
            failure => failure.characterId === id && failure.section === 'personality')) continue;
        const hasCard = Boolean(role.materials?.length);
        const hasHistory = frame.allowStoryInitialization && (frame.storyMaterials?.some(item => item.characterId === id)
            || frame.bootstrapHistory?.some(item => !item.isUser && item.speakerId === id));
        if (!hasCard && !hasHistory) continue;
        const fallback = Object.keys(PERSONALITY_LABELS);
        const eligible = new Set([...(hasCard ? frame.personalityInitCodes?.[id] ?? fallback : []),
            ...(hasHistory ? frame.personalityStoryInitCodes?.[id] ?? frame.personalityInitCodes?.[id] ?? fallback : [])]);
        const rows = parsed.sections.personality?.characters.filter(row => row.characterId === id) ?? [];
        const anchored = new Set(rows.flatMap(row => (row.anchors ?? []).map(anchor => anchor.code)));
        const rejectedHere = new Set(rejected.filter(issue => issue.characterId === id).map(issue => issue.facet));
        const historyCodes = frame.personalityStoryInitCodes?.[id] ?? frame.personalityInitCodes?.[id] ?? fallback;
        // noEvidenceCodes answers the shared-baseline question. It carries
        // neither a history source nor a review of conditional readings.
        const checkHistory = code => checkNamedTraits && hasHistory && historyCodes.includes(code);
        // A negative shared-facet list says nothing about a second assertion or
        // scope in a mixed material. A single fully cited, simple assertion can
        // still finish in one call. This affects scheduling, never acceptance.
        const materials=(role.materials??[]).filter(t=>typeof t==='string'&&t.trim());
        const completeAtomic=materials.length===1 && rows.some(r=>(r.anchors??[]).some(a=>a.baselineSource==='card'
            && a.basis?.factQuote===materials[0] && a.quote===materials[0]))
            && !/[，,；;：:\n]|[。！？.!?]\s*\S/u.test(materials[0]);
        const checkMixed = code => checkNamedTraits && hasCard && !completeAtomic
            && (frame.personalityInitCodes?.[id] ?? fallback).includes(code)
            && (materials.length>1 || materials.some(t=>/[，,；;：:\n]|[。！？.!?]\s*\S/u.test(t)));
        const namedInCard = code => checkNamedTraits && !anchored.has(code)
            && (frame.personalityInitCodes?.[id] ?? fallback).includes(code)
            && role.materials?.some(text => typeof text === 'string' && text.includes(PERSONALITY_LABELS[code]));
        for (const row of rows) {
            // A catalog name is a reason to check the passage once. Only the ordinary
            // evidence validator can accept a reading, including a conditional reading.
            for (const code of row.noEvidenceCodes ?? []) {
                if (!namedInCard(code) && !(checkNamedTraits && rejectedHere.has(code)) && !checkHistory(code) && !checkMixed(code)) eligible.delete(code);
            }
            for (const anchor of row.anchors ?? []) {
                // A scoped reading alone does not answer whether there is a supported shared baseline.
                if (anchor.scope !== 'conditional' && !checkHistory(anchor.code) && !checkMixed(anchor.code) && !(checkNamedTraits && rejectedHere.has(anchor.code))) eligible.delete(anchor.code);
            }
        }
        if (!eligible.size) continue;
        codesById[id] = [...eligible];
        roles.push({ ...role, modules: ['personality'] });
    }
    if (!roles.length) return null;
    const unresolvedConditions = rejected.filter(issue => codesById[issue.characterId]?.includes(issue.facet))
        .map(({characterId, facet, code}) => ({characterId, code:facet, issue:code}));
    const reviewClaims = (parsed.sections.personality?.characters??[]).flatMap(row=>
        (row.anchors??[]).filter(a=>codesById[row.characterId]?.includes(a.code) && a.basis?.factQuote)
        .map(a=>({characterId:row.characterId,code:a.code,evidenceId:a.evidenceId,source:a.baselineSource,
            materialIndex:a.materialIndex,messageIndex:a.messageIndex,quote:a.quote,factQuote:a.basis.factQuote,
            scope:a.scope,contextId:a.contextId,targetId:a.targetId,stageQuote:a.stageQuote})))
        .map((r,i)=>({...r,ref:'p'+(i+1)}));
    return { ...frame, roles, personalityInitIds: roles.map(role => role.characterId), personalityAuditCodes: codesById, personalityClaimReview:reviewClaims,
        personalityConditionRechecks: unresolvedConditions,
        personalityInitCodes: Object.fromEntries(roles.map(({characterId: id}) =>
            [id, codesById[id].filter(code => !frame.personalityInitCodes || frame.personalityInitCodes[id]?.includes(code))])),
        personalityStoryInitCodes: Object.fromEntries(roles.map(({characterId: id}) => {
            const allowed = frame.personalityStoryInitCodes ?? frame.personalityInitCodes;
            return [id, codesById[id].filter(code => !allowed || allowed[id]?.includes(code))];
        })),
        openingActors: {}, allowRelationshipInitialization: false, authorReviewRequests: [], ledgerEntries: [],
        personalityCandidates: [], personalityBaselines: {}, replacing: false };
}

export function mergePersonalityAudit(parsed, repair, scope) {
    if (!repair?.ok || repair.truncated || !repair.sections.personality) return 0;
    const section = parsed.sections.personality ??= { characters: [] };
    let recovered = 0;
    for (const row of repair.sections.personality.characters) {
        const eligible = new Set(scope.personalityAuditCodes[row.characterId] ?? []);
        const anchors = (row.anchors ?? []).filter(anchor => eligible.has(anchor.code));
        const checked = (row.noEvidenceCodes ?? []).filter(code => eligible.has(code));
        if (!anchors.length && !checked.length && !row.intakeReviews?.length) continue;
        let target = section.characters.find(item => item.characterId === row.characterId);
        if (!target) { target = { characterId: row.characterId, observations: [] }; section.characters.push(target); }
        const reviews = row.intakeReviews??[];
        const sameFact=(a,b)=>a.code===b.code && a.baselineSource===b.baselineSource &&
            (a.baselineSource==='story' ? a.messageRef===b.messageRef && a.messageIndex===b.messageIndex : a.materialIndex===b.materialIndex)
            && (a.evidenceId===b.evidenceId || (a.quote===b.quote && a.basis?.factQuote && b.basis?.factQuote
                && (a.basis.factQuote.includes(b.basis.factQuote)||b.basis.factQuote.includes(a.basis.factQuote))));
        const sameScope=(a,b)=>a.scope===b.scope && a.contextId===b.contextId && a.targetId===b.targetId && a.stageQuote===b.stageQuote;
        for(const review of reviews) {
            const claim=scope.personalityClaimReview?.find(c=>c.characterId===row.characterId && c.ref===review.ref);
            if(!claim) continue;
            const old=target.anchors?.find(a=>a.code===claim.code && a.evidenceId===claim.evidenceId && sameScope(a,claim));
            if(!old) continue;
            const counter = review.counterQuote;
            const distinguishes = typeof counter==='string' && counter.trim() && claim.quote?.includes(counter)
                && claim.quote.indexOf(counter)===claim.quote.lastIndexOf(counter)
                && !claim.factQuote?.includes(counter) && !counter.includes(claim.factQuote ?? counter);
            if(review.decision==='unsupported' && distinguishes && !anchors.some(a=>sameFact(old,a)) ||
                review.decision==='scope' && anchors.some(a=>sameFact(old,a) && !sameScope(old,a))) {
                target.anchors=target.anchors.filter(a=>a!==old);
            }
        }
        const fresh = anchors.filter(a => !(target.anchors ?? []).some(old =>
            sameFact(old,a) && (!sameScope(old,a) || (
            Math.sign(old.level ?? old.direction ?? 0) === Math.sign(a.level ?? a.direction ?? 0)
            && !(old.level == null && a.level != null)))));
        if (fresh.length) (target.anchors ??= []).push(...fresh);
        if (checked.length) target.noEvidenceCodes = [...new Set([...(target.noEvidenceCodes ?? []), ...checked])];
        recovered += fresh.length;
    }
    reconcilePersonalityAnchors(section.characters, () => null);
    return recovered;
}
