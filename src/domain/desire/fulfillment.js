import { passageEvidenceId } from '../history/digest.js';
import { parseAuthorNumber } from '../author-number.js';

const ongoing = /一生|一辈子|一直|永久|永远|长久|每天|时时|持续|维持|保持|长期(?:相处|陪|守|关心|支持)|留在.{0,12}身边|\b(?:always|forever|continually|maintain|ongoing|keep .+ company)\b/iu;
const tentative = /如果|假如|希望|想要|打算|决定要|准备|计划|尝试|考虑|争取|要不要|是否|也许|尚未|还没|没能|没有|并未|不能|不会|不曾|并非|听说|据说|梦见|假装|声称|谎称|想象|预演|谣言|误以为|误传|是假|是谎|差点|险些|[?？]|\b(?:if|might|would|wanted|hopes?|planning|not|never|pretend(?:ed)?)\b/iu;
const realized = /已经|现已|终于|确已|完成了|达成了|成功|正式|了(?:[。！!，,」”\s]|$)|\b(?:completed|achieved|finished|successfully|has now|have now)\b/iu;
const compact = text => text.normalize('NFKC').toLowerCase().replace(/(?:已经|现已|终于|确已|正式|成功地?|确实|了|[\s\p{P}])/gu, '');

// Normalize a few common equivalents, but preserve the object, quantities,
// deadlines and other qualifications when a result reorders the goal phrase.
const verbs = [
    ['归还', /归还|交还给?|交回给?|还给|送还给?|退还给?/gu],
    ['办结', /办理完毕|办理完成|办好了?|办妥|办结|办完/gu],
    ['领取', /领取|领到|领回|取回|取到/gu],
    ['送达', /送达|送到|送抵/gu],
    ['陪同', /陪同|陪伴|陪着|陪/gu],
    ['分手', /分手|分了手|结束恋爱关系/gu],
];

function concepts(text, people) {
    let value = text.normalize('NFKC').toLowerCase();
    for (const name of people.filter(Boolean).sort((a,b) => b.length - a.length)) value = value.replaceAll(name.toLowerCase(), ' ');
    for (const [word, pattern] of verbs) value = value.replace(pattern, ' ' + word + ' ');
    // Never discard qualifiers such as time, place, quantity or negation.
    return value.replace(/已经|现已|终于|确已|正式|成功地?|确实|一起|共同|把|将|给|和|去|着|了|她|他|我|你|的|[，。！？,.!?\s]+/gu, ' ')
        .trim().split(/\s+/u).filter(Boolean);
}

function entireResult(purpose, proof, people, nominated) {
    const exact = compact(purpose);
    if (exact.length >= 2 && compact(proof).includes(exact)) return true;
    if (!nominated) return false;
    const needs = concepts(purpose, people), found = concepts(proof, people);
    const action = needs.some(token => verbs.some(([verb]) => verb === token));
    return action && needs.length > 1 && needs.every(part => found.some(text => text.includes(part)));
}

/** Permanent closure needs the whole registered criterion and a verified, actual result for its owner. */
export function confirmsNarrativeGoal(goal, outcome, raw, sentence, { actorNames, targetNames, otherNames, speakerId, isUser }) {
    const criterion = goal?.goalCriterion?.quote;
    if (outcome?.status !== 'success' || raw?.scope !== 'goal' || !criterion || raw.criterionQuote !== criterion
        || !goal.anchorQuote?.includes(criterion) || ongoing.test(criterion) || tentative.test(sentence)
        || (/陪/u.test(criterion) && !/(?:去|到|办|领|取|送|看完|一趟|一次|结束|完毕|\d+\s*(?:分钟|小时|天))/u.test(criterion))
        || !realized.test(outcome.quote) || (goal.target && !targetNames.some(name => sentence.includes(name)))
        || otherNames.some(name => sentence.includes(name))) return false;
    if (!actorNames.some(name => sentence.includes(name))
        && (speakerId !== goal.characterId || isUser || !/(?:^|[「“"：:\s])(?:我们?|I\b)/iu.test(sentence))) return false;
    if (targetNames.some(name => sentence.includes(name)) && actorNames.some(name => sentence.includes(name))) {
        const targetAt = Math.min(...targetNames.map(name => sentence.indexOf(name)).filter(i => i >= 0));
        const actorAt = Math.min(...actorNames.map(name => sentence.indexOf(name)).filter(i => i >= 0));
        if (targetAt < actorAt && !/(?:和|与|同|跟)\s*$/u.test(sentence.slice(targetAt,actorAt))) return false;
    }
    const owner = actorNames.find(name => criterion.startsWith(name));
    const purpose = owner ? criterion.slice(owner.length) : criterion;
    return entireResult(purpose.replace(/^(?:(?:我|他|她)?(?:想要|希望|打算|想)|要)/u, ''), outcome.quote,
        [...actorNames, ...targetNames], raw.nominated === true);
}

const threshold = /^(提高到|提高至|提升到|提升至|刷到|刷至|刷满|提高为|达到|至少|不低于|不小于|>=|≥|超过|高于|>|降到|降至|降低到|降低至|最多|不超过|<=|≤|低于|少于|<|恰好|正好|等于|=|到|至)\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*(%)?$/u;
export function namesScoreThreshold(criterion, definedKeys) {
    if (typeof criterion !== 'string') return false;
    const normalized = criterion.normalize('NFKC').trim().replace(/[。！!」”]$/u,'');
    // A player's stated meter or a registered author key is read at the
    // source. Model-generated narrative alone cannot supply its score.
    const keys = [...definedKeys,'值','好感度','分数','积分','点数'];
    return keys.some(key => {
        const at = key && normalized.lastIndexOf(key);
        return Number.isInteger(at) && at >= 0 && threshold.test(normalized.slice(at + key.length).trim());
    });
}
function meets(actual, operator, required) {
    if (['恰好','正好','等于','='].includes(operator)) return actual === required;
    if (['超过','高于','>'].includes(operator)) return actual > required;
    if (['低于','少于','<'].includes(operator)) return actual < required;
    if (['最多','不超过','降到','降至','降低到','降低至','<=','≤'].includes(operator)) return actual <= required;
    return actual >= required;
}

/** A registered author cell can settle only the metric explicitly named in the original criterion. */
export function authorGoalResult(desire, frame) {
    const { authorStatus, characterId, currentUserId, currentUserName, locateEvidence } = frame;
    const criterion = desire.goalCriterion?.quote;
    if (!criterion || !desire.anchorQuote?.includes(criterion) || !currentUserId || desire.target !== currentUserId
        || authorStatus?.characterId !== characterId || authorStatus.targetId !== currentUserId) return null;
    const text = criterion.normalize('NFKC').trim().replace(/[。！!」”]$/u, '');
    const verified = [];
    for (const row of authorStatus.readings ?? []) {
        if (!row.key || !row.rawText || !row.sourceId || (row.origin && row.origin !== 'current')) continue;
        const key = row.key.normalize('NFKC').replace(/\s*:\s*$/u, '');
        if (!key) continue;
        const index = text.indexOf(key);
        if (index < 0 || index !== text.lastIndexOf(key)) continue;
        const owner = text.slice(0,index).replace(/^(?:我|他|她)?(?:打算|希望|想要|想)?(?:把|让|使|刷|提升|提高|降低)?/u,'').trim();
        const indexInCard = /^material:(\d+)$/u.exec(desire.goalOrigin);
        const material = frame.roleMaterials ?? [];
        const cardContains = indexInCard ? material[Number(indexInCard[1])]?.includes(desire.anchorQuote)
            : material.filter(entry => typeof entry === 'string' && entry.includes(desire.anchorQuote)).length === 1;
        const cardPlayer = cardContains && /^(?:user|\{\{\s*user\s*\}\})(?:的)?$/iu.test(owner);
        if (owner && !cardPlayer && ![currentUserName, currentUserName && currentUserName + '的','你的'].includes(owner)) continue;
        const limit = threshold.exec(text.slice(index + key.length).trim());
        const reading = parseAuthorNumber(row.rawText);
        if (!limit || !reading) continue;
        const wantsPercentage = limit[3] === '%';
        if (reading.denominator === undefined && (reading.unit ?? row.unit) !== limit[3]) continue;
        // A points goal uses the numerator; a percentage goal uses the author's scale.
        const fractionPercentage = reading.denominator !== undefined && wantsPercentage;
        const actual = fractionPercentage ? reading.value * 100 : reading.value;
        const required = Number(limit[2]) * (fractionPercentage ? reading.denominator : 1);
        if (!Number.isFinite(actual) || !Number.isFinite(required) || !meets(actual,limit[1],required)) continue;
        const location = locateEvidence(row);
        if (!location || location.message.speakerId !== characterId || location.message.isUser
            || passageEvidenceId(location.message, characterId, location.offset, location.offset + row.quote.length) !== row.evidenceId) continue;
        verified.push({ source:'author', characterId, targetId:currentUserId, key:row.key,
            sourceId:row.sourceId, rawText:row.rawText, criterionQuote:criterion, messageRef:row.messageRef,
            quote:row.quote, evidenceId:row.evidenceId });
    }
    return verified.length === 1 ? verified[0] : null;
}

export function repeatsFulfilledGoal(record, claim) {
    if (record.lifecycle !== 'fulfilled' || record.target !== (claim.target ?? '')) return false;
    const criterion = record.goalCriterion?.quote;
    const after = record.goalCriterion?.afterwardQuote;
    const claimed = claim.goalCriterion?.quote ?? claim.type;
    if (after && claimed && after.includes(claimed) && record.anchorQuote?.includes(claim.quote)
        && !record.anchorQuote.replaceAll(after,'').includes(claimed)) return true;
    if (!criterion || (claim.goalCriterion?.quote && claim.goalCriterion.quote !== criterion)) return false;
    return [record.anchorQuote,record.fulfillmentEvidence?.quote].some(text => text && text === claim.quote)
        || (claim.goalOrigin && claim.goalOrigin === record.goalOrigin && claim.goalCriterion?.quote === criterion);
}
