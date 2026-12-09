import { nonempty, ownerNames } from './response-evidence.js';

export const DESIRE_DECISION_GUIDE = '优先按原文含义识别决定。abandon、cancelOpportunity、明确拒绝的 failure outcome、克制的 silenceEvidence（或 responseEvidence）可附 decisionBasis:{scope,actuality,actorId,actorQuote?,priorQuote,subjectQuote,decisionQuote,reason}。scope 依次为 wholeGoal、appointment、thisRequest、thisAction；actuality 用 asserted 表示已经作出。引用含必要上下文、限定与说话人的完整连续原句。actorId 是真正作决定的人（拒绝时为被请求的对象）；actorQuote 从引文抄录归属该人的姓名，第一人称独自发言可省略。priorQuote 抄录该欲望在名册中的具体目标原文；撤约抄 lastActionQuote 的可区别约定，拒绝抄本次或上次请求。subjectQuote 逐字取本楼指向同一事项的部分，可以与旧话措辞完全不同；decisionQuote 抄实际发生的决定/表现；reason 解释这两段如何指向同一件事，以及决定的范围。放下整个目标与换方法、暂缓区分；撤约限当次安排；拒绝须是被请求方实际表达不接受本次请求；沉默克制还需 startedQuote 与 decisionQuote 分别引已经开始的动作和主动收住它的表现。没有证据不要提名；反问、否定、猜测、转述他人愿望、单纯缺席都不能替当事人作决定。';

const sentenceEnd = /[。！？.!?；;\n]/u;
const endWithClosers = /[。！？.!?；;\n][”」』"'）)\s]*$/u;
const contrary = /如果|假如|万一|假设|也许|或许|是否|听说|假装|开玩笑|莫非|并未决定|尚未决定|还没决定|\b(?:if|unless|might|maybe|whether|pretend(?:ed)?|reportedly)\b/iu;
const negatedDecision = /(?:没(?:有)?|并未|绝不|并非|从未|不想|不会|不肯|不曾)(?:决定|真的|明确|打算|当面)?(?:放弃|取消|撤回|拒绝|放下|打消)|\b(?:did not|didn't|never)\s+(?:give up|abandon|drop|cancel|refuse|reject)\b/iu;
const pauseOnly = /暂时|暂缓|今天先|改天再|之后再|以后再(?:查|说|问)|换个(?:方法|办法)|\b(?:temporarily|for (?:now|today)|try another way)\b/iu;
const unique = (text, part) => nonempty(part) && typeof text === 'string'
    && text.includes(part) && text.indexOf(part) === text.lastIndexOf(part);

function completePassage(evidence, message) {
    const before = message.text.slice(0, evidence.passageStart).trimEnd();
    const after = message.text.slice(evidence.passageEnd).trimStart();
    return (!before || endWithClosers.test(before) || message.text[evidence.passageStart - 1] === '\n')
        && (!after || endWithClosers.test(evidence.quote) || sentenceEnd.test(after[0]));
}

function bindsActor(basis, evidence, message, expected, context) {
    const quoted = basis.actorQuote;
    const names = ownerNames(expected, context);
    const ids = new Set([context.currentUserId, ...context.roles.map(role => role.characterId),
        ...context.knownTargets.map(role => role.characterId)]);
    ids.delete(expected);
    const otherNames = [...ids].filter(Boolean).flatMap(id => ownerNames(id, context));
    const at = evidence.quote.indexOf(basis.decisionQuote);
    const before = evidence.quote.slice(0, at);
    const lead = before.split(sentenceEnd).at(-1);
    const decisionStart = basis.decisionQuote.trimStart();
    if (otherNames.some(name => decisionStart.startsWith(name) || lead.trimEnd().endsWith(name))) return false;
    if (!quoted) {
        const speaker = message.isUser ? context.currentUserId : message.speakerId;
        return speaker === expected && !otherNames.some(name => (lead + basis.decisionQuote).includes(name));
    }
    if (!names.includes(quoted) || !evidence.quote.includes(quoted)) return false;
    // An unrelated named subject elsewhere in the passage cannot authorize a
    // decision. In multiple voices the name must belong to this utterance.
    if (otherNames.some(name => evidence.quote.includes(name))) {
        const unit = lead + basis.decisionQuote;
        const ownerAt = unit.indexOf(quoted);
        if (ownerAt < 0 || otherNames.some(name => unit.slice(ownerAt + quoted.length).includes(name)
            && unit.indexOf(name, ownerAt + quoted.length) < lead.length)) return false;
    }
    return true;
}

function anchors(goal, scope, attempt) {
    if (scope === 'appointment') return [goal.lastAction?.quote];
    if (scope === 'thisRequest') return [attempt?.quote, goal.lastAction?.quote];
    return [goal.description, goal.anchorQuote, goal.goalCriterion?.quote];
}

/** true = grounded semantic judgement; false = contradictory evidence;
 * undefined = insufficient semantic detail, permit the independent legacy reader. */
export function desireDecision(raw, scope, evidence, goal, context, attempt) {
    const basis = raw?.decisionBasis;
    if (basis == null) return undefined;
    if (typeof basis !== 'object' || !goal) return false;
    if (basis.actuality !== undefined && basis.actuality !== 'asserted') return false;
    if (basis.scope !== undefined && basis.scope !== scope) return false;
    const expected = scope === 'thisRequest' ? goal.target : goal.characterId;
    if (!expected || (basis.actorId !== undefined && basis.actorId !== expected)) return false;
    if (![basis.actorId, basis.actuality, basis.scope, basis.priorQuote, basis.subjectQuote,
        basis.decisionQuote, basis.reason].every(nonempty)) return undefined;
    const message = context.current.get(evidence.messageRef);
    if (!message || !completePassage(evidence, message) || !unique(evidence.quote, basis.decisionQuote)
        || !evidence.quote.includes(basis.subjectQuote) || !bindsActor(basis, evidence, message, expected, context)) return false;
    const head = evidence.quote.slice(0, evidence.quote.indexOf(basis.decisionQuote)).split(sentenceEnd).at(-1);
    const assertion = head + basis.decisionQuote;
    if (contrary.test(assertion) || negatedDecision.test(assertion) || /[?？]/u.test(assertion)
        || (scope === 'wholeGoal' && pauseOnly.test(assertion))) return false;
    if (basis.reason.trim() === basis.decisionQuote.trim() || basis.reason.trim() === basis.priorQuote.trim()) return undefined;
    if (!anchors(goal, scope, attempt).some(text => text?.includes(basis.priorQuote))) return false;
    const siblings = context.existingDesires.filter(other => other.characterId === goal.characterId && other.id !== goal.id);
    if (siblings.some(other => anchors(other, scope).some(text => text?.includes(basis.priorQuote))
        || (other.description && evidence.quote.includes(other.description) && !evidence.quote.includes(basis.priorQuote)))) return false;
    if (scope === 'thisAction') {
        if (!nonempty(basis.startedQuote)) return undefined;
        const start = evidence.quote.indexOf(basis.startedQuote);
        if (!unique(evidence.quote, basis.startedQuote) || start + basis.startedQuote.length > evidence.quote.indexOf(basis.decisionQuote)) return false;
    }
    return true;
}
