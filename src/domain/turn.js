import { isDefaultReference, profileForEffects } from './personality/effect-profile.js';
import { reduceEmotionAndRealtime } from './emotion-and-realtime.js';
import { advanceEmotionCandidates, emotionReviewVotes } from './emotion/candidates.js';
import { CURRENT_DESIRE_CAUSAL_VERSION, reduceDesireTurn } from './desire/index.js';
import { desirePresentation } from './desire/values.js';
import { CURRENT_DESIRE_TIMING_VERSION } from './desire/deadline-timing.js';
import { opportunityClosed } from './desire/opportunity.js';
import { initialReview } from './personality/initial-review.js';
import { pendingInitials, reducePersonalityTurn } from './personality/index.js';
import { currentPlayerRelationships, hasExplicitRelationshipStage, nativeRelationshipSource, reduceRelationshipTurn, unobservedRelationshipFields,
    withMappedRelationshipFields } from './relationship/index.js';
import { CURRENT_RELATIONSHIP_INPUT_VERSION } from './relationship/values.js';
import { relationshipPersonalityCandidates, relationshipReviewVotes } from './relationship/candidates.js';
import { matchesPersonalityContext } from './relationship/context.js';
import { sceneActuallyOccurs } from './personality/scene.js';
import { authorEntriesWithDeclarations, mergeAuthorReadings, reduceAuthorRelationshipTurn } from './author-relationship.js';
import { resolveStoryClock } from './time/index.js';
import { buildTurnInjection } from './injection/index.js';
import { attributeTurnEvidence } from './turn-evidence.js';
import { applyOpening } from './bootstrap-conditions.js';

const rows = (sections, module, actor) => (sections[module]?.characters ?? []).filter(row => row.characterId === actor);
const breakInTime = clock => ['gap', 'epoch'].includes(clock.tier);
const moduleList = role => Array.isArray(role.modules) ? role : { ...role, modules: [] };

export function timingVersionFor(frame, module, characterId) {
    const overrides = frame[module + 'TimingOverrides'];
    return Object.hasOwn(overrides ?? {}, characterId) ? overrides[characterId] : frame[module + 'TimingVersion'] ?? 0;
}

/** Resolve eligible historical facts against this precise prefix before the one judge call. */
export function prepareTurnFrame(previous, frame, timing, {replacing=false}={}) {
    previous = currentPlayerRelationships(previous, frame.currentUserId);
    const clock = resolveStoryClock(previous?.clock?.end ?? null, timing.absoluteText, timing);
    const samePlayer = previous && frame.currentUserId === previous.currentUserId;
    const allowed = samePlayer && !breakInTime(clock);
    const emotions = samePlayer && clock.tier !== 'epoch' ? previous.emotionCandidates : undefined;
    const history = allowed ? previous.relationshipPersonalityCandidates ?? [] : [];
    const roles = frame.roles.map(moduleList).map(role => {
        const active = previous?.characters?.[role.characterId]?.desire?.desires?.filter(d =>
            ['active', 'dormant'].includes(d.lifecycle ?? 'active')
            && (d.motivation?.decisionRefused === true || !opportunityClosed(d.motivation))) ?? [];
        return active.length ? { ...role, unresolvedDesires: active.map(d => ({
            id: d.id, description: d.type ?? d.rootCategory, rootCategory: d.rootCategory, target: d.target,
            polarity: d.polarity, anchorQuote: d.anchorQuote, ...(d.goalCriterion && { goalCriterion: d.goalCriterion }),
            ...(frame.evidenceIdentityVersion===1 && {goalAliases:d.goalAliases,identityAddress:d.identityAddress,goalOrigin:d.goalOrigin}),
            ...(d.motivation?.lastOutcome && { lastOutcome: d.motivation.lastOutcome }),
            ...((d.motivation?.lastOutcomeEvidence || d.motivation?.lastOutcomeStatus
                || (d.motivation?.response && d.motivation.response !== 'none' && !d.motivation.lastAction?.quote))
                && { hasUnattributedFeedback: true }),
            ...(d.motivation?.lastAction && { lastAction: d.motivation.lastAction,
                lastActionRef: d.motivation.lastActionEvidence,
                opportunityClosed: opportunityClosed(d.motivation) || d.motivation.response === 'none'
                    || (!d.motivation.lastOutcomeStatus && d.motivation.response === 'acted' && Boolean(d.motivation.lastOutcomeEvidence)) }),
        })) } : role;
    });
    const emotionSources = roles.filter(role => role.modules.includes('emotion')).flatMap(({ characterId }) =>
        Object.values(previous?.characters?.[characterId]?.emotion?.roots ?? {}).flatMap(root =>
            (root?.sources ?? []).filter(source => source?.evidenceId).map(({ sourceId, evidenceId, quote, targetId }) =>
                ({ characterId, rootId: root.rootId, sourceId, evidenceId, quote, targetId }))));
    const relationshipBaselineFields = {};
    const personalityContexts = {};
    const personalityBaselines = {};
    const personalityBackfill = [];
    const evidenceBased = frame.bootstrapVersion && frame.personalityAnchorValueVersion >= 3;
    const relationshipStageInitIds = [];
    for (const { characterId, modules } of roles) {
        const facets = previous?.characters?.[characterId]?.personality?.facets;
        if (facets && modules.includes('personality')) {
            if (allowed && frame.personalityReferenceVersion===1 && !frame.cardOnlyInitialization
                && !frame.sliceOnlyInitialization && !replacing && !frame.replacing) {
                const tasks=pendingInitials(previous.characters[characterId].personality,frame.currentUserId,clock.end);
                if (tasks.length) personalityBackfill.push({characterId,tasks});
            }
            personalityBaselines[characterId] = Object.fromEntries(Object.entries(facets)
                .filter(([, facet]) => facet.level !== null && Number.isFinite(facet.baseline)
                    && (!evidenceBased || !isDefaultReference(facet)))
                .map(([code, facet]) => [code, facet.baseline]));
        }
        if (!modules.includes('relationship') || !frame.currentUserId || characterId === frame.currentUserId || characterId === '__user__') continue;
        const source = nativeRelationshipSource(previous?.characters?.[characterId], characterId, frame.currentUserId);
        const profiles = previous?.characters?.[characterId]?.personality?.relationshipProfiles ?? [];
        const contexts = [...new Set(profiles.map(profile => profile.contextId).filter(Boolean))];
        if (frame.personalityAnchorValueVersion >= 1 && contexts.length) personalityContexts[characterId] = contexts;
        const mapped = new Set((frame.ledgerEntries ?? []).filter(entry => entry.characterId === characterId
            && entry.targetId === frame.currentUserId && entry.enabled !== false).map(entry => entry.mapsTo));
        relationshipBaselineFields[characterId] = unobservedRelationshipFields(source).filter(field => !mapped.has(field));
        if (!hasExplicitRelationshipStage(source)) relationshipStageInitIds.push(characterId);
    }
    return { ...frame, roles,
        ...(evidenceBased && {
            emotionProfileTimingVersion: frame.emotionProfileTimingVersion ?? 1,
            relationshipProfileTimingVersion: frame.relationshipProfileTimingVersion ?? 1,
            desireProfileTimingVersion: frame.desireProfileTimingVersion ?? 1,
        }),
        desireTimingVersion: frame.desireTimingVersion ?? CURRENT_DESIRE_TIMING_VERSION,
        ...(frame.bootstrapVersion && { desireGoalVersion: frame.desireGoalVersion ?? 2,
            desireCausalTimingVersion: frame.desireCausalTimingVersion ?? CURRENT_DESIRE_CAUSAL_VERSION,
            personalityTimingVersion: frame.personalityTimingVersion ?? 1, turnEvidenceVersion: frame.turnEvidenceVersion ?? 1 }),
        relationshipInputVersion: CURRENT_RELATIONSHIP_INPUT_VERSION, relationshipTimingVersion: frame.relationshipTimingVersion ?? 1,
        relationshipBaselineFields, relationshipStageInitIds, ...(emotionSources.length && { emotionSources }),
        ...(Object.keys(personalityContexts).length && { personalityContexts }),
        ...(personalityBackfill.length && {personalityBackfill}),
        ...(Object.keys(personalityBaselines).length && { personalityBaselines }),
        personalityCandidates: [...history, ...(allowed ? emotions?.personalityCandidates ?? [] : [])],
        relationshipCandidates: emotions?.relationshipCandidates ?? [], emotionScene: emotions?.scene,
        forcedDesires: samePlayer ? previous.forcedDesires ?? [] : [],
        separationEligible: roles.filter(role => role.modules.includes('emotion') &&
            previous?.characters?.[role.characterId]?.relationship?.targetId === frame.currentUserId &&
            Number.isFinite(previous?.characters?.[role.characterId]?.relationship?.fields?.attachment) &&
            !previous.characters[role.characterId].relationship.unobservedFields?.includes('attachment')).map(role => role.characterId),
        relationshipFacts: roles.flatMap(({ characterId }) => {
            const relation = previous?.characters?.[characterId]?.relationshipState;
            if (!relation || relation.targetId !== frame.currentUserId) return [];
            return (relation.entries ?? []).filter(e => e.kind === 'event').map(e => ({
                ...e.primary, characterId, targetId: relation.targetId, field: e.field, direction: e.direction,
            }));
        }),
    };
}

function relationshipEffects(records, profiles, personalityVersion) {
    return records.flatMap(row => row.effects ?? []).map(effect => {
        const contexts = profiles.map(p => p.contextId).filter(Boolean);
        if (personalityVersion >= 1 && effect.sceneEvidence && contexts.includes(effect.sceneEvidence.contextId)) {
            return { ...effect, contextId: effect.sceneEvidence.contextId };
        }
        const scenes = new Set(contexts.filter(id => matchesPersonalityContext(effect.quote, id)
            && (!(personalityVersion >= 1) || sceneActuallyOccurs(effect.quote, id))));
        return scenes.size === 1 ? { ...effect, contextId: [...scenes][0] } : effect;
    });
}

/** Deterministic transaction. The archive owns revision checking, storage and publication. */
export function settleTurn(previous, { frame, sections = {}, timing = {}, failedSections = [], opening,
    relationshipStatuses = [], injectionConfig, evaluatedRoles = frame.roles }) {
    previous = currentPlayerRelationships(previous, frame.currentUserId);
    const restored = new Map();
    previous = applyOpening(previous, opening, restored);
    const frameVersion = frame.relationshipInputVersion ?? 1;
    if (failedSections.length) sections = Object.fromEntries(Object.entries(sections).filter(([name]) => !failedSections.includes(name)));
    const attributed = attributeTurnEvidence(sections);
    sections = attributed.sections;
    const reply = frame.current.at(-1);
    const turnId = reply.turnId ?? reply.messageRef;
    const { currentUserId } = frame;
    const present = new Set(frame.roles.map(role => role.characterId));
    const absent = Object.keys(previous?.characters ?? {}).filter(id => !present.has(id));
    const participants = [...frame.roles.map(moduleList), ...absent.map(characterId => ({ characterId, modules: [] }))];
    const separationEvidence = (sections.emotion?.characters ?? []).filter(row => row.separation && row.separation.targetId === currentUserId)
        .map(row => ({ characterId: row.characterId, ...row.separation }));
    const next = reduceEmotionAndRealtime(previous ?? {}, { participants, sections, timing, currentUserId, restored,
        messageOrder: frame.current.map(row => row.messageRef),
        emotionVersion: id => timingVersionFor(frame, 'emotion', id),
        profileVersion: id => timingVersionFor(frame, 'emotionProfile', id),
        loadEnabled: frame.loadEnabled ?? injectionConfig?.settings?.loadEnabled ?? injectionConfig?.loadEnabled,
        separatedActors: separationEvidence.filter(ref => frame.current.some(m => m.messageRef === ref.messageRef
            && ref.quote && m.text.includes(ref.quote))).map(ref => ref.characterId) });
    const storyMinute = next.clock.source === 'none' ? null : next.clock.end;
    const { delta, tier } = next.clock;
    const characters = { ...next.characters };
    const diagnostics = [...next.diagnostics];
    const ledgerReadings = mergeAuthorReadings(frame.current, sections.external?.ledgerReadings, relationshipStatuses, diagnostics);
    const newCandidates = [], acceptedReviews = [], acceptedRelationshipReviews = [];
    const oldCandidates = breakInTime(next.clock) ? [] : (frame.personalityCandidates ?? []);
    const frozenEmotions = next.clock.tier !== 'epoch' && previous?.currentUserId === currentUserId
        ? previous?.emotionCandidates : undefined;
    for (const role of participants) {
        const { characterId, modules } = role;
        const prior = previous?.characters?.[characterId];
        const character = { ...characters[characterId] };
        const enabled = key => modules.includes(key) && !failedSections.includes(key);
        const evaluated = key => enabled(key) && evaluatedRoles.some(row => row.characterId === characterId && row.modules.includes(key));
        if (frame.bootstrapVersion && modules.length) {
            const previousModules = prior?.openedModules ?? Object.entries({
                emotion: prior?.emotion, desire: prior?.desire, state: prior?.realtime,
                relationship: prior?.relationshipState, personality: prior?.personality,
            }).filter(([, state]) => state).map(([name]) => name);
            character.openedModules = [...new Set([...previousModules, ...modules.filter(evaluated)])];
        }
        const records = evaluated('personality') ? rows(sections, 'personality', characterId) : [];
        const anchors = enabled('personality') ? records.flatMap(row => row.anchors ?? []) : [];
        const referenceVersion=frame.personalityAnchorValueVersion===4 ? frame.personalityReferenceVersion : undefined;
        const frozenPersonality = prior?.personality ?? (anchors.length
            ? reducePersonalityTurn(undefined, { characterId, anchors, referenceVersion }).state : undefined);
        const profiles = frozenPersonality?.relationshipProfiles ?? [];
        character.loadChanges = {};
        for (const key of ['stress', 'fatigue']) {
            const change = (character.realtime?.load?.[key] ?? 0) - (prior?.realtime?.load?.[key] ?? 0);
            if (change) character.loadChanges[key] = change;
        }
        if (modules.includes('desire') || prior?.desire) {
            const desireEnabled = enabled('desire');
            const restoredDesire = restored.get(characterId)?.has('desire');
            const inputs = desireEnabled ? rows(sections, 'desire', characterId) : [];
            const desireTimingVersion = timingVersionFor(frame, 'desire', characterId);
            const desireCausalVersion = timingVersionFor(frame, 'desireCausal', characterId);
            const result = reduceDesireTurn(prior?.desire, { characterId, currentUserId, current: frame.current, desireTimingVersion,
                authorStatus: desireEnabled && enabled('relationship')
                    ? relationshipStatuses.find(status => status.characterId === characterId)?.author : undefined,
                currentUserName: frame.currentUserName,
                roleMaterials: role.materials,
                deadlineClockEnabled: desireEnabled && !restoredDesire,
                previousMinute: desireEnabled && !restoredDesire ? previous?.clock?.end : null, storyMinute,
                deltaMinutes: restoredDesire ? 0 : delta, observationComplete: evaluated('desire') && Boolean(sections.desire),
                desires: inputs.flatMap(row => row.desires ?? []), inferredCandidates: inputs.flatMap(row => row.inferredCandidates ?? []),
                causalEvidence: desireCausalVersion >= 1 || inputs.some(row => row.causalEvidenceVersion === 1), desireCausalVersion,
                goalCorrections: inputs.flatMap(row => row.goalCorrections ?? []),
                emotionRoots: character.emotion?.roots, emotionEvents: desireEnabled ? next.events : [], previousPersonality: profileForEffects(prior?.personality, timingVersionFor(frame, 'desireProfile', characterId)),
                consumedKeys: prior?.desireKeys });
            character.desire = result.state;
            character.desireKeys = result.consumedKeys;
            character.desireProjections = result.projections.map((projection, index) =>
                desirePresentation(result.state.desires[index], projection));
            character.pendingEmotionFeedback = [...(character.pendingEmotionFeedback ?? []),
                ...result.queuedFeedback.map(event => ({ ...event, storyMinute }))];
        }
        const events = [];
        if ((modules.includes('relationship') || prior?.relationshipState) && characterId !== currentUserId && currentUserId) {
            const presentation = relationshipStatuses.find(row => row.characterId === characterId);
            if (frame.bootstrapVersion && presentation) character.relationshipPresentation = { ...presentation, targetId: currentUserId };
            const pair = enabled('relationship')
                ? rows(sections, 'relationship', characterId).filter(row => row.targetId === currentUserId) : [];
            const mapped = modules.includes('relationship')
                ? reduceAuthorRelationshipTurn(prior?.authorRelationship?.state, { characterId, currentUserId, turnId,
                    storyMinute, ledgerEntries: authorEntriesWithDeclarations(frame.ledgerEntries ?? [], presentation,
                        characterId, currentUserId, prior?.authorRelationship?.state), ledgerReadings, current: frame.current,
                    authorScale: frame.authorScale === true || Boolean(presentation?.authorRules?.length),
                    authorBaseline: relationshipStatuses.find(row => row.characterId === characterId)?.authorBaseline,
                    bootstrapCoverage: frame.bootstrapCoverage })
                : { fields: {}, mappedFields: [], ...prior?.authorRelationship, diagnostics: [], changes: [] };
            diagnostics.push(...mapped.diagnostics);
            if (mapped.mappedFields.length || mapped.state?.entries.length) character.authorRelationship = {
                state: mapped.state, fields: mapped.fields, mappedFields: mapped.mappedFields, ...(mapped.authorScale && { authorScale: true }) };
            else delete character.authorRelationship;
            const initialization = pair.find(row => row.initialization)?.initialization;
            const effects = relationshipEffects(pair, profiles, frame.personalityAnchorValueVersion)
                .filter(effect => tier !== 'epoch' || !effect.candidateRef);
            const source = nativeRelationshipSource(prior, characterId, currentUserId);
            const retainedOldPair = pair.length > 0 && pair.every(row => row.relationshipInputVersion === 1);
            const relationshipInputVersion = retainedOldPair ? 1 : frameVersion;
            let fields = {};
            if (source || initialization || (relationshipInputVersion === CURRENT_RELATIONSHIP_INPUT_VERSION && modules.includes('relationship'))) {
                const result = reduceRelationshipTurn(source, { characterId, currentUserId, targetId: currentUserId,
                    relationshipInputVersion, relationshipTimingVersion: timingVersionFor(frame, 'relationship', characterId),
                    legacyInitialization: pair.find(row => row.legacyInitialization)?.legacyInitialization,
                    initialization, baselines: pair.flatMap(row => row.baselines ?? []), effects, conditionalProfiles: profiles,
                    facets: profileForEffects(frozenPersonality, timingVersionFor(frame, 'relationshipProfile', characterId))?.facets,
                    turnId, storyMinute, deltaMinutes: delta, spanTier: tier, mappedFields: mapped.mappedFields });
                if (result.state) {
                    character.relationshipState = result.state;
                    fields = { ...result.fields };
                    events.push(...result.changes);
                }
                diagnostics.push(...result.diagnostics.map(issue => ({ ...issue, code: issue.code ?? issue.reason, section: 'relationship' })));
            }
            fields = withMappedRelationshipFields(fields, mapped);
            events.push(...mapped.changes);
            if (Object.keys(fields).length || mapped.state?.entries.some(entry => entry.field)) {
                const unobservedFields = unobservedRelationshipFields(character.relationshipState, mapped);
                character.relationship = { targetId: currentUserId, fields, stage: character.relationshipState?.stage,
                    ...(character.relationshipState?.relationshipInputVersion && { relationshipInputVersion: character.relationshipState.relationshipInputVersion }),
                    position: character.relationshipState?.position, changes: events,
                    ...(unobservedFields.length && { unobservedFields }) };
            }
            if (enabled('relationship') && sections.relationship
                && evaluatedRoles.some(role => role.characterId === characterId && role.modules.includes('relationship'))) {
                acceptedRelationshipReviews.push(...(frame.relationshipCandidates ?? [])
                    .filter(c => c.characterId === characterId && c.targetId === currentUserId).map(c => c.candidateId));
            }
        }
        if (modules.includes('personality') || prior?.personality) {
            const reviews = records.flatMap(row => row.candidateReviews ?? []);
            const delivered = oldCandidates.filter(c => c.characterId === characterId);
            const votes = enabled('personality') ? [...relationshipReviewVotes(delivered, reviews), ...emotionReviewVotes(delivered, reviews)] : [];
            const observations = records.flatMap(row => row.observations ?? []);
            // Unmarked archives only supplied personality to relationship speed after an observed profile existed.
            if (frameVersion === CURRENT_RELATIONSHIP_INPUT_VERSION || prior?.personality
                || anchors.length || observations.length || votes.length) {
                const result = reducePersonalityTurn(prior?.personality, { characterId, turnId, storyMinute, deltaMinutes: delta,
                    referenceVersion, playerId:currentUserId,
                    review:initialReview(frame,characterId,records,!evaluated('personality')),
                    backfill:referenceVersion===1 && records.length
                        ? frame.personalityBackfill?.find(row=>row.characterId===characterId)?.tasks : undefined,
                    anchors, observations, reviewedEvidence: votes, consumedKeys: prior?.personalityKeys,
                    cardKey: enabled('personality') && frame.personalityCardKeys?.[characterId],
                    noEvidenceCodes: records.flatMap(row => row.noEvidenceCodes ?? []),
                    facetContinuity: timingVersionFor(frame, 'personality', characterId) === 1 });
                character.personality = result.state;
                character.personalityKeys = result.consumedKeys;
                diagnostics.push(...result.diagnostics);
                acceptedReviews.push(...votes.map(v => v.candidateRef));
            }
        }
        newCandidates.push(...relationshipPersonalityCandidates(events, { currentUserId, turnId, storyMinute }));
        if (Object.keys(character).some(key => key !== 'loadChanges')) characters[characterId] = character;
    }
    // The newly produced candidates cannot enter the current review or duplicate a consumed fact.
    const consumedFacts = new Set(oldCandidates.filter(c => acceptedReviews.includes(c.candidateId)).map(c => c.evidenceId));
    const pending = [...oldCandidates.filter(c => c.kind === 'relationship' && !consumedFacts.has(c.evidenceId)), ...newCandidates];
    const emotionCandidates = advanceEmotionCandidates(frozenEmotions, { events: next.events, current: frame.current, sections,
        currentUserId, turnId, storyMinute, spanTier: tier, relationshipReviewsComplete: acceptedRelationshipReviews,
        personalityReviewsComplete: acceptedReviews });
    const injection = injectionConfig ? buildTurnInjection({ ...injectionConfig, current: frame.current, currentUserId,
        currentUserName: frame.currentUserName, storyMinute: next.clock.end, characters, previousCharacters: previous?.characters }) : null;
    diagnostics.push(...(injection?.diagnostics ?? []));
    return { turnId, currentUserId, clock: next.clock, storyMinute, characters, diagnostics, emotionCandidates,
        evidenceAtoms: attributed.evidenceAtoms,
        ...(injection && { injection: injection.xml, forcedDesires: injection.forcedDesires }),
        relationshipPersonalityCandidates: [...new Map(pending.map(c => [c.candidateId, c])).values()] };
}
