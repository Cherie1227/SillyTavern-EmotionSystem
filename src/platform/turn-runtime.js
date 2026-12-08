import { callDirect } from '../api.js';
import { buildTurnInjection } from '../domain/injection/index.js';
import { prepareTurnFrame, timingVersionFor } from '../domain/turn.js';
import { relationshipNeedsInitialization } from '../domain/relationship/index.js';
import { readHostVariableMacro } from '../input/host-macros.js';
import { runJudgement } from '../judge/run.js';
import { retainPersonalityAnchors } from '../judge/personality.js';
import { authorEntriesForTurn, checkApiConfig, turnSettingsSnapshot } from '../settings.js';
import { buildJudgeTurn, isJudgeTurnCurrent } from './judge-turn.js';
import { projectTurnCalculation } from '../domain/judgement-preview.js';
import { createVitalProjection } from './turn-vitals.js';
import { restoreRelationshipFacts } from './relationship-rejudgement.js';
import { missingPersonalityAnchorCodes } from '../domain/personality/index.js';
import { readBootstrapHistory, isBootstrapHistoryCurrent, matchesAnimaBackground } from './bootstrap-history.js';
import { reviewHistory } from './history-review.js';
import { mergeOpening } from '../domain/bootstrap-conditions.js';

const union = (first = [], next = [], key) => [...new Map([...first, ...next].map(row => [row[key], row])).values()];

// A wider origin replaces the baseline. Keep the observations actually made
// on that floor, including abstentions, actions, feedback and author readings.
function rebuildOriginInput(prior, updated) {
    const sections = { ...prior.sections };
    const source = (module, row) => updated.sections[module]?.characters?.find(candidate =>
        candidate.characterId === row.characterId && candidate.targetId === row.targetId);
    for (const [module, keys] of [['relationship', ['initialization', 'baselines']], ['personality', ['anchors']]]) {
        const before = prior.sections[module]?.characters ?? [];
        const next = updated.sections[module]?.characters ?? [];
        if (!before.length && !next.length) continue;
        const rows = before.map(row => {
            const fresh = source(module, row);
            if (!fresh) return row;
            const retained = { ...row };
            for (const key of keys) {
                if (fresh[key] !== undefined) retained[key] = fresh[key];
                else delete retained[key];
            }
            return retained;
        });
        for (const candidate of next) {
            if (before.some(row => row.characterId === candidate.characterId && row.targetId === candidate.targetId)) continue;
            const start = Object.fromEntries(keys.filter(key => candidate[key] !== undefined).map(key => [key, candidate[key]]));
            if (Object.keys(start).length) rows.push({ characterId: candidate.characterId,
                ...(candidate.targetId && { targetId: candidate.targetId }), ...start });
        }
        sections[module] = { characters: rows };
    }
    const observedDesire = new Set((prior.evaluatedRoles ?? prior.frame.roles)
        .filter(role => role.modules.includes('desire') && !prior.failedSections?.includes('desire'))
        .map(role => role.characterId));
    const evaluatedRoles = updated.evaluatedRoles.map(role => observedDesire.has(role.characterId) ? role : {
        ...role, modules: role.modules.filter(module => module !== 'desire'),
    });
    const roles = prior.frame.roles.map(old => ({
        ...old, ...updated.frame.roles.find(row => row.characterId === old.characterId), modules: old.modules,
    }));
    return { ...updated, sections, evaluatedRoles, timing: prior.timing, injectionRoles: prior.injectionRoles,
        frame: { ...updated.frame, roles, current: prior.frame.current, forcedDesires: prior.frame.forcedDesires,
            desireTimingVersion: prior.frame.desireTimingVersion ?? 0, desireTimingOverrides: prior.frame.desireTimingOverrides ?? {},
            relationshipTimingVersion: prior.frame.relationshipTimingVersion ?? 0, relationshipTimingOverrides: prior.frame.relationshipTimingOverrides ?? {} } };
}

function readingSummary(state, roles) {
    const rows = projectTurnCalculation(state, 'committed', roles)?.characters ?? [];
    return { storyMinute: state.storyMinute, characters: rows.map(({ characterId, emotion, realtime, desire, relationship, personality }) =>
        ({ characterId, emotions: Object.fromEntries(Object.entries(emotion?.roots ?? {}).map(([key, root]) => [key, root.value])),
            desires: (desire?.desires ?? []).map(({ id, drive, urgency, frustration }) => ({ id, drive, urgency, frustration })),
            realtime, relationship: relationship?.fields,
            personality: Object.fromEntries(Object.entries(personality?.facets ?? {})
                .filter(([, facet]) => facet.anchorEvidence || facet.pendingEvidence.length || facet.current !== facet.baseline)
                .map(([code, facet]) => [code, facet.current])) })) };
}

// Keep the floor's frozen default for unselected and absent actors. Only a successful
// rejudgement of this module may upgrade the corresponding actor's calculations.
function mergedTimingRules(module, prior, fresh, selected) {
    const versionKey = module + 'TimingVersion';
    const overridesKey = module + 'TimingOverrides';
    const defaultVersion = prior.frame[versionKey] ?? 0;
    const overrides = new Map(Object.entries(prior.frame[overridesKey] ?? {}));
    if (fresh.sections[module] && !fresh.failedSections?.includes(module)) {
        for (const [characterId, modules] of selected) {
            if (!modules.includes(module)) continue;
            const version = timingVersionFor(fresh.frame, module, characterId);
            if (version === defaultVersion) overrides.delete(characterId);
            else overrides.set(characterId, version);
        }
    }
    return { [versionKey]: defaultVersion, [overridesKey]: Object.fromEntries(overrides) };
}

/** A selective rejudgement replaces only successfully decoded actor/module pairs. */
export function mergeJudgedTurn(prior, fresh) {
    if (!prior) return fresh;
    const selected = new Map(fresh.evaluatedRoles.map(role => [role.characterId, role.modules]));
    const sections = { ...prior.sections };
    for (const [module, value] of Object.entries(fresh.sections)) {
        if (fresh.failedSections?.includes(module)) continue;
        const field = module === 'external' ? 'ledgerReadings' : 'characters';
        const kept = (sections[module]?.[field] ?? []).filter(row => module === 'external'
            ? !fresh.frame.ledgerEntries?.some(e => e.characterId === row.characterId && e.key === row.key)
            : !selected.get(row.characterId)?.includes(module));
        const replacements = module === 'personality'
            ? retainPersonalityAnchors(prior.sections.personality?.characters ?? [], value.characters, prior.frame, fresh.frame, selected)
            : value[field];
        sections[module] = { [field]: [...kept, ...replacements] };
    }
    restoreRelationshipFacts(prior, fresh, sections, selected);
    const roles = union(prior.frame.roles, fresh.frame.roles, 'characterId').map(role => {
        const original = prior.frame.roles.find(row => row.characterId === role.characterId);
        return { ...role, modules: [...new Set([...(original?.modules ?? []), ...role.modules])] };
    });
    const selectedIds = new Set(selected.keys());
    const ledgerEntries = [...(prior.frame.ledgerEntries ?? []).filter(e => !selectedIds.has(e.characterId)),
        ...(fresh.frame.ledgerEntries ?? [])];
    const frame = { ...fresh.frame, roles, ledgerEntries,
        ...mergedTimingRules('desire', prior, fresh, selected), ...mergedTimingRules('relationship', prior, fresh, selected),
        personalityCandidates: union(prior.frame.personalityCandidates, fresh.frame.personalityCandidates, 'candidateId'),
        relationshipCandidates: union(prior.frame.relationshipCandidates, fresh.frame.relationshipCandidates, 'candidateId') };
    const evaluatedRoles = roles.flatMap(({ characterId }) => {
        const oldModules = (prior.evaluatedRoles ?? prior.frame.roles).find(role => role.characterId === characterId)?.modules ?? [];
        const nextModules = selected.get(characterId) ?? [];
        const modules = [...new Set([...oldModules, ...nextModules])];
        return modules.length ? [{ characterId, modules }] : [];
    });
    const opening = mergeOpening(prior.opening, fresh, selected);
    return { ...fresh, frame, sections, evaluatedRoles, ...(opening && { opening }), failedSections: (fresh.failedSections ?? []).filter(key => !sections[key]),
        relationshipStatuses: union(prior.relationshipStatuses, fresh.relationshipStatuses, 'characterId') };
}

export function createTurnRuntime({ archive, getContext, getConfig, getRoles, getCurrentUserId, getGuard,
    authorStatuses = async () => [], call = callDirect, publish, onView = () => {}, onResult = () => {},
    onBootstrapProgress, readHistory = readBootstrapHistory }) {
    let active = null;
    let refreshGeneration = 0;
    const vitals = createVitalProjection();
    let lastGeneration;

    function project(input, state, before, cfg) {
        const roles = input?.injectionRoles ?? input?.injectionConfig?.roles;
        if (!roles || !state) return { xml: state?.injection ?? '', forcedDesires: state?.forcedDesires ?? [] };
        return buildTurnInjection({ roles, settings: turnSettingsSnapshot(cfg, roles),
            characters: state.characters, previousCharacters: before?.characters, current: input.frame.current,
            currentUserId: input.frame.currentUserId, currentUserName: input.frame.currentUserName, storyMinute: state.clock?.end });
    }

    function inject(xml) {
        const cfg = getConfig();
        publish(cfg.enabled && cfg.injectEnabled !== false ? xml ?? '' : '', cfg.injectionDepth);
    }
    function invalidated() {
        refreshGeneration++;
        active?.controller.abort();
        active = null;
    }
    async function refresh({ forGeneration = false } = {}) {
        const generation = ++refreshGeneration;
        const guard = getGuard();
        const ctx = getContext();
        if (!ctx?.chatId || !getConfig().enabled) {
            inject('');
            if (forGeneration) lastGeneration = { metadata: ctx?.chatMetadata, disabled: true, xml: '', forcedDesires: [] };
            return null;
        }
        const currentUserId = await getCurrentUserId();
        if (!guard.isValid()) return null;
        const view = await archive.sync({ currentUserId });
        if (generation !== refreshGeneration || !guard.isValid()) return null;
        const output = project(view.activeHeadInput ?? view.storedInput, view.state, view.activeHeadBeforeState, getConfig());
        inject(output.xml);
        if (forGeneration) lastGeneration = { metadata: ctx.chatMetadata, player: currentUserId, turnId: view.state?.turnId,
            xml: output.xml, forcedDesires: output.forcedDesires };
        const readings = await vitals.forView(view);
        if (generation === refreshGeneration && guard.isValid()) onView(view, readings);
        return view;
    }

    async function initialize(mode, roleIds, options = {}) {
        const guard = getGuard();
        const userId = await getCurrentUserId();
        if (!guard.isValid()) throw new Error('archive-stale');
        const view = await archive.open({ currentUserId: userId });
        if (!guard.isValid()) throw new Error('archive-stale');
        if (view.init) return view;
        const next = await archive.chooseInit(view, mode, roleIds, options);
        onView(next);
        return next;
    }

    async function setRoster(roleIds, moduleSwitches) {
        invalidated();
        const guard = getGuard();
        const currentUserId = await getCurrentUserId();
        if (!guard.isValid()) throw new Error('archive-stale');
        const allowed = new Set(getRoles().map(role => role.characterId));
        const ids = [...new Set(roleIds.filter(id => allowed.has(id)))];
        const view = await archive.open({ currentUserId });
        if (!guard.isValid()) throw new Error('archive-stale');
        const saved = await archive.setRoster(view, ids, moduleSwitches);
        const readings = await vitals.forView(saved);
        if (guard.isValid()) onView(saved, readings);
        return saved;
    }

    async function listAnimaBackgrounds(characterId, { signal } = {}) {
        const context = getContext(), cfg = getConfig(), guard = getGuard();
        const currentUserId = await getCurrentUserId();
        const view = await archive.open({ currentUserId });
        if (!guard.isValid() || signal?.aborted || !currentUserId) return [];
        const turn = buildJudgeTurn({ chat: context.chat, currentUserId, currentUserName: context.name1,
            roles: getRoles(), selectedIds: new Set([characterId]), contextWindow: cfg.contextWindow,
            preprocessRules: cfg.preprocessRules, excludeVariableUpdates: cfg.excludeVariableUpdates,
            resolveMessageId: view.resolveMessageId, allowCardOnly: true });
        if (!turn.ok) return [];
        const options = { context, turn, mode: 'quick', useAnima: true, signal, contextWindow: cfg.contextWindow,
            preprocessRules: cfg.preprocessRules, excludeVariableUpdates: cfg.excludeVariableUpdates, resolveMessageId: view.resolveMessageId };
        const bundle = await readHistory(options);
        return guard.isValid() && !signal?.aborted && getContext().chatMetadata === context.chatMetadata
            && await getCurrentUserId() === currentUserId && isBootstrapHistoryCurrent(bundle, options)
            && isJudgeTurnCurrent(turn.guard, { chat: getContext().chat, currentUserId, resolveMessageId: view.resolveMessageId })
            ? bundle.animaFacts ?? [] : [];
    }

    async function judge({ trigger, selectedIds, moduleSwitches, includeAuthorMarkup, controller, bootstrapOverride }) {
        const cfg = getConfig();
        const live = getContext();
        const guard = getGuard();
        const currentUserId = await getCurrentUserId();
        const fresh = () => !controller.signal.aborted && guard.isValid() && getConfig().enabled;
        if (!fresh()) return { status: 'stale' };
        const headView = await archive.open({ currentUserId });
        if (!fresh()) return { status: 'stale' };
        const rebuilding = trigger === 'manual' && bootstrapOverride?.rebuild === true;
        if (rebuilding && (!headView.known || !selectedIds?.size)) return { status: 'skipped', reason: 'missingOrigin' };
        const origin = rebuilding ? await archive.expansionOrigin(headView, { roleIds: [...selectedIds] }) : null;
        if (rebuilding && !origin) return { status: 'skipped', reason: 'missingOrigin' };
        const activeChat = () => origin ? getContext().chat.slice(0, origin.position + 1) : getContext().chat;
        const context = origin ? { ...live, chat: activeChat() } : live;
        const view = origin ? { ...headView, storedInput: origin.input, beforeState: origin.beforeState, turnId: origin.turnId } : headView;
        if (view.known && trigger === 'automatic') return { status: 'already-committed' };
        const autoIds = view.roster?.roleIds ?? view.init?.roleIds;
        if (trigger === 'automatic' && !Array.isArray(autoIds)) return { status: 'skipped', reason: 'unconfirmed-roster' };
        const confirmed = Array.isArray(autoIds) && trigger === 'automatic' ? new Set(autoIds) : null;
        const roles = getRoles().map(role => {
            const flags = (moduleSwitches ?? view.roster?.moduleSwitches)?.[role.characterId] ?? {};
            const originalModules = origin?.input.frame.roles.find(row => row.characterId === role.characterId)?.modules;
            const modules = Object.fromEntries(Object.entries(role.modules).map(([name, value]) => {
                const allowed = typeof flags[name] === 'boolean' ? flags[name] : value.analyze;
                const key = name === 'relation' ? 'relationship' : name;
                return [name, { ...value, analyze: allowed && (!origin || originalModules?.includes(key) === true) }];
            }));
            return { ...role, modules, ...(confirmed && !confirmed.has(role.characterId) && { trackingEnabled: false }) };
        });
        const previousActors = view.beforeState?.characters ?? {};
        const turn = buildJudgeTurn({ chat: context.chat, currentUserId, currentUserName: context.name1,
            allowCardOnly: !view.beforeState?.turnId || roles.some(role => !previousActors[role.characterId] && (!selectedIds || selectedIds.has(role.characterId))),
            roles, selectedIds, includeAuthorMarkup, allowEmptyRoster: trigger === 'automatic',
            limit: cfg.maxCharactersPerCall, contextWindow: cfg.contextWindow,
            excludeVariableUpdates: cfg.excludeVariableUpdates, preprocessRules: cfg.preprocessRules,
            resolveMessageId: view.resolveMessageId, expandReadMacro: origin ? undefined : expression => readHostVariableMacro(context, expression),
            getRelationship: (id, targetId) => {
                const relation = view.beforeState?.characters?.[id]?.relationship;
                if (relation?.targetId !== targetId) return null;
                return { characterId: id, targetId, values: relation.fields };
            } });
        if (!turn.ok) return { status: 'skipped', reason: turn.reason };
        if (origin && (turn.frame.current.length !== origin.input.frame.current.length || !turn.frame.current.every((item, index) => {
            const stored = origin.input.frame.current[index];
            return item.messageRef === stored.messageRef && item.text === stored.text && item.speaker === stored.speaker && item.isUser === stored.isUser;
        }))) return { status: 'skipped', reason: 'originSourceChanged' };
        const isCurrent = () => fresh() && isJudgeTurnCurrent(turn.guard, {
            chat: activeChat(), currentUserId, resolveMessageId: view.resolveMessageId });
        const choice = (trigger === 'manual' && bootstrapOverride) || view.init || {};
        const mode = choice.mode === 'fromNow' || choice.mode === 'current' ? 'current' : choice.mode === 'full' ? 'full' : 'quick';
        const stateKey = { emotion: 'emotion', state: 'realtime', desire: 'desire', relationship: 'relationshipState', personality: 'personality' };
        const actorNeeds = Object.fromEntries(turn.frame.roles.map(({ characterId, modules }) => [characterId,
            modules.filter(key => !previousActors[characterId]?.[stateKey[key]]
                || (previousActors[characterId]?.openedModules && !previousActors[characterId].openedModules.includes(key))
                || (key === 'relationship' && previousActors[characterId].relationshipState.targetId !== currentUserId))]));
        const firstRead = Object.values(actorNeeds).some(keys => keys.length > 0);
        const readEarlier = mode !== 'current' && !turn.frame.cardOnlyInitialization && (firstRead || Boolean(bootstrapOverride));
        const sourceOptions = { context, turn, mode, useAnima: choice.useAnima === true,
            contextWindow: cfg.contextWindow, preprocessRules: cfg.preprocessRules, excludeVariableUpdates: cfg.excludeVariableUpdates,
            resolveMessageId: view.resolveMessageId, signal: controller.signal };
        const sources = readEarlier ? await readHistory(sourceOptions) : null;
        if (!isCurrent()) return { status: 'stale' };
        let history = sources?.history ?? [];
        if (mode === 'full' && history.length) {
            if (cfg.apiMode !== 'direct' || !checkApiConfig(cfg).ok) return { status: 'failed', reason: 'config' };
            let storage;
            try { storage = globalThis.sessionStorage; } catch { /* storage can be disabled */ }
            history = await reviewHistory(history, { call, roles: turn.frame.roles.map(({ characterId, name, modules }) =>
                ({ characterId, name, modules })), knownTargets: turn.frame.knownTargets,
                player: { id: currentUserId, name: context.name1 }, config: cfg,
                scope: [context.chatId, context.groupId, context.characterId, currentUserId], signal: controller.signal,
                isCurrent, progress: onBootstrapProgress, storage });
        }
        const storyMaterials = history.filter(row => !row.isUser && row.speakerId).map(row => ({ ...row, characterId: row.speakerId }));
        const personalityRoles = turn.frame.roles.filter(role => role.modules.includes('personality'));
        const codes = source => Object.fromEntries(personalityRoles.map(({ characterId }) =>
            [characterId, missingPersonalityAnchorCodes(previousActors[characterId]?.personality, source)]));
        const personalityInitCodes = codes('card'), personalityStoryInitCodes = codes('story');
        const personalityInitIds = Object.keys(personalityInitCodes).filter(id => personalityInitCodes[id].length || personalityStoryInitCodes[id].length);
        const openingActors = Object.fromEntries(turn.frame.roles.flatMap(role => {
            const modules = actorNeeds[role.characterId].filter(key => ['emotion', 'state', 'desire'].includes(key));
            return modules.length && (history.length || role.materials?.length) ? [[role.characterId, modules]] : [];
        }));
        const relationshipInitIds = turn.frame.roles.filter(({ characterId, modules }) =>
            modules.includes('relationship') && relationshipNeedsInitialization(previousActors[characterId]?.relationshipState, currentUserId)
        ).map(role => role.characterId);
        const chosenFact = !origin && trigger === 'manual' ? bootstrapOverride?.animaFact : undefined;
        const note = !origin && trigger === 'manual' ? chosenFact?.text ?? bootstrapOverride?.backgroundFact : '';
        const offered = note?.trim() && turn.frame.roles.length === 1
            ? { text: note.trim(), characterId: turn.frame.roles[0].characterId,
                targetId: currentUserId, originRef: view.turnId, ...(chosenFact && { animaFact: chosenFact }) }
            : [view.storedInput?.frame.confirmedBackground, view.init?.confirmedBackground]
                .find(fact => fact?.originRef === view.turnId && fact?.targetId === currentUserId);
        const confirmedBackground = offered?.originRef === view.turnId && offered?.targetId === currentUserId
            && (!offered.animaFact || (matchesAnimaBackground(offered.animaFact, sources)
                && offered.animaFact.characterId === offered.characterId && offered.animaFact.text === offered.text))
            && turn.frame.roles.some(r => r.characterId === offered.characterId && r.modules.includes('relationship')) ? offered : null;
        const frame = prepareTurnFrame(view.beforeState, { ...turn.frame, bootstrapVersion: 1,
            allowRelationshipBaselineRepair: firstRead || Boolean(bootstrapOverride),
            initializePersonality: personalityInitIds.length > 0,
            personalityInitIds, personalityInitCodes, personalityStoryInitCodes, relationshipInitIds,
            allowRelationshipInitialization: relationshipInitIds.length > 0, openingActors,
            ...(sources && { bootstrapHistory: history, bootstrapCoverage: sources.coverage }),
            ...(confirmedBackground && { confirmedBackground }),
            ...(storyMaterials.length && { allowStoryInitialization: true, storyMaterials }),
            ledgerEntries: authorEntriesForTurn(cfg, turn.frame.roles.map(role => role.characterId), currentUserId) }, turn.timing);
        const generation = lastGeneration?.metadata === context.chatMetadata && (lastGeneration.disabled
            || (lastGeneration.player === currentUserId && lastGeneration.turnId === view.beforeState?.turnId)) ? lastGeneration : null;
        // Manual replacement uses the decision opportunities actually offered for that historical generation.
        if (view.known && Array.isArray(view.storedInput?.frame.forcedDesires)) frame.forcedDesires = view.storedInput.frame.forcedDesires;
        else if (generation) frame.forcedDesires = generation.forcedDesires;
        turn.frame = frame;
        const previousStatuses = Object.values(previousActors).map(actor => actor.relationshipPresentation)
            .filter(row => row && row.targetId === currentUserId);
        const relationshipStatuses = await authorStatuses(context, turn, controller.signal, isCurrent, includeAuthorMarkup,
            { history: sources?.history ?? [], resolveMessageId: view.resolveMessageId, previousStatuses });
        if (!isCurrent() || await getCurrentUserId() !== currentUserId) return { status: 'stale' };
        const apiProblem = cfg.apiMode !== 'direct' || !checkApiConfig(cfg).ok;
        if (apiProblem && trigger === 'manual') {
            const result = { status: relationshipStatuses.some(row => row.author) ? 'local-preview' : 'failed', reason: 'config', diagnostics: [] };
            onResult(result, turn, { relationshipStatuses }, trigger);
            return result;
        }
        if (sources) onBootstrapProgress?.({ phase: 'judge', done: 1, total: 1, floors: sources.coverage.floors.length });
        const result = !frame.roles.length ? { status: 'no-change', calls: 0, diagnostics: [] }
            : apiProblem ? { status: 'failed', reason: 'config', calls: 0, diagnostics: [] }
            : await runJudgement(frame, { trigger, replacing: view.known, mode: cfg.judgeMode, maxTokens: cfg.maxTokens, promptPrefix: cfg.judgePromptPrefix,
                call: (messages, opts) => call(cfg, messages, opts), signal: controller.signal, isCurrent });
        if (!isCurrent() || await getCurrentUserId() !== currentUserId || (sources && !isBootstrapHistoryCurrent(sources, sourceOptions))) return { status: 'stale' };
        const degraded = result.status === 'failed' && trigger === 'automatic';
        if (result.status !== 'accepted' && result.status !== 'no-change' && !degraded) {
            onResult(result, turn, { relationshipStatuses }, trigger);
            return result;
        }
        const failedSections = degraded ? [...new Set(frame.roles.flatMap(role => role.modules))] : result.parsed?.failedSections ?? [];
        const evaluatedRoles = (result.status === 'accepted' ? result.evaluatedRoles ?? frame.roles : [])
            .map(({ characterId, modules }) => ({ characterId, modules: modules.filter(key => !failedSections.includes(key)) }));
        const input = mergeJudgedTurn(view.known ? view.storedInput : null, { frame, timing: turn.timing, evaluatedRoles,
            sections: degraded ? {} : result.parsed?.sections ?? {}, failedSections,
            ...(result.parsed?.opening && { opening: result.parsed.opening }),
            ...(degraded && { judgementFailure: result.reason }),
            relationshipStatuses, injectionRoles: roles.map(({ characterId, characterName, aliases, role, modules, paused, trackingEnabled }) =>
                ({ characterId, characterName, role, modules, ...(aliases?.length && {aliases:[...aliases]}),
                    ...(paused && {paused:true}), ...(trackingEnabled === false && {trackingEnabled:false}) })) });
        if (origin) {
            if (!evaluatedRoles.length || failedSections.length) return { status: 'failed', reason: 'incomplete-rebuild' };
            const rebuilt = await archive.rebuildFromOrigin(headView, { recordId: origin.recordId,
                input: rebuildOriginInput(origin.input, input), isCurrent,
                summary: (state, record) => readingSummary(state, record.frame.roles),
                present: (state, before, record, previousDisplay) => ({ ...project(record, state, before, getConfig()),
                    ...(previousDisplay?.consumed && { consumed: previousDisplay.consumed }) }) });
            if (!fresh()) return { status: 'stale' };
            await refresh();
            return { status: 'rebuilt', replayedFloors: rebuilt.replayed, position: origin.position };
        }
        const saved = await archive.commit(view, { input, isCurrent, summary: state => readingSummary(state, input.frame.roles),
            present(state, previous) {
                const output = project(input, state, previous, getConfig());
                const consumed = view.known ? view.activeHeadPresentation?.consumed : generation
                    ? { sourceTurnId: previous?.turnId, xml: generation.xml, forcedDesires: generation.forcedDesires } : null;
                return consumed ? { ...output, consumed } : output;
            },
        });
        if (generation && lastGeneration === generation) lastGeneration = undefined;
        if (!fresh()) return { status: 'stale' };
        refreshGeneration++;
        inject(saved.state.injection);
        const beforeVitals = await vitals.forView(view, view.known);
        if (!fresh()) return { status: 'stale' };
        const readings = vitals.apply(saved.recordId, beforeVitals, readingSummary(saved.state, input.frame.roles).characters);
        onResult({ ...result, status: 'accepted', degraded, parsed: { ...result.parsed, sections: input.sections, failedSections: input.failedSections } },
            { ...turn, frame: input.frame }, { state: saved.state, vitals: readings, relationshipStatuses: input.relationshipStatuses }, trigger);
        return result;
    }
    function run({ trigger = 'automatic', selectedIds, moduleSwitches, includeAuthorMarkup = true, bootstrapOverride } = {}) {
        const cfg = getConfig();
        if (!cfg.enabled || (trigger === 'automatic' && !cfg.judgeEnabled)) return Promise.resolve({ status: 'disabled' });
        const ctx = getContext();
        const key = JSON.stringify([ctx.chatId, ctx.chat?.length, ctx.chat?.at(-1)?.swipe_id, ctx.chat?.at(-1)?.mes]);
        if (active?.key === key && trigger === 'automatic') return active.promise;
        active?.controller.abort();
        const controller = new AbortController();
        const operation = { key, controller };
        active = operation;
        operation.promise = judge({ trigger, selectedIds, moduleSwitches, includeAuthorMarkup, controller, bootstrapOverride })
            .catch(error => {
                if (controller.signal.aborted || error?.message === 'archive-stale') return { status: 'stale' };
                throw error;
            })
            .finally(() => { if (active === operation) active = null; });
        return operation.promise;
    }
    return { run, refresh, initialize, setRoster, listAnimaBackgrounds, pending: () => active?.promise, cancel: invalidated, clearInjection: () => inject('') };
}
