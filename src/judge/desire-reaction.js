import { emotionRootId } from '../domain/emotion/roots.js';
import { exactEvidence, nonempty, ownerNames } from './response-evidence.js';

export const DESIRE_REACTION_GUIDE = '欲望行动或结果有可核对的主观反应时，可在该欲望的 reactions 数组给 {phase:"action"|"outcome",rootId,operation:"stimulus"|"repair",strength:0–100整数,goalMeaning,causeQuote,messageRef,quote,actorQuote?}。goalMeaning 写这次进展对这个具体愿望意味着什么；causeQuote 逐字取自对应行动或结果依据，quote 逐字引本楼中该角色实际感受或可归属的表现。多人同句时，actorQuote 从 quote 截取只含该角色姓名及其反应的短句；代词归属不清则省略。修复已有情绪可用 sourceId 指明确实被缓解的既有来源。可以同时出现不同感受。求证成功只代表得到答案，答案意味着什么、角色是否有情绪，以当事人的表现为准。情绪模块已经覆盖同一反应时无需重复提名。无可归属的新感受时省略 reactions。';

function attributedReaction(characterId, row, evidence, context) {
    const message = context.current.get(evidence.messageRef);
    const names = ownerNames(characterId, context);
    const otherIds = new Set([...context.roles, ...context.knownTargets].map(role => role.characterId));
    otherIds.add(context.currentUserId);
    otherIds.delete(characterId);
    const otherNames = [...otherIds].filter(Boolean).flatMap(id => ownerNames(id, context));
    if (row.actorQuote !== undefined) {
        return nonempty(row.actorQuote) && evidence.quote.includes(row.actorQuote)
            && names.some(name => row.actorQuote.includes(name) && row.actorQuote.trim() !== name)
            && !otherNames.some(name => row.actorQuote.includes(name));
    }
    const otherNamed = otherNames.some(name => evidence.quote.includes(name));
    if (message.speakerId === characterId && !message.isUser && !otherNamed) return true;
    return !otherNamed && names.some(name => evidence.quote.includes(name));
}

export const DESIRE_MOTIVE_GUIDE = '当原文说明某个情绪如何改变本人对当前具体目标的意愿，在 desires 或 inferredCandidates 的这一项附 emotionMotive:{rootId,direction,scope:"goal",actuality:"asserted",meaning,emotionEvidence:{messageRef,quote},messageRef,quote,intentQuote,actorQuote?}。emotionEvidence 定位本楼该情绪观察。quote 给本人意愿变化的原文，intentQuote 引其中说明更想或不再那么想实现该目标的部分。meaning 写明关联的是哪个目标以及原因。评估实际变化，不按情绪或欲望类别猜方向。只有决定暂时克制、未行动、旁观他人、猜想或只报告情绪时省略。宽慰的 reactions 再附 concern:{rootId,sourceId,messageRef,quote} 指向该角色本轮实际减轻的同一恐惧或焦虑来源的修复引句。';

export function normalizeEmotionMotive(row, characterId, context) {
    if (row == null) return null;
    const rootId = emotionRootId(row.rootId);
    if (!rootId || ![1,-1].includes(row.direction) || row.scope !== 'goal' || row.actuality !== 'asserted'
        || !nonempty(row.meaning) || !nonempty(row.intentQuote) || !nonempty(row.quote) || !row.quote.includes(row.intentQuote)) {
        return context.report('unverified-desire-emotion-motive');
    }
    const emotion = exactEvidence(row.emotionEvidence, context);
    const intent = exactEvidence(row, context);
    if (!emotion || !intent || emotion.quote.trim() === row.intentQuote.trim()
        || !attributedReaction(characterId, row, intent, context)) return context.report('unverified-desire-emotion-motive');
    return { rootId, direction: row.direction, emotion, intent, meaning: row.meaning };
}

/** Presence of a reactions array on an accepted event distinguishes current readings from old saved observations. */
export function normalizeDesireReactions(result, record, characterId, context) {
    const action = result.response === 'none' ? result.silenceEvidence : result.responseEvidence;
    const outcome = result.outcome;
    if (action) action.reactions = [];
    if (outcome) outcome.reactions = [];
    if (record.reactions === undefined) return;
    if (!Array.isArray(record.reactions)) {
        context.report('invalid-desire-reaction');
        return;
    }
    for (const row of record.reactions) {
        const parent = row?.phase === 'action' ? action : row?.phase === 'outcome' ? outcome : null;
        const rootId = emotionRootId(row?.rootId);
        if (!parent || !nonempty(row.causeQuote) || !parent.quote.includes(row.causeQuote) || !nonempty(row.goalMeaning)
            || !rootId || !['stimulus', 'repair'].includes(row.operation) || !Number.isInteger(row.strength)
            || row.strength < 0 || row.strength > 100 || (row.sourceId !== undefined && !nonempty(row.sourceId))) {
            context.report('invalid-desire-reaction');
            continue;
        }
        const evidence = exactEvidence(row, context);
        if (!evidence) continue;
        const refs = [...context.current.keys()];
        if (evidence.quote.trim() === row.causeQuote.trim() || refs.indexOf(evidence.messageRef) < refs.indexOf(parent.messageRef)
            || (evidence.messageRef === parent.messageRef && evidence.passageEnd <= parent.passageStart)) {
            context.report('unverified-desire-reaction');
            continue;
        }
        if (!attributedReaction(characterId, row, evidence, context)) {
            context.report('unverified-desire-reaction-actor');
            continue;
        }
        let concern;
        if (rootId === 'relief' && row.operation === 'stimulus') {
            const kind = emotionRootId(row.concern?.rootId);
            const proof = row.concern && exactEvidence(row.concern, context);
            if (!['fear', 'anxiety'].includes(kind) || !nonempty(row.concern?.sourceId) || !proof) {
                context.report('unverified-relief-concern');
                continue;
            }
            concern = { rootId: kind, sourceId: row.concern.sourceId, ...proof };
        }
        parent.reactions.push({ rootId, operation: row.operation, strength: row.strength, ...evidence, ...(concern && { concern }),
            ...(row.operation === 'repair' && row.sourceId && { sourceId: row.sourceId }) });
    }
}
