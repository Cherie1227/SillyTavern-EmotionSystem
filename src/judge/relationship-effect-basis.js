import { sha256 } from '../domain/history/digest.js';
import { exactEvidence, isRecord, nonempty, ownerNames, withinEvidenceExcerpt } from './response-evidence.js';

export const RELATIONSHIP_EFFECT_GUIDE = [
    'relationshipFacts 是已经结算的关系事实。叙述本楼动作前，对照双方、具体经过、发生时点与后果。同一事实重述时填 basis.repeatedEvidenceRef 为原 evidenceId；若是另一件有独立发生依据的行为，或旧事引起本轮新反应，仅提名本次新增的动作或反应，并引用本轮原文。重复事实不能作为它自身的独立佐证。',
    '本轮关系 effects 按行为在具体情境中的含义判定，各种语言、物件和行为都可作为证据。每项主引文 E 抄完整连续原句，可连引上下句。给 basis:{owner,target,fact,indicator,reason,observed:true}。owner 和 target 抄能对应名册的角色称谓和当前玩家称谓；fact 抄本轮已发生、能辨明两人关系方向的完整事实分句；indicator 从 fact 抄具体态度、行为或回应；reason 解释这如何支持该角色对玩家的该字段和方向。可连引紧邻的具名叙述以消解指代。仅同场、态度针对物品或第三人、玩笑、假设、转述、行动尚未得到角色回应、重复回忆旧事均不足。strength 依证据在 0–100 内取值。',
    '逐维区分长期态度与一时反应。好感随真实偏爱或反感而变；信任取决于是否还愿托付；尊重看对能力、原则与边界的判断；依恋看实际的依靠方式；紧张看当前仍有的戒备或有据的放松；积怨看具体伤害是否还记在该玩家身上。跳时延续先前的日常，不虚构见面次数或分开。分离、道歉、履约和冲突各自只影响原文明确改变的维度。把正在发生的进展和当前反应与重复叙述分清；重复旧事件本身设置 observed:false。',
    '明确态度改变才在 basis.shift 抄改变措辞；有相关的现实反应或后果，在 basis.reaction 抄区别于起因的完整分句；关系判断真正转折在 basis.judgement 抄完整分句，实质不可逆的后果在 basis.irreversible 抄完整分句。分句来自同一主引文、同一事件且只涉及所报维度。若是发言者亲历的直接行动，可在 basis.directWitness 填写其与讲述者身份一致的原名称谓；转述和扮演旁人均省略。强度数字和 grade 本身不能证明变化。另一个独立、同方向的佐证放 corroboration，用同结构的 E、matter、basis 或名册已给的 evidenceRef。在同场佐证上补充 independence:{detail,reason}，detail 引用第二件事实独有的具体行为或后果，reason 解释它为何是另一件事。同一事实换措辞或同一结果拆成两段只算一次。',
].join('\n');

const boundary = /[\p{Sentence_Terminal}\n\r；;]/u;
const closing = /[\p{Pe}\p{Pf}"'」』]/u;
const endsInQuestion = /[?？؟][\p{Pe}\p{Pf}"'」』\s]*$/u;
const word = /[\p{L}\p{M}\p{N}_]/u;
const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
const separator = /[\p{P}\n\r]/u;
const hypotheticalOpening = /^(?:如果|要是|假如|假设|倘若|示例|例如|想象|(?:if|suppose|imagine)\b)/iu;

export function hasName(text, name) {
    if (!nonempty(name)) return false;
    let start = -1;
    while ((start = text.indexOf(name, start + 1)) !== -1) {
        const before = text[start - 1], after = text[start + name.length];
        if (unspaced.test(name) || ((!before || !word.test(before) || unspaced.test(before))
            && (!after || !word.test(after) || unspaced.test(after)))) return true;
    }
    return false;
}

export function independentRelationshipSupport(fact, other, nomination) {
    if (!other || fact.factKey === other.factKey || fact.evidenceId === other.evidenceId
        || fact.matter === other.matter || fact.quote.includes(other.quote) || other.quote.includes(fact.quote)) return null;
    if (fact.messageRef === other.messageRef && fact.passageStart < other.passageEnd
        && other.passageStart < fact.passageEnd) return null;
    if ((fact.sourceId && other.sourceId && fact.sourceId !== other.sourceId)
        || (fact.sceneId && other.sceneId && fact.sceneId !== other.sceneId)) return other;
    const comparison = nomination.independence;
    if (!isRecord(comparison) || !nonempty(comparison.reason) || !uniqueSpan(nomination.basis?.fact ?? other.quote, comparison.detail)
        || fact.quote.includes(comparison.detail)) return null;
    return { ...other, independentOf: fact.factKey };
}

// Preserve modifiers and attribution around the nomination, including trailing denials.
function completePassage(text, start, end) {
    let left = start - 1;
    while (left >= 0 && ((!boundary.test(text[left]) && /\s/u.test(text[left])) || closing.test(text[left]))) left--;
    let right = end - 1;
    while (right >= start && (/\s/u.test(text[right]) || closing.test(text[right]))) right--;
    return (left < 0 || boundary.test(text[left]))
        && (end === text.length || boundary.test(text[right]) || boundary.test(text[end]));
}

function uniqueSpan(quote, part) {
    if (typeof quote !== 'string' || !nonempty(part) || !/[\p{L}\p{N}\p{S}]/u.test(part)) return null;
    const start = quote.indexOf(part);
    return start >= 0 && quote.indexOf(part, start + 1) === -1 ? { start, end: start + part.length } : null;
}

function completeClause(quote, span) {
    const before = quote.slice(0, span.start).trimEnd();
    const body = quote.slice(span.start, span.end).trimEnd();
    const after = quote.slice(span.end).trimStart();
    return (!before || separator.test(before.at(-1))) &&
        (!after || separator.test(after[0]) || separator.test(body.at(-1)));
}

function nearbySentences(quote, span) {
    let start = span.start, end = span.end;
    while (start && !boundary.test(quote[start - 1])) start--;
    while (end < quote.length && !boundary.test(quote[end - 1])) end++;
    let previous = start - 1;
    while (previous >= 0 && (boundary.test(quote[previous]) || /\s/u.test(quote[previous]))) previous--;
    while (previous >= 0 && !boundary.test(quote[previous])) previous--;
    return { start, end, current: quote.slice(start, end), previous: quote.slice(previous + 1, start) };
}

// Attribution may be outside the nominated fragment, but must still come from
// the same authorized material and the immediately adjacent narration.
export function relationshipEvidenceContext(source, span, characterId, context) {
    const { text, evidence } = source;
    const start = evidence.passageStart ?? text.indexOf(evidence.quote);
    const offset = { start: start + span.start, end: start + span.end };
    const scene = nearbySentences(text, offset);
    const message = context.current.get(evidence.messageRef) ?? context.bootstrapByRef?.get(evidence.messageRef);
    const authorized = (left, right) => !message || (withinEvidenceExcerpt(message, text.slice(left, right))
        && (!context.canUsePrivateEvidence || context.canUsePrivateEvidence(characterId, message, left, right)));
    if (!authorized(scene.start, scene.end)) return null;
    const previous = authorized(scene.start - scene.previous.length, scene.end) ? scene.previous : '';
    return { ...scene, previous, span: offset };
}

function identitiesIn(context, characterId, targetId) {
    const ids = new Set([...context.roles, ...context.knownTargets].map(row => row.characterId));
    ids.delete(characterId);
    ids.delete(targetId);
    return [...ids].flatMap(id => ownerNames(id, context));
}

export function relationshipListItem(text) {
    return text.trim().replace(/^(?:[-*•]\s+)?["“「『]?/u, '').replace(/["”」』]$/u, '').trim();
}

// The role's own dossier can list the player without repeating its subject.
// A complete list item retains its attribution after the dossier is sectioned.
export function isOwnedPlayerEntry(source, characterId, targetId, context) {
    const role = context.roles.find(row => row.characterId === characterId);
    const materials = (Array.isArray(role?.materials) ? role.materials : [role?.materials]).filter(nonempty);
    const { text, evidence } = source;
    if (materials[evidence.materialIndex] !== text || /[\r\n]/u.test(evidence.quote.trim())) return false;
    const item = relationshipListItem(evidence.quote);
    if (text.trim() !== evidence.quote.trim()) {
        if (role?.baselineOnlyMaterialIndexes?.includes(evidence.materialIndex)) return false;
        const at = text.indexOf(evidence.quote);
        const start = at > 0 ? text.lastIndexOf('\n',at - 1) + 1 : 0;
        const nextLine = text.indexOf('\n',at + evidence.quote.length);
        const line = text.slice(start,nextLine < 0 ? text.length : nextLine).trimStart();
        if (!/^[-*•]\s+/u.test(line) || relationshipListItem(line) !== item) return false;
    }
    if (identitiesIn(context, characterId, targetId).some(name => hasName(item, name))) return false;
    return [...ownerNames(targetId,context),'{{user}}'].some(name =>
        item.startsWith(name) && /^\s*[,，:：、]/u.test(item.slice(name.length)));
}

/** Verify the model's cited relationship assertion without prescribing how the story phrases it. */
export function relationshipPairBasisIssue(basis, source, characterId, targetId, context, card, allowContext = false, linked) {
    if (!source || !isRecord(basis) || basis.observed !== true || !nonempty(basis.reason)) return 'assertion';
    const { text, evidence } = source;
    const { quote } = evidence;
    const start = evidence.passageStart ?? text.indexOf(quote);
    if (start < 0 || (!allowContext && !completePassage(text, start, start + quote.length))) return 'quotation';
    const event = uniqueSpan(quote, basis.fact);
    if (!event || !uniqueSpan(basis.fact, basis.indicator)
        || [basis.owner, basis.target].includes(basis.indicator)) return 'witness';
    const names = (id, macro) => [...ownerNames(id, context), ...(card ? [macro] : [])];
    if (basis.owner === basis.target || !names(characterId, '{{char}}').includes(basis.owner)
        || !names(targetId, '{{user}}').includes(basis.target)) return 'attribution';
    const scene = allowContext ? relationshipEvidenceContext(source, event, characterId, context) : nearbySentences(quote, event);
    if (!scene || !completeClause(allowContext ? text : quote, scene.span ?? event)) return 'quotation';
    const hasPair = value => names(characterId, '{{char}}').some(name => hasName(value, name))
        && names(targetId, '{{user}}').some(name => hasName(value, name));
    const others = identitiesIn(context, characterId, targetId);
    const hasOther = value => others.some(name => hasName(value, name));
    if (endsInQuestion.test(scene.current) || (!allowContext && endsInQuestion.test(quote.trimEnd()))) return 'assertion';
    if (allowContext && (hypotheticalOpening.test(basis.fact.trim()) || hypotheticalOpening.test(scene.current.trim()))) return 'assertion';
    if (hasOther(basis.fact)) return 'attribution';
    if (hasPair(basis.fact)) return null;
    if (card && isOwnedPlayerEntry(source, characterId, targetId, context) && hasName(quote, basis.target)) return null;
    if (!hasOther(scene.current) && hasPair(scene.current)) return null;
    if (!hasOther(scene.previous + scene.current) && hasPair(scene.previous + scene.current)) return null;
    if (linked && !hasOther(basis.fact) && hasPair(linked.quote) && !hasOther(linked.quote)
        && !hypotheticalOpening.test(linked.quote.trim()) && !endsInQuestion.test(linked.quote.trim())) return null;
    return 'attribution';
}

export function verifiedPairBasis(basis, source, characterId, targetId, context, card) {
    return relationshipPairBasisIssue(basis, source, characterId, targetId, context, card) === null;
}

/** The model assesses meaning. The host verifies the source, named pair, qualifiers,
 * private visibility, and the distinct passages backing any grade above daily. */
export function readOpenRelationshipFact(effect, characterId, targetId, context) {
    const basis = effect.basis;
    if (!isRecord(basis) || basis.observed !== true || !nonempty(basis.reason)
        || !ownerNames(characterId, context).includes(basis.owner)
        || !ownerNames(targetId, context).includes(basis.target) || basis.owner === basis.target) return null;
    const evidence = exactEvidence(effect, { ...context, characterId });
    if (!evidence) return null;
    const { quote, messageRef, passageStart, passageEnd } = evidence;
    const message = context.current.get(messageRef);
    if (typeof context.verifyRelationshipTarget === 'function' &&
        context.verifyRelationshipTarget({ characterId, targetId, effect, message }) !== true) return null;
    if (!completePassage(message.text, passageStart, passageEnd)) return null;
    const event = uniqueSpan(quote, basis.fact);
    const indicator = uniqueSpan(basis.fact ?? '', basis.indicator);
    if (!event || !completeClause(quote, event) || !indicator
        || basis.indicator === basis.owner || basis.indicator === basis.target) return null;
    const scene = nearbySentences(quote, event);
    const others = identitiesIn(context, characterId, targetId);
    const hasOther = text => others.some(name => hasName(text, name));
    // A pair-only contiguous fact can be isolated inside a multi-person scene.
    // When the fact uses pronouns, reject a competing referent in its immediate context.
    const namesPair = text => hasName(text, basis.owner) && hasName(text, basis.target);
    if (hasOther(basis.fact) || endsInQuestion.test(scene.current)) return null;
    if (!namesPair(basis.fact)) {
        if (hasOther(scene.current)) return null;
        if (!namesPair(scene.current) && (hasOther(scene.previous) || !namesPair(scene.previous + scene.current))) return null;
    }
    const hostTurn = message.turnId ?? message.variant?.turnId ?? sha256(message.text);
    // Alternative excerpts or model-written matter labels for the same sentence
    // resolve to one occurrence. A second request cannot mint a new fact identifier.
    const source = nearbySentences(message.text, { start: passageStart + event.start, end: passageStart + event.end });
    const factKey = sha256(JSON.stringify([messageRef, hostTurn, characterId, targetId, source.start]));
    const speakerId = message.isUser ? targetId : message.speakerId;
    const directWitness = nonempty(basis.directWitness) && [characterId, targetId].includes(speakerId)
        && ownerNames(speakerId, context).includes(basis.directWitness) && hasName(basis.fact, basis.directWitness);
    const fact = { ...evidence, factKey, factKind: 'observed', matter: effect.matter,
        position: passageStart + event.start, messageOrder: [...context.current.keys()].indexOf(messageRef),
        ...(nonempty(message.sceneId) && { sceneId: message.sceneId }),
        ...(nonempty(message.sourceId) ? { sourceId: message.sourceId } : directWitness && { sourceId: 'speaker:' + speakerId }) };
    const proof = {};
    for (const role of ['shift', 'reaction', 'judgement', 'irreversible']) {
        if (basis[role] === undefined) continue;
        const span = uniqueSpan(quote, basis[role]);
        const unit = span && nearbySentences(quote, span);
        const gradeProof = role !== 'shift';
        if (!span || [basis.owner, basis.target].includes(basis[role]) || hasOther(unit.current) || endsInQuestion.test(unit.current)
            || (gradeProof && (!completeClause(quote, span) || basis[role] === basis.fact))
            || (!gradeProof && (span.end <= event.start || span.start >= event.end))
            || (unit.start > scene.end && quote.slice(scene.end, unit.start).trim())
            || (unit.end < scene.start && quote.slice(unit.end, scene.start).trim())) {
            context.report('unverified-relationship-' + role);
            continue;
        }
        proof[role] = true;
    }
    return { fact, reading: { ...proof, open: true, direction: effect.direction } };
}
