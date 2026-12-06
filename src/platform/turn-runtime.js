import { callDirect } from '../api.js';
import { buildTurnInjection } from '../domain/injection/index.js';
import { prepareTurnFrame } from '../domain/turn.js';
import { relationshipNeedsInitialization } from '../domain/relationship/index.js';
import { readHostVariableMacro } from '../input/host-macros.js';
import { runJudgement } from '../judge/run.js';
import { retainPersonalityCardAnchors } from '../judge/personality.js';
import { authorEntriesForTurn, checkApiConfig, turnSettingsSnapshot } from '../settings.js';
import { buildJudgeTurn, isJudgeTurnCurrent } from './judge-turn.js';
import { projectTurnCalculation } from '../domain/judgement-preview.js';
import { createVitalProjection } from './turn-vitals.js';
import { restoreRelationshipFacts } from './relationship-rejudgement.js';

const union = (first = [], next = [], key) => [...new Map([...first, ...next].map(row => [row[key], row])).values()];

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
            ? retainPersonalityCardAnchors(prior.sections.personality?.characters ?? [], value.characters, prior.frame, fresh.frame, selected)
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
        personalityCandidates: union(prior.frame.personalityCandidates, fresh.frame.personalityCandidates, 'candidateId'),
        relationshipCandidates: union(prior.frame.relationshipCandidates, fresh.frame.relationshipCandidates, 'candidateId') };
    const evaluatedRoles = roles.flatMap(({ characterId }) => {
        const oldModules = prior.evaluatedRoles?.find(role => role.characterId === characterId)?.modules ?? [];
        const nextModules = selected.get(characterId) ?? [];
        const modules = [...new Set([...oldModules, ...nextModules])];
        return modules.length ? [{ characterId, modules }] : [];
    });
    return { ...fresh, frame, sections, evaluatedRoles, failedSections: (fresh.failedSections ?? []).filter(key => !sections[key]),
        relationshipStatuses: union(prior.relationshipStatuses, fresh.relationshipStatuses, 'characterId') };
}

export function createTurnRuntime({ archive, getContext, getConfig, getRoles, getCurrentUserId, getGuard,
    authorStatuses = async () => [], call = callDirect, publish, onView = () => {}, onResult = () => {} }) {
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

    async function initialize(mode, roleIds) {
        const guard = getGuard();
        const userId = await getCurrentUserId();
        if (!guard.isValid()) throw new Error('archive-stale');
        const view = await archive.open({ currentUserId: userId });
        if (!guard.isValid()) throw new Error('archive-stale');
        if (view.init) return view;
        const next = await archive.chooseInit(view, mode, roleIds);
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

    async function judge({ trigger, selectedIds, moduleSwitches, includeAuthorMarkup, controller }) {
        const cfg = getConfig();
        const context = getContext();
        const guard = getGuard();
        const currentUserId = await getCurrentUserId();
        const fresh = () => !controller.signal.aborted && guard.isValid() && getConfig().enabled;
        if (!fresh()) return { status: 'stale' };
        const view = await archive.open({ currentUserId });
        if (!fresh()) return { status: 'stale' };
        if (view.known && trigger === 'automatic') return { status: 'already-committed' };
        const autoIds = view.roster?.roleIds ?? view.init?.roleIds;
        if (trigger === 'automatic' && !Array.isArray(autoIds)) return { status: 'skipped', reason: 'unconfirmed-roster' };
        const confirmed = Array.isArray(autoIds) && trigger === 'automatic' ? new Set(autoIds) : null;
        const roles = getRoles().map(role => {
            const flags = (moduleSwitches ?? view.roster?.moduleSwitches)?.[role.characterId] ?? {};
            const modules = Object.fromEntries(Object.entries(role.modules).map(([name, value]) =>
                [name, { ...value, analyze: typeof flags[name] === 'boolean' ? flags[name] : value.analyze }]));
            return { ...role, modules, ...(confirmed && !confirmed.has(role.characterId) && { trackingEnabled: false }) };
        });
        const turn = buildJudgeTurn({ chat: context.chat, currentUserId, currentUserName: context.name1,
            roles, selectedIds, includeAuthorMarkup, allowEmptyRoster: trigger === 'automatic',
            limit: cfg.maxCharactersPerCall, contextWindow: cfg.contextWindow,
            excludeVariableUpdates: cfg.excludeVariableUpdates, preprocessRules: cfg.preprocessRules,
            resolveMessageId: view.resolveMessageId, expandReadMacro: expression => readHostVariableMacro(context, expression),
            getRelationship: (id, targetId) => {
                const relation = view.beforeState?.characters?.[id]?.relationship;
                if (relation?.targetId !== targetId) return null;
                return { characterId: id, targetId, values: relation.fields };
            } });
        if (!turn.ok) return { status: 'skipped', reason: turn.reason };
        const isCurrent = () => fresh() && isJudgeTurnCurrent(turn.guard, {
            chat: getContext().chat, currentUserId, resolveMessageId: view.resolveMessageId });
        const allowStoryInitialization = view.init?.mode === 'backfill' && !view.beforeState?.turnId;
        const storyMaterials = allowStoryInitialization ? turn.frame.context.flatMap(row => {
            const message = context.chat[row.messageIndex];
            if (!message || message.is_user || message.is_system) return [];
            const matches = roles.filter(role => message.original_avatar ? message.original_avatar === role.characterId
                : message.name === role.characterName);
            return matches.length === 1 ? [{ characterId: matches[0].characterId, text: row.text,
                messageRef: view.resolveMessageId(message, row.messageIndex), messageIndex: row.messageIndex }] : [];
        }) : [];
        const previousActors = view.beforeState?.characters ?? {};
        const personalityInitIds = turn.frame.roles.filter(({ characterId, modules }) => {
            const prior = previousActors[characterId]?.personality;
            return modules.includes('personality') && !prior?.relationshipProfiles?.length &&
                !Object.values(prior?.facets ?? {}).some(facet => facet.baselineSource === 'card' || facet.baselineSource === 'story');
        }).map(role => role.characterId);
        const relationshipInitIds = turn.frame.roles.filter(({ characterId, modules }) =>
            modules.includes('relationship') && relationshipNeedsInitialization(previousActors[characterId]?.relationshipState, currentUserId)
        ).map(role => role.characterId);
        const frame = prepareTurnFrame(view.beforeState, { ...turn.frame, initializePersonality: personalityInitIds.length > 0,
            personalityInitIds, relationshipInitIds, allowRelationshipInitialization: relationshipInitIds.length > 0,
            ...(allowStoryInitialization && { allowStoryInitialization, storyMaterials }),
            ledgerEntries: authorEntriesForTurn(cfg, turn.frame.roles.map(role => role.characterId), currentUserId) }, turn.timing);
        const generation = lastGeneration?.metadata === context.chatMetadata && (lastGeneration.disabled
            || (lastGeneration.player === currentUserId && lastGeneration.turnId === view.beforeState?.turnId)) ? lastGeneration : null;
        // Manual replacement uses the decision opportunities actually offered for that historical generation.
        if (view.known && Array.isArray(view.storedInput?.frame.forcedDesires)) frame.forcedDesires = view.storedInput.frame.forcedDesires;
        else if (generation) frame.forcedDesires = generation.forcedDesires;
        turn.frame = frame;
        const relationshipStatuses = await authorStatuses(context, turn, controller.signal, isCurrent, includeAuthorMarkup);
        if (!isCurrent() || await getCurrentUserId() !== currentUserId) return { status: 'stale' };
        const apiProblem = cfg.apiMode !== 'direct' || !checkApiConfig(cfg).ok;
        if (apiProblem && trigger === 'manual') {
            const result = { status: relationshipStatuses.some(row => row.author) ? 'local-preview' : 'failed', reason: 'config', diagnostics: [] };
            onResult(result, turn, { relationshipStatuses }, trigger);
            return result;
        }
        const result = !frame.roles.length ? { status: 'no-change', calls: 0, diagnostics: [] }
            : apiProblem ? { status: 'failed', reason: 'config', calls: 0, diagnostics: [] }
            : await runJudgement(frame, { trigger, replacing: view.known, mode: cfg.judgeMode, maxTokens: cfg.maxTokens, promptPrefix: cfg.judgePromptPrefix,
                call: (messages, opts) => call(cfg, messages, opts), signal: controller.signal, isCurrent });
        if (!isCurrent() || await getCurrentUserId() !== currentUserId) return { status: 'stale' };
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
            ...(degraded && { judgementFailure: result.reason }),
            relationshipStatuses, injectionRoles: roles.map(({ characterId, characterName, role, modules }) =>
                ({ characterId, characterName, role, modules })) });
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
    function run({ trigger = 'automatic', selectedIds, moduleSwitches, includeAuthorMarkup = true } = {}) {
        const cfg = getConfig();
        if (!cfg.enabled || (trigger === 'automatic' && !cfg.judgeEnabled)) return Promise.resolve({ status: 'disabled' });
        const ctx = getContext();
        const key = JSON.stringify([ctx.chatId, ctx.chat?.length, ctx.chat?.at(-1)?.swipe_id, ctx.chat?.at(-1)?.mes]);
        if (active?.key === key && trigger === 'automatic') return active.promise;
        active?.controller.abort();
        const controller = new AbortController();
        const operation = { key, controller };
        active = operation;
        operation.promise = judge({ trigger, selectedIds, moduleSwitches, includeAuthorMarkup, controller })
            .finally(() => { if (active === operation) active = null; });
        return operation.promise;
    }
    return { run, refresh, initialize, setRoster, pending: () => active?.promise, cancel: invalidated, clearInjection: () => inject('') };
}
