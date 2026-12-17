import { indexMentions } from '../domain/roles/mentions.js';
import { personalityProtocolForView } from './personality-protocol.js';
import { createTurnReceipt } from './request-receipt.js';
import { replyRecall } from './anima-recall.js';
import { callDirect } from '../api.js';
import { buildTurnInjection } from '../domain/injection/index.js';
import { prepareTurnFrame, timingVersionFor } from '../domain/turn.js';
import { relationshipNeedsInitialization, relationshipRankingFields } from '../domain/relationship/index.js';
import { readHostVariableMacro } from '../input/host-macros.js';
import { runJudgement } from '../judge/run.js';
import { exactEvidence, indexCurrentMessages } from '../judge/response-evidence.js';
import { createPrivateEvidenceCheck } from '../domain/private-evidence.js';
import { retainPersonalityAnchors } from '../judge/personality.js';
import { authorEntriesForTurn, checkApiConfig, turnSettingsSnapshot } from '../settings.js';
import { buildJudgeTurn, isJudgeTurnCurrent } from './judge-turn.js';
import { projectTurnCalculation } from '../domain/judgement-preview.js';
import { createVitalProjection } from './turn-vitals.js';
import { restoreRelationshipFacts } from './relationship-rejudgement.js';
import { readRelationshipStatus } from '../judge/relationship-status.js';
import { missingPersonalityAnchorCodes } from '../domain/personality/index.js';
import { sha256 } from '../domain/history/digest.js';
import { readBootstrapHistory, isBootstrapHistoryCurrent, matchesAnimaBackground, markAnimaBackgrounds } from './bootstrap-history.js';
import { reviewHistory } from './history-review.js';
import { mergeOpening } from '../domain/bootstrap-conditions.js';
import { preserveCurrentGoalIds } from '../judge/turn-fact-identity.js';
import { attachWorldbookMaterials, currentPersonaMaterial } from './role-import.js';

const union = (first = [], next = [], key) => [...new Map([...first, ...next].map(row => [row[key], row])).values()];
const openingStateKeys = { emotion: 'emotion', state: 'realtime', desire: 'desire',
    relationship: 'relationshipState', personality: 'personality' };

function needsOpening(actor, module, player) {
    return !actor?.[openingStateKeys[module]] || (actor.openedModules && !actor.openedModules.includes(module))
        || (module === 'relationship' && actor.relationshipState.targetId !== player);
}

// A wider origin replaces the baseline. Keep the observations actually made
// on that floor, including abstentions, actions, feedback and author readings.
function rebuildOriginInput(prior, updated) {
    const sections = { ...prior.sections };
    const source = (module, row) => updated.sections[module]?.characters?.find(candidate =>
        candidate.characterId === row.characterId && candidate.targetId === row.targetId);
    for (const [module, keys] of [['relationship', ['initialization', 'baselines']], ['personality', ['anchors','noEvidenceCodes']]]) {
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
            ...priorProfileRules(prior.frame),
            emotionTimingVersion: prior.frame.emotionTimingVersion ?? 0, emotionTimingOverrides: prior.frame.emotionTimingOverrides ?? {},
            desireTimingVersion: prior.frame.desireTimingVersion ?? 0, desireTimingOverrides: prior.frame.desireTimingOverrides ?? {},
            desireCausalTimingVersion: prior.frame.desireCausalTimingVersion ?? 0, desireCausalTimingOverrides: prior.frame.desireCausalTimingOverrides ?? {},
            personalityTimingVersion: prior.frame.personalityTimingVersion ?? 0, personalityTimingOverrides: prior.frame.personalityTimingOverrides ?? {},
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

// A rejected axis may share a row with a valid correction. Keep its original
// observation only while the same passage is still available to this actor.
function retainRejectedStateReadings(prior, frame, rows, rejected) {
    if (!rejected?.length) return rows;
    const earlier = indexCurrentMessages(prior.frame.current ?? []);
    const current = indexCurrentMessages(frame.current ?? []);
    const canUsePrivateEvidence = createPrivateEvidenceCheck(frame);
    const observed = row => row.pad || row.motion != null || row.stressDelta || row.fatigueDelta || row.recovery;
    return rows.map(row => {
        const { characterId } = row;
        const fields = rejected.filter(item => item.characterId === characterId);
        if (!fields.length || !observed(row)) return row;
        const previous = (prior.sections.state?.characters ?? []).filter(item => item.characterId === characterId && observed(item));
        if (previous.length !== 1) return row;
        const [old] = previous;
        const updated = { ...row };
        for (const { field } of fields) {
            const axis = ['p', 'a', 'd'].includes(field);
            if (!axis && !['motion', 'stressDelta', 'fatigueDelta', 'recovery'].includes(field)) continue;
            if ((axis ? row.pad?.[field] : row[field]) !== undefined) continue;
            const value = axis ? old.pad?.[field] : old[field];
            if (value === undefined) continue;
            const source = axis ? old.pad.evidenceByAxis?.[field] ?? old.pad
                : field === 'motion' ? old.motionEvidence : value;
            const before = earlier.get(source?.messageRef);
            const now = current.get(source?.messageRef);
            if (!before || !now || before.text !== now.text || before.isUser !== now.isUser
                || before.speakerId !== now.speakerId || before.speaker !== now.speaker) continue;
            const basis = exactEvidence(source, { characterId, current, canUsePrivateEvidence, report: () => null });
            if (!basis || (source.evidenceId && source.evidenceId !== basis.evidenceId)) continue;
            if (axis) {
                updated.pad = { ...updated.pad, [field]: value,
                    evidenceByAxis: { ...updated.pad?.evidenceByAxis, [field]: basis } };
            } else if (field === 'motion') {
                updated.motion = value;
                updated.motionEvidence = basis;
            } else {
                updated[field] = { ...value, ...basis };
            }
        }
        return updated;
    });
}

const profileConsumers = ['relationship','emotion','desire'];
function priorProfileRules(frame) {
    return Object.fromEntries(profileConsumers.flatMap(module => ['Version','Overrides'].map(suffix => {
        const key = module + 'ProfileTiming' + suffix;
        return [key, frame[key] ?? (suffix === 'Version' ? 0 : {})];
    })));
}

// Keep the floor's frozen default for unselected and absent actors. Only a successful
// rejudgement of this module may upgrade the corresponding actor's calculations.
function mergedTimingRules(module, prior, fresh, selected, key = module) {
    const versionKey = key + 'TimingVersion';
    const overridesKey = key + 'TimingOverrides';
    const defaultVersion = prior.frame[versionKey] ?? 0;
    const overrides = new Map(Object.entries(prior.frame[overridesKey] ?? {}));
    if (fresh.sections[module] && !fresh.failedSections?.includes(module)) {
        for (const [characterId, modules] of selected) {
            if (!modules.includes(module)) continue;
            const version = timingVersionFor(fresh.frame, key, characterId);
            if (version === defaultVersion) overrides.delete(characterId);
            else overrides.set(characterId, version);
        }
    }
    return { [versionKey]: defaultVersion, [overridesKey]: Object.fromEntries(overrides) };
}

/** A selective rejudgement replaces only successfully decoded actor/module pairs. */
export function mergeJudgedTurn(prior, fresh, rejectedStateFields) {
    if (!prior) return fresh;
    const selected = new Map(fresh.evaluatedRoles.map(role => [role.characterId, role.modules]));
    const sections = { ...prior.sections };
    for (const [module, value] of Object.entries(fresh.sections)) {
        if (fresh.failedSections?.includes(module)) continue;
        const field = module === 'external' ? 'ledgerReadings' : 'characters';
        const kept = (sections[module]?.[field] ?? []).filter(row => module === 'external'
            ? !fresh.frame.ledgerEntries?.some(e => e.characterId === row.characterId && e.key === row.key)
            : !selected.get(row.characterId)?.includes(module));
        let replacements = value[field];
        if (module === 'personality') {
            replacements = retainPersonalityAnchors(prior.sections.personality?.characters ?? [], replacements, prior.frame, fresh.frame, selected);
        } else if (module === 'state') {
            replacements = retainRejectedStateReadings(prior, fresh.frame, replacements, rejectedStateFields);
        }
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
        ...mergedTimingRules('desire', prior, fresh, selected, 'desireCausal'),
        ...mergedTimingRules('personality', prior, fresh, selected),
        ...mergedTimingRules('emotion', prior, fresh, selected),
        ...Object.assign({}, ...profileConsumers.map(consumer =>
            mergedTimingRules(consumer, prior, fresh, selected, consumer + 'Profile'))),
        personalityCandidates: union(prior.frame.personalityCandidates, fresh.frame.personalityCandidates, 'candidateId'),
        relationshipCandidates: union(prior.frame.relationshipCandidates, fresh.frame.relationshipCandidates, 'candidateId') };
    const evaluatedRoles = roles.flatMap(({ characterId }) => {
        const oldModules = (prior.evaluatedRoles ?? prior.frame.roles).find(role => role.characterId === characterId)?.modules ?? [];
        const nextModules = selected.get(characterId) ?? [];
        const modules = [...new Set([...oldModules, ...nextModules])];
        return modules.length ? [{ characterId, modules }] : [];
    });
    const opening = mergeOpening(prior.opening, fresh, selected);
    if (fresh.frame.evidenceIdentityVersion===1 && sections.desire && !fresh.failedSections?.includes('desire')) {
        sections.desire=preserveCurrentGoalIds(prior.sections.desire,sections.desire,fresh.frame,selected);
    }
    if (fresh.frame.evidenceIdentityVersion===1 && opening && sections.desire) {
        sections.desire={...sections.desire,characters:sections.desire.characters.map(actor=>{
            if (!selected.get(actor.characterId)?.includes('desire') || fresh.failedSections?.includes('desire')) return actor;
            const goals=opening.find(r=>r.characterId===actor.characterId)?.desire??[];
            const newGoals=fresh.opening?.find(r=>r.characterId===actor.characterId)?.desire??[];
            const remap = row => {
                const from=row.id && newGoals.find(x=>x.desire.id===row.id);
                if (!from) return row;
                const at=from.identityAddress;
                const matches=goals.filter(x=>{
                    const old=x.identityAddress;
                    return x.desire.rootCategory===from.desire.rootCategory && x.desire.target===from.desire.target && x.desire.polarity===from.desire.polarity
                        && (at && old ? at.origin===old.origin && ((at.start<=old.start&&at.end>=old.end)||(old.start<=at.start&&old.end>=at.end))
                            : (x.desire.id===row.id || x.desire.aliasIds?.includes(row.id)));
                });
                return matches.length===1 ? {...row,id:matches[0].desire.id} : null;
            };
            return {...actor,desires:actor.desires?.map(remap).filter(Boolean)??[],
                ...(actor.goalCorrections&&{goalCorrections:actor.goalCorrections.map(remap).filter(Boolean)})};
        })};
    }
    return { ...fresh, frame, sections, evaluatedRoles, ...(opening && { opening }), failedSections: (fresh.failedSections ?? []).filter(key => !sections[key]),
        relationshipStatuses: union(prior.relationshipStatuses, fresh.relationshipStatuses, 'characterId') };
}

export function createTurnRuntime({ archive, getContext, getConfig, getRoles, getCurrentUserId, getGuard,
    personalityAnchorValueVersion = 2, personalityEvidenceVersion = 0, personalityConditionVersion = 0, personalityAdmissionVersion = 0,
    authorStatuses = async () => [], getWorldbookSources, getPlayerProfile = currentPersonaMaterial,
    call = callDirect, publish, onView = () => {}, onResult = () => {},
    onActivityChange = () => {}, onBootstrapProgress, readHistory = readBootstrapHistory }) {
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
        if (!active) return;
        active.controller.abort();
        active = null;
        onActivityChange();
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
        if (view.init && !options.replaceChoice && options.setupToken === undefined) return view;
        if (active && options.replaceChoice) throw new Error('判定正在进行，请等待结束后再更改建档选择。');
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
        const turn = buildJudgeTurn({ chat: context.chat, currentUserId, currentUserName: context.name1, personalityAnchorValueVersion: personalityProtocolForView(view, personalityAnchorValueVersion),
            roles: getRoles(), selectedIds: new Set([characterId]), contextWindow: cfg.contextWindow, sliceOrigin:true,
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

    async function judge({ trigger, selectedIds, moduleSwitches, includeAuthorMarkup, controller, bootstrapOverride, trace, firstMessage }) {
        const cfg = getConfig();
        const live = getContext();
        const guard = getGuard();
        const currentUserId = await getCurrentUserId();
        const fresh = () => !controller.signal.aborted && guard.isValid() && getConfig().enabled;
        if (!fresh()) return { status: 'stale' };
        const headView = await archive.open({ currentUserId });
        if (!fresh()) return { status: 'stale' };
        if (headView.awaitingResetSetup) return { status: 'skipped', reason: 'resetNeedsInit' };
        if (trigger === 'automatic' && firstMessage && headView.savedGreeting) {
            return { status: 'skipped', reason: 'greeting-reopened' };
        }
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
        const choice = (trigger === 'manual' && bootstrapOverride) || view.init || {};
        const mode = choice.mode === 'fromNow' || choice.mode === 'current' ? 'current' : choice.mode === 'full' ? 'full' : 'quick';
        const useSlices = mode === 'quick' && choice.useAnima === true;
        const mayNeedSlices = useSlices && (rebuilding || roles.some(role => role.trackingEnabled !== false
            && !role.paused && (!selectedIds || selectedIds.has(role.characterId))
            && Object.entries(role.modules).some(([key, value]) => value.analyze && needsOpening(
                previousActors[role.characterId], key === 'relation' ? 'relationship' : key, currentUserId))));
        const turnOptions = { chat: context.chat, currentUserId, currentUserName: context.name1, personalityAnchorValueVersion: personalityProtocolForView(view, personalityAnchorValueVersion),
            previousClockEnd: rebuilding ? undefined : view.beforeState?.clock?.end,
            deferCardMaterials: Boolean(getWorldbookSources),
            allowCardOnly: !view.beforeState?.turnId || roles.some(role => !previousActors[role.characterId] && (!selectedIds || selectedIds.has(role.characterId))),
            roles, selectedIds, includeAuthorMarkup, allowEmptyRoster: trigger === 'automatic',
            limit: cfg.maxCharactersPerCall, contextWindow: cfg.contextWindow,
            excludeVariableUpdates: cfg.excludeVariableUpdates, preprocessRules: cfg.preprocessRules,
            resolveMessageId: view.resolveMessageId, expandReadMacro: origin ? undefined : expression => readHostVariableMacro(context, expression),
            getRelationship: (id, targetId) => {
                const actor = view.beforeState?.characters?.[id];
                const relation = actor?.relationship;
                if (relation?.targetId !== targetId) return null;
                return { characterId: id, targetId, values: relationshipRankingFields(actor, id, targetId) };
            } };
        // Select the actual roster from this reply without reading earlier prose.
        // An untracked or absent actor with a missing module must not change an ordinary turn.
        let turn = buildJudgeTurn({ ...turnOptions, sliceOrigin: mayNeedSlices });
        const sliceOrigin = mayNeedSlices && turn.ok && (rebuilding || turn.frame.roles.some(role =>
            role.modules.some(key => needsOpening(previousActors[role.characterId], key, currentUserId))));
        if (mayNeedSlices && !sliceOrigin) turn = buildJudgeTurn(turnOptions);
        if (!turn.ok) return { status: 'skipped', reason: turn.reason };
        if (!view.turnId) return { status: 'skipped', reason: 'ambiguousMessageRef' };
        const callForTurn = (config, messages, options) => {
            const invoke = signal => call(config, messages, { ...options, signal, trigger, floor:turn.targetMessageIndex, trace });
            if (origin || config.apiMode !== 'direct'
                || !['baseline-repair', 'personality-audit', 'personality-fact-review'].includes(options.stage)) {
                return invoke(options.signal);
            }
            // Ending ONLY the optional pass keeps the original freshness and save guards.
            const child = new AbortController();
            const abort = () => child.abort();
            if (controller.signal.aborted) abort();
            else controller.signal.addEventListener('abort', abort, { once:true });
            return trace.duringSupplement(options.stage, child, async () => {
                try {
                    const result = await invoke(child.signal);
                    child.signal.throwIfAborted();
                    return result;
                } finally { controller.signal.removeEventListener('abort', abort); }
            });
        };
        const saveFailure = error => {
            trace.finish(error?.message === 'archive-stale' ? 'stale' : 'failed', error?.message);
            throw error;
        };
        if (origin && (turn.frame.current.length !== origin.input.frame.current.length || !turn.frame.current.every((item, index) => {
            const stored = origin.input.frame.current[index];
            return item.messageRef === stored.messageRef && item.text === stored.text && item.speaker === stored.speaker && item.isUser === stored.isUser;
        }))) return { status: 'skipped', reason: 'originSourceChanged' };
        const isCurrent = () => fresh() && isJudgeTurnCurrent(turn.guard, {
            chat: activeChat(), currentUserId, resolveMessageId: view.resolveMessageId });
        const [worldbookSources, player] = turn.frame.clockOnly || !turn.frame.roles.length ? [[], null] : await Promise.all([
            getWorldbookSources?.(context, turn.frame.roles, controller.signal, isCurrent),
            getPlayerProfile(context, currentUserId),
        ]);
        if (!isCurrent() || await getCurrentUserId() !== currentUserId) return { status: 'stale' };
        const enriched = attachWorldbookMaterials(turn.frame.roles, worldbookSources);
        const cardOnly = turn.frame.cardOnlyInitialization;
        const materialRoles = cardOnly ? enriched.map(role => ({ ...role, modules: role.modules.filter(key =>
            role.materials?.length || (key === 'relationship' && role.relationshipMaterials?.length)) })).filter(role => role.modules.length) : enriched;
        if (cardOnly && !materialRoles.length) return { status: 'skipped', reason: 'shortBody' };
        turn.frame = { ...turn.frame, roles: materialRoles, ...(player && { playerProfile: player }) };
        const actorNeeds = Object.fromEntries(turn.frame.roles.map(({ characterId, modules }) => [characterId,
            modules.filter(key => needsOpening(previousActors[characterId], key, currentUserId))]));
        const firstRead = Object.values(actorNeeds).some(keys => keys.length > 0);
        const readEarlier = !turn.frame.clockOnly && !turn.frame.cardOnlyInitialization &&
            (sliceOrigin || (!useSlices && mode !== 'current' && (firstRead || Boolean(bootstrapOverride))));
        const historyRoles = sliceOrigin && !rebuilding ? turn.frame.roles.flatMap(role => {
            const modules = actorNeeds[role.characterId];
            return modules.length ? [{ ...role, modules }] : [];
        }) : turn.frame.roles;
        const sourceOptions = { context, turn, mode, useAnima: choice.useAnima === true,
            contextWindow: cfg.contextWindow, preprocessRules: cfg.preprocessRules, excludeVariableUpdates: cfg.excludeVariableUpdates,
            resolveMessageId: view.resolveMessageId, signal: controller.signal };
        const storedFrame = view.storedInput?.frame;
        const savedSliceFrame = sliceOrigin && !bootstrapOverride && storedFrame?.bootstrapCoverage?.mode === 'anima'
            && !storedFrame.bootstrapCoverage.personalityReviewIncomplete
            && storedFrame.currentUserId === currentUserId && historyRoles.every(role =>
                storedFrame.roles.some(old => old.characterId === role.characterId
                    && role.modules.every(key => old.modules.includes(key)))) ? storedFrame : null;
        let sources = savedSliceFrame ? {history:savedSliceFrame.bootstrapHistory ?? [], coverage:savedSliceFrame.bootstrapCoverage,
            animaFacts:savedSliceFrame.confirmedBackground?.animaFact ? [savedSliceFrame.confirmedBackground.animaFact] : []}
            : readEarlier ? await readHistory(sourceOptions) : null;
        if (!isCurrent()) return { status: 'stale' };
        let history = savedSliceFrame?.bootstrapHistory ?? markAnimaBackgrounds(sources,
            sliceOrigin && !bootstrapOverride ? view.init?.animaBackground : undefined, currentUserId);
        let personalityHistory;
        const personalityReviewIssues = [];
        let bootstrapIssue = sliceOrigin && sources?.coverage.cutoff > 0
            && !history.length && !sources.coverage.anima?.accepted ? 'missingAnimaSlices' : undefined;
        if ((mode === 'full' || sliceOrigin) && history.length && !savedSliceFrame) {
            if (cfg.apiMode !== 'direct' || !checkApiConfig(cfg).ok) return { status: 'failed', reason: 'config' };
            let storage;
            try { storage = globalThis.sessionStorage; } catch { /* storage can be disabled */ }
            try {
                history = await reviewHistory(history, { call:callForTurn, roles: historyRoles.map(({ characterId, name, modules }) =>
                    ({ characterId, name, modules })), knownTargets: turn.frame.knownTargets,
                    player: { id: currentUserId, name: context.name1 }, config: cfg,
                    scope: [context.chatId, context.groupId, context.characterId, currentUserId], signal: controller.signal,
                    isCurrent, progress: onBootstrapProgress, storage,
                    ...(turn.frame.personalityAnchorValueVersion >= 3 && {onPersonalityHistory: rows => { personalityHistory = rows; },
                        onPersonalityReviewIssue: issue => personalityReviewIssues.push(issue)}) });
            } catch (error) {
                if (!isCurrent()) return { status: 'stale' };
                if (error?.kind) {
                    trace.finish('failed', error.kind);
                    return { status:'failed', reason:error.kind, stage:'bootstrap-history' };
                }
                if (!sliceOrigin) throw error;
                bootstrapIssue = 'incompleteAnimaReview';
            }
        }
        if (bootstrapIssue) {
            const continuing = turn.frame.roles.map(role => ({ ...role, modules: role.modules.filter(
                key => !actorNeeds[role.characterId].includes(key)) })).filter(role => role.modules.length);
            if (rebuilding || !continuing.length || turn.frame.sliceOnlyInitialization) {
                return { status: 'skipped', reason: bootstrapIssue };
            }
            // Keep tracking established modules. A failed slice read must leave
            // the newly enabled modules eligible to initialize on a retry.
            turn.frame = { ...turn.frame, roles: continuing };
            sources = null;
            history = [];
        }
        const mentions = indexMentions(turn.frame);
        const storyMaterials = !bootstrapIssue && savedSliceFrame?.storyMaterials ? savedSliceFrame.storyMaterials.filter(row=>turn.frame.roles.some(role=>role.characterId===row.characterId))
            : (bootstrapIssue ? [] : personalityHistory ?? history).flatMap(row => row.isUser ? [] : row.sourceKind === 'animaSlice'
            ? [...mentions(row.text)].filter(id => id && turn.frame.roles.some(role => role.characterId === id))
                .map(characterId => ({...row,characterId}))
            : row.speakerId ? [{...row,characterId:row.speakerId}] : []);
        const personalityRoles = turn.frame.roles.filter(role => role.modules.includes('personality'));
        const codes = source => Object.fromEntries(personalityRoles.map(({ characterId }) =>
            [characterId, missingPersonalityAnchorCodes(previousActors[characterId]?.personality, source)]));
        const personalityInitCodes = codes('card'), personalityStoryInitCodes = codes('story');
        const personalityCardKeys = {};
        const intakeVersion = bootstrapOverride || !view.storedInput ? personalityEvidenceVersion
            : view.storedInput.frame?.personalityEvidenceVersion;
        const admissionVersion = bootstrapOverride || !view.storedInput ? personalityAdmissionVersion
            : view.storedInput.frame?.personalityAdmissionVersion;
        const conditionVersion = bootstrapOverride || !view.storedInput ? personalityConditionVersion
            : view.storedInput.frame?.personalityConditionVersion;
        // A legacy v4 trial only changed scoring. Old frames must not opt into
        // new defaults simply because their estimator also accepted integers.
        const priorFrame = view.storedInput?.frame ?? view.activeHeadInput?.frame;
        const referenceMode = turn.frame.personalityAnchorValueVersion === 4 &&
            (!priorFrame || priorFrame.personalityReferenceVersion === 1);
        const factIntake = intakeVersion===1 && turn.frame.personalityAnchorValueVersion >= 3 && !bootstrapIssue &&
            (Boolean(bootstrapOverride) || view.storedInput?.frame?.personalityEvidenceVersion===1
            || personalityRoles.some(r=>actorNeeds[r.characterId]?.includes('personality')));
        const identities = turn.frame.roles.map(role => [role.characterId,role.name,role.aliases]);
        for (const role of personalityRoles) {
            const id = role.characterId;
            if (!(turn.frame.personalityAnchorValueVersion >= 3)) continue;
            if (!storyMaterials.some(item => item.characterId === id)) personalityStoryInitCodes[id] = [];
            if (!role.materials?.length) { personalityInitCodes[id] = []; continue; }
            const fingerprint = sha256(JSON.stringify([turn.frame.personalityAnchorValueVersion, id, currentUserId, context.name1,
                identities, turn.frame.knownTargets, cfg.apiMode, cfg.apiUrl, cfg.model, cfg.judgePromptPrefix, role.materials]));
            personalityCardKeys[id] = fingerprint;
            const reviewed = previousActors[id]?.personality?.reviewedCard;
            if (!bootstrapOverride && trigger !== 'manual' && reviewed?.key === fingerprint && Array.isArray(reviewed.codes)) {
                personalityInitCodes[id] = personalityInitCodes[id].filter(code => !reviewed.codes.includes(code));
            }
        }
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
        const animaRecall = view.storedInput?.frame.currentUserId === currentUserId && view.storedInput.frame.animaRecall
            || replyRecall(context,turn.targetMessageIndex,currentUserId);
        const frame = prepareTurnFrame(view.beforeState, { ...turn.frame, ...(animaRecall && {animaRecall}), bootstrapVersion: 1,
            ...(referenceMode && {personalityReferenceVersion:1}),
            authorScale: true,
            loadEnabled: cfg.loadEnabled !== false, allowRelationshipBaselineRepair: !bootstrapIssue && (firstRead || Boolean(bootstrapOverride)),
            allowPersonalityAudit: !bootstrapIssue && (Boolean(bootstrapOverride) || personalityRoles.some(
                role => actorNeeds[role.characterId]?.includes('personality'))),
            initializePersonality: personalityInitIds.length > 0,
            ...(factIntake && personalityInitIds.length && {personalityEvidenceVersion:1,
                ...(conditionVersion===1 && {personalityConditionVersion:1,
                    ...(admissionVersion===1 && {personalityAdmissionVersion:1})})}),
            ...(Object.keys(personalityCardKeys).length && {personalityCardKeys}),
            personalityInitIds, personalityInitCodes, personalityStoryInitCodes, relationshipInitIds,
            allowRelationshipInitialization: relationshipInitIds.length > 0, openingActors,
            ...(sources && { bootstrapHistory: history, bootstrapCoverage: personalityReviewIssues.length
                ? {...sources.coverage, personalityReviewIncomplete:true} : sources.coverage }),
            ...(confirmedBackground && { confirmedBackground }),
            ...(storyMaterials.length && { allowStoryInitialization: true, storyMaterials }),
            ledgerEntries: authorEntriesForTurn(cfg, turn.frame.roles.map(role => role.characterId), currentUserId) }, turn.timing, {replacing:view.known});
        const generation = lastGeneration?.metadata === context.chatMetadata && (lastGeneration.disabled
            || (lastGeneration.player === currentUserId && lastGeneration.turnId === view.beforeState?.turnId)) ? lastGeneration : null;
        // Manual replacement uses the decision opportunities actually offered for that historical generation.
        if (view.known && Array.isArray(view.storedInput?.frame.forcedDesires)) frame.forcedDesires = view.storedInput.frame.forcedDesires;
        else if (generation) frame.forcedDesires = generation.forcedDesires;
        turn.frame = frame;
        const previousStatuses = Object.values(previousActors).map(actor => actor.relationshipPresentation)
            .filter(row => row && row.targetId === currentUserId);
        const sameFloorReviews = view.storedInput?.frame?.currentUserId === currentUserId
            ? (view.storedInput.relationshipStatuses ?? []).filter(row => row.authorReview)
                .map(({ characterId, authorReview }) => ({ characterId, targetId:currentUserId, authorReview })) : [];
        const authorReview = frame.clockOnly ? [] : await authorStatuses(context, turn, controller.signal, isCurrent, includeAuthorMarkup,
            { history: sources?.history ?? [], resolveMessageId: view.resolveMessageId, previousStatuses, worldbookSources,
                reviewCaches:[...sameFloorReviews, ...previousStatuses], collectReview:true });
        if (authorReview.readouts?.length) frame.authorReadouts = authorReview.readouts;
        if (authorReview.previousStages?.length) frame.authorStagesBefore = authorReview.previousStages;
        let relationshipStatuses = Array.isArray(authorReview) ? authorReview : null;
        if (!isCurrent() || await getCurrentUserId() !== currentUserId) return { status: 'stale' };
        const apiProblem = cfg.apiMode !== 'direct' || !checkApiConfig(cfg).ok;
        if (apiProblem && trigger === 'manual' && !frame.clockOnly) {
            relationshipStatuses ??= authorReview.finish();
            const result = { status: relationshipStatuses.some(row => row.author) ? 'local-preview' : 'failed', reason: 'config', diagnostics: [] };
            onResult(result, turn, { relationshipStatuses }, trigger);
            return result;
        }
        if (sources) onBootstrapProgress?.({ phase: 'judge', done: 1, total: 1, floors: sources.coverage.floors.length });
        const reviewReadouts = (parsed, evaluated) => {
            const reviewed = evaluated.filter(role => role.modules.includes('relationship')
                && !parsed?.failedSections?.includes('relationship') && !parsed?.failedCharacterSections?.some(row =>
                    row.characterId === role.characterId && row.section === 'relationship')).map(role => role.characterId);
            const statuses = authorReview.finish(parsed?.authorReview, reviewed);
            const ref = frame.current.at(-1)?.messageRef;
            const readouts = statuses.flatMap(({ author, characterId }) =>
                (author?.readings ?? []).filter(row => row.messageRef === ref).map(row => ({ ...row, characterId })));
            if (readouts.length) frame.authorReadouts = readouts;
            return readouts;
        };
        const judged = frame.clockOnly || !frame.roles.length ? { status: 'no-change', calls: 0, diagnostics: [] }
            : apiProblem ? { status: 'failed', reason: 'config', calls: 0, diagnostics: [] }
            : await runJudgement(authorReview.requests?.length ? { ...frame, authorReviewRequests:authorReview.requests } : frame,
                { trigger, replacing: view.known, mode: cfg.judgeMode, maxTokens: cfg.maxTokens, promptPrefix: cfg.judgePromptPrefix,
                    ...(!Array.isArray(authorReview) && { verifyAuthorReadouts: reviewReadouts }),
                call: (messages, opts) => callForTurn(cfg, messages, opts), signal: controller.signal, isCurrent });
        const result = bootstrapIssue ? { ...judged, bootstrapIssue } : personalityReviewIssues.length
            ? { ...judged, diagnostics:[...(judged.diagnostics ?? []), ...personalityReviewIssues] } : judged;
        if (!isCurrent() || await getCurrentUserId() !== currentUserId
            || (sources && !savedSliceFrame && !isBootstrapHistoryCurrent(sources, sourceOptions))) {
            trace.finish('stale', '判定期间聊天、回复或建档资料发生变化');
            return { status: 'stale' };
        }
        // Preserve normal clock advancement on an established archive and the
        // separate semantic rejection policy. A transport failure cannot create a first record.
        const failedFirstCall = view.setup?.locked === false && ['detail','scout'].includes(result.stage)
            && !['invalid-detail','invalid-scout','detail-incomplete','scout-incomplete'].includes(result.reason);
        const degraded = result.status === 'failed' && trigger === 'automatic' && !failedFirstCall;
        const reviewedRoles = result.status === 'accepted' && !result.parsed?.truncated && !result.parsed?.failedSections?.includes('relationship')
            ? (result.evaluatedRoles ?? frame.roles).filter(role => role.modules.includes('relationship')).map(role => role.characterId) : [];
        relationshipStatuses ??= authorReview.finish(result.parsed?.authorReview, reviewedRoles);
        if (result.status !== 'accepted' && result.status !== 'no-change' && !degraded) {
            trace.finish('failed', result.reason);
            onResult(result, turn, { relationshipStatuses }, trigger);
            return result;
        }
        const failedSections = degraded ? [...new Set(frame.roles.flatMap(role => role.modules))] : result.parsed?.failedSections ?? [];
        const evaluatedRoles = (result.status === 'accepted' ? result.evaluatedRoles ?? frame.roles : [])
            .map(({ characterId, modules }) => ({ characterId, modules: modules.filter(key => !failedSections.includes(key)) }));
        const timing = result.elapsedEvidence ? { ...turn.timing, elapsedEvidence: result.elapsedEvidence } : turn.timing;
        const input = mergeJudgedTurn(view.known ? view.storedInput : null, { frame, timing, evaluatedRoles,
            sections: degraded ? {} : result.parsed?.sections ?? {}, failedSections,
            ...(result.parsed?.opening && { opening: result.parsed.opening }),
            ...(degraded && { judgementFailure: result.reason }),
            relationshipStatuses, injectionRoles: roles.map(({ characterId, characterName, aliases, role, modules, paused, trackingEnabled }) =>
                ({ characterId, characterName, role, modules, ...(aliases?.length && {aliases:[...aliases]}),
                    ...(paused && {paused:true}), ...(trackingEnabled === false && {trackingEnabled:false}) })) }, result.parsed?.rejectedStateFields);
        for (const role of input.frame.roles) {
            if (!role.modules.includes('relationship')) continue;
            const identities = (input.sections.relationship?.characters ?? [])
                .filter(row => row.characterId === role.characterId && row.targetId === currentUserId)
                .flatMap(row => row.identities ?? []);
            if (!identities.length) continue;
            const saved = input.relationshipStatuses.find(row => row.characterId === role.characterId);
            const previous = previousStatuses.find(row => row.characterId === role.characterId && row.filterBasis === saved?.filterBasis);
            const assessment = readRelationshipStatus(input.frame, role.characterId, previous?.assessment, identities);
            if (saved) input.relationshipStatuses = input.relationshipStatuses.map(row => row === saved ? { ...row, assessment } : row);
            else input.relationshipStatuses = [...input.relationshipStatuses, { characterId: role.characterId, assessment }];
        }
        if (origin) {
            if (!evaluatedRoles.length || failedSections.length) {
                trace.finish('failed', 'incomplete-rebuild');
                return { status: 'failed', reason: 'incomplete-rebuild' };
            }
            trace.pending();
            const rebuilt = await archive.rebuildFromOrigin(headView, { recordId: origin.recordId,
                input: rebuildOriginInput(origin.input, input), isCurrent,
                summary: (state, record) => readingSummary(state, record.frame.roles),
                present: (state, before, record, previousDisplay) => ({ ...project(record, state, before, getConfig()),
                    ...(previousDisplay?.consumed && { consumed: previousDisplay.consumed }) }) }).catch(saveFailure);
            trace.finish('saved', undefined, rebuilt);
            if (!fresh()) return { status: 'stale' };
            await refresh();
            return { status: 'rebuilt', replayedFloors: rebuilt.replayed, position: origin.position };
        }
        trace.pending();
        const saved = await archive.commit(view, { input, isCurrent, summary: state => readingSummary(state, input.frame.roles),
            present(state, previous) {
                const output = project(input, state, previous, getConfig());
                const consumed = view.known ? view.activeHeadPresentation?.consumed : generation
                    ? { sourceTurnId: previous?.turnId, xml: generation.xml, forcedDesires: generation.forcedDesires } : null;
                return consumed ? { ...output, consumed } : output;
            },
        }).catch(saveFailure);
        trace.finish(degraded ? 'degraded' : 'saved', result.stoppedSupplement
            ? (result.stoppedSupplement.reason === 'abort' ? 'supplement-ended' : 'supplement-failed') : result.reason, saved);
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
    function run({ trigger = 'automatic', selectedIds, moduleSwitches, includeAuthorMarkup = true, bootstrapOverride, firstMessage = false } = {}) {
        const cfg = getConfig();
        if (!cfg.enabled || (trigger === 'automatic' && !cfg.judgeEnabled)) return Promise.resolve({ status: 'disabled' });
        const ctx = getContext();
        const message = ctx.chat?.at(-1);
        const key = JSON.stringify([ctx.chatId, ctx.groupId, ctx.characterId, ctx.name1, ctx.userAvatar ?? ctx.user_avatar,
            ctx.chat?.length, message?.swipe_id, message?.mes]);
        // Keep only a digest in this operation. Never persist a key or request options.
        const selection = trigger === 'manual' ? sha256(JSON.stringify([
            selectedIds && [...selectedIds].sort(), moduleSwitches, includeAuthorMarkup, bootstrapOverride, cfg, getRoles(),
        ])) : null;
        if (active?.key === key && active.message === message && active.metadata === ctx.chatMetadata
            && active.guard.isValid() && !active.controller.signal.aborted
            && (trigger === 'automatic' || (active.trigger === trigger && active.selection === selection))) return active.promise;
        active?.controller.abort();
        const controller = new AbortController();
        const operation = { key, controller, message, metadata:ctx.chatMetadata, guard:getGuard(), trigger, selection };
        active = operation;
        const trace = operation.trace = createTurnReceipt();
        operation.promise = judge({ trigger, selectedIds, moduleSwitches, includeAuthorMarkup, controller, bootstrapOverride, trace, firstMessage })
            .then(result => {
                trace.finish(['stale','cancelled'].includes(result.status) ? 'stale' : 'skipped', result.reason ?? result.status);
                return result;
            })
            .catch(error => {
                const stale = controller.signal.aborted || error?.message === 'archive-stale';
                trace.finish(stale ? 'stale' : 'failed', error?.message);
                if (stale) return { status: 'stale' };
                throw error;
            })
            .finally(() => {
                if (active !== operation) return;
                active = null;
                onActivityChange();
            });
        onActivityChange();
        return operation.promise;
    }
    function stopSupplement(runId, stage) {
        const context = getContext();
        return Boolean(active && active.metadata === context.chatMetadata && active.message === context.chat?.at(-1)
            && active.guard.isValid() && !active.controller.signal.aborted && active.trace.stopSupplement(runId, stage));
    }
    return { run, refresh, initialize, setRoster, listAnimaBackgrounds, stopSupplement, pending: () => active?.promise, cancel: invalidated,
        previewInjection(view) {
            const cfg = getConfig();
            if (!cfg.enabled || cfg.injectEnabled === false) return '';
            return project(view.activeHeadInput, view.state, view.activeHeadBeforeState, cfg).xml;
        },
        clearInjection({ forgetGeneration = false } = {}) {
            if (forgetGeneration) lastGeneration = undefined;
            inject('');
        } };
}
