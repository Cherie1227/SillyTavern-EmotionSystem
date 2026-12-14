import { VERIFIED_FACT } from './personality-facts.js';
import { indexMentions, quotedName } from '../domain/roles/mentions.js';
import { rejectedHistoryClaim } from './personality-fact-review.js';
import { sha256 } from '../domain/history/digest.js';
import { hasRelationshipContext, statedPersonalityDomain } from '../domain/relationship/context.js';
import { PERSONALITY_LABELS } from '../domain/personality-labels.js';
import { bootstrapMessages, indexCurrentMessages, isRecord, nonempty, ownerNames, restoreQuoteFormatting, withinEvidenceExcerpt } from './response-evidence.js';
import { createDesireActorCheck } from './desire-actor.js';
import { roleProfileMaterials } from '../input/profile-materials.js';
import { isDescriptiveFacet, isPersonalityLevel, readAnchorValue } from '../domain/personality/anchor-values.js';

const stabilities = new Set(['core', 'general', 'local']);
const basisKinds = new Set(['trait', 'choice', 'pattern']);

function readBasis(row) {
    const basis = row?.basis;
    if (!isRecord(basis) || !basisKinds.has(basis.kind) || !nonempty(basis.factQuote) || !nonempty(basis.reason)) return null;
    const fact = restoreQuoteFormatting({ quote: basis.factQuote.trim() }, row.quote).quote;
    if (!row.quote.includes(fact) || row.quote.indexOf(fact) !== row.quote.lastIndexOf(fact)) return null;
    const verified = { kind: basis.kind, factQuote: fact, reason: basis.reason.trim(),
        ...(row[VERIFIED_FACT] && {fact:row[VERIFIED_FACT]}) };
    if (row.code !== '44') return verified;
    // The role's judgment of its capability and the relevant activity are
    // separate claims. Both have to be attributable to the same quotation.
    const spans = [basis.appraisalQuote, basis.domainQuote];
    if (!spans.every(nonempty)) return null;
    const [appraisal, domain] = spans.map(value => restoreQuoteFormatting({ quote:value.trim() }, row.quote).quote);
    if ([appraisal, domain].some(part => !row.quote.includes(part) || row.quote.indexOf(part) !== row.quote.lastIndexOf(part))
        || appraisal === domain || (row.contextId !== undefined && row.contextId !== domain && !(Array.isArray(basis.domainParts) && row.contextId===basis.domainParts.join(' · '))) || !quotedSentence(row.quote,appraisal)?.includes(domain)
        || (!fact.includes(appraisal) && !appraisal.includes(fact))) return null;
    const parts=basis.domainParts;
    if(parts!==undefined && (!Array.isArray(parts)||parts.length<2||!parts.includes(domain)||new Set(parts).size!==parts.length
        || !parts.every(p=>nonempty(p)&&quotedSentence(row.quote,appraisal)?.includes(p)
            && row.quote.indexOf(p)===row.quote.lastIndexOf(p)))) return null;
    return { ...verified, appraisalQuote:appraisal, domainQuote:domain, ...(parts&&{domainParts:parts}) };
}

function personalityFactId(source, text, row, basis, condition) {
    const at = text.indexOf(row.quote);
    const occurrence = at === text.lastIndexOf(row.quote)
        ? [at + row.quote.indexOf(basis.factQuote), basis.factQuote.length]
        : [condition?.stageQuote ?? null, row.quote, basis.factQuote];
    return sha256(JSON.stringify(['personality-fact', ...source, occurrence]));
}

// Bind a section to the cited passage. A reference to a different stage elsewhere in a card is insufficient.
function stageAtPassage(material, quote, proposed) {
    const first = material.indexOf(quote);
    if (first < 0) return null;
    const matches = material.matchAll(/^[^\r\n]+/gmu);
    const occurrences = new Set();
    let active = null, stageGroup = 0, next = first;
    for (const match of matches) {
        while (next !== -1 && next < match.index) {
            occurrences.add(active?.text ?? null);
            next = material.indexOf(quote,next + quote.length);
        }
        if (next === -1) break;
        const line = match[0].trim();
        const markdown = /^(#{1,6})\s+/u.exec(line);
        const plain = line.replace(/^#{1,6}\s*|^[-*]\s+/u, '').replaceAll('**', '').trim();
        const isStage = /^[【[(（]?\s*(?:第\s*[一二三四五六七八九十百\d]+\s*阶段|(?:关系|感情|攻略)?阶段\s*[一二三四五六七八九十百\d]+|(?:relationship\s+)?(?:stage|phase)\s+[\dIVX]+)(?=[\s：:、.·—\-】)）]|$)|^[【[(（]?(?:关系|感情|攻略)阶段\s*[：:]\s*\S/iu.test(plain);
        const depth = markdown?.[1].length ?? 0;
        if (depth && depth <= stageGroup) stageGroup = 0;
        const groupedHeading = stageGroup && depth === stageGroup + 1;
        if (depth && /^(?:关系阶段|感情阶段|攻略阶段|relationship (?:stages|phases))\s*[：:]?$/iu.test(plain)) {
            stageGroup = depth; active = null;
        } else if ((isStage || groupedHeading) && plain.length <= 100) active = { text: plain, depth };
        else if (markdown && active && (!active.depth || depth <= active.depth)) active = null;
        else if (active && !active.depth && /^【[^】]+】\s*$/u.test(plain)) active = null;
    }
    if (next !== -1) occurrences.add(active?.text ?? null);
    if (proposed !== undefined) {
        if (!nonempty(proposed)) return false;
        const scoped = [...occurrences].filter(text => text && text.includes(proposed.trim()));
        return scoped.length === 1 ? scoped[0] : false;
    }
    return occurrences.size === 1 ? [...occurrences][0] : false;
}

// Life-stage headings in a timeline qualify their own line. A standalone
// plain heading qualifies its paragraph. Markdown headings follow section depth.
// Track every occurrence so a repeated quote cannot leak.
const lifeHeading = /^(?:(?:age(?:s|d)?\s+)?[\d一二三四五六七八九十百]{1,3}(?:\s*岁)?\s*[-–—~～至到]\s*[\d一二三四五六七八九十百]{1,3}\s*(?:岁|years? old)|[\d一二三四五六七八九十百]{1,3}\s*(?:岁|years? old)|age(?:s|d)?\s+\d{1,3}(?:\s*[-–]\s*\d{1,3})?|(?:幼年|童年|少年|青年|成年|老年|小学|初中|高中|大学|求学|在校)(?:时(?:期|代))?|childhood|adolescence|adulthood|college years)$/iu;
// Only explicit, unqualified field keys may be omitted from a full-sentence
// citation. Unknown fields may identify a stage, a different subject or a negation.
const neutralProfileKey = /^(?:[-*•]\s+)?(?:\*\*)?(?:core_traits|personality_traits|personality|traits|description|性格|人格特征|性格特征|性格特点|性格描述|人物性格)(?:\*\*)?\s*[：:]\s*$/iu;
function completeConditionSentence(sentence, quote, version) {
    const trim = text => text.trim().replace(/[。.!！]+$/u,'').trim();
    if (!nonempty(sentence) || !nonempty(quote)) return false;
    const full=trim(sentence), excerpt=trim(quote);
    if (full===excerpt) return true;
    return version>=3 && full.endsWith(excerpt) && neutralProfileKey.test(full.slice(0,-excerpt.length).trim());
}
const headingText = text => text.trim().replace(/[：:]\s*$/u, '').trim();

function lifeAtPassage(material, quote, reportedAge) {
    let open = null, start = material.indexOf(quote);
    if (start < 0) return null;
    const found = new Set();
    for (const line of material.matchAll(/[^\r\n]+|\r\n|\r|\n/gu)) {
        const text = line[0];
        if (!text.trim()) continue;
        const heading = /^\s*(?:[-*•]\s+)?(?:#{1,6}\s+)?(?:\*\*)?([^：:\n]{1,40}?)(?:\*\*)?\s*([：:])\s*(.*)$/u.exec(text);
        const bare = /^\s*(#{1,6})\s+(.+?)\s*$/u.exec(text);
        const depth = bare?.[1].length ?? 0;
        const label = (heading?.[1] ?? bare?.[2])?.trim();
        const time = label && lifeHeading.test(label) ? label : null;
        if (open && (open.depth ? depth && depth <= open.depth
            : heading || bare || /\r?\n\s*\r?\n/u.test(material.slice(open.lastEnd, line.index)))) open = null;
        if (time && !heading?.[3]?.trim()) open = { label:time, depth, lastEnd:line.index };
        const active = time ?? open?.label ?? null;
        // An initial bare age followed by a comma scopes just this statement.
        // The neighboring sentence, another person's age, and durations cannot gain this scope.
        const inline = /^\s*(?:[-*•]\s+)?([\d一二三四五六七八九十百]{1,3}\s*岁)\s*[，,]\s*([^。！？.!?\r\n]+)/u.exec(text);
        const end = line.index + text.length;
        if (open) open.lastEnd = end;
        while (start >= 0 && start < end) {
            if (start + quote.length > line.index) {
                const endsAt=inline && line.index+inline.index+inline[0].length;
                const sameTimeline=inline && [...material.matchAll(/(?:^|\n)\s*(?:[-*•]\s+)?([\d一二三四五六七八九十百]{1,3}\s*岁)\s*[，,:：]/gu)].some(m=>m[1]!==inline[1]);
                const ageConfirmed=inline && (reportedAge===inline[1] || sameTimeline);
                const overlaps=ageConfirmed && start<endsAt;
                // A quote spanning the age boundary cannot be attributed to both periods.
                if (overlaps && start+quote.trimEnd().replace(/[。！？.!?]+$/u,'').length>endsAt) return false;
                if (overlaps && active && active!==inline[1]) return false;
                found.add(overlaps ? inline[1] : active);
            }
            if (start + quote.length > end) break;
            start = material.indexOf(quote, start + 1);
        }
        if (start < 0) break;
    }
    return found.size === 1 ? [...found][0] : false;
}

// Narrow a local, already verified claim. Untrusted reviews supply no
// selector, source, actor, score, or new fact. Re-check the complete source.
export function narrowFactScope(review, context) {
    if (context.personalityConditionVersion!==1 || review.decision!=='scope' || !isRecord(review.addLimits)) return;
    const idx=context.personalityClaimReview?.findIndex(c=>c.characterId===context.characterId &&
        c.ref===review.ref && c.factQuote===review.factQuote);
    const anchor=context.personalityScopeBases?.[idx];
    const fact=anchor?.basis?.fact;
    if (!fact || fact.corroboratedBy || !context.personalityAuditCodes?.[context.characterId]?.includes(anchor.code)
        || anchor.conditionEvidence?.contextQuotes || anchor.basis.factQuote!==review.factQuote) return;
    const fields=Object.keys(review.addLimits);
    if (!fields.length || fields.some(key=>!['scene','subject','time','until','except'].includes(key)
        || Object.hasOwn(fact.limits,key) || !nonempty(review.addLimits[key])
        || review.addLimits[key].trim()!==review.addLimits[key])) return;
    const limits={...fact.limits,...review.addLimits};
    if (anchor.code==='44' && limits.scene && limits.scene!==anchor.basis.domainQuote) return;
    const [next]=readPersonalityAnchors([{...anchor,scope:'conditional',
        ...(anchor.baselineSource==='story' && {source:'story'}),
        contextId:undefined,conditionEvidence:undefined,[VERIFIED_FACT]:{...fact,limits},
        basis:{...anchor.basis,reason:anchor.basis.reason+' · '+review.reason.trim()},
    }],context.characterId,context);
    if (next?.evidenceId===anchor.evidenceId && next.scope==='conditional' && next.contextId!==anchor.contextId) return next;
}

// Validate the whole conjunction before deriving a selector. Exceptions and
// multiple qualifiers are retained in the evidence-only store.
function factScope(row,ctx,material,outer,age) {
    const info=row[VERIFIED_FACT], limits=info.limits, text=row.quote;
    const at=material.indexOf(text);
    if (at<0 || at!==material.lastIndexOf(text) || !completeConditionSentence(quotedSentence(material,text),text,3)) return null;
    const names=[...ctx.roles,...ctx.knownTargets].filter(p=>p.characterId!==ctx.characterId && p.characterId!==ctx.currentUserId)
        .flatMap(p=>ownerNames(p.characterId,ctx));
    const playerNames=ctx.currentUserId ? [...ownerNames(ctx.currentUserId,ctx),'{{user}}'] : [];
    const target=limits.player;
    if (target && (!ctx.currentUserId || !playerNames.some(n=>n && quotedName(text,target,text.indexOf(target),n,[...names,...playerNames,...ownerNames(ctx.characterId,ctx)]))
        || names.some(n=>target.includes(n)))) return null;
    const domain=row.code==='44' ? row.basis.domainQuote : null;
    const scene=limits.scene ?? domain;
    const subjects=Array.isArray(limits.subject) ? limits.subject : limits.subject ? [limits.subject] : [];
    if (Array.isArray(limits.subject) && (subjects.length<2 || subjects.some((s,i)=>!nonempty(s)
        || !row.basis.factQuote.includes(s) || (i>0 && text.indexOf(s)<text.indexOf(subjects[i-1])+subjects[i-1].length)))) return null;
    const pieces=[limits.time,scene,...subjects,limits.until,limits.except].filter(Boolean);
    if (pieces.some(s=>names.concat(playerNames).some(n=>n && s.includes(n))
        || /[。！？.!?；;\r\n]/u.test(s))) return null;
    const literal=[target,...pieces].filter(Boolean);
    for (const value of [...subjects,limits.until].filter(Boolean)) {
        if (!nonempty(value) || value.trim()!==value || value===row.basis.factQuote || value===info.proofQuote
            || literal.some(other=>other!==value && (value.includes(other) || other.includes(value)))
            || (value===limits.until && (value.length<2 || row.basis.factQuote.includes(value)))) return null;
    }
    const fact=row.basis.factQuote, proof=info.proofQuote;
    const offsets=[fact,proof,...literal].map(s=>text.indexOf(s));
    if (offsets.some(i=>i<0) || new Set(literal).size!==literal.length ||
        /[。！？.!?；;\r\n]/u.test(text.slice(Math.min(...offsets), Math.max(...offsets))) ||
        /[？?]/u.test(text)) return null;
    const stated=statedPersonalityDomain(text);
    if (stated?.restricted && !literal.some(p=>p.includes(stated.name))) return null;
    for (const part of literal) {
        const start=text.indexOf(part), end=start+part.length;
        if (start!==text.lastIndexOf(part) || (part!==domain && (part===proof || part===fact))
            || /(?:并非|并不是|未必|不是)\s*$/u.test(text.slice(0,start))
            || (part!==limits.except && (/(?:除了?|除外)\s*$/u.test(text.slice(0,start)) ||
                /^\s*(?:以外|之外|除外)/u.test(text.slice(end))))) return null;
    }
    if (!literal.length) return null;
    const stage=outer || age;
    const parts=[outer && age,limits.time,domain && row.basis.domainParts ? row.basis.domainParts.join(' · ') : scene,
        limits.subject && '对象「'+subjects.join('」或「')+'」', limits.until && '「'+limits.until+'」之前',
        limits.except && '例外「'+limits.except+'」'].filter(s=>s && s!==stage);
    const contextId=[...new Set(parts)].join(' · ');
    if (!contextId && !stage && !target) return null;
    const onlyRecord=Boolean(limits.subject || limits.until || limits.except || limits.time || literal.length>1 || (outer && age));
    return {scope:'conditional',...(stage && {stageQuote:stage}),...(target && {targetId:ctx.currentUserId}),
        ...(contextId && {contextId}), conditionEvidence:{conditionQuote:literal[0],traitQuote:proof,reason:row.basis.reason,
            ...(onlyRecord && {scopeCheck:'combined-fact',qualifierQuotes:literal})}};
}

function readScopedAnchor(row, context, material) {
    if (!(context.personalityAnchorValueVersion >= 3)) return readCondition(row, context, material);
    const submitted=row.conditionEvidence;
    if (submitted!==undefined && (!isRecord(submitted) || (submitted.contextQuotes===undefined
        && ![submitted.conditionQuote,submitted.traitQuote,submitted.reason].every(nonempty)))) return null;
    const reportedAge=nonempty(row.stageQuote) ? row.stageQuote.trim() : nonempty(row.conditionEvidence?.conditionQuote) ? row.conditionEvidence.conditionQuote.trim() : undefined;
    const time = lifeAtPassage(material,row.quote,reportedAge);
    if (time === false) return null;
    // A history message may expose only an excerpt to this observer.
    if (time && row.source === 'story' && !row.quote.includes(time)) return null;
    const literal=row.conditionEvidence?.conditionQuote;
    if (row.scope==='conditional' && row.targetId===undefined && row.code!=='44' && nonempty(literal)
        && row.conditionEvidence.contextQuotes===undefined && row.conditionEvidence.qualifierQuotes===undefined) {
        const words=literal.trim();
        const plain=words.replace(/^(?:在|当|于)\s*/u,'').replace(/(?:的时候|之时|时)$/u,'');
        if (row.contextId===undefined || (plain && plain!==words && row.contextId===plain)) row={...row,contextId:words};
    }
    const citesTime = time && nonempty(row.stageQuote) && headingText(row.stageQuote) === time;
    const outer = stageAtPassage(material, row.quote, citesTime ? undefined : row.stageQuote);
    if (outer === false) return null;
    const stage = outer || time;
    if (row[VERIFIED_FACT] && !submitted?.contextQuotes) {
        const info=row[VERIFIED_FACT];
        const {limits}=info;
        if (row.code==='44' || limits.time || limits.except || limits.player || limits.scene || limits.subject || limits.until)
            return factScope(row,context,material,outer,time);
        if (!completeConditionSentence(quotedSentence(material,row.quote),row.quote,3)
            || (material.indexOf(row.quote)!==material.lastIndexOf(row.quote) && !stage)) return null;
    }
    const repeatsTime = time && nonempty(row.contextId) && headingText(row.contextId) === time;
    if (time && row.targetId === undefined && row.conditionEvidence?.qualifierQuotes === undefined && (repeatsTime || row.contextId === undefined) && (!row.conditionEvidence
        || (nonempty(row.conditionEvidence.conditionQuote) && headingText(row.conditionEvidence.conditionQuote) === time))) {
        row = { ...row, contextId:undefined, conditionEvidence:undefined };
    }
    if (row.code === '44') {
        // The assessor can describe a general belief inside one domain. The
        // persisted selector must still carry that domain on every read.
        const domain = row.basis?.domainQuote?.trim();
        if (!domain || (row.contextId !== undefined && row.contextId !== domain
            && !(Array.isArray(row.basis.domainParts) && row.contextId===row.basis.domainParts.join(' · ')))) return null;
        row = { ...row, scope:'conditional', contextId:domain };
        if (row.targetId === undefined && !row.conditionEvidence) {
            row.conditionEvidence = { conditionQuote:domain, traitQuote:row.basis.appraisalQuote, reason:row.basis.reason };
        }
    }
    let condition;
    const proof=row.conditionEvidence;
    if (proof?.qualifierQuotes !== undefined && proof.contextQuotes === undefined) {
        // Optional same-statement activity/subject of the trait. Every part is
        // literal. A user/peer label, bare stage, or second assertion cannot supply it.
        if (row.code==='44' || row.targetId!==undefined || row.scope!=='conditional' || !nonempty(proof.conditionQuote)
            || !nonempty(proof.traitQuote) || !nonempty(row.basis?.factQuote)) return null;
        const parts=proof.qualifierQuotes, trigger=proof.conditionQuote.trim(), trait=proof.traitQuote.trim(), fact=row.basis.factQuote.trim();
        if (!Array.isArray(parts) || !parts.length || !parts.every(x=>nonempty(x) && x===x.trim())
            || new Set(parts).size!==parts.length || !(trait.includes(fact)||fact.includes(trait))) return null;
        const canon=[trigger,...parts].join(' · ');
        if (row.contextId!==undefined && row.contextId!==trigger && row.contextId!==canon) return null;
        const base=readCondition({...row,contextId:trigger},context,material);
        if (!base || base.contextId!==trigger || !base.conditionEvidence) return null;
        const people=[...context.roles,...context.knownTargets,{characterId:context.currentUserId}].filter(x=>x.characterId!==context.characterId);
        const seen = [trigger];
        for (const part of parts) {
            if (row.quote.indexOf(part)<0 || row.quote.indexOf(part)!==row.quote.lastIndexOf(part)
                || !trait.includes(part) || !fact.includes(part) || /[。！？.!?；;\r\n]/u.test(part)
                || seen.some(v=>v.includes(part)||part.includes(v)) || people.some(p=>ownerNames(p.characterId,context).some(n=>part.includes(n)))) return null;
            seen.push(part);
        }
        condition={...base,contextId:time===trigger && stage===time ? parts.join(' · ') : canon,conditionEvidence:{...base.conditionEvidence,qualifierQuotes:[...parts]}};
    } else if (row.conditionEvidence?.contextQuotes !== undefined) {
        condition = linkedStoryCondition(row, context, material);
    } else if (row.targetId !== undefined && row.contextId !== undefined) {
        const proof = row.conditionEvidence;
        if (!nonempty(row.contextId) || !nonempty(proof?.conditionQuote) || !proof.conditionQuote.includes(row.contextId)
            || [...ownerNames(row.targetId, context),'{{user}}'].includes(row.contextId)) return null;
        condition = evidencedCondition({ ...row, contextId:undefined }, context, quotedSentence(material,row.quote), statedPersonalityDomain(row.quote));
        if (!condition) return null;
        condition.contextId = row.contextId;
    } else {
        const stageOnly = stage && row.targetId === undefined && row.contextId === undefined;
        condition = readCondition(stageOnly ? { ...row, scope: 'shared' } : row, context, material);
    }
    if (!condition && row.code==='44' && row.targetId===undefined && !row.conditionEvidence?.contextQuotes) {
        const proof=row.conditionEvidence, b=readBasis(row);
        const sourceDomain=statedPersonalityDomain(quotedSentence(material,row.quote)??'');
        // A self-appraisal can contain the task it evaluates. For this facet the
        // validator has already bound both exact spans to the same statement.
        // Only this specific overlap substitutes for the usual disjoint spans.
        if (b && proof?.conditionQuote===b.domainQuote && proof?.traitQuote===b.appraisalQuote
            && (b.appraisalQuote.includes(b.domainQuote)||b.domainQuote.includes(b.appraisalQuote))
            && (!sourceDomain?.restricted || b.domainQuote.includes(sourceDomain.name))
            && !/[？?]/u.test(row.quote)) condition={scope:'conditional',contextId:b.domainQuote,conditionEvidence:proof};
    }
    if (condition && row.code==='44' && row.basis?.domainParts) {
        const b=readBasis(row);
        if (!b) return null;
        condition.contextId=b.domainParts.join(' · ');
    }
    if (!condition || (row.code === '44' && !nonempty(condition.contextId))) return null;
    if (outer && time) {
        if (condition.contextId && condition.contextId !== time) return null;
        condition.contextId = time;
    }
    return { ...condition, ...(row.code === '44' && {scope:'conditional'}), ...(stage && { scope: 'conditional', stageQuote: stage }) };
}

// Only a continuous excerpt from one authorized history message is eligible.
// These conditions have no path into general personality or relationship speed.
function linkedStoryCondition(row, context, material) {
    const proof = row.conditionEvidence;
    if (row.source !== 'story' || row.scope !== 'conditional' || row.targetId !== undefined || row.code === '44'
        || !Array.isArray(proof.contextQuotes) || !proof.contextQuotes.length || !proof.contextQuotes.every(nonempty)
        || !Array.isArray(proof.linkQuotes) || !proof.linkQuotes.length || !proof.linkQuotes.every(nonempty)
        || !nonempty(proof.traitQuote) || !nonempty(proof.reason)) return null;
    const quote = row.quote.trim(), stripEnd = s => s.trim().replace(/[。.!！]+$/u,'');
    if (stripEnd(quotedSentence(material,quote) ?? '') !== stripEnd(quote)) return null;
    // The pronoun-only form is only safe in an uninterrupted single-actor scene.
    if (/[?？]|(?:假设|假如|据说|听说)|(?:^|[。！？\n]\s*)(?:与此同时|另一边|转场|次日|第二天|meanwhile\b|elsewhere\b|the next day\b)|(?:^|\n)\s*[^，。！？:\n]{1,20}[：:]/imu.test(quote)) return null;
    const peers = [...context.roles,...context.knownTargets,{characterId:context.currentUserId,name:context.currentUserName}]
        .filter(p => p.characterId && p.characterId !== context.characterId);
    if (peers.some(p => ownerNames(p.characterId,context).some(name => quote.includes(name)))) return null;
    const clauses = [...quote.matchAll(/[^。！？.!?\r\n]+/gu)]
        .filter(m => m[0].trim()).map(m => ({start:m.index,end:m.index + m[0].length}));
    const locate = input => {
        const value = input.trim(), at = quote.indexOf(value);
        if (at < 0 || at !== quote.lastIndexOf(value)) return null;
        // The raw span, including any terminal punctuation, must exist verbatim.
        // Clauses exclude that punctuation when assigning spans to a sentence.
        const body = stripEnd(value);
        if (!body) return null;
        const sentence = clauses.findIndex(c => c.start <= at && c.end >= at + body.length);
        return sentence >= 0 ? {value,at,sentence} : null;
    };
    const conditions=proof.contextQuotes.map(locate), links=proof.linkQuotes.map(locate), trait=locate(proof.traitQuote);
    if (!trait || !conditions.every(Boolean) || !links.every(Boolean)
        || !(row.basis.factQuote.includes(trait.value) || trait.value.includes(row.basis.factQuote))) return null;
    conditions.sort((a,b)=>a.at-b.at);
    if ([...conditions,trait].some(span=>{
        const prefix=quote.slice(clauses[span.sentence].start,span.at).split(/[，,；;]/u).at(-1);
        const suffix=quote.slice(span.at+span.value.length,clauses[span.sentence].end);
        return /(?:并非|并未|没有|没|从未|未曾|并不|除了?|\bexcept for)\s*(?:在|去|参加|参与|进入|遇到)?\s*$/iu.test(prefix)
            || /^(?:以外|之外|除外)/u.test(suffix);
    })) return null;
    if (conditions[0].sentence >= trait.sentence || conditions.some((c,i) => c.at+c.value.length > trait.at
        || (i && c.at < conditions[i-1].at + conditions[i-1].value.length))) return null;
    if (!links.some(link => link.at >= conditions[0].at+conditions[0].value.length && link.at < trait.at)) return null;
    const covered=new Set([...conditions,...links,trait].map(span=>span.sentence));
    for(let i=conditions[0].sentence;i<=trait.sentence;i++) if(!covered.has(i)) return null;
    const contextQuotes=conditions.map(c=>c.value), details=proof.qualifierQuotes??[];
    if (!Array.isArray(details) || new Set(details).size!==details.length || !details.every(value=>{
        if(!nonempty(value)) return false;
        const span=locate(value);
        return span && (proof.traitQuote.includes(value) || row.basis.factQuote.includes(value))
            && !contextQuotes.includes(value);
    })) return null;
    const contextId=[...contextQuotes,...details].map(stripEnd).join(' · ');
    if (row.contextId !== undefined && row.contextId !== contextId && row.contextId !== [...contextQuotes,...details].join(' · ')) return null;
    return {scope:'conditional',contextId,conditionEvidence:{contextQuotes,linkQuotes:links.map(x=>x.value),
        traitQuote:trait.value,...(details.length&&{qualifierQuotes:details}),reason:proof.reason.trim()}};
}

function evidencedCondition(row, context, sentence, recognized) {
    const proof = row.conditionEvidence;
    if (!(context.personalityAnchorValueVersion >= 1) || !isRecord(proof) || row.scope !== 'conditional'
        || !nonempty(proof.conditionQuote) || !nonempty(proof.traitQuote) || !nonempty(proof.reason)) return null;
    const trimEnding = text => text.trim().replace(/[。.!！]+$/u, '').trim();
    const quote = trimEnding(row.quote);
    if (!completeConditionSentence(sentence,row.quote,context.personalityAnchorValueVersion) || /[？?]/u.test(quote)) return null;
    const condition = proof.conditionQuote.trim(), trait = proof.traitQuote.trim();
    const start = quote.indexOf(condition), fact = quote.indexOf(trait);
    if (start < 0 || fact < 0 || start !== quote.lastIndexOf(condition) || fact !== quote.lastIndexOf(trait)
        || (start < fact + trait.length && fact < start + condition.length)) return null;
    const between = start < fact ? quote.slice(start + condition.length, fact) : quote.slice(fact + trait.length, start);
    if (/[。！？.!?；;\r\n]/u.test(between)) return null;
    const before = quote.slice(0, start), after = quote.slice(start + condition.length);
    if (/(?:并非|未必|并不是|据说|听说|\b(?:allegedly|supposedly)|\bit (?:is|was) (?:unclear|untrue))[^，,;；]*$/iu.test(before)
        || /(?:除了?|除外|\b(?:except(?: for)?|other than|unless))\s*$/iu.test(before)
        || /^\s*(?:以外|之外|除外|\bexcept\b)/iu.test(after)) return null;
    // A narrower quotation must never discard a scope restriction established by the source.
    if (recognized?.restricted && row.contextId !== recognized.name && !condition.includes(recognized.name)) return null;
    const people = [...context.roles, ...context.knownTargets];
    const userNames = nonempty(context.currentUserId) ? [...ownerNames(context.currentUserId, context), '{{user}}'] : [];
    const peers = people.filter(person => person.characterId !== context.currentUserId && person.characterId !== context.characterId)
        .flatMap(person => ownerNames(person.characterId, context));
    if (peers.some(name => condition.includes(name))) return null;
    let selector;
    if (row.targetId !== undefined) {
        if (row.contextId !== undefined || row.targetId !== context.currentUserId || !userNames.some(name => condition.includes(name))) return null;
        selector = { targetId: row.targetId };
    } else {
        // A cited clause can include its preposition while the selector names the
        // complete object. Keep the exclusion or other scope restriction intact.
        const namesCitedScope = row.contextId === condition
            || (recognized?.name === row.contextId && condition.includes(recognized.name));
        if (!nonempty(row.contextId) || !namesCitedScope || userNames.some(name => condition.includes(name))) return null;
        selector = { contextId: row.contextId };
    }
    return { ...selector, conditionEvidence: { conditionQuote: condition, traitQuote: trait, reason: proof.reason.trim() } };
}

function hasForeignTraitSubject(material, quote, peerNames) {
    const at = material.indexOf(quote);
    const lead = material.slice(0,at).split(/[。！？.!?；;，,\n]/u).at(-1);
    return (lead + quote).split(/[。！？.!?；;，,\n]/u).some(part => {
        const clause = part.trim().replace(/^[-•*]\s*/u,'');
        return peerNames.some(name => clause.startsWith(name)
            && /^(?:的(?:性格|脾气|性情|习惯|人设)|(?:一向|向来|从来|平日|通常|性格|为人|天性|常常|总是|极其|格外|非常|特别|很有|毫无|缺乏|缺少|最怕|容易|是个|是一个))/u.test(clause.slice(name.length)));
    });
}

// A named selector must be the condition of the card sentence, not merely
// another name or location mentioned somewhere in the same material.
function readCondition(row, context, material) {
    const sentence = quotedSentence(material, row.quote);
    const at = material.indexOf(row.quote);
    const repeated = material.indexOf(row.quote, at + 1) >= 0;
    const domain = statedPersonalityDomain(row.quote);
    const excerpt = row.quote.trim();
    const offset = sentence.indexOf(excerpt);
    const preceding = sentence.slice(0, offset);
    const following = sentence.slice(offset + excerpt.length).split(/[，,；;]/u)[0];
    const parts = preceding.split(/[，,；;]/u);
    // “对……之外的事物，他缺乏耐心” still qualifies the predicate after
    // the comma. An independent earlier assertion does not.
    const leading = parts.at(-2) ?? '';
    const tail = parts.at(-1) + excerpt + following;
    const fronted = leading && statedPersonalityDomain(leading + '，' + tail);
    const clause = fronted?.restricted && leading.trim().endsWith(fronted.name) ? leading + '，' + tail : tail;
    const sourceDomain = statedPersonalityDomain(clause);
    const verifiedDomain = domain && domain.name === sourceDomain?.name;
    const nonfactual = /(?:如果|假如|假设|要是|据说|听说|未必|是否)/u.test(preceding) || /[？?]/u.test(clause);
    const domainSelector = () => {
        if (!verifiedDomain || nonfactual || repeated) return null;
        const userNames = nonempty(context.currentUserId) ? [...ownerNames(context.currentUserId, context), '{{user}}'] : [];
        if (userNames.includes(domain.name)) return row.contextId ? null : { scope: 'conditional', targetId: context.currentUserId };
        if ([...context.roles, ...context.knownTargets].some(role => ownerNames(role.characterId, context).includes(domain.name))) return null;
        return { scope: 'conditional', contextId: domain.name };
    };
    if (row.targetId === undefined && row.contextId === undefined) {
        // Historical selectorless conditional facets were already excluded from
        // general weighting. Keep their saved representation on recheck.
        if (row.scope === 'conditional' && !(context.personalityAnchorValueVersion >= 1)
            && sourceDomain?.exclusive && verifiedDomain && !nonfactual && !repeated) return {};
        // Never allow a shortened quote or an omitted selector to promote a
        // qualified trait into the general baseline.
        if (sourceDomain?.restricted || domain?.restricted) return domainSelector();
        if (context.personalityAnchorValueVersion >= 1 && (row.scope === 'conditional' || row.conditionEvidence !== undefined)) return null;
        return {};
    }
    if (row.scope !== 'conditional' || (row.targetId !== undefined && row.contextId !== undefined)) return null;
    if (repeated) return null;
    if (isRecord(row.conditionEvidence) && context.personalityAnchorValueVersion >= 1
        && [row.conditionEvidence.conditionQuote, row.conditionEvidence.traitQuote, row.conditionEvidence.reason].every(nonempty)) {
        return evidencedCondition(row, context, sentence, sourceDomain);
    }
    if (row.contextId !== undefined && verifiedDomain && row.contextId === domain.name) {
        return domainSelector();
    }
    const prefix = material.slice(0, at).split(/[。！？.!?：:\n]/u).at(-1);
    const suffix = material.slice(at + row.quote.length).split(/[。！？.!?\n]/u)[0];
    if (prefix.trim() || (suffix.trim() && !/[。！？.!?]$/u.test(row.quote))) return null;
    if (row.targetId !== undefined) {
        if (!nonempty(context.currentUserId) || row.targetId !== context.currentUserId) return null;
        const names = [...ownerNames(context.currentUserId, context), '{{user}}'];
        const matches = names.some(name => ['只对', '唯独对', '面对', '在与', '当着'].some(prefix => {
            const parts = row.quote.split(prefix + name);
            return parts.length === 2 && !/(?:并非|不是|并不|不会|如果|假如)$/u.test(parts[0])
                && /^(?:[，、：。\s]|才|时|会|格外|特别|相处时|表现|更|的面)/u.test(parts[1]);
        }));
        return matches ? { targetId: row.targetId } : null;
    }
    if (!nonempty(row.contextId) || row.contextId !== row.contextId.trim()) return null;
    return hasRelationshipContext(row.quote, row.contextId) ? { contextId: row.contextId } : null;
}

/** A material reference belongs only to the named role in the frozen request. */
export function readPersonalityAnchors(records, characterId, context) {
    if (records === undefined) return [];
    if (context.initializePersonality !== true || (context.personalityInitIds && !context.personalityInitIds.includes(characterId))
        || !Array.isArray(records)) {
        context.report('invalid-personality-anchors');
        return [];
    }
    const role = context.roles.find(item => item.characterId === characterId);
    const materials = (Array.isArray(role?.materials) ? role.materials : [role?.materials]).filter(nonempty);
    const people = [...context.roles,...context.knownTargets,{characterId:context.currentUserId,name:context.currentUserName}];
    const peerNames = people.filter(person => person.characterId && person.characterId !== characterId)
        .flatMap(person => ownerNames(person.characterId,context));
    const mentionOwners = indexMentions(context);
    const ownNames = ownerNames(characterId,context);
    const allNames = [...ownNames, ...peerNames];
    function clippedOwner(text, quote, at) {
        return ownNames.some(name => quotedName(quote, quote, 0, name, []))
            && !ownNames.some(name => quotedName(text, quote, at, name, allNames));
    }
    const owned = new Map();
    const anchors = [];
    for (let row of records) {
        const version = context.personalityAnchorValueVersion;
        if (!isRecord(row) || !nonempty(row.quote)) { context.report('invalid-personality-anchor'); continue; }
        if (context.verifyingSavedFact && row.basis?.fact) {
            row={...row, [VERIFIED_FACT]:row.basis.fact,
                ...(row.conditionEvidence?.contextQuotes ? {} : {conditionEvidence:undefined,contextId:undefined})};
        }
        let scores = readAnchorValue(row, version);
        if (!scores && version === 4 && row.value !== undefined && isPersonalityLevel(row.level) && !isDescriptiveFacet(row.code)) {
            scores = readAnchorValue({ ...row, value: undefined }, version);
            if (scores) context.report('unsupported-personality-estimate', { characterId, facet: row.code });
        }
        const allowedCodes = row?.source === 'story'
            ? context.personalityStoryInitCodes ?? context.personalityInitCodes : context.personalityInitCodes;
        const missingGeneral = !allowedCodes || allowedCodes[characterId]?.includes(row?.code);
        // New protocols may ground a narrower scope than the model's label.
        // The per-source checks below still reject an ineligible shared baseline.
        if (!missingGeneral && !(version >= 3) && (row.source === 'story' || row.scope !== 'conditional')) {
            context.report('ineligible-personality-anchor');
            continue;
        }
        if (row?.source === 'story') {
            if (context.cardOnlyInitialization) {
                context.report('invalid-personality-anchor');
                continue;
            }
            const matches = context.allowStoryInitialization === true && Array.isArray(context.storyMaterials)
                ? context.storyMaterials.filter(item => item.characterId === characterId && item.messageIndex === row.messageIndex
                    && (row.messageRef === undefined || item.messageRef === row.messageRef)) : [];
            let [material] = matches;
            if (!matches.length && context.allowStoryInitialization === true && context.bootstrapByRef) {
                const eligible = [...context.bootstrapByRef.values()].filter(item => item?.messageIndex === row.messageIndex
                    && !item.isUser && item.speakerId === characterId && (row.messageRef === undefined || item.messageRef === row.messageRef)
                    && !(context.storyMaterials ?? []).some(explicit => explicit.characterId === characterId && explicit.messageIndex === row.messageIndex));
                if (eligible.length === 1) material = eligible[0];
            }
            if (version >= 3 && material && (material.isUser || (material.speakerId && material.speakerId!==characterId && material.sourceKind!=='animaSlice')
                || (material.sourceKind==='animaSlice' && row.messageRef!==material.messageRef)
                || [...context.current.values()].some(current=>current.messageRef===material.messageRef ||
                    Number.isSafeInteger(current.messageIndex) && material.messageIndex>=current.messageIndex))) {
                context.report('ineligible-personality-story-source',{characterId,facet:row.code});continue;
            }
            row = restoreQuoteFormatting(row, material?.text);
            const basis = version >= 3 ? readBasis(row) : null;
            if (version >= 3 && !basis) { context.report('unverified-personality-basis', { characterId, facet: row.code }); continue; }
            if (matches.length > 1 || !nonempty(material?.messageRef) || !nonempty(row.quote)
                || !material.text?.includes(row.quote) || material.text.indexOf(row.quote) !== material.text.lastIndexOf(row.quote)
                || !withinEvidenceExcerpt(material, row.quote) || typeof row.code !== 'string' || !Object.hasOwn(PERSONALITY_LABELS, row.code)
                || !scores || !stabilities.has(row.stability)
                || (row.scope !== undefined && row.scope !== 'shared' && !(version >= 3 && row.scope === 'conditional'))) { context.report('invalid-personality-anchor'); continue; }
            const materialContext = { ...context, current: indexCurrentMessages([material]) };
            if (hasForeignTraitSubject(material.text,row.quote,peerNames)) {
                context.report('unverified-personality-story-actor');
                continue;
            }
            const at = material.text.indexOf(row.quote);
            if (context.canUsePrivateEvidence && !context.canUsePrivateEvidence(characterId,material,at,at + row.quote.length)) {
                context.report('private-evidence-other-observer');
                continue;
            }
            const otherIds = [...context.roles, ...context.knownTargets].map(item => item.characterId).concat(context.currentUserId);
            const mentions = id => ownerNames(id, materialContext).some(name => quotedName(material.text, row.quote, at, name, allNames));
            if ((material.sourceKind === 'animaSlice' && !mentionOwners(material.text,at,at + row.quote.length).has(characterId))
                || clippedOwner(material.text, row.quote, at)
                || (!mentions(characterId) && otherIds.some(id => id && id !== characterId && mentions(id)))
                || !createDesireActorCheck(materialContext)(characterId, { messageRef: material.messageRef, quote: row.quote })) {
                context.report('unverified-personality-story-actor');
                continue;
            }
            const condition = version >= 3 ? readScopedAnchor(row, { ...materialContext, characterId }, material.text) : {};
            if (!condition || (!missingGeneral && !condition.targetId && !condition.contextId && !condition.stageQuote)) {
                if (!condition && typeof context.collectHistoryFact==='function' && !context.truncated && context.complete
                    && nonempty(row.contextId) && ![...peerNames,'{{user}}'].some(name=>name && row.contextId.includes(name))
                    && stageAtPassage(material.text,row.quote)===null && lifeAtPassage(material.text,row.quote)===null) {
                    const claim=rejectedHistoryClaim(row,basis,scores,material,quotedSentence(material.text,row.quote),role?.name,
                        personalityFactId(['story',characterId,material.messageRef],material.text,row,basis,null));
                    if(claim) context.collectHistoryFact({id:characterId,...claim});
                }
                context.report('invalid-personality-condition', { characterId, facet:row.code }); continue;
            }
            anchors.push({ code: row.code, ...scores, ...(basis && { basis }), stability: row.stability, scope: row.scope ?? 'shared',
                ...condition, baselineSource: 'story',
                messageRef: material.messageRef, messageIndex: material.messageIndex, quote: row.quote,
                evidenceId: basis ? personalityFactId(['story', characterId, material.messageRef], material.text, row, basis, condition)
                    : sha256(JSON.stringify(['story', characterId, material.messageRef, row.quote])) });
            continue;
        }
        const material = Number.isSafeInteger(row?.materialIndex) ? materials[row.materialIndex] : null;
        row = restoreQuoteFormatting(row, material);
        const basis = version >= 3 ? readBasis(row) : null;
        if (version >= 3 && !basis) { context.report('unverified-personality-basis', { characterId, facet: row.code }); continue; }
        if (!isRecord(row) || typeof row.code !== 'string' || !Object.hasOwn(PERSONALITY_LABELS, row.code)
            || !scores || !stabilities.has(row.stability)
            || (row.scope !== undefined && row.scope !== 'shared' && row.scope !== 'conditional')
            || !material || !nonempty(row.quote) || !material.includes(row.quote)) {
            context.report('invalid-personality-anchor');
            continue;
        }
        const condition = readScopedAnchor(row, { ...context, characterId }, material);
        if (!owned.has(material)) owned.set(material,roleProfileMaterials([material],role,people));
        if (!owned.get(material).some(passage => passage.includes(row.quote)) || hasForeignTraitSubject(material,row.quote,peerNames)
            || clippedOwner(material,row.quote,material.indexOf(row.quote))) {
            context.report('foreign-personality-material');
            continue;
        }
        if (!condition) {
            context.report('invalid-personality-condition', { characterId, facet:row.code });
            continue;
        }
        if (!missingGeneral && !condition.contextId && !condition.targetId && !condition.stageQuote) {
            context.report('ineligible-personality-anchor');
            continue;
        }
        const { code, stability, materialIndex, quote } = row;
        anchors.push({ code, ...scores, ...(basis && { basis }), stability, scope: row.scope ?? 'shared', baselineSource: 'card', materialIndex, quote, ...condition,
            sentenceDigest: sha256(quotedSentence(material, quote)),
            evidenceId: basis ? personalityFactId(['card', characterId, material], material, row, basis, condition)
                : sha256(JSON.stringify(['role-material', characterId, materialIndex, material, quote])) });
    }
    return anchors;
}

const anchorKey = (id, anchor) => JSON.stringify([id, anchor.code, anchor.targetId ?? null, anchor.contextId ?? null, anchor.stageQuote ?? null]);
const sameReading = (a, b) => a.level === b.level && a.direction === b.direction && a.value === b.value
    && a.stability === b.stability && a.scope === b.scope;

// Retain the sentence that gave the quote its meaning. A substring may still
// match after the author has negated it or qualified who it applies to.
function quotedSentence(text, quote) {
    const at = text?.indexOf(quote) ?? -1;
    if (at < 0) return null;
    const boundary = /[。！？.!?\r\n]/u;
    const prefix = text.slice(0, at).split(boundary).at(-1);
    const rest = text.slice(at + quote.length);
    const end = rest.search(boundary);
    const suffix = boundary.test(quote.at(-1)) ? '' : end < 0 ? rest : rest.slice(0, end + 1);
    return (prefix + quote + suffix).trim();
}

/** Restore omitted baseline evidence only when its source is still permitted and unchanged. */
export function retainPersonalityAnchors(previous, current, previousFrame, frame, selected) {
    const rows = current.map(row => ({ ...row, anchors: [...(row.anchors ?? [])] }));
    const freshFacts=new Set(rows.flatMap(row=>row.anchors.filter(a=>a.basis?.fact && a.scope==='conditional')
        .map(a=>JSON.stringify([row.characterId,a.code,a.evidenceId]))));
    const freshByScope = new Map(rows.flatMap(row => row.anchors.map(anchor => [anchorKey(row.characterId, anchor), anchor])));
    const context = { ...frame, current: indexCurrentMessages(frame.current ?? []), knownTargets: frame.knownTargets ?? [],
        bootstrapByRef: indexCurrentMessages(bootstrapMessages(frame)), report: () => null };
    const historicalSources = input => [
        ...(input.storyMaterials ?? []), ...bootstrapMessages(input).filter(row => !row.isUser),
    ];
    const oldStory = historicalSources(previousFrame);
    const freshStory = historicalSources(frame);
    for (const { characterId, anchors = [] } of previous) {
        if (!selected.get(characterId)?.includes('personality')) continue;
        const materials = frame.roles.find(role => role.characterId === characterId)?.materials ?? [];
        const oldMaterials = previousFrame.roles.find(role => role.characterId === characterId)?.materials ?? [];
        for (const anchor of anchors) {
            const key = anchorKey(characterId, anchor);
            const replacement = freshByScope.get(key);
            if (anchor.scope!=='conditional' && freshFacts.has(JSON.stringify([characterId,anchor.code,anchor.evidenceId]))) continue;
            const explicitlyReviewed = rows.some(row => row.characterId === characterId && row.noEvidenceCodes?.includes(anchor.code));
            if ((frame.personalityAnchorValueVersion >= 3 && explicitlyReviewed && anchor.scope !== 'conditional' && !(anchor.readingVersion >= 3))
                || !nonempty(anchor.quote) || (replacement && (replacement.baselineSource === anchor.baselineSource
                ? !sameReading(replacement, anchor) : replacement.baselineSource === 'card'))) continue;
            const scoreContext = { ...context, verifyingSavedFact:true, personalityAnchorValueVersion: anchor.readingVersion ?? (anchor.value !== undefined ? 1
                : anchor.conditionEvidence || anchor.level === null ? 2 : 0) };
            if (anchor.baselineSource === 'story') {
                const sameSource = item => item.messageRef === anchor.messageRef && (item.characterId ?? item.speakerId) === characterId;
                const old = oldStory.find(sameSource), next = freshStory.find(sameSource);
                if (!old || !next || old.text !== next.text) continue;
                const [verified] = readPersonalityAnchors([{ ...anchor, source: 'story', messageIndex: next.messageIndex }], characterId, scoreContext);
                if (!verified || verified.evidenceId !== anchor.evidenceId) continue;
                let row = rows.find(item => item.characterId === characterId);
                if (!row) { row = { characterId, anchors: [] }; rows.push(row); }
                row.anchors.push(verified);
                continue;
            }
            if (anchor.baselineSource !== 'card') continue;
            const original = oldMaterials[anchor.materialIndex];
            const oldSentence = quotedSentence(original, anchor.quote);
            // Older archives only have the digest of the original material and index.
            // Another module may have been rejudged after the materials were reordered.
            const matchesSource = material => {
                const sentence = quotedSentence(material, anchor.quote);
                if (!sentence) return false;
                if (anchor.sentenceDigest) return sha256(sentence) === anchor.sentenceDigest;
                const originalId = text => sha256(JSON.stringify(['role-material', characterId, anchor.materialIndex, text, anchor.quote]));
                return originalId(material) === anchor.evidenceId ||
                    (sentence === oldSentence && originalId(original) === anchor.evidenceId);
            };
            const index = materials[anchor.materialIndex] && matchesSource(materials[anchor.materialIndex])
                ? anchor.materialIndex : materials.findIndex(matchesSource);
            if (index < 0) continue;
            const [verified] = readPersonalityAnchors([{ ...anchor, materialIndex: index }], characterId, scoreContext);
            if (!verified) continue;
            let row = rows.find(item => item.characterId === characterId);
            if (!row) { row = { characterId, anchors: [] }; rows.push(row); }
            row.anchors.push(verified);
        }
    }
    reconcilePersonalityAnchors(rows, () => null);
    return rows;
}

/** Suppress contradictory nominations even if the model split one role into several rows. */
export function reconcilePersonalityAnchors(characters, report) {
    const grouped = new Map();
    for (const row of characters) {
        for (const anchor of row.anchors ?? []) {
            const key = anchorKey(row.characterId, anchor);
            if (!grouped.has(key)) grouped.set(key, []);
            grouped.get(key).push(anchor);
        }
    }
    const accepted = new Set();
    for (const [key, anchors] of grouped) {
        const card = anchors.filter(anchor => anchor.baselineSource === 'card');
        const candidates = card.length ? card : anchors;
        if (candidates.every(anchor => anchor.readingVersion >= 3)) {
            // The versioned reducer reconciles all independently verified claims, including opposing ones.
            const claims = new Set();
            for (const anchor of anchors) {
                const needed=anchor.basis?.fact?.corroboratedBy;
                if (Array.isArray(needed) && !anchors.some(other=>needed.includes(other.evidenceId)
                    && Math.sign(other.level ?? other.direction ?? 0)===Math.sign(anchor.level ?? anchor.direction ?? 0))) {
                    report('unconfirmed-personality-pattern',{facet:anchor.code});
                    continue;
                }
                const claim = JSON.stringify([anchor.evidenceId, anchor.level, anchor.direction, anchor.value, anchor.stability, anchor.baselineSource]);
                if (!claims.has(claim)) accepted.add(anchor);
                claims.add(claim);
            }
            continue;
        }
        if (candidates.some(anchor => !sameReading(candidates[0], anchor))) {
            const [characterId, facet] = JSON.parse(key);
            report('conflicting-personality-anchor', { characterId, facet });
            continue;
        }
        const sources = new Set();
        for (const anchor of candidates) {
            if (sources.has(anchor.evidenceId)) continue;
            sources.add(anchor.evidenceId);
            accepted.add(anchor);
        }
    }
    for (const row of characters) {
        if (!row.anchors) continue;
        row.anchors = row.anchors.filter(anchor => accepted.delete(anchor));
        if (!row.anchors.length) delete row.anchors;
    }
}
