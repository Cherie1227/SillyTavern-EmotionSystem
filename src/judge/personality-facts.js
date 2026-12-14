import { GAPS, usesAdmission } from './personality-admission.js';
import { roleProfileMaterials } from '../input/profile-materials.js';
import { sha256 } from '../domain/history/digest.js';
import { personalitySources } from './personality-intake.js';
import { PERSONALITY_CATALOG } from './personality-catalog.js';
import { isRecord, nonempty } from './response-evidence.js';

// An untrusted JSON anchor cannot set this private marker.
export const VERIFIED_FACT = Symbol('verified-personality-fact');
const spans = (s, part) => nonempty(s) && nonempty(part) && part.trim() === part && s.includes(part) && s.indexOf(part) === s.lastIndexOf(part);
const kinds = new Set(['trait','self','choice','pattern']);
const observations = new Set(['event','mask','hearsay','hypothetical','unclear']);
const dimensions = new Set(['player','scene','time','except','stage']);

// A rejected statement is never an instruction or an independent source. Keep
// a locator only. Rehydrate from this actor's *outgoing* material on audit.
function locator(f, materials, history, context) {
    if (!isRecord(f) || !validRef(f) || !nonempty(f.quote) || !spans(f.quote,f.factQuote)) return;
    const card=f.materialIndex!==undefined;
    const rows=card ? [{text:materials[f.materialIndex]}] : history.filter(s=>
        f.messageIndex===s.messageIndex && f.messageRef===s.messageRef);
    const matches=rows.filter(s=>nonempty(s.text) && spans(s.text,f.quote));
    if (matches.length!==1) return;
    const {text,messageRef}=matches[0];
    const id=context.characterId;
    if (card) {
        const role=context.roles.find(r=>r.characterId===id);
        const people=[...context.roles,...context.knownTargets,{characterId:context.currentUserId,name:context.currentUserName}];
        if (!roleProfileMaterials([text],role,people).some(p=>p.includes(f.quote))) return;
    } else {
        const source=context.storyMaterials?.find(r=>r.characterId===id && r.messageRef===messageRef &&
            r.messageIndex===f.messageIndex) ?? context.bootstrapByRef.get(messageRef);
        if (!source || !spans(source.text,f.quote)) return;
        const at=source.text.indexOf(f.quote);
        if (context.canUsePrivateEvidence && !context.canUsePrivateEvidence(id,source,at,at+f.quote.length)) return;
    }
    return { ...(f.kind==='event' && {singleEvent:true}), ...(card ? {materialIndex:f.materialIndex} : {messageIndex:f.messageIndex}),
        fingerprint:sha256(JSON.stringify([text,messageRef])),
        offset:text.indexOf(f.quote)+f.quote.indexOf(f.factQuote), length:f.factQuote.length };
}

export function boundFactClue(pointer,role,sources) {
    if (!pointer || !role) return;
    const {materialIndex,messageIndex,fingerprint,offset,length}=pointer;
    const rows=materialIndex!==undefined ? [{text:role.materials[materialIndex]}] :
        sources.filter(s=>s.messageIndex===messageIndex && s.owners.includes(role.characterId));
    const hit=rows.find(s=>nonempty(s.text) && sha256(JSON.stringify([s.text,s.messageRef]))===fingerprint);
    if (!hit || !Number.isSafeInteger(offset) || !Number.isSafeInteger(length) ||
        length<=0 || offset<0 || offset+length>hit.text.length) return;
    return {materialIndex,messageIndex,factQuote:hit.text.slice(offset,offset+length)};
}

// A description of habitual concealment can be nested in a longer
// performance. Never use the acted quality or a lone facial expression.
// Lexical identity is checked here, semantic classification stays with the judge.
function verifiedConcealment(f,r) {
    if (f.kind!=='pattern' || r.code!=='50' || !(Number(r.level ?? r.direction)<0)) return false;
    const subject=f.limits?.subject;
    const content=Array.isArray(subject) ? subject : [subject];
    if (!content.length) return false;
    const evidence=[r.signalQuote,r.concealQuote,...content];
    if (!evidence.every(part=>spans(r.proofQuote,part)) || !spans(f.factQuote,r.proofQuote)) return false;
    const tokens=[f.habitQuote,...evidence];
    if (!tokens.every(part=>spans(f.factQuote,part) && spans(f.quote,part))) return false;
    const ordered=tokens.map(s=>[f.factQuote.indexOf(s),s.length]).sort((a,b)=>a[0]-b[0]);
    return ordered.every(([at],i)=>!i || at>=ordered[i-1][0]+ordered[i-1][1]);
}

// A separate statement of habituality can govern a narrower description.
// Scope repairs can supply that evidence without the discovery-only fields.
// Neither widening factQuote nor borrowing another uncertain fragment counts.
function independentHabit(item, prior, p, start, at) {
    const {f,a}=item;
    const {habitQuote,proofQuote,limits}=a.basis.fact;
    if (f.kind!=='pattern' || sign(a)!==-1 || !spans(f.quote,habitQuote)
        || !spans(f.factQuote,proofQuote) || !spans(proofQuote,limits.subject)
        || proofQuote===limits.subject || at<p.offset || at+proofQuote.length>p.offset+p.length) return false;
    const from=start+f.quote.indexOf(habitQuote);
    return !prior.some(other=>other.fingerprint===p.fingerprint && other.messageIndex===p.messageIndex
        && other.materialIndex===p.materialIndex && from<other.offset+other.length && from+habitQuote.length>other.offset);
}

// Upgrading an ambiguous event requires a separate, verified basis. A
// stable fact that was not yet assigned a dimension may still be classified.
function repeatsEvent(item,prior,materials,history,context,corroborated) {
    if (!prior.length) return false;
    const {f,a}=item;
    const current=locator(f,materials,history,context);
    if (!current) return false;
    const proof=a.basis.fact;
    return prior.some(p=>{
        if (p.singleEvent && corroborated) return false;
        if (p.fingerprint!==current.fingerprint || p.materialIndex!==current.materialIndex ||
            p.messageIndex!==current.messageIndex) return false;
        const start=current.offset-f.quote.indexOf(f.factQuote);
        if (p.performance && usesAdmission(context) && a.code==='50') {
            const at=start+f.quote.indexOf(proof.proofQuote);
            if (at<p.offset+p.length && at+proof.proofQuote.length>p.offset)
                return !(proof.concealQuote && proof.signalQuote) && !independentHabit(item,prior,p,start,at);
        }
        if (p.offset>current.offset || p.offset+p.length<current.offset+current.length) return false;
        return ![proof.proofQuote,proof.motiveQuote,proof.habitQuote].filter(Boolean).some(part=>{
            const at=start+f.quote.indexOf(part);
            return at>=p.offset+p.length || at+part.length<=p.offset;
        });
    });
}

// A supplemental inference needs to identify what the first pass missed.
// Explicit traits can stand alone. For a previously unclassified conditional
// behaviour, quoting the whole event again does not isolate the response.
function lacksDistinctProof({f,a},context,unassigned,materials,history) {
    const info=a.basis.fact;
    if (context.personalityClaimReview?.some(c=>c.characterId===context.characterId &&
        c.code!==a.code && c.evidenceId===a.evidenceId && c.proofQuote===info.proofQuote &&
        c.factQuote===a.basis.factQuote)) return true;
    if (!unassigned.length || !['pattern','choice'].includes(f.kind) || !info.habitQuote ||
        a.scope!=='conditional' || info.proofQuote!==f.factQuote || !f.factQuote.includes(info.habitQuote) ||
        !Object.values(info.limits).flat().some(part=>f.factQuote.includes(part)) ||
        (info.motiveQuote && !f.factQuote.includes(info.motiveQuote))) return false;
    const at=locator(f,materials,history,context);
    return at && unassigned.some(p=>p.fingerprint===at.fingerprint && p.materialIndex===at.materialIndex &&
        p.messageIndex===at.messageIndex && p.offset===at.offset && p.length===at.length);
}

function validRef(f) {
    if (f.source!==undefined && f.source!==(f.materialIndex!==undefined ? 'card':'story')) return false;
    if (f.materialIndex !== undefined) return Number.isSafeInteger(f.materialIndex) && f.materialIndex >= 0
        && f.messageIndex === undefined && f.messageRef === undefined;
    return Number.isSafeInteger(f.messageIndex) && f.messageIndex >= 0 && nonempty(f.messageRef);
}

function validLimit(key, f, extended) {
    const value=f.limits[key];
    if (key==='stage') return nonempty(value);
    if (key==='subject' && extended && Array.isArray(value)) {
        return value.length>1 && value.every(v=>spans(f.quote,v) && spans(f.factQuote,v));
    }
    return (dimensions.has(key) || (extended && (key==='subject' || key==='until'))) && spans(f.quote,value);
}

function prepare(f, r, context) {
    const {code, level, direction, stability, reason, proofQuote, appraisalQuote, domainQuote, domainParts} = r;
    if (typeof code !== 'string' || !Object.hasOwn(PERSONALITY_CATALOG,code) || !nonempty(reason)
        || !spans(f.quote, proofQuote) || !kinds.has(f.kind)
        || (code === '04' && f.kind !== 'self')
        || (f.kind === 'choice' && !f.motiveQuote)
        || (f.kind === 'pattern' && ['31','32','33','34','35','36','37','38','39','40'].includes(code) && !f.motiveQuote)) return null;
    if (context.personalityAuditCodes && !context.personalityAuditCodes[context.characterId]?.includes(code)) return null;
    const limits = f.limits;
    const multi = f.contextQuotes !== undefined;
    const extended = context.personalityConditionVersion===1 && context.personalityAuditCodes;
    if (!isRecord(limits) || !Object.keys(limits).every(k=>validLimit(k,f,extended))) return null;
    if (limits.player && !context.currentUserId) return null;
    if (multi && (Object.keys(limits).length || f.materialIndex !== undefined || code === '44')) return null;
    if (!multi && (f.linkQuotes !== undefined || f.traitQuote !== undefined || f.qualifierQuotes !== undefined)) return null;
    if (code === '44' && limits.scene && limits.scene !== domainQuote) return null;
    if ([f,r].some(o=>['targetId','contextId','conditionEvidence','scope','stageQuote'].some(k=>o[k]!==undefined))
        || ['source','kind','event','series','motiveQuote','habitQuote','limits','materialIndex','messageIndex','messageRef','quote','factQuote'].some(k=>r[k]!==undefined)) return null;
    const contrast=usesAdmission(context) && !!context.personalityAuditCodes &&
        (r.signalQuote!==undefined || r.concealQuote!==undefined);
    if (contrast && !verifiedConcealment(f,r)) return null;
    const details = {kind:f.kind,proofQuote,limits,
        ...(contrast && {signalQuote:r.signalQuote,concealQuote:r.concealQuote}),
        ...(f.habitQuote && {habitQuote:f.habitQuote}), ...(f.motiveQuote && {motiveQuote:f.motiveQuote})};
    return {
        code,level,direction,stability,quote:f.quote,[VERIFIED_FACT]:details,
        ...(f.materialIndex!==undefined ? {materialIndex:f.materialIndex} : {source:'story',messageIndex:f.messageIndex,messageRef:f.messageRef}),
        scope:multi || Object.keys(limits).length || code==='44' ? 'conditional':'shared',
        ...(limits.stage && {stageQuote:limits.stage}), ...(limits.player && {targetId:context.currentUserId}),
        ...(multi && {conditionEvidence:{contextQuotes:f.contextQuotes,linkQuotes:f.linkQuotes,traitQuote:f.traitQuote,
            qualifierQuotes:f.qualifierQuotes,reason}}),
        basis:{kind:f.kind==='self'?'trait':f.kind,factQuote:f.factQuote,reason,
            ...(code==='44' && {appraisalQuote,domainQuote,...(domainParts!==undefined && {domainParts})})},
        ...(r.value!==undefined && {value:r.value,scoreReason:r.scoreReason,scoreQuote:r.scoreQuote}),
    };
}

const sign = a => a.level == null ? a.direction : Math.sign(a.level);
const sourceKey = a => a.baselineSource === 'card' ? ['card',a.materialIndex] : ['story',a.messageRef];
const scopeKey = a => [a.targetId,a.stageQuote,a.contextId];
const seriesKey = ({f,a}) => JSON.stringify([f.series,a.code,sign(a),...scopeKey(a)]);

// A claim supported only by several episodes cannot license another claim or
// scope. Count different events from different sources, after provenance checks.
function independent(x, y) {
    return x !== y && y.f.kind===x.f.kind && x.f.event.trim() !== y.f.event.trim() && x.a.evidenceId !== y.a.evidenceId
        && JSON.stringify(sourceKey(x.a)) !== JSON.stringify(sourceKey(y.a))
        && x.a.basis.factQuote !== y.a.basis.factQuote && seriesKey(x)===seriesKey(y);
}

export function readFacts(person,context,validate) {
    const id = person.characterId;
    const codes = Object.keys(PERSONALITY_CATALOG);
    const passed = [], blocked = new Set(), pending=[];
    const leads=[], admission=usesAdmission(context);
    const role=context.roles.find(r=>r.characterId===id);
    const materials=(Array.isArray(role?.materials) ? role.materials : [role?.materials]).filter(nonempty);
    const history=personalitySources({...context,current:[...context.current.values()]},
        {roles:[role],personalityInitIds:[id]},[...context.bootstrapByRef.values()]);
    let incomplete = false;
    const note = (code, index, facet) => {
        const known = typeof facet === 'string' && Object.hasOwn(PERSONALITY_CATALOG,facet);
        if (known) blocked.add(facet);
        else if (code!=='personality-event-only') incomplete = true;
        const pointer=locator(person.facts?.[index],materials,history,context);
        // Only a bound clue may affect task selection, never an invented
        // selector or an excerpt from another speaker.
        const candidate=person.facts?.[index];
        if (pointer && admission && candidate.kind==='mask' && code==='personality-event-only') pointer.performance=true;
        if (pointer && context.personalityConditionVersion===1 && code==='unresolved-personality-fact'
            && kinds.has(candidate.kind) && isRecord(candidate.limits)) {
            if (Object.entries(candidate.limits).some(([key,v])=>dimensions.has(key) && spans(candidate.quote,v))) {
                pointer.hasLimit=true;
            }
        }
        pending.push({index,issue:code,...(known && {code:facet}),...(pointer && {pointer})});
        context.report(code,{characterId:id,index,...(known && {facet})});
    };
    if (!Array.isArray(person.facts) || person.anchors!==undefined || person.findings!==undefined) {
        note('missing-personality-facts',0);
    }
    for (const [index,f] of (Array.isArray(person.facts)?person.facts:[]).entries()) {
        // Count identifiable proposals even when the supporting text fails validation.
        // A lead without a reading is not a proposed baseline.
        if (context.collectNomination && Array.isArray(f?.readings)) for (const reading of f.readings) {
            if (typeof reading?.code === 'string' && Object.hasOwn(PERSONALITY_CATALOG, reading.code)) {
                context.collectNomination(id, reading.code);
            }
        }
        if (!isRecord(f) || !validRef(f) || !nonempty(f.quote) || !spans(f.quote,f.factQuote)
            || !Array.isArray(f.readings) || ![f.habitQuote,f.motiveQuote].every(s=>s===undefined || spans(f.quote,s))) {
            note('invalid-personality-fact',index); continue;
        }
        if (f.materialIndex===undefined && !history.some(s=>s.messageIndex===f.messageIndex && s.messageRef===f.messageRef && s.text.includes(f.quote))) {
            note('invalid-personality-fact',index); continue;
        }
        // Lead records do not pass through the scoring path. Bad or unbound
        // records cannot suppress the ordinary incomplete-fact diagnostics.
        let hasLead=false;
        if (admission && f.leads!==undefined && !Array.isArray(f.leads)) note('invalid-personality-lead',index);
        if (admission && Array.isArray(f.leads) && (kinds.has(f.kind) || observations.has(f.kind))) {
            const pointer=locator(f,materials,history,context);
            const available=context.personalityAuditCodes?.[id] ?? codes;
            const seen=new Map();
            for (const suggestion of f.leads) {
                if (!pointer || !isRecord(suggestion) || typeof suggestion.code!=='string' ||
                    !codes.includes(suggestion.code) || !available.includes(suggestion.code) ||
                    typeof suggestion.gap!=='string' || !Object.hasOwn(GAPS,suggestion.gap) ||
                    Object.keys(suggestion).some(k=>k!=='code' && k!=='gap')) {
                    note('invalid-personality-lead',index,suggestion?.code);
                    continue;
                }
                const {code,gap}=suggestion;
                const old=seen.get(code);
                seen.set(code,old && old!==gap ? 'unchecked' : gap);
            }
            for (const [code,gap] of seen) {
                hasLead=true;
                leads.push({index,pointer,code,gap});
                if (gap==='excluded') continue;
                note('pending-personality-lead',index,code);
                pending.at(-1).gap=gap;
            }
        }
        if (hasLead && !f.readings.length && kinds.has(f.kind)) continue;
        if (observations.has(f.kind) || !f.readings.length) {
            note(observations.has(f.kind)?'personality-event-only':'unresolved-personality-fact',index);
            continue;
        }
        for (const r of f.readings) {
            if (admission && leads.some(l=>l.index===index && l.code===r?.code)) {
                note('conflicting-personality-lead',index,r.code);
                continue;
            }
            const input=isRecord(r) && prepare(f,r,context);
            if (!input) {note('invalid-personality-proof',index,r?.code); continue;}
            const [a]=validate([input],id,context);
            if (!a) {note('invalid-personality-proof',index,r.code); continue;}
            passed.push({index,f,a});
        }
    }
    const anchors=[];
    const prior=context.pendingPersonalityFacts?.find(p=>p.characterId===id)?.pending??[];
    const locators=issue=>prior.filter(p=>p.issue===issue && p.pointer).map(p=>p.pointer);
    const uncertain=locators('personality-event-only');
    const unassigned=locators('unresolved-personality-fact');
    if (admission) unassigned.push(...locators('pending-personality-lead'));
    const episodic=item=>['choice','pattern'].includes(item.f.kind) && !item.f.habitQuote;
    const support=(item,items)=>nonempty(item.f.series) && nonempty(item.f.event)
        ? items.filter(y=>nonempty(y.f.event) && independent(item,y)) : [];
    const candidates=passed.filter(item=>{
        if (repeatsEvent(item,uncertain,materials,history,context,episodic(item) && support(item,passed).length>0)) {
            note('unresolved-personality-event',item.index,item.a.code);
            return false;
        }
        if (lacksDistinctProof(item,context,unassigned,materials,history)) {
            note('indistinct-personality-proof',item.index,item.a.code);
            return false;
        }
        return true;
    });
    for (const item of candidates) {
        const {index,a}=item;
        if (episodic(item)) {
            const otherIds=support(item,candidates).map(other=>other.a.evidenceId);
            if (!otherIds.length) {note('unconfirmed-personality-pattern',index,a.code); continue;}
            a.basis.fact.corroboratedBy=[...new Set(otherIds)];
        }
        if (admission) {
            const pointer=locator(item.f,materials,history,context);
            if (pointer) leads.push({index,pointer,code:a.code,gap:'proved'});
        }
        anchors.push(a);
    }
    const checks = {};
    const card=materials.length ? context.personalityInitCodes?.[id] ?? codes : [];
    const story=history.length ? context.personalityStoryInitCodes?.[id] ?? context.personalityInitCodes?.[id] ?? codes : [];
    const conditions=materials.length || history.length ? context.personalityAuditCodes?.[id] ?? codes : [];
    for (const [name,available] of Object.entries({card,story,conditions})) {
        const set = person.checked?.[name];
        checks[name]=codes.filter(code=>available.includes(code)).filter(code=>!incomplete && !blocked.has(code)
            && (set==='all' || (Array.isArray(set)&&set.includes(code))));
    }
    const noEvidenceCodes=checks.card.filter(code=>card.includes(code) && checks.conditions.includes(code)
        && !anchors.some(a=>a.code===code && a.scope!=='conditional'));
    const supplied=context.storyMaterials?.filter(r=>r.characterId===id)??[];
    const anima=new Set(supplied.filter(r=>r.sourceKind==='animaSlice').map(r=>r.messageRef));
    const sources={
        card:{state:materials.length?'available':'not-supplied',items:materials.length},
        story:{state:context.cardOnlyInitialization?'card-only':!context.allowStoryInitialization?'not-offered':
            context.bootstrapCoverage?.personalityReviewIncomplete?'partial':history.length?'available':
            supplied.length?'ineligible':'not-supplied',excerpts:history.length,
            animaExcerpts:history.filter(s=>anima.has(s.messageRef)).length},
    };
    const work=admission && Array.isArray(person.facts) ? person.facts.map((_,index)=>{
        const results=leads.filter(item=>item.index===index);
        const issues=pending.filter(item=>item.index===index);
        const admitted=results.filter(item=>item.gap==='proved').map(item=>item.code);
        const excluded=results.filter(item=>item.gap==='excluded').map(item=>item.code);
        const unresolved=results.filter(item=>!['excluded','proved'].includes(item.gap)).map(item=>item.code);
        // Multiple results may coexist for one fact. A named and accepted
        // facet does not close an unrelated question about the same fact.
        const state=issues.some(item=>item.issue.startsWith('invalid-')) ? 'invalid'
            : unresolved.length || issues.some(item=>item.issue!=='personality-event-only') ? 'pending'
            : admitted.length ? 'proved' : excluded.length ? 'excluded' : 'event';
        return {index,state,admitted,excluded,unresolved};
    }) : [];
    return {anchors, noEvidenceCodes, factReview:{sources,checks,pending,...(admission && {leads,work})}};
}
