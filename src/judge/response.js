import { readBackfill } from './personality-review.js';
import { narrowFactScope } from './personality.js';
import { usesFactIntake } from './personality-fact-guide.js';
import { readFacts } from './personality-facts.js';
import { expandPersonalityFinding } from './personality-intake.js';
import { p } from '../domain/params/index.js';
import { clamp } from '../domain/primitives/index.js';
import { emotionRootId } from '../domain/emotion/roots.js';
import { DESIRE_ROOT_CATEGORIES } from '../domain/desire/emotion-links.js';
import { desireId } from '../domain/desire/records.js';
import { goalTargetContext, reportedGoal, readGoalCorrection, solelyAfterward } from '../domain/desire/goal.js';
import { isMotionReading, isPadReading } from '../domain/realtime/scales.js';
import { readHistoricalRelationshipEvent, readRelationshipEvent, readRelationshipInitialization, reconcileRelationshipInitializations, verifyRelationshipEffect } from './relationship.js';
import { readIdentityEvidence } from './relationship-status.js';
import { readRelationshipBaseline, reconcileRelationshipBaselines } from './relationship-baselines.js';
import { readJudgeJson } from './response-json.js';
import { createDesireActorCheck } from './desire-actor.js';
import { createPrivateEvidenceCheck } from '../domain/private-evidence.js';
import { hasDeferralEvidence, hasRestraintTrace } from './desire-action.js';
import { desireDecision } from './desire-decision.js';
import { normalizeDesireOpportunity } from './desire-opportunity.js';
import { onlyProposedAction, outcomeEvidenceIssue, refusalFromTarget } from './desire-outcome.js';
import { normalizeDesireReactions, normalizeEmotionMotive } from './desire-reaction.js';
import { CURRENT_DESIRE_TIMING_VERSION } from '../domain/desire/deadline-timing.js';
import { elapsedObservation } from '../domain/time/index.js';
import { confirmsGoalRetirement } from './desire-goal.js';
import { markGoalOutcome } from './desire-fulfillment.js';
import { readPersonalityAnchors, reconcilePersonalityAnchors } from './personality.js';
import { readPersonalityScene } from '../domain/personality/scene.js';
import { verifiedOpening } from '../domain/desire/opportunity.js';
import { normalizeOpening } from '../domain/bootstrap-conditions.js';
import { protectGoalActions, reconcileCurrentEmotion, reconcileCurrentGoals } from './turn-fact-identity.js';
import { personalityCandidatesFor, readPersonalityReview } from './personality-candidates.js';
import { authorEvidenceSpans, overlapsAuthorReadout } from '../domain/author-evidence.js';
import {
    bootstrapMessages, createDesireTargetResolver, directedEmotionTarget, exactEvidence, hasExplicitEmotionTarget,
    indexCurrentMessages, isRecord, nonempty, ownerNames, relationshipCandidate, verifiedPersonalitySource, verifyLedgerValue, witnessedSeparation,
} from './response-evidence.js';

export const JUDGE_MODULES = Object.freeze(['emotion', 'desire', 'state', 'relationship', 'personality']);

const desireCategories = new Set(DESIRE_ROOT_CATEGORIES);
const responses = new Set(['acted', 'restrained', 'deferred', 'none', 'opportunity', 'unmet']);
const actionResponses = new Set(['acted', 'restrained', 'deferred']);
const outcomes = new Set(['success', 'failure', 'partial', 'unknown']);
const personalityCodes = p('P-PER-01');
const boundedList = value => Array.isArray(value) ? value : [];
const sign = value => value === 1 || value === -1;

function collect(value, check, report) {
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
        report('invalid-list');
        return [];
    }
    return value.map(check).filter(Boolean);
}

function strengthOf(value, report) {
    if (!Number.isFinite(value)) {
        report('invalid-strength');
        return null;
    }
    const normalized = clamp(Math.trunc(value), 0, 100);
    if (normalized !== value) report('normalized-strength');
    return normalized;
}

function normalizeEmotionalSource(source, context, kind, characterId, rootId) {
    if (!isRecord(source) || !nonempty(source.sourceId)) return context.report('invalid-emotion-source');
    const evidence = exactEvidence(source, context);
    const strength = strengthOf(source.strength, context.report);
    if (!evidence || strength === null) return null;
    if (source.occurrence === 'reaction' && !evidence.factQuote) return context.report('missing-current-reaction');
    let sourceId = source.sourceId;
    if (source.previousEvidenceId !== undefined) {
        const prior = (context.emotionSources ?? []).filter(row => row.characterId === characterId && row.rootId === rootId
            && row.evidenceId === source.previousEvidenceId && (!source.targetId || !row.targetId || row.targetId === source.targetId));
        if (prior.length !== 1) return context.report('unverified-emotion-source-reference');
        // The reference identifies an existing cause. Only a separately cited
        // present occurrence can change that cause's score on another floor.
        if (!['new', 'reaction'].includes(source.occurrence) || !evidence.factQuote) {
            return context.report('missing-current-emotion-occurrence');
        }
        sourceId = prior[0].sourceId;
    }
    const result = { sourceId, strength, ...evidence };
    if (kind === 'stimulus') {
        const relevance = source.relevance === undefined ? p('P-EMO-06') : source.relevance;
        if (!Number.isFinite(relevance)) return context.report('invalid-relevance');
        result.relevance = clamp(relevance, 0, 1);
        if (result.relevance !== relevance) context.report('normalized-relevance');
    }
    if (source.targetId !== undefined || source.targetEvidence !== undefined) {
        const targetEvidence = nonempty(source.targetId) && isRecord(source.targetEvidence)
            ? exactEvidence(source.targetEvidence, context) : null;
        if (targetEvidence?.messageRef === evidence.messageRef
            && hasExplicitEmotionTarget(source.targetId, targetEvidence, context, characterId)) {
            result.targetId = source.targetId;
            result.targetEvidence = targetEvidence;
            if (directedEmotionTarget(characterId, source.targetId, targetEvidence, context, source.targetEvidence.basis)) result.directedTarget = true;
        } else {
            context.report('unverified-emotion-target');
        }
    }
    if (kind === 'stimulus' && source.sceneEvidence !== undefined) {
        const scene = source.sceneEvidence?.kind === 'start' && exactEvidence(source.sceneEvidence, context);
        if (scene) result.sceneEvidence = { kind: 'start', ...scene };
        else context.report('unverified-emotion-scene');
    }
    if (kind === 'stimulus') {
        const tag = verifiedPersonalitySource(characterId, { sourceTag: 'nonUser', sourceBasis: source.sourceBasis }, evidence, context);
        if (tag === 'nonUser') result.sourceTag = tag;
    }
    return result;
}

function normalizeEmotion(character, context) {
    const roots = collect(character.roots, root => {
        const rootId = emotionRootId(root?.rootId);
        if (!rootId) return context.report('invalid-emotion-root');
        const stimulus = rootId === 'relief' ? []
            : collect(root.stimulus, source => normalizeEmotionalSource(source, context, 'stimulus', character.characterId, rootId), context.report);
        if (rootId === 'relief' && boundedList(root.stimulus).length) context.report('independent-relief');
        const repair = collect(root.repair, source => normalizeEmotionalSource(source, context, 'repair', character.characterId, rootId), context.report);
        return stimulus.length || repair.length ? { rootId, stimulus, repair } : null;
    }, context.report);
    const separation = character.separation && witnessedSeparation(character.characterId, character.separation, context);
    if (character.separation && !separation) context.report('unverified-separation');
    return { roots, ...(separation && { separation }) };
}

function resolveEmotionConflicts(characters, report) {
    const seen = new Map(), conflicting = new Set();
    const key = (actor, root, fact) => JSON.stringify([actor, root.rootId, fact.sourceId, fact.evidenceId]);
    for (const row of characters) {
        for (const root of row.roots) {
            for (const operation of ['stimulus', 'repair']) {
                for (const fact of root[operation]) {
                    // A shared passage can describe both a real repair and a
                    // new reaction. Require an explicit claim about the same fact.
                    if (!fact.sharedFact) continue;
                    const id = key(row.characterId, root, fact);
                    if (seen.has(id) && seen.get(id) !== operation) conflicting.add(id);
                    else seen.set(id, operation);
                }
            }
        }
    }
    if (!conflicting.size) return;
    for (const row of characters) {
        for (const root of row.roots) {
            for (const operation of ['stimulus', 'repair']) {
                root[operation] = root[operation].filter(fact => !conflicting.has(key(row.characterId, root, fact)));
            }
        }
        row.roots = row.roots.filter(root => root.stimulus.length || root.repair.length);
    }
    report('conflicting-emotion-observation');
}

function desireIdentity(record, context, kind) {
    if (!desireCategories.has(record.rootCategory) || typeof record.target !== 'string'
        || ((kind === 'candidate' || record.target.length) && !nonempty(record.target))
        || (record.rootCategory === 'giveTake' ? !sign(record.polarity) : record.polarity !== 0)) {
        return context.report(kind === 'candidate' ? 'invalid-desire-candidate' : 'invalid-new-desire');
    }
    const target = context.resolveDesireTarget(record.target);
    if (target === null) return context.report('ambiguous-desire-target');
    return { rootCategory: record.rootCategory, target, polarity: record.polarity };
}

function normalizeCandidate(record, context) {
    const rootId = emotionRootId(record?.rootId);
    if (!isRecord(record) || !rootId) return context.report('invalid-desire-candidate');
    const identity = desireIdentity(record, context, 'candidate');
    if (!identity) return null;
    const evidence = exactEvidence(record, context);
    if (!evidence) return null;
    if (!(context.desireGoalVersion >= 1)) return { ...identity, rootId, ...evidence };
    const goal = reportedGoal(record, evidence.quote, goalTargetContext(context, identity.target), context.current.get(evidence.messageRef)?.text);
    if (!goal) return context.report('missing-inferred-desire-goal');
    if (registeredGoalWithName(context, identity, goal.type)) return context.report('registered-desire-needs-id');
    const motive = normalizeEmotionMotive(record.emotionMotive, context.characterId, context);
    return { ...identity, ...goal, goalOrigin: evidence.messageRef, rootId, ...evidence, ...(motive && { emotionMotive: motive }) };
}

function registeredGoalWithName(context, identity, type) {
    return context.existingDesires.some(goal => goal.characterId === context.characterId && (goal.description === type
        || (context.evidenceIdentityVersion === 1 && goal.goalAliases?.includes(type)))
        && goal.rootCategory === identity.rootCategory && goal.target === identity.target && goal.polarity === identity.polarity);
}

function existingGoalIdentity(record, characterId, context) {
    const opening = Object.hasOwn(record, 'openingGoal');
    if (opening && Object.hasOwn(record, 'id')) return context.report('ambiguous-desire-goal');
    const names = item => [item.description,...(context.evidenceIdentityVersion===1 ? item.goalAliases??[] : [])];
    let matches = context.existingDesires.filter(item => item.characterId === characterId &&
        (opening ? item.fromOpening && names(item).includes(record.openingGoal) : !item.fromOpening && item.id === record.id));
    if (opening && matches.length>1 && context.evidenceIdentityVersion===1 && nonempty(record.goalMatch?.priorQuote)) {
        matches=matches.filter(item=>[item.goalCriterion?.quote??item.anchorQuote].some(q=>q?.includes(record.goalMatch.priorQuote)));
    }
    if (matches.length !== 1 || !nonempty(matches[0].id)) return context.report('unregistered-desire');
    const [goal] = matches;
    if (record.rootCategory !== undefined && (record.rootCategory !== goal.rootCategory
        || !desireCategories.has(record.rootCategory))) return context.report('desire-category-mismatch');
    if (context.desireGoalVersion >= 1) {
        if ((record.target !== undefined && context.resolveDesireTarget(record.target) !== goal.target)
            || (record.polarity !== undefined && record.polarity !== goal.polarity)) return context.report('desire-goal-mismatch');
        const soleSilence = record.silenceKind === 'ignored' && !record.abandon && !record.outcome && !record.driveDelta
            && !record.replySignal && !record.readinessEvidence
            && !(context.desireOpportunityPlanVersion === 1 && (record.conditionUpdates !== undefined || record.cancelOpportunity !== undefined))
            && (!record.response || record.response === 'none');
        if (!soleSilence && (!names(goal).includes(record.goalMatch?.goal) || !exactEvidence(record.goalMatch, context))) {
            return context.report('unverified-desire-goal');
        }
        const siblings = context.existingDesires.filter(item => item.characterId === characterId && item.id !== goal.id
            && item.target === goal.target && item.rootCategory === goal.rootCategory && item.polarity === goal.polarity);
        if (!soleSilence && siblings.length) {
            const prior = record.goalMatch.priorQuote;
            const bears = item => [...names(item), context.evidenceIdentityVersion===1 && item.goalCriterion?.quote || item.anchorQuote].some(text => typeof text === 'string' && text.includes(prior));
            const currentQuote = record.goalMatch.quote;
            const namesAnother = siblings.some(item => [item.description, item.anchorQuote].some(label => nonempty(label) && currentQuote.includes(label)));
            if (!nonempty(prior) || !bears(goal) || siblings.some(bears) || (namesAnother && !currentQuote.includes(prior))) {
                return context.report('ambiguous-desire-goal');
            }
        }
    }
    return { id: goal.id, ...(desireCategories.has(goal.rootCategory) && { rootCategory: goal.rootCategory }),
        ...(context.desireGoalVersion >= 1 && record.goalMatch && { goalEvidence: exactEvidence(record.goalMatch, context) }) };
}

function normalizeMeasuredEvent(record, event, context) {
    if (!isRecord(record)) return context.report('invalid-' + event);
    if (event === 'drive-delta' && !sign(record.direction)) return context.report('invalid-drive-direction');
    if (event === 'outcome' && !outcomes.has(record.status)) return context.report('invalid-outcome-status');
    const strength = strengthOf(record.strength, context.report);
    const evidence = exactEvidence(record, context);
    if (strength === null || !evidence) return null;
    return {
        ...(event === 'drive-delta' ? { direction: record.direction } : { status: record.status }),
        strength, ...evidence,
    };
}

function normalizeReplySignal(signal, characterId, desire, context) {
    if (signal?.kind === 'none') return { kind: 'none' };
    if (!isRecord(signal)) return context.report('invalid-reply-signal');
    const evidence = exactEvidence(signal, context);
    if (!evidence) return null;
    const message = context.current.get(evidence.messageRef);
    if (signal.kind === 'opportunityChange') {
        const prior = context.existingDesires.find(item => item.characterId === characterId && item.id === desire.id);
        if (prior && verifiedOpening(signal, prior, message, evidence.quote, context.currentUserId)) {
            return { kind: signal.kind, before: 'blocked', after: 'available', actionRef: prior.lastActionRef,
                conditionQuote: signal.conditionQuote, ...evidence };
        }
    }
    if (message.isUser !== true || (nonempty(message.speakerId) && message.speakerId !== context.currentUserId)) {
        return context.report('wrong-reply-source');
    }
    if (signal.kind === 'opportunityChange') {
        if (signal.before !== 'blocked' || signal.after !== 'available'
            || context.verifyOpportunityChange?.({ characterId, desire, signal, message }) !== true) {
            return context.report('unverified-opportunity-change');
        }
        return { kind: signal.kind, before: signal.before, after: signal.after, ...evidence };
    }
    const rootId = emotionRootId(signal.rootId);
    if (['newRoot', 'rootDelta'].includes(signal.kind) && rootId) {
        return { kind: signal.kind, rootId, ...evidence };
    }
    return context.report('invalid-reply-signal');
}

function acceptActionImpact(result, impact, report) {
    if (!Number.isFinite(impact)) {
        report(impact === undefined ? 'missing-action-impact' : 'invalid-action-impact');
        return;
    }
    result.responseStrength = strengthOf(impact, report);
}

function normalizeDesire(record, characterId, context) {
    if (!isRecord(record)) return context.report('invalid-desire');
    let identity;
    // Some models echo the registered purpose with both citations but omit its ID.
    // Resolve only a unique, scope-matched original. A matching label alone cannot move an action.
    if (context.evidenceIdentityVersion===1 && !Object.hasOwn(record,'id') && !Object.hasOwn(record,'openingGoal') && record.goalMatch) {
        const match=record.goalMatch, scope=desireIdentity(record,context,'explicit');
        if (!scope || !nonempty(match.priorQuote) || !exactEvidence(match,context)) return context.report('unverified-desire-goal');
        const eligible=context.existingDesires.filter(d=>d.characterId===characterId
            && d.rootCategory===scope.rootCategory && d.polarity===scope.polarity && d.target===scope.target
            && (d.goalCriterion?.quote??d.anchorQuote)?.includes(match.priorQuote));
        if(eligible.length!==1 || ![eligible[0].description,...(eligible[0].goalAliases??[])].includes(match.goal))
            return context.report('ambiguous-desire-goal');
        const prior=eligible[0];
        record={...record,...(prior.fromOpening?{openingGoal:match.goal}:{id:prior.id})};
    }
    if (Object.hasOwn(record, 'id') || Object.hasOwn(record, 'openingGoal')) {
        identity = existingGoalIdentity(record, characterId, context);
        if (!identity) return null;
    } else {
        const newIdentity = desireIdentity(record, context, 'explicit');
        if (!newIdentity) return null;
        const evidence = exactEvidence(record, context);
        if (!evidence) return null;
        const goal = context.desireGoalVersion >= 2 ? reportedGoal(record, evidence.quote,
            goalTargetContext(context, newIdentity.target), context.current.get(evidence.messageRef)?.text) :
            nonempty(record.type) && [...record.type].length <= p('P-INJ-07') ? { type: record.type } : null;
        if (!goal) return context.report('invalid-new-desire');
        if (context.desireGoalVersion >= 1 && registeredGoalWithName(context, newIdentity, goal.type)) {
            return context.report('registered-desire-needs-id');
        }
        identity = { ...newIdentity, ...goal, ...evidence,
            ...(context.desireGoalVersion >= 1 && { goalOrigin: evidence.messageRef }) };
    }
    const result = {
        ...identity,
        response: 'none',
        readiness: 0,
        silenceKind: 'none',
    };
    const previousGoal = identity.id && context.existingDesires.find(item =>
        item.characterId === characterId && item.id === identity.id);
    const goal = previousGoal || { characterId, target: identity.target, description: identity.type, anchorQuote: identity.quote };
    const motive = normalizeEmotionMotive(record.emotionMotive, characterId, context);
    if (motive) result.emotionMotive = motive;
    const restraint = (raw, evidence) => desireDecision(raw, 'thisAction', evidence, goal, context)
        ?? (context.verifyRestraint ?? hasRestraintTrace)({ characterId, desire: result, evidence,
            message: context.current.get(evidence.messageRef) });
    if (record.abandon !== undefined) {
        if (identity.id) {
            const evidence = exactEvidence(record.abandon, context);
            if (evidence && (!(context.desireGoalVersion >= 1) || confirmsGoalRetirement(record.abandon, evidence, goal, context))) {
                result.abandon = evidence;
            } else if (evidence) context.report('unverified-desire-retirement');
        } else context.report('unregistered-desire-abandonment');
    }
    if (record.driveDelta !== undefined) {
        const driveDelta = normalizeMeasuredEvent(record.driveDelta, 'drive-delta', context);
        if (driveDelta) result.driveDelta = driveDelta;
    }
    if (record.response !== undefined && record.response !== 'none') {
        if (responses.has(record.response)) {
            const evidence = exactEvidence(record.responseEvidence, context);
            if (evidence && actionResponses.has(record.response) && !context.acceptsDesireActor(characterId, evidence)) {
                context.report('wrong-desire-action-actor');
            } else if (evidence && record.response === 'acted' && onlyProposedAction(evidence, context.current.get(evidence.messageRef))) {
                context.report('unobserved-desire-action');
            } else if (evidence && record.response === 'deferred'
                && !hasDeferralEvidence(evidence, context.current.get(evidence.messageRef))) {
                context.report('unverified-desire-deferral');
                if (restraint(record.responseEvidence, evidence)) {
                    result.response = 'restrained';
                    result.responseEvidence = evidence;
                    result.reclassifiedFrom = 'deferred';
                    context.report('missing-action-impact');
                }
            } else if (evidence) {
                result.response = record.response;
                result.responseEvidence = evidence;
                if (actionResponses.has(result.response)) acceptActionImpact(result, record.actionImpact, context.report);
            }
        } else context.report('invalid-desire-response');
    }
    if (record.outcome !== undefined) {
        const outcome = normalizeMeasuredEvent(record.outcome, 'outcome', context);
        if (outcome) {
            const goalName = result.type ?? previousGoal?.description ?? '';
            const version = context.desireTimingOverrides?.[characterId] ?? context.desireTimingVersion;
            const attempt = result.response === 'acted' && Number.isFinite(result.responseStrength) ? result.responseEvidence : null;
            const inOrder = attempt && (attempt.messageRef === outcome.messageRef
                ? attempt.passageEnd <= outcome.passageStart
                : [...context.current.keys()].indexOf(attempt.messageRef) < [...context.current.keys()].indexOf(outcome.messageRef));
            const semanticRefusal = outcome.status === 'failure' && desireDecision(record.outcome, 'thisRequest', outcome,
                goal, context, inOrder ? attempt : null);
            const issue = !semanticRefusal && outcomeEvidenceIssue(outcome, context.current.get(outcome.messageRef), goalName, {
                requireResult: version === CURRENT_DESIRE_TIMING_VERSION,
                attempt,
                previousAction: previousGoal?.lastActionRef && !previousGoal.opportunityClosed,
            });
            const prior = previousGoal?.lastOutcome;
            const claim = record.outcome.additionalConsequence;
            const repeated = !inOrder && prior?.status === outcome.status && ['partial', 'failure', 'success'].includes(outcome.status);
            const additional = nonempty(claim?.priorQuote) && prior?.quote?.includes(claim.priorQuote)
                && nonempty(claim.changeQuote) && outcome.quote.includes(claim.changeQuote)
                && !prior.quote.includes(claim.changeQuote) && nonempty(claim.reason) && claim.reason !== claim.changeQuote;
            if (issue) context.report(issue);
            else if (repeated && !additional) context.report('unchanged-desire-outcome');
            else {
                if (outcome.status === 'failure') outcome.decisionRefused = semanticRefusal ?? refusalFromTarget(outcome, goal.target, context);
                result.outcome = outcome;
            }
        }
    }
    if (Number.isFinite(record.readiness)) {
        const evidence = exactEvidence(record.readinessEvidence, context);
        if (evidence) {
            result.readiness = clamp(record.readiness, 0, 1);
            result.readinessEvidence = evidence;
            if (result.readiness !== record.readiness) context.report('normalized-readiness');
        }
    } else if (record.readiness !== undefined) context.report('invalid-readiness');
    if (record.replySignal !== undefined) {
        const replySignal = normalizeReplySignal(record.replySignal, characterId, result, context);
        if (replySignal) result.replySignal = replySignal;
    }
    if (!actionResponses.has(result.response) && record.silenceKind === 'restrained') {
        const evidence = exactEvidence(record.silenceEvidence ?? record.responseEvidence, context);
        if (evidence && context.acceptsDesireActor(characterId, evidence)
            && restraint(record.silenceEvidence ?? record.responseEvidence, evidence)) {
            result.silenceKind = 'restrained';
            result.silenceEvidence = evidence;
            acceptActionImpact(result, record.actionImpact, context.report);
        } else context.report('unverified-silence-restraint');
    } else if (!actionResponses.has(result.response) && record.silenceKind === 'ignored') {
        if (context.complete && !context.truncated && context.forcedDesires.some(item =>
            item.characterId === characterId && nonempty(result.id) && (item.desireId ?? item.id) === result.id)) {
            result.silenceKind = 'ignored';
        } else context.report('unverified-silence-ignored');
    } else if (record.silenceKind !== undefined && !['none', 'ignored', 'restrained'].includes(record.silenceKind)) {
        context.report('invalid-silence-kind');
    }
    normalizeDesireOpportunity(result, record, context);
    markGoalOutcome(result, record, characterId, context);
    normalizeDesireReactions(result, record, characterId, context);
    return result;
}

function normalizeDesires(character, context) {
    const desires = collect(character.desires, record => normalizeDesire(record, character.characterId, context), context.report);
    // A single undifferentiated action cannot independently establish actions for multiple concrete goals.
    if (context.desireGoalVersion >= 1 && context.evidenceIdentityVersion !== 1) {
        protectGoalActions(desires,character.characterId,context);
    }
    const corrected = new Map();
    if (context.desireGoalVersion >= 2) {
        for (const raw of boundedList(character.goalCorrections)) {
            const prior = context.existingDesires.find(item => !item.fromOpening && item.characterId === character.characterId && item.id === raw?.id);
            const correction = prior && readGoalCorrection(raw, prior, goalTargetContext(context, prior.target));
            if (correction) {
                if (!corrected.has(prior.id)) corrected.set(prior.id, correction);
                else if (JSON.stringify(corrected.get(prior.id)) !== JSON.stringify(correction)) corrected.set(prior.id, null);
            } else context.report('unverified-desire-name');
        }
    }
    const goalCorrections = [...corrected.values()].filter(Boolean);
    const candidates = collect(character.inferredCandidates, record => normalizeCandidate(record, context), context.report);
    const all = [...desires, ...candidates];
    const currentPurpose = row => {
        if (!solelyAfterward(row, all, context.current.get(row.goalOrigin)?.text)) return true;
        context.report('subsequent-plan-only');
        return false;
    };
    return {
        ...(goalCorrections.length && { goalCorrections }),
        ...(context.desireGoalVersion >= 1 && { causalEvidenceVersion: 1 }),
        inferredCandidates: candidates.filter(currentPurpose),
        desires: desires.filter(currentPurpose),
    };
}

function normalizePad(pad, context) {
    if (!isRecord(pad)) return context.report('invalid-pad');
    const dimensions = {};
    const evidenceByAxis = {};
    for (const axis of ['p', 'a', 'd']) {
        const reading = pad[axis];
        if (reading === undefined) continue;
        if (!isRecord(reading) || !isPadReading(reading.value)) {
            context.report('invalid-pad-dimension');
            continue;
        }
        const evidence = exactEvidence(reading, context);
        if (!evidence) continue;
        evidenceByAxis[axis] = evidence;
        dimensions[axis] = reading.value;
    }
    if (!Object.keys(dimensions).length) return null;
    return { ...dimensions, evidenceByAxis };
}

function normalizeState(character, context) {
    const result = {};
    if (character.pad !== undefined) {
        const pad = normalizePad(character.pad, context);
        if (pad) result.pad = pad;
    }
    if (character.motion !== undefined) {
        if (isMotionReading(character.motion)) {
            const evidence = exactEvidence(character.motionEvidence, context);
            if (evidence) Object.assign(result, { motion: character.motion, motionEvidence: evidence });
        } else context.report('invalid-motion');
    }
    for (const field of ['stressDelta', 'fatigueDelta']) {
        const delta = character[field];
        if (delta === undefined) continue;
        if (!isRecord(delta) || !Number.isFinite(delta.amount) || !nonempty(delta.cause)) {
            context.report('invalid-state-delta');
            continue;
        }
        const evidence = exactEvidence(delta, context);
        if (evidence) result[field] = { amount: delta.amount, cause: delta.cause, ...evidence };
    }
    const recovery = character.recovery;
    if (isRecord(recovery) && recovery.actual === true && ['sleep', 'scene'].includes(recovery.kind)) {
        const evidence = exactEvidence(recovery, context);
        const settled = recovery.kind === 'sleep' ? ['P-LOAD-04', 'P-LOAD-06'] : ['P-LOAD-03', 'P-LOAD-05'];
        if (evidence && nonempty(recovery.completedQuote) && evidence.quote.includes(recovery.completedQuote)
            && nonempty(recovery.actorQuote) && evidence.quote.includes(recovery.actorQuote)
            && ownerNames(character.characterId, context).includes(recovery.actorQuote)
            && !/^(?:[零一二两三四五六七八九十百\d半]+个?(?:小时|钟头|天|周|分钟)(?:之?后)?)$/u.test(recovery.completedQuote.trim())) {
            const amounts = {};
            for (const [index, key] of ['stress', 'fatigue'].entries()) {
                const [min, max] = p(settled[index]);
                const amount = recovery[key];
                if (Number.isInteger(amount) && amount >= min && amount <= max) {
                    amounts[key] = amount;
                    if (result[key + 'Delta']?.evidenceId === evidence.evidenceId && result[key + 'Delta'].amount < 0) delete result[key + 'Delta'];
                }
            }
            if (Object.keys(amounts).length) result.recovery = { ...evidence, kind: recovery.kind, ...amounts };
        }
    }
    if (context.replacing) {
        const rejected = context.rejectedStateFields;
        for (const axis of ['p', 'a', 'd']) {
            if (character.pad !== undefined && (!isRecord(character.pad) || character.pad[axis] !== undefined)
                && result.pad?.[axis] === undefined) rejected.push({ characterId: context.characterId, field: axis });
        }
        for (const field of ['motion', 'stressDelta', 'fatigueDelta', 'recovery']) {
            if (character[field] !== undefined && result[field] === undefined) rejected.push({ characterId: context.characterId, field });
        }
    }
    return result;
}

function normalizeRelationship(character, context) {
    const { characterId, targetId } = character;
    if (!nonempty(targetId) || targetId === '__user__' || characterId === '__user__'
        || targetId !== context.currentUserId || characterId === targetId) {
        return context.report('wrong-relationship-target', { characterId, index: context.rowIndex, fields: ['targetId'] });
    }
    const insufficient = character.insufficientEvidence;
    if (context.allowRelationshipBaselineRepair === true && isRecord(insufficient)) {
        context.relationshipInsufficient.push({ characterId, stage: insufficient.stage === true,
            fields: boundedList(insufficient.fields).filter(field => typeof field === 'string') });
    }
    const initialization = readRelationshipInitialization(character.initialization, characterId, targetId, context);
    const identities = collect(character.identities, raw => readIdentityEvidence(raw, characterId, targetId, context)
        ?? context.report('unverified-relationship-identity'), context.report);
    const identityFields = identities.length ? { identities } : {};
    const baselines = collect(character.baselines, reading => readRelationshipBaseline(reading, characterId, targetId, context), context.report);
    if (context.cardOnlyInitialization) return { targetId, effects: [], ...identityFields, ...(initialization && { initialization }), ...(baselines.length && { baselines }) };
    const effects = collect(character.effects, effect => {
        if (!verifyRelationshipEffect(effect, targetId, context)) return null;
        const strength = strengthOf(effect.strength, context.report);
        if (strength === null) return null;
        let evidence;
        if (effect.candidateRef !== undefined) {
            // A27 keeps only the delivered references. A present quote cannot manufacture a current occurrence.
            if (!nonempty(effect.candidateRef)) return context.report('unverified-relationship-candidate');
            if ((effect.messageRef !== undefined || effect.quote !== undefined) && !exactEvidence(effect, context)) return null;
            evidence = relationshipCandidate(effect, characterId, targetId, context);
            if (!evidence) return context.report('unverified-relationship-candidate');
            const candidate = context.relationshipCandidates.find(item => item.candidateId === effect.candidateRef);
            if (candidate?.evidenceRefs?.some(ref => ref?.message)) {
                evidence = readHistoricalRelationshipEvent({ ...effect, evidenceRefs: evidence.evidenceRefs },
                    characterId, targetId, candidate, context);
                if (!evidence) return context.report('unverified-relationship-candidate');
            }
        } else {
            evidence = readRelationshipEvent(effect, characterId, targetId, context);
            if (!evidence) return null;
        }
        const tiedToFact = !effect.basis || (typeof effect.basis.indicator === 'string'
            && typeof effect.sceneEvidence?.actionQuote === 'string' && effect.sceneEvidence.actionQuote.includes(effect.basis.indicator));
        const scene = context.personalityAnchorValueVersion >= 1 && !effect.candidateRef && effect.sceneEvidence && tiedToFact
            ? readPersonalityScene(effect.sceneEvidence, evidence.quote) : null;
        if (context.personalityAnchorValueVersion >= 1 && effect.sceneEvidence && !scene) context.report('unverified-personality-scene');
        return {
            field: effect.field, direction: effect.direction, strength, matter: effect.matter,
            ...(effect.grade && { grade: effect.grade }), ...evidence, ...(scene && { sceneEvidence: scene }),
        };
    }, context.report);
    return { targetId, effects, ...identityFields, ...(initialization && { initialization }), ...(baselines.length && { baselines }) };
}

function normalizePersonality(character, context) {
    const id=character.characterId;
    const audit=context.personalityAnchorValueVersion>=3 && context.personalityAuditCodes?.[character.characterId];
    const facts=usesFactIntake(context) && (!context.personalityInitIds || context.personalityInitIds.includes(character.characterId))
        ? readFacts(character,context,readPersonalityAnchors) : null;
    const invalidFindingCodes = new Set();
    const findings=!facts && audit && Array.isArray(character.findings) ? character.findings.map(f=>{
        const a=expandPersonalityFinding(f,context.currentUserId);
        if (!a || !audit.includes(a.code)) {invalidFindingCodes.add(f?.code);context.report('invalid-personality-finding',{characterId:character.characterId,facet:f?.code});return null}
        return a;
    }).filter(Boolean) : [];
    const records=findings.length?[...(Array.isArray(character.anchors)?character.anchors:[]),...findings]:character.anchors;
    const anchors = facts?.anchors ?? readPersonalityAnchors(records, character.characterId, context);
    if (context.personalityReferenceVersion===1 && !context.personalityAuditCodes && !context.cardOnlyInitialization) {
        anchors.push(...readBackfill(character,context,anchors));
    }
    const proposed = new Set((Array.isArray(records) ? records : [])
        .filter(row => !anchors.some(anchor => anchor.scope === 'conditional' && anchor.code === row?.code
            && anchor.quote === row.quote && anchor.materialIndex === row.materialIndex
            && anchor.messageIndex === row.messageIndex)).map(row => row?.code));
    for (const anchor of anchors) if (anchor.scope !== 'conditional') proposed.add(anchor.code);
    const unsubstantiated = facts ? facts.noEvidenceCodes : context.personalityAnchorValueVersion >= 3 && context.initializePersonality
        && Array.isArray(character.noEvidenceCodes) ? [...new Set(character.noEvidenceCodes.filter(code =>
            typeof code === 'string' && Object.hasOwn(personalityCodes, code) && !proposed.has(code) && !invalidFindingCodes.has(code)))] : [];
    const claims=context.personalityClaimReview?.filter(c=>c.characterId===character.characterId)??[];
    const intakeReviews=Array.isArray(character.intakeReviews)?character.intakeReviews.filter(r=>
        claims.some(c=>c.ref===r?.ref && r.factQuote===c.factQuote) && ['scope','unsupported'].includes(r.decision)
        && (r.decision!=='unsupported' || claims.some(c=>c.ref===r.ref
            && typeof r.counterQuote==='string' && r.counterQuote.trim()
            && typeof c.factQuote==='string' && typeof c.quote==='string'
            && !c.factQuote.includes(r.counterQuote) && !r.counterQuote.includes(c.factQuote)
            && c.quote.includes(r.counterQuote) && c.quote.indexOf(r.counterQuote)===c.quote.lastIndexOf(r.counterQuote)))
        && typeof r.reason==='string' && r.reason.trim() && typeof r.test==='string' && r.test.trim()
        && (!facts || r.decision!=='unsupported' || ['denial','other','hypothesis','performance'].includes(r.counterKind))
        && character.intakeReviews.filter(x=>x?.ref===r.ref).length===1)
        .map(({ref,decision,factQuote,reason,test,counterQuote})=>({ref,decision,factQuote,reason,test,...(decision==='unsupported'&&{counterQuote})})): [];
    if (facts && context.personalityConditionVersion===1 && audit && Array.isArray(character.facts)) {
        for (const review of intakeReviews) {
            const item=character.intakeReviews.find(r=>r?.ref===review.ref);
            if (item.decision!=='scope' || !Object.hasOwn(item,'addLimits')) continue;
            const next=narrowFactScope(item,context);
            if (next) anchors.push(next);
            else context.report('invalid-personality-condition',{characterId:character.characterId});
        }
    }
    const initial = { ...(facts && {factReview:facts.factReview}), ...(intakeReviews.length && {intakeReviews}), ...(anchors.length && { anchors }), ...(unsubstantiated.length && { noEvidenceCodes: unsubstantiated }) };
    if (context.cardOnlyInitialization) return { observations: [], ...initial };
    const candidateReviews = collect(character.candidateReviews,
        record => readPersonalityReview(record, character.characterId, context), context.report);
    const observations = collect(character.observations, record => {
        if (record?.candidateRef !== undefined) return context.report('unverified-personality-candidate');
        if (record?.targetSpecific === true) return context.report('target-specific-personality-observation');
        if (!isRecord(record) || typeof record.code !== 'string' || !Object.hasOwn(personalityCodes, record.code)
            || (!sign(record.direction) && record.direction !== 0)
            || !nonempty(record.contextId) || record.sourceType !== 'present') {
            return context.report('invalid-personality-observation');
        }
        const evidence = exactEvidence(record, context);
        if (!evidence) return null;
        const result = {
            code: record.code, direction: record.direction, contextId: record.contextId, sourceType: 'present', ...evidence,
        };
        const message=context.current.get(evidence.messageRef);
        if (context.personalityReferenceVersion===1 && message && !message.isUser && message.speakerId===id) result.ownedSource=true;
        const sourceTag = verifiedPersonalitySource(character.characterId, record, evidence, context);
        if (sourceTag === 'user' || sourceTag === 'nonUser') result.sourceTag = sourceTag;
        else if (record.sourceTag !== undefined) context.report('unverified-personality-source');
        return result;
    }, context.report);
    return { observations, ...initial, ...(candidateReviews.length ? { candidateReviews } : {}) };
}

const normalizeCharacter = {
    emotion: normalizeEmotion,
    desire: normalizeDesires,
    state: normalizeState,
    relationship: normalizeRelationship,
    personality: normalizePersonality,
};

const characterFields = {
    emotion: ['roots', 'separation'],
    desire: ['inferredCandidates', 'desires', 'goalCorrections'],
    state: ['pad', 'motion', 'stressDelta', 'fatigueDelta', 'recovery'],
    relationship: ['initialization', 'baselines', 'effects', 'identities'],
    personality: ['anchors', 'observations', 'backfill', 'candidateReviews', 'noEvidenceCodes', 'intakeReviews', 'findings'],
};
const characterPayloadFields = new Set(Object.values(characterFields).flat());

function containsObservation(normalized, field) {
    const value = normalized?.[field];
    if (Array.isArray(value)) return value.length > 0;
    if (isRecord(value)) return Object.keys(value).length > 0;
    return value !== undefined;
}

function hasAcceptedObservation(key, row) {
    if (key !== 'desire') return characterFields[key].some(field => containsObservation(row, field));
    // A registered id and its default "none"/0 values survive even if its only action was rejected.
    return Boolean(row.goalCorrections?.length) || row.inferredCandidates.length > 0 || row.desires.some(desire =>
        desire.evidenceId || desire.responseEvidence || desire.readinessEvidence || desire.silenceEvidence
        || desire.abandon || desire.driveDelta || desire.emotionMotive || desire.outcome || desire.replySignal?.evidenceId || desire.conditionUpdates?.length
        || desire.cancelOpportunity || desire.silenceKind === 'ignored');
}

export function normalizeLedger(reading, context) {
    if (!isRecord(reading) || !nonempty(reading.key) || !context.authorized.has(reading.characterId)) {
        return context.report('unauthorized-ledger-reading');
    }
    const matches = context.ledgerEntries.filter(entry => entry.characterId === reading.characterId
        && entry.key === reading.key && entry.enabled !== false);
    if (matches.length !== 1) return context.report('unregistered-ledger-key');
    const evidence = exactEvidence(reading, context, { authorReadout: true });
    if (!evidence) return null;
    const value = verifyLedgerValue(reading, matches[0], evidence, context);
    if (!value) return context.report('unverified-ledger-value');
    return { characterId: reading.characterId, key: reading.key, ...value, ...evidence };
}

function normalizeSection(key, raw, context) {
    const wrapper = key === 'external' ? 'ledgerReadings' : 'characters';
    if (Array.isArray(raw) && raw.length === 0) return { [wrapper]: [] };
    if (!isRecord(raw) || !Array.isArray(raw[wrapper])) return null;
    if (key === 'external') {
        return { ledgerReadings: raw.ledgerReadings.map(reading => normalizeLedger(reading, context)).filter(Boolean) };
    }
    const failedActors = new Set();
    const disputedActors = new Set();
    const protectReplacement = context.replacing && ['emotion', 'desire', 'state', 'relationship'].includes(key);
    let unknownActor = false;
    let characters = raw.characters.map((character, index) => {
        const characterId = character?.characterId;
        if (!context.authorized.get(characterId)?.has(key)) {
            unknownActor = true;
            const code = !isRecord(character) ? 'invalid-character-record'
                : !nonempty(characterId) ? 'missing-character-id' : 'unauthorized-character';
            return context.report(code, { index, fields: ['characterId'] });
        }
        if (protectReplacement && key !== 'desire' && characterFields[key].some(field => containsObservation(character, field))) {
            disputedActors.add(characterId);
        }
        const report = protectReplacement ? (code, location) => {
            disputedActors.add(characterId);
            return context.report(code, location);
        } : context.report;
        const normalized = normalizeCharacter[key](character, { ...context, characterId, rowIndex: index, report });
        const foreign = Object.keys(character).filter(field => characterPayloadFields.has(field) && !characterFields[key].includes(field));
        if (foreign.length && !characterFields[key].some(field => containsObservation(normalized, field))) {
            failedActors.add(characterId);
            return report('misplaced-character-payload', { characterId, index, fields: foreign });
        }
        if (foreign.length) context.report('ignored-foreign-character-fields', { characterId, index, fields: foreign });
        if (!normalized) failedActors.add(characterId);
        return normalized ? { characterId, ...normalized } : null;
    }).filter(Boolean);
    if (key === 'relationship') {
        reconcileRelationshipInitializations(characters, context.report);
        reconcileRelationshipBaselines(characters, context.report);
    }
    if (context.evidenceIdentityVersion===1 && key==='emotion') reconcileCurrentEmotion(characters,context);
    if (context.evidenceIdentityVersion===1 && key==='desire') reconcileCurrentGoals(characters,context);
    if (disputedActors.size) {
        // An empty duplicate row is insufficient to turn rejected claims into an explicit clearing.
        for (const row of characters) if (hasAcceptedObservation(key, row)) disputedActors.delete(row.characterId);
        for (const id of disputedActors) failedActors.add(id);
        characters = characters.filter(row => !disputedActors.has(row.characterId));
    }
    if ((failedActors.size || unknownActor) && !characters.length) return null;
    if (unknownActor) {
        for (const [characterId, modules] of context.authorized) if (modules.has(key)) failedActors.add(characterId);
    }
    for (const characterId of failedActors) {
        if (!characters.some(row => row.characterId === characterId)) context.failedCharacterSections.push({ characterId, section: key });
    }
    if (key === 'personality') reconcilePersonalityAnchors(characters, context.report);
    if (key === 'emotion' && context.turnEvidenceVersion >= 1) resolveEmotionConflicts(characters, context.report);
    return { characters };
}

/** Validate response nominations against the same immutable input used in the request. */
export function parseJudgeResponse(content, options = {}, resolveRef) {
    const cardOnlyInitialization = options.cardOnlyInitialization === true;
    const finishReason = options.finishReason?.trim?.().toLowerCase();
    const roles = boundedList(options.roles).filter(role => nonempty(role?.characterId));
    const ledgerEntries = boundedList(options.ledgerEntries).filter(isRecord);
    const authorized = new Map();
    for (const { characterId, modules } of roles) {
        const permitted = authorized.get(characterId) ?? new Set();
        for (const key of boundedList(modules)) {
            if (JUDGE_MODULES.includes(key) && (!cardOnlyInitialization || ['personality', 'relationship'].includes(key))) permitted.add(key);
        }
        authorized.set(characterId, permitted);
    }
    const requested = JUDGE_MODULES.filter(key => [...authorized.values()].some(modules => modules.has(key)));
    if (!cardOnlyInitialization && ledgerEntries.some(entry => entry.enabled !== false && authorized.has(entry.characterId) && nonempty(entry.key))) {
        requested.push('external');
    }
    const truncated = finishReason === 'length';
    const sections = {};
    const failedSections = [];
    const failedCharacterSections = [];
    const rejectedStateFields = [];
    const relationshipInsufficient = [];
    const diagnostics = [];
    const result = { ok: false, sections, failedSections, diagnostics, truncated };

    if (finishReason && finishReason !== 'stop' && !truncated) {
        diagnostics.push({ code: 'unsupported-finish-reason', finishReason });
        failedSections.push(...requested);
        return result;
    }
    const parsed = readJudgeJson(content, truncated, resolveRef);
    if (!parsed) {
        diagnostics.push({ code: truncated ? 'truncated-response' : 'invalid-response-json' });
        failedSections.push(...requested);
        return result;
    }
    if (truncated) diagnostics.push({ code: 'truncated-response', finishReason: 'length' });
    if (parsed.changed && (parsed.complete || parsed.members.size > 0)) {
        diagnostics.push({ code: 'response-format-violation' });
    }
    const authorSpans = authorEvidenceSpans(options);
    const authorizeOpening = !cardOnlyInitialization && Object.keys(options.openingActors ?? {}).length > 0;
    for (const key of parsed.members.keys()) {
        if (key === 'elapsed' && !cardOnlyInitialization) {
            if (parsed.complete && !truncated && !parsed.duplicateKeys.has(key)) {
                const current = options.current?.at(-1);
                const evidence = elapsedObservation(parsed.members.get(key), current);
                const start = evidence ? current.text.indexOf(evidence.quote) : 0;
                if (evidence && !overlapsAuthorReadout(authorSpans, current.messageRef, start, start + evidence.quote.length))
                    result.elapsedEvidence = evidence;
                else diagnostics.push({ code: 'unverified-elapsed' });
            }
            continue;
        }
        if (key === 'authorReview' && options.authorReviewRequests?.length) {
            const entries = parsed.members.get(key);
            if (parsed.complete && !truncated && !parsed.duplicateKeys.has(key) && Array.isArray(entries)) {
                const allowedIds = new Set(options.authorReviewRequests.map(row => row.characterId));
                result.authorReview = entries.filter(row => allowedIds.has(row?.characterId) && authorized.get(row.characterId)?.has('relationship'));
            }
        } else if (key === 'opening' && authorizeOpening) {
            if (parsed.duplicateKeys.has(key)) diagnostics.push({ code: 'duplicate-section', section: key });
            else if (parsed.complete && !truncated) {
                const opening = normalizeOpening(parsed.members.get(key), { ...options, roles, authorEvidenceSpans: authorSpans },
                    {report:code=>diagnostics.push({code,section:'opening'})});
                if (opening) result.opening = opening;
            }
        } else if (key !== 'rationale' && !requested.includes(key)) diagnostics.push({ code: 'unauthorized-section', section: key });
    }
    const context = {
        ...options, cardOnlyInitialization, roles, authorized, ledgerEntries, truncated, complete: parsed.complete, failedCharacterSections, rejectedStateFields,
        relationshipInsufficient,
        current: indexCurrentMessages(boundedList(options.current)),
        authorEvidenceSpans: authorSpans,
        bootstrapByRef: indexCurrentMessages(bootstrapMessages(options)),
        existingDesires: boundedList(options.existingDesires ?? roles.flatMap(role =>
            boundedList(role.unresolvedDesires).map(item => ({ ...item, characterId: role.characterId }))
        )).filter(isRecord),
        forcedDesires: boundedList(options.forcedDesires).filter(isRecord),
        knownTargets: boundedList(options.knownTargets).filter(isRecord),
        relationshipCandidates: boundedList(options.relationshipCandidates).filter(isRecord),
        personalityCandidates: personalityCandidatesFor(options, roles),
    };
    for (const actor of result.opening ?? []) {
        for (const { desire,identityAddress } of actor.desire ?? []) {
            context.existingDesires.push({ characterId: actor.characterId, id: desire.id, description: desire.type, anchorQuote: desire.anchorQuote,
                rootCategory: desire.rootCategory, polarity: desire.polarity, target: desire.target, fromOpening: true,
                goalCriterion:desire.goalCriterion, goalAliases:desire.goalAliases, goalOrigin:desire.goalOrigin, identityAddress });
        }
    }
    context.resolveDesireTarget = createDesireTargetResolver(context);
    context.canUsePrivateEvidence = createPrivateEvidenceCheck(context);
    context.acceptsDesireActor = createDesireActorCheck(context);
    for (const key of requested) {
        const report = (code, location) => {
            diagnostics.push({ code, section: key, ...location });
            return null;
        };
        let section;
        if (parsed.duplicateKeys.has(key)) report('duplicate-section');
        else if (parsed.members.has(key)) {
            section = normalizeSection(key, parsed.members.get(key), { ...context, report });
            if (!section) report('invalid-section');
        } else if (parsed.complete) {
            section = key === 'external' ? { ledgerReadings: [] } : { characters: [] };
        } else report('missing-truncated-section');
        if (section) sections[key] = section;
        else failedSections.push(key);
    }
    result.ok = Object.keys(sections).length > 0 || (parsed.complete && requested.length === 0);
    if (failedCharacterSections.length) result.failedCharacterSections = failedCharacterSections;
    if (rejectedStateFields.length) result.rejectedStateFields = rejectedStateFields;
    if (relationshipInsufficient.length) result.relationshipInsufficient = relationshipInsufficient;
    return result;
}
