import { confirmsNarrativeGoal, namesScoreThreshold } from '../domain/desire/fulfillment.js';
import { ownerNames } from './response-evidence.js';

export function markGoalOutcome(result, record, characterId, context) {
    if (!(context.desireGoalVersion >= 2) || result.outcome?.status !== 'success' || record.outcome.scope === 'step') return;
    const goal = result.id ? context.existingDesires.find(item => item.id === result.id && item.characterId === characterId)
        : { ...result, characterId, anchorQuote:result.quote };
    const evidence = result.outcome;
    const message = context.current.get(evidence.messageRef);
    if (!goal || !message) return;
    const keys = context.ledgerEntries.filter(entry => entry.characterId === characterId && entry.targetId === goal.target)
        .map(entry => entry.key).filter(key => typeof key === 'string' && key);
    if (namesScoreThreshold(goal.goalCriterion?.quote,keys)) {
        if (record.outcome.scope === 'goal') {
            delete result.outcome;
            context.report('desire-goal-awaits-author-reading');
        }
        return;
    }
    const before = message.text.slice(0,evidence.passageStart).split(/[。！？!?；;\n]/u).at(-1);
    const after = /[。！？!?；;\n]$/u.test(evidence.quote) ? '' : message.text.slice(evidence.passageEnd).split(/[。！？!?；;\n]/u)[0];
    const sentence = before + evidence.quote + after;
    const ids = new Set([...context.roles, ...context.knownTargets].map(item => item.characterId));
    ids.add(context.currentUserId);
    ids.delete(characterId);
    ids.delete(goal.target);
    const claim = record.outcome.scope === undefined ? {scope:'goal',criterionQuote:goal.goalCriterion?.quote}
        : {...record.outcome,nominated:record.outcome.scope === 'goal'};
    const proven = context.acceptsDesireActor(characterId,evidence) && confirmsNarrativeGoal(goal, evidence, claim, sentence, {
        actorNames:ownerNames(characterId,context), targetNames:goal.target ? ownerNames(goal.target,context) : [],
        otherNames:[...ids].filter(Boolean).flatMap(id => ownerNames(id,context)), speakerId:message.speakerId, isUser:message.isUser,
    });
    if (proven) result.outcome = { ...evidence, scope:'goal', criterionQuote:goal.goalCriterion.quote };
    else if (record.outcome.scope === 'goal') {
        delete result.outcome;
        context.report('unverified-whole-desire-outcome');
    }
}
