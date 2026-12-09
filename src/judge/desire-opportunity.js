import { conditionForm, hasTimeReference } from '../domain/desire/opportunity.js';
import { normalizeOpportunityPlan } from '../domain/desire/opportunity-plan.js';
import { hasDeferralEvidence } from './desire-action.js';
import { ownsDecision } from './desire-goal.js';
import { desireDecision } from './desire-decision.js';
import { exactEvidence, ownerNames } from './response-evidence.js';

const sentenceEnd = /[。！？!?；;\n]/u;
const unasserted = /[?？]|如果|假如|要是|万一|可能|也许|似乎|是否|是不是|难道|据说|听说|传闻|声称|谎称|假装|误以为|以为|考虑|盼望|希望|开玩笑|并非事实|不属实|是假的|才怪|打算|预计|计划要|将要|还要|即将|不要|切勿|千万别|\b(?:if|unless|whether|might|maybe|perhaps|rumou?r|pretend|reportedly|will|would|could|should|please)\b/iu;
const negative = /(?:并没有|并未|尚未|仍未|未曾|还没有|还没|仍然没|没有|没(?:有)?|并不|仍不|尚不|还不|未|不|\b(?:not|never)\b)/giu;
const cancel = /取消|撤销|撤回|作罢|作废|不作数|不去了|不再赴约|\b(?:cancel(?:led|ed)?|called off|withdraw(?:n|s)?)\b/iu;

function sentenceOf(evidence, message) {
    const before = message.text.slice(0,evidence.passageStart).split(sentenceEnd).at(-1);
    const after = sentenceEnd.test(evidence.quote.at(-1)) ? ''
        : /^[^。！？!?；;\n]*[。！？!?；;]?/u.exec(message.text.slice(evidence.passageEnd))[0];
    return (before + evidence.quote + after).normalize('NFKC').trim();
}

function waitingAction(result, evidence, message) {
    if (result.response === 'deferred') return true;
    if (result.response !== 'acted' || !hasDeferralEvidence(evidence, message)) return false;
    const text = evidence.quote;
    if (/(?:^|[，,；;])\s*(?:(?:然后|接着|现在|正在|仍在)\s*)?(?:等(?:待|候)?|待)(?!了|过)[^，,。；;！？!?]+|\b(?:wait(?:s|ed|ing)?|await(?:s|ed|ing)?)\s+(?:for\s+)?\S/iu.test(text)) return true;
    if (/(?:等|待|一旦|只要|只有)[^。！？!?；;\n]*(?:再|才|就)|\b(?:when|once|until|after)\b.+\b(?:will|shall|I'll|we'll)\b/iu.test(text)) return true;
    return hasTimeReference(text) && /(?:约好|约定|改约|改为|届时|到时|再|[你您]|\byou\b)/iu.test(text)
        && !/直到|那时|当时|当初|昨天|\b(?:yesterday|used to|had already)\b/iu.test(text);
}

// Resolve the subject of a first-person condition against the speaker of the original
// action or the current assertion. Do not transfer somebody else's “我” onto the actor.
function factParts(clause, speaker, other, context) {
    let text = clause.normalize('NFKC').trim().toLowerCase()
        .replace(/^[\s「『“"']+|[。！!，,；;”」』"'\s]+$/gu, '')
        .replace(/^(?:等到?|待|当|只有|只要|一旦|when\s+|once\s+|after\s+|until\s+)/iu, '')
        .replace(/(?:以后|之后|的时候)$/u, '');
    text = text.replace(/^(我|你|您|I\b|you\b)/iu, match =>
        (['我','i'].includes(match.toLowerCase()) ? speaker : other) ?? '∅');
    for (const id of new Set([context.characterId, context.currentUserId, speaker, other])) {
        if (id) for (const name of ownerNames(id,context)) text = text.replaceAll(name.toLowerCase(), id);
    }
    const negations = [...text.matchAll(negative)];
    const stripped = text.replace(negative, '').replace(/仍然|依然|目前|仍旧|仍|尚|刚刚|确实|(?:^|\s)(?:has|have|had|was|were|yet|still|already)\s+/giu, '');
    // The object and predicate survive Chinese disposal constructions such as “工作人员把柜门打开了”.
    const assertedDisposal = negations.length || /了|已(?:经)?|确实|果然/u.test(text);
    const affected = assertedDisposal && !/差点|差一点|险些|差些|几乎/u.test(text) ? stripped.match(/把([^把]+)$/u)?.[1] : null;
    return { negative: negations.length, forms: [stripped, affected].filter(Boolean).map(part => conditionForm(part).replace(/\s/gu, '')) };
}

function verifiesCondition(raw, evidence, goal, context) {
    if (!['met','blocked'].includes(raw.status)
        || !goal.lastAction.plan?.conditions.some(row => row.kind === 'fact' && row.quote === raw.conditionQuote)) return false;
    const message = context.current.get(evidence.messageRef);
    const sentence = sentenceOf(evidence, message);
    if (unasserted.test(sentence) || /尚待|正在等待|仍在等|等.{1,24}再/u.test(sentence)) return false;
    const basis = raw.factBasis;
    let semantic = false;
    if (basis) {
        if (basis.actuality !== undefined && basis.actuality !== 'observed') return false;
        if (basis.status !== undefined && basis.status !== raw.status) return false;
        if (basis.actuality === 'observed' && basis.status === raw.status
            && [basis.requiredSubject, basis.actualSubject, basis.actualState, basis.reason].every(s => typeof s === 'string' && s.trim())) {
            if (!raw.conditionQuote.includes(basis.requiredSubject) || !evidence.quote.includes(basis.actualSubject)
                || !evidence.quote.includes(basis.actualState) || basis.reason === basis.actualState) return false;
            const people = new Set([context.characterId, context.currentUserId, ...context.knownTargets.map(row => row.characterId)]);
            const named = text => [...people].filter(id => id && ownerNames(id, context).some(name => text.includes(name)));
            const before = named(basis.requiredSubject), now = named(basis.actualSubject);
            if (before.length && now.length && !before.some(id => now.includes(id))) return false;
            // The full assertion includes modality and polarity which a selected predicate alone may omit.
            if (sentence.trim() !== evidence.quote.normalize('NFKC').trim()) return false;
            semantic = true;
        }
    }
    const required = factParts(raw.conditionQuote,context.characterId,goal.target,context);
    if (required.negative > 1 || !required.forms[0] || required.forms[0].includes('∅')) return semantic;
    const cited = evidence.quote.normalize('NFKC');
    const start = sentence.indexOf(cited);
    if (start < 0 || sentence.indexOf(cited, start + 1) >= 0) return false;
    const end = start + cited.length;
    const ids = new Set([context.characterId, context.currentUserId, ...context.knownTargets.map(role => role.characterId),
        ...context.roles.map(role => role.characterId)]);
    let lastStatus, lastCited = false;
    for (const clause of sentence.matchAll(/[^：:“”「」『』"，,。！!；;\n]+/gu)) {
        let speaker = message.isUser ? context.currentUserId : message.speakerId;
        const prefix = sentence.slice(0, clause.index);
        const opening = /[“「『"]([^”」』"]*)$/u.exec(prefix);
        if (opening && opening.index > 0) {
            const spoken = prefix.slice(0, opening.index + 1) + '我';
            const attributed = [...ids].filter(id => id && ownsDecision(id, spoken, message, context));
            speaker = attributed.length === 1 ? attributed[0] : undefined;
        }
        const other = speaker === context.characterId ? goal.target : speaker === goal.target ? context.characterId : undefined;
        const statusOf = text => {
            const assertion = factParts(text, speaker, other, context);
            if (assertion.negative > 1 || !assertion.forms.includes(required.forms[0])) return null;
            return assertion.negative === required.negative ? 'met' : 'blocked';
        };
        const status = statusOf(clause[0]);
        if (!status) continue;
        const excerpt = sentence.slice(Math.max(start, clause.index), Math.min(end, clause.index + clause[0].length));
        lastStatus = status;
        lastCited = statusOf(excerpt) === status;
    }
    // A clipped fragment cannot reverse the polarity or attribute another speaker's assertion to this character.
    return lastStatus ? lastCited && lastStatus === raw.status : semantic;
}

function verifiesCancellation(evidence, goal, context) {
    const message = context.current.get(evidence.messageRef), sentence = sentenceOf(evidence,message);
    const verb = cancel.exec(sentence);
    if (!verb || !cancel.test(evidence.quote) || unasserted.test(sentence)
        || /(?:未|没(?:有)?|不想|不肯|不愿|不能|不曾|无需|不必|别|勿|不|拒绝)(?:明确|真的|决定|打算)?(?:取消|撤销|撤回|作罢|作废)|(?:not|never|didn't|don't)\s+(?:cancel|call off|withdraw)/iu.test(sentence)) return false;
    const prefix = sentence.slice(0,verb.index);
    const quoted = /[“「『"]([^”」』"]*)$/u.exec(prefix);
    const attributedPrefix = quoted && !quoted[1].trim() ? prefix + '我' : prefix;
    if (!ownsDecision(context.characterId, attributedPrefix, message, context)) return false;
    // A quoted appointment can be identified by its actual wording. A bare “cancelled”
    // or a reused time shared by another plan is insufficient.
    const object = sentence.slice(verb.index+verb[0].length).replace(/^[了\s]*/u,'')
        .replace(/[。！!」”"'，,].*$/u,'').replace(/^(?:之前|原定|原来|先前|这次|那个|这场|这趟|今天的|the)\s*/iu,'')
        .replace(/(?:的)?(?:约定|预约|安排|计划|约会|行程|约)$/u,'').trim();
    if (object.length < 2) return false;
    const mentionsAppointment = prior => {
        const source = prior.lastAction?.quote;
        if (!source) return false;
        if (source.includes(object)) return true;
        for (const condition of prior.lastAction.plan?.conditions ?? []) {
            if (condition.kind !== 'time' || !object.includes(condition.quote)) continue;
            const activity = object.replace(condition.quote,'').replace(/^(?:今天|明天|原定|原本|的|\s)+/u,'');
            if (!activity || (activity.length >= 2 && source.includes(activity))) return true;
        }
        return [prior.description, prior.goalCriterion?.quote].some(name => name?.length > 1 && object === name);
    };
    return mentionsAppointment(goal) && !context.existingDesires.some(other =>
        other.characterId === goal.characterId && other.id !== goal.id && mentionsAppointment(other));
}

export function normalizeDesireOpportunity(result, raw, context) {
    if (context.desireOpportunityPlanVersion !== 1) return;
    const evidence = result.responseEvidence;
    if (evidence && waitingAction(result,evidence,context.current.get(evidence.messageRef))) {
        result.opportunityPlan = normalizeOpportunityPlan(raw.opportunityPlan,evidence.quote);
        if (!result.opportunityPlan) context.report('unresolved-desire-opportunity-plan');
    } else if (Object.hasOwn(raw,'opportunityPlan')) context.report('unverified-desire-opportunity-action');
    if (raw.conditionUpdates === undefined && raw.cancelOpportunity === undefined) return;
    const goal = context.existingDesires.find(item => item.characterId === context.characterId && item.id === result.id);
    const active = candidate => goal?.lastAction?.quote && goal.lastActionRef && candidate?.actionRef === goal.lastActionRef
        && !goal.opportunityClosed && !goal.lastAction.cancelled && !goal.lastAction.plan?.opened;
    if (raw.conditionUpdates !== undefined) {
        if (!Array.isArray(raw.conditionUpdates)) context.report('invalid-desire-condition-updates');
        else for (const candidate of raw.conditionUpdates) {
            const proof = active(candidate) && exactEvidence(candidate,context);
            if (proof && verifiesCondition(candidate,proof,goal,context)) {
                (result.conditionUpdates ??= []).push({ actionRef:goal.lastActionRef, conditionQuote:candidate.conditionQuote,
                    status:candidate.status, ...proof });
            } else context.report('unverified-desire-condition-update');
        }
    }
    if (raw.cancelOpportunity !== undefined) {
        const proof = active(raw.cancelOpportunity) && exactEvidence(raw.cancelOpportunity,context);
        if (proof && (desireDecision(raw.cancelOpportunity, 'appointment', proof, goal, context)
            ?? verifiesCancellation(proof,goal,context))) result.cancelOpportunity = { actionRef:goal.lastActionRef, ...proof };
        else context.report('unverified-desire-opportunity-cancellation');
    }
}
