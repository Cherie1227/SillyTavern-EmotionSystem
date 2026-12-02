import { DEFAULT_SETTINGS, EXTENSION_VERSION, STORAGE_KEY } from './core/constants.js';
import { BACKUP_STORAGE_KEY, addRollingStateBackup, createBackupDownload, listStateBackups, parseStateBackup } from './core/backup.js';
import { clone, createCharacterState, createChatState, ensureChatState } from './core/state.js';
import { packRelationshipState } from './core/relationship-storage.js';
import { affectBefore, checkAffectAfter, inputSignature, keepAffectInput, prepareAffectHistory, recordAffect, remapAffectHistory, replaceAffectFloor, settleAffectEdit } from './core/affect-history.js';
import { restoreLatestSnapshot } from './core/update.js';
import { getDriveId, getMotivationView } from './core/motivation.js';
import { deletedRange, prunePersonalityTurns, reindexChatHistory, updatePersonalityMinutes } from './core/chat-history.js';
import { getEmotionAppraisalSchema, normalizeAppraisal, normalizeCharacterName, npcCharacterId, parseAppraisalJson } from './core/schema.js';
import { buildInjectionPlan } from './core/injection.js';
import { filterJudgeText } from './core/input-filter.js';
import { buildJudgeMessages, createTurnId } from './core/prompt.js';
import { apiCredentialRedactor, fetchIndependentModels, requestIndependentAppraisal, testIndependentConnection } from './core/api.js';
import { createIOInspector, generationIORecord } from './core/io-inspector.js';
import { createEmotionPanelController } from './ui/panel.js';
import { discoverCandidates } from './core/candidates.js';
import { personalityFields, runPersonalityAnalysis } from './core/personality-workflow.js';
import { runRelationshipAnalysis } from './core/relationship-workflow.js';
import { recoverVariantRelationshipSources } from './core/relationship-variant.js';
import { listRelationshipPrompts, normalizeRelationshipSettings } from './core/relationship-sources.js';
import { currentRelationshipSources, meaningfulSources, relationshipConfig, sourcesForRecordedTurn } from './core/relationship-context.js';
import { readUserPersona } from './core/profiles.js';
import { MAX_PINNED, normalizeWorldbookPreferences, prepareWorldActivations, resolveWorldbookSnapshot, worldEntryId } from './core/worldbooks.js';
import { listHostBooks, listHostRows, loadHostBook, readBookScopes } from './core/worldbook-host.js';
import { ensureApiProfiles, getActiveApiProfile } from './core/api-profiles.js';
import { buildTestLog } from './core/log-export.js';
import { buildJudgeInput } from './core/judge-input.js';
import { buildCharacterRoster, createWorldCharacter, synchronizeCharacterRoster } from './core/roster.js';

const PROMPT_ID = STORAGE_KEY;
let context;
let initialized = false;
let settingsLoading;
let panelLoading;
// A chat switch or explicit state replacement starts a new queue. Late replies
// from the previous queue must never write into the current chat.
let analysisQueue = Promise.resolve();
let session = 0;
let panelController;
let observedBookScopes = new Map();
let pendingWorldGeneration;
let pendingRelationshipGeneration;
const sessionSeeds = new WeakMap();
let pendingGenerationInjection = null;
let pendingInjectionOwner;
let observedMessages = [];
const ioInspector = createIOInspector(() => panelController?.renderIO?.());

function rememberChatMessages() {
    observedMessages = (liveContext().chat || []).slice();
}

function invalidateAnalysis(keepIO = false) {
    if (!keepIO) ioInspector.clear();
    session += 1;
    analysisQueue = Promise.resolve();
}

function liveContext() {
    context = globalThis.SillyTavern.getContext();
    return context;
}

function chatIdentity() {
    const current = liveContext();
    return current.chatId == null ? current.chatMetadata
        : JSON.stringify([current.groupId, current.characterId, current.chatId]);
}

function notify(message, type = 'info') {
    globalThis.toastr?.[type]?.(message, '长线情绪系统');
}

function setStatus(message) {
    for (const id of ['emotion-system-status', 'emotion-system-panel-status']) {
        const element = document.getElementById(id);
        if (element) element.textContent = message;
    }
    panelController?.render();
}

function getSettings() {
    const store = liveContext().extensionSettings;
    if (!store[STORAGE_KEY]) store[STORAGE_KEY] = clone(DEFAULT_SETTINGS);
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
        if (!Object.hasOwn(store[STORAGE_KEY], key)) store[STORAGE_KEY][key] = clone(value);
    }
    return ensureApiProfiles(store[STORAGE_KEY]);
}

function getChatState() {
    if (!liveContext().chatMetadata) return createChatState();
    // Reading or previewing must not replace the stored object. Keeping it detached
    // also lets saveChatState capture the actual pre-write state as a backup.
    return ensureChatState(context.chatMetadata[STORAGE_KEY]);
}

async function saveChatState(state, { backupReason = 'before-save', cancelPending = false, keepIO = false } = {}) {
    const metadata = liveContext().chatMetadata;
    if (!metadata) throw new Error('当前没有可保存状态的聊天。');
    if (cancelPending) invalidateAnalysis(keepIO);
    const previous = metadata[STORAGE_KEY];
    const previousBackups = metadata[BACKUP_STORAGE_KEY];
    const next = ensureChatState(state);
    next.relationshipSeed ||= relationshipSeed(state);
    addRollingStateBackup(metadata, previous, {
        extensionVersion: EXTENSION_VERSION,
        reason: backupReason,
    });
    const stored = packRelationshipState(next);
    metadata[STORAGE_KEY] = stored;
    try {
        await context.saveMetadata();
    } catch (error) {
        // A rejected write must remain retryable without undoing a newer local edit.
        if (metadata[STORAGE_KEY] === stored) {
            if (previous === undefined) delete metadata[STORAGE_KEY];
            else metadata[STORAGE_KEY] = previous;
            if (previousBackups === undefined) delete metadata[BACKUP_STORAGE_KEY];
            else metadata[BACKUP_STORAGE_KEY] = previousBackups;
        }
        throw error;
    }
    panelController?.renderBackups?.();
    panelController?.renderIO?.();
}

function latestCharacterMessageIndex() {
    if (!Array.isArray(liveContext().chat)) return -1;
    for (let index = context.chat.length - 1; index >= 0; index -= 1) {
        const message = context.chat[index];
        if (!message?.is_user && !message?.is_system && String(message?.mes || '').trim()) return index;
    }
    return -1;
}

function getCardCandidates() {
    liveContext();
    return discoverCandidates({
        characters: context.characters,
        characterId: context.characterId,
        groups: context.groups,
        groupId: context.groupId,
        chat: context.chat,
        historyLength: getSettings().historyLength,
    });
}

function getCandidates() {
    return getRoster().characters.filter((character) => character.trackingEnabled !== false);
}

function worldSnapshotForTurn(state, turnId) {
    return state.worldInfoSnapshots.find((snapshot) => snapshot.turnId === turnId)
        || { turnId, status: 'missing', entries: [], omitted: [] };
}

function latestWorldSnapshot(state) {
    const index = latestCharacterMessageIndex();
    return index < 0 ? null : worldSnapshotForTurn(state, createTurnId(index, context.chat[index]));
}

function rosterWorldEntries(state) {
    const prefs = state.worldbookPreferences;
    const rows = pendingWorldGeneration?.activated ?? latestWorldSnapshot(state)?.entries ?? [];
    return rows.filter((row) => !row.disabled && row.content && row.sourceType === 'world'
        && (prefs.mode === 'follow' || prefs.books.includes(row.book)));
}

async function getWorldbookSources() {
    const origin = chatIdentity(), live = liveContext();
    const state = getChatState();
    const books = await listHostBooks(live, observedBookScopes, state.worldbookPreferences);
    if (origin !== chatIdentity()) throw new Error('聊天已切换，请刷新来源。');
    const last = latestWorldSnapshot(state);
    const latest = last && { ...last, entries: last.entries.map(({ content, keys, ...row }) => row) };
    return { preferences: state.worldbookPreferences, books, maxPinned: MAX_PINNED, latest };
}

async function getWorldbookRows(book) {
    const origin = chatIdentity();
    const rows = await listHostRows(liveContext(), book);
    if (origin !== chatIdentity()) throw new Error('聊天已切换，请重新展开世界书。');
    return rows;
}

async function onWorldbookPreferencesChange(next) {
    const origin = chatIdentity();
    if (new Set((next?.pins || []).map((pin) => worldEntryId(pin.book, pin.uid))).size > MAX_PINNED) {
        throw new Error(`每个聊天最多固定 ${MAX_PINNED} 条世界书条目。`);
    }
    const state = getChatState();
    state.worldbookPreferences = normalizeWorldbookPreferences(next);
    state.revision += 1;
    await saveChatState(state);
    if (origin !== chatIdentity()) throw new Error('聊天已切换，请刷新来源。');
    return getWorldbookSources();
}

function getRoster(state = getChatState()) {
    return buildCharacterRoster({
        state, candidates: getCardCandidates(),
        userPersona: getUserPersona(),
        worldInfoEntries: rosterWorldEntries(state),
    });
}

function getPersonalityPlayer() {
    liveContext();
    const persona = getUserPersona();
    const aliases = new Set(['{{user}}']);
    if (persona.name) aliases.add(persona.name);
    if (persona.avatar) {
        for (const message of context.chat || []) {
            if (message.is_user && message.name && (message.original_avatar || message.avatar) === persona.avatar) aliases.add(message.name);
        }
    }
    return { name: persona.name, key: persona.avatar || persona.name || '{{user}}', aliases: [...aliases].sort() };
}

function personalityInput(index) {
    const settings = getSettings();
    return buildJudgeInput({ chat: context.chat, targetMessageIndex: index,
        historyLength: settings.historyLength, preprocessRules: settings.judgePreprocessRules });
}

function relationshipSeed(state) {
    if (state.relationshipSeed) return state.relationshipSeed;
    const id = chatIdentity();
    if (typeof id === 'string') return id;
    if (!id) return '';
    if (!sessionSeeds.has(id)) sessionSeeds.set(id, globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2));
    return sessionSeeds.get(id);
}

function sourceConfig(characterId) {
    return relationshipConfig(getChatState(), characterId, getPersonalityPlayer().key);
}

async function setSourceConfig(characterId, config) {
    const state = getChatState();
    const playerKey = getPersonalityPlayer().key;
    const entry = getRoster(state).characters.find(row => row.characterId === characterId && row.characterKind !== 'user');
    if (!entry) throw new Error('找不到这个角色，请刷新角色列表。');
    const settings = normalizeRelationshipSettings({ ...config,
        relationshipBindings: (config.relationshipBindings || []).map(row => ({ ...row, actor: characterId, playerKey })) });
    state.relationshipPreferences = state.relationshipPreferences.filter(row => row.characterId !== characterId || row.playerKey !== playerKey);
    state.relationshipPreferences.push({ characterId, playerKey, settings });
    state.revision++;
    await saveChatState(state, { backupReason: 'before-relationship-sources', cancelPending: true, keepIO: true });
    refreshInjection();
    if (getSettings().enabled && getSettings().relationshipAutoAnalysis) {
        void analyzeRelationship(characterId).catch(error => setStatus(`关系规则同步失败，可在关系页重试。${error.message}`));
    }
    return settings;
}

function participantHost(current) {
    return {
        getState: getChatState, getPlayer: getPersonalityPlayer, chat: () => liveContext().chat || [],
        getEntry: (id) => getRoster().characters.find((entry) => entry.characterId === id),
        input: personalityInput,
        historyText: message => filterJudgeText(message.mes, { preprocessRules: getSettings().judgePreprocessRules }).text,
        worldInfoForTurn: (turnId) => {
            const state = getChatState();
            const snapshot = worldSnapshotForTurn(state, turnId);
            const prefs = state.worldbookPreferences;
            return { ...snapshot, entries: snapshot.entries.filter((row) =>
                !row.disabled && (prefs.mode === 'follow' || prefs.books.includes(row.book))
                && (row.sourceType !== 'anima-history' || prefs.animaHistory !== 'ignore')) };
        },
        rawMessageForTurn: (turnId, index) => {
            const row = liveContext().chat?.[index];
            return row && createTurnId(index, row) === turnId ? String(row.mes || '') : '';
        },
        relationshipSourcesForTurn: (turnId, index, id) => {
            const state = getChatState(), player = getPersonalityPlayer();
            if (turnId) return sourcesForRecordedTurn(state, turnId, id, player.key);
            const entry = getRoster(state).characters.find(row => row.characterId === id);
            return entry ? currentRelationshipSources(liveContext(), state, entry, player.key) : {};
        },
        request: (messages, schema, metadata) => requestAppraisal(messages, getSettings(), schema, metadata),
        save: async (state) => {
            await saveChatState(state);
            if (current()) panelController?.render();
        },
    };
}

function runPersonality(characterId, current) {
    return runPersonalityAnalysis(characterId, participantHost(current), current);
}

function runRelationship(characterId, current) {
    return runRelationshipAnalysis(characterId, participantHost(current), current);
}

function analyzeRelationship(characterId) {
    const owner = chatIdentity(), originSession = session;
    const playerKey = getPersonalityPlayer().key;
    const current = () => owner === chatIdentity() && originSession === session && getPersonalityPlayer().key === playerKey;
    const run = async () => {
        if (!current()) return;
        const result = await runRelationship(characterId, current);
        if (current()) refreshInjection();
        return result;
    };
    analysisQueue = analysisQueue.then(run, run);
    return analysisQueue;
}

function analyzePersonality(characterId) {
    const origin = chatIdentity();
    const originSession = session;
    const current = () => originSession === session && origin === chatIdentity();
    const run = () => current() ? runPersonality(characterId, current) : { baseline: false, observed: false };
    analysisQueue = analysisQueue.then(run, run);
    return analysisQueue;
}

async function analyzePersonalities(ids, current) {
    for (const id of ids) {
        if (!current()) break;
        try { await runPersonality(id, current); }
        catch (error) {
            if (current()) setStatus(`情绪已结算；人格分析未完成：${error.message}。可在人格页重试。`);
        }
    }
}

async function analyzeRelationships(ids, current, turnId) {
    if (getSettings().relationshipAutoAnalysis === false) return;
    let changed = false;
    for (const id of ids) {
        if (!current()) break;
        try {
            const applied = await runRelationship(id, current);
            changed ||= Boolean(applied?.baseline || applied?.observed);
        } catch (error) {
            if (current()) setStatus(`关系分析未完成，可在关系页重试。${error.message}`);
        }
    }
    if (current() && changed) {
        const preview = refreshInjection();
        const state = getChatState();
        const log = state.injectionLog.find(entry => entry.turnId === turnId);
        if (preview && log && log.text !== preview.text) {
            Object.assign(log, injectionSnapshot(preview));
            state.revision++;
            await saveChatState(state);
        }
    }
}

function timelineParticipants(candidates, appraisal, message, text) {
    const identified = new Set(appraisal.characters.map((row) => row.characterId));
    const speaker = message.original_avatar || message.avatar;
    const namedSpeaker = candidates.filter((entry) => entry.characterName === message.name);
    const currentCard = context.groupId == null ? context.characters?.[context.characterId] : null;
    const selected = currentCard && String(currentCard.avatar || currentCard.name || '');
    return candidates.filter((entry) => entry.characterKind !== 'user' && entry.trackingEnabled !== false && (identified.has(entry.characterId)
        || entry.characterId === speaker || entry.characterId === selected
        || (namedSpeaker.length === 1 && namedSpeaker[0].characterId === entry.characterId)
        || (entry.characterName && text.includes(entry.characterName)))).map((entry) => entry.characterId);
}

function buildInitialPersonalities() {
    if (!getSettings().enabled || !context.chatMetadata) return;
    const candidates = getCardCandidates();
    const active = new Set(candidates.map((entry) => entry.characterId));
    for (const entry of getRoster().characters) {
        if (!active.has(entry.characterId) || entry.trackingEnabled === false || entry.characterKind === 'user') continue;
        if (personalityFields(entry)) void analyzePersonality(entry.characterId).catch(error => {
            console.warn('[EmotionSystem] Personality build:', error.message);
        });
        if (getSettings().relationshipAutoAnalysis) void analyzeRelationship(entry.characterId).catch(error => {
            console.warn('[EmotionSystem] Relationship build:', error.message);
        });
    }
}

async function syncCharacterRoster() {
    const state = getChatState();
    const result = synchronizeCharacterRoster(state, {
        candidates: getCardCandidates(),
        userPersona: getUserPersona(),
        worldInfoEntries: rosterWorldEntries(state),
    });
    if (result.changed) await saveChatState(result.state);
    panelController?.render();
    return result.roster;
}

async function setCharacterTracking(characterId, enabled) {
    const state = getChatState();
    const character = state.characters[characterId];
    if (!character) throw new Error('当前聊天还没有这名角色的状态，请先刷新角色来源。');
    character.trackingEnabled = enabled === true;
    state.revision += 1;
    await saveChatState(state, { cancelPending: true });
    refreshInjection();
}

async function importWorldCharacter(entryId) {
    const state = getChatState();
    const character = createWorldCharacter(state, entryId, rosterWorldEntries(state));
    state.characters[character.characterId] = character;
    state.revision += 1;
    await saveChatState(state);
    refreshInjection();
    return character;
}

function injectionSnapshot(preview) {
    return {
        enabled: preview.enabled,
        text: preview.text,
        truncated: preview.truncated,
        fullLength: preview.fullLength,
        maxChars: preview.maxChars,
        includedCharacters: clone(preview.includedCharacters || []),
        excludedCharacters: clone(preview.excludedCharacters || []),
    };
}

function getUserPersona() {
    return readUserPersona({
        name: context.name1,
        powerUserSettings: context.powerUserSettings,
        chatMetadata: context.chatMetadata,
    });
}

function excludedCharacterNames() {
    const names = [context.name1, getUserPersona().name];
    for (const character of Object.values(getChatState().characters)) {
        if (character.trackingEnabled === false) names.push(character.characterName);
    }
    for (const message of context.chat || []) {
        if (message?.is_user && message.name) names.push(message.name);
    }
    return [...new Set(names.map(normalizeCharacterName).filter(Boolean))];
}

function knownCharacters(state, candidates) {
    const known = new Map();
    for (const character of Object.values(state.characters)) known.set(character.characterId, character);
    for (const candidate of candidates) {
        const stored = state.characters[candidate.characterId];
        known.set(candidate.characterId, { ...stored, ...candidate });
    }
    return [...known.values()].filter((character) => character.trackingEnabled !== false);
}

function judgeMotivationState(character, item, kind) {
    const { motivation } = item;
    const shared = { label: item.label, target: item.target, cause: item.cause };
    const record = kind === 'drive' ? {
        ...shared, id: getDriveId(item), kind: item.kind, value: item.value, goalRef: item.goalRef,
        inferred: item.inferred === true, lastEventId: item.lastEventId,
    } : {
        ...shared, id: item.id, rootId: item.rootId, polarity: item.polarity, direction: item.direction,
        horizon: item.horizon, domains: item.domains, status: item.status, strength: item.strength,
        urgency: item.urgency, urgencyCue: item.urgencyCue, frustration: item.frustration,
        successCriteria: item.successCriteria, lastOutcome: item.lastOutcome,
    };
    if (item.kind === 'attraction') return record;
    const view = getMotivationView(character, item, kind);
    const history = (item.goalRef && character.desires[item.goalRef]?.motivation) || motivation;
    const recentEvidence = (history?.evidenceIds || []).slice(-4).map((key) => {
        try {
            const entry = JSON.parse(key);
            return Array.isArray(entry) && typeof entry[0] === 'string' ? entry[0] : key;
        } catch {
            return key;
        }
    });
    return {
        ...record,
        motivation: {
            baseUrgency: view.baseUrgency, urgency: view.urgency, impulse: view.impulse,
            rule: view.rule, response: view.response, opportunity: view.opportunity,
            cause: view.cause, responseCause: view.responseCause,
            lastChoice: view.lastActionCause, lastChange: view.lastFeedbackCause,
            sources: history?.sources || [],
            recentEvidence: [...new Set(recentEvidence)],
        },
    };
}

function recentEmotionEvidence(eventLog, characterId) {
    const facts = [];
    for (let i = eventLog.length - 1; i >= 0 && facts.length < 6; i--) {
        const event = eventLog[i];
        if (event?.characterId !== characterId || !Array.isArray(event.changes)) continue;
        for (let j = event.changes.length - 1; j >= 0 && facts.length < 6; j--) {
            const change = event.changes[j];
            if (!change || !['emotion', 'release'].includes(change.type) || typeof change.emotionId !== 'string'
                || typeof change.rootId !== 'string' || typeof change.evidenceId !== 'string'
                || !change.evidenceId || typeof change.cause !== 'string') continue;
            facts.push({
                emotionId: change.emotionId.slice(0, 80), rootId: change.rootId.slice(0, 160),
                evidenceId: change.evidenceId.slice(0, 200), cause: change.cause.slice(0, 120),
            });
        }
    }
    return facts.reverse();
}

function promptStates(state, candidates) {
    const known = knownCharacters(state, candidates);
    return Object.fromEntries(known.map(({ characterId }) => {
        const character = state.characters[characterId];
        return [characterId, character ? {
            characterName: character.characterName,
            characterKind: character.characterKind,
            profile: character.profile,
            profileSource: character.profileSource,
            pad: character.pad,
            stress: character.stress,
            fatigue: character.fatigue,
            immediateEmotions: character.immediateEmotions,
            emotions: character.emotions,
            desires: Object.fromEntries(Object.entries(character.desires).map(
                ([id, desire]) => [id, judgeMotivationState(character, desire, 'desire')],
            )),
            drives: character.drives.map((drive) => judgeMotivationState(character, drive, 'drive')),
            recentEmotionEvidence: recentEmotionEvidence(state.eventLog, characterId),
            recentFacts: state.eventLog.filter((event) => event.characterId === characterId && event.facts?.length)
                .flatMap((event) => event.facts).slice(-12),
            processedEvents: character.processedEvents.slice(-60),
        } : null];
    }));
}

function relevantCharacterIds(state = getChatState(), candidates = getCandidates(), index = latestCharacterMessageIndex()) {
    const name = index >= 0 ? context.chat[index]?.name : '';
    return knownCharacters(state, candidates)
        .filter((candidate) => candidate.characterName === name)
        .map((candidate) => candidate.characterId);
}

function currentHabitContext(state, player, settings, generationType) {
    const chat = context.chat || [];
    let index = chat.findLastIndex(message => message && !message.is_system && String(message.mes || '').trim());
    // A discarded alternative is not the scene used to generate its replacement.
    if (index >= 0 && !chat[index].is_user && ['swipe', 'regenerate'].includes(generationType)) {
        do { index--; } while (index >= 0 && (!chat[index] || chat[index].is_system || !String(chat[index].mes || '').trim()));
    }
    if (index < 0) return null;
    const message = chat[index], turnId = createTurnId(index, message);
    if (message.is_user) {
        const avatar = message.original_avatar || message.avatar;
        const belongsToPlayer = avatar && player.key !== player.name
            ? avatar === player.key : !message.name || player.aliases.includes(message.name);
        if (!belongsToPlayer) return null;
    } else {
        const owner = state.personalityTimeline?.findLast(row => row.turnId === turnId)?.playerKey;
        if (owner && owner !== player.key) return null;
    }
    const body = String(message.mes || '').replace(/<角色状态集(?:\s[^>]*)?>[\s\S]*?(?:<\/角色状态集\s*>|$)/gu, '');
    if (/\[ANIMA_(?:Chat_History|Knowledge)_Container\]/iu.test(body)) return null;
    const { text } = filterJudgeText(body, { preprocessRules: settings.judgePreprocessRules });
    if (!text) return null;
    const directCard = context.groupId == null && context.characterId != null
        ? context.characters?.[context.characterId] : null;
    return { text, speakerName: message.name || '', isUser: Boolean(message.is_user), turnId,
        directCharacterId: directCard?.avatar || directCard?.name || '' };
}

function getInjectionPreview(rawState = getChatState(), sourceOptions = {}) {
    const settings = getSettings();
    const candidates = getCandidates();
    const index = latestCharacterMessageIndex();
    const latestNarrativeTurnId = index >= 0 ? createTurnId(index, context.chat[index]) : '';
    const player = getPersonalityPlayer();
    const lookup = new Map(candidates.map(row => [row.characterId, row]));
    const plan = buildInjectionPlan(rawState, {
        playerKey: player.key, playerName: player.name, playerAliases: player.aliases,
        injectHabits: settings.injectHabits,
        habitContext: settings.injectHabits ? currentHabitContext(rawState, player, settings, sourceOptions.generationType) : null,
        relationshipSeed: relationshipSeed(rawState),
        relationshipSources: id => lookup.has(id) ? currentRelationshipSources(liveContext(), rawState, lookup.get(id), player.key, sourceOptions) : {},
        relationshipLastSources: id => {
            const frame = rawState.relationshipSourceSnapshots.findLast(row => row.playerKey === player.key && row.end.some(src => src.actor === id));
            return frame?.end.find(src => src.actor === id) || null;
        },
        latestNarrativeTurnId,
        maxCharacters: settings.maxInjectedCharacters,
        currentSpeakerNames: (context.chat || []).slice(-2).filter((message) => !message?.is_system)
            .map((message) => message?.name).filter(Boolean),
        maxEmotions: settings.maxInjectedEmotions,
        maxDesires: settings.maxInjectedDesires,
        relevantCharacterIds: relevantCharacterIds(rawState, candidates, index),
        availableCharacters: candidates,
    });
    return { ...plan, enabled: settings.injectionEnabled };
}

function refreshInjection(sourceOptions = {}) {
    if (!context?.setExtensionPrompt) return null;
    const settings = getSettings();
    const preview = getInjectionPreview(getChatState(), sourceOptions);
    const position = context.extension_prompt_types?.IN_CHAT ?? 1;
    const role = context.extension_prompt_roles?.SYSTEM ?? 0;
    context.setExtensionPrompt(PROMPT_ID, preview.enabled ? preview.text : '', position, settings.injectionDepth, false, role);
    panelController?.renderInjectionPreview(preview);
    return preview;
}

async function updateInjectionPreferences(preferences) {
    const state = getChatState();
    state.injection = {
        mode: preferences.mode === 'custom' ? 'custom' : 'auto',
        characterIds: [...new Set(preferences.characterIds || [])],
    };
    state.revision += 1;
    await saveChatState(state);
    refreshInjection();
}

async function createManualNpc({ name, profile }) {
    const characterName = normalizeCharacterName(name);
    if (!characterName) throw new Error('请填写 NPC 的稳定名称或称谓。');
    const nameKey = characterName.toLocaleLowerCase('en-US');
    if (excludedCharacterNames().some((item) => item.toLocaleLowerCase('en-US') === nameKey)) {
        throw new Error('不能把当前玩家人设建立为 NPC。');
    }
    const card = (context.characters || []).find((candidate) => normalizeCharacterName(candidate?.name).toLocaleLowerCase('en-US') === nameKey);
    if (card) throw new Error(`已有同名角色卡“${card.name}”，请直接使用角色卡状态。`);
    const state = getChatState();
    const characterId = npcCharacterId(characterName);
    const character = state.characters[characterId] || createCharacterState(characterId, characterName, 'npc');
    character.characterName = characterName;
    character.profile = String(profile || '').trim();
    character.profileSource = 'manual';
    state.characters[characterId] = character;
    state.revision += 1;
    await saveChatState(state);
    refreshInjection();
    setStatus(`已保存 NPC“${characterName}”的当前聊天档案。`);
    return character;
}

function currentApiProfile(settings) {
    return panelController?.getActiveApiProfile?.() || getActiveApiProfile(settings);
}

function independentApiOptions(settings) {
    const profile = currentApiProfile(settings);
    return {
        endpoint: profile.endpoint,
        model: profile.model,
        apiKey: profile.apiKey,
        timeoutMs: profile.timeoutMs,
        fetchImpl: globalThis.fetch?.bind(globalThis),
    };
}

function getIORecords() {
    const owner = chatIdentity();
    const requests = ioInspector.list(owner);
    const history = context.chatMetadata?.[STORAGE_KEY]?.generationInjectionLog;
    const injections = Array.isArray(history) ? history.filter((entry) => entry && typeof entry.text === 'string').map(generationIORecord) : [];
    if (pendingGenerationInjection && pendingInjectionOwner === owner) injections.push(generationIORecord(pendingGenerationInjection));
    const visibleTurns = new Map();
    function onCurrentBranch(record) {
        if (!record.turnId) return true;
        const match = /^m(\d+)-s/.exec(record.turnId);
        if (!match) return !record.turnId.startsWith('deleted-');
        const index = Number(match[1]);
        if (!visibleTurns.has(index)) {
            const message = context.chat?.[index];
            visibleTurns.set(index, message ? createTurnId(index, message) : '');
        }
        return record.turnId === visibleTurns.get(index);
    }
    return [...requests, ...injections].filter(onCurrentBranch)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

async function tracedRequest(metadata, backend, api, run) {
    const capture = ioInspector.begin({ ...metadata, backend, redact: apiCredentialRedactor(api), owner: chatIdentity() });
    if (metadata.trace) metadata.trace.fail = capture.fail;
    try {
        const result = await run(capture);
        capture.received();
        return result;
    } catch (error) {
        capture.fail(error);
        throw error;
    }
}

async function requestAppraisal(prompt, settings, jsonSchema, metadata = { kind: 'emotion' }) {
    if (settings.independentApiEnabled) {
        const api = independentApiOptions(settings);
        return tracedRequest(metadata, 'independent', api, (capture) =>
            requestIndependentAppraisal({ ...api, messages: prompt, jsonSchema, capture }));
    }
    return tracedRequest(metadata, 'host', undefined, async (capture) => {
        if (typeof context.generateRaw !== 'function') {
            throw new Error('当前酒馆版本不支持 generateRaw；也可以改用独立判定 API。');
        }
        // SillyTavern forwards structured output only for chat-completions.
        const instruction = { role: 'system', content: `只输出一个符合此 Schema 的 JSON 对象。\n${JSON.stringify(jsonSchema.value)}` };
        const args = context.mainApi && context.mainApi !== 'openai'
            ? { prompt: [instruction, ...prompt] } : { prompt, jsonSchema: { ...jsonSchema, returnInvalid: true } };
        capture.input(args);
        const result = await context.generateRaw(args);
        capture.output(result);
        capture.modelText(result);
        return result;
    });
}

async function testApiConnection() {
    const api = independentApiOptions(getSettings());
    const result = await tracedRequest({ kind: 'connection-test' }, 'independent', api,
        (capture) => testIndependentConnection({ ...api, capture }));
    notify(`独立 API 连接成功：${result.model || '模型已响应'}`, 'success');
    return result;
}

async function fetchApiModels() {
    const api = independentApiOptions(getSettings());
    return tracedRequest({ kind: 'model-list' }, 'independent', api,
        (capture) => fetchIndependentModels({ ...api, capture }));
}

function exportTestLog(recentCount, format) {
    const settings = getSettings();
    return buildTestLog({
        chat: context.chat,
        state: getChatState(),
        settings,
        activeApiProfile: currentApiProfile(settings),
        injectionPreview: getInjectionPreview(),
        extensionVersion: EXTENSION_VERSION,
        recentCount,
        format,
    });
}

function exportStateBackup() {
    return createBackupDownload(getChatState(), { extensionVersion: EXTENSION_VERSION });
}

function getStateBackups() {
    return listStateBackups(context.chatMetadata).map(({ state, ...metadata }) => metadata);
}

async function importStateBackup(file) {
    const destination = chatIdentity();
    const originSession = session;
    const text = typeof file === 'string' ? file : await file.text();
    if (destination !== chatIdentity() || originSession !== session) return { cancelled: true };
    const imported = parseStateBackup(text);
    const current = getChatState();
    if ((Object.keys(current.characters).length || current.processedTurns.length)
        && !globalThis.confirm('导入会替换当前聊天的情绪系统状态，但会先自动备份当前状态。确定继续吗？')) return { cancelled: true };
    await saveChatState(imported, { backupReason: 'before-import', cancelPending: true });
    refreshInjection();
    setStatus(`已导入 ${Object.keys(imported.characters).length} 名角色的状态；导入前状态已保留在自动备份中。`);
    notify('聊天状态备份导入完成。', 'success');
    return { characterCount: Object.keys(imported.characters).length };
}

async function restoreStateBackup(backupId) {
    const backup = listStateBackups(context.chatMetadata).find((item) => item.id === backupId);
    if (!backup) throw new Error('这份自动备份已不存在，请刷新备份列表。');
    if (!globalThis.confirm(`恢复 ${backup.createdAt || '这份'} 的备份吗？当前状态会先另存为自动备份。`)) return { cancelled: true };
    const restored = parseStateBackup(JSON.stringify({ format: 'sillytavern-emotion-system-state', formatVersion: 1, state: backup.state }));
    restored.worldInfoSnapshots = getChatState().worldInfoSnapshots;
    await saveChatState(restored, { backupReason: 'before-restore', cancelPending: true });
    refreshInjection();
    setStatus(`已恢复 ${Object.keys(restored.characters).length} 名角色的状态；恢复前状态仍可找回。`);
    notify('已恢复所选聊天状态备份。', 'success');
    return { characterCount: Object.keys(restored.characters).length };
}

function analyzeLatestMessage(manual = false, messageIndex = latestCharacterMessageIndex()) {
    const settings = getSettings();
    if (!settings.enabled && !manual) return;
    const message = context.chat?.[messageIndex];
    if (!message || message.is_user || message.is_system || !String(message.mes || '').trim()) {
        if (manual) notify('当前聊天没有可分析的角色正文。', 'warning');
        return;
    }
    const turnId = createTurnId(messageIndex, message);
    const chat = chatIdentity();
    const originSession = session;
    const playerKey = getPersonalityPlayer().key;
    const current = () => originSession === session && chat === chatIdentity() && getPersonalityPlayer().key === playerKey
        && context.chat?.[messageIndex] && createTurnId(messageIndex, context.chat[messageIndex]) === turnId;
    const run = async () => {
        if (!current()) return;
        if (affectWork(getChatState()) && !await retryAffectQueue(manual)) return;
        if (current()) return analyzeMessage(manual, messageIndex, turnId, current);
    };
    analysisQueue = analysisQueue.then(run, run);
    return analysisQueue;
}

function setRelationshipFrame(state, frame) {
    if (!frame) return;
    state.relationshipSourceSnapshots = state.relationshipSourceSnapshots.filter(row =>
        row.turnId !== frame.turnId || row.playerKey !== frame.playerKey);
    state.relationshipSourceSnapshots.push(frame);
}

function affectFrame(candidates, userPersona, settings) {
    return { candidates: candidates.map(({characterId, characterName, characterKind, profile, profileSource}) =>
        ({characterId, characterName, characterKind, profile, profileSource})), userPersona, excludes: excludedCharacterNames(),
        historyLength: settings.historyLength, preprocessRules: settings.judgePreprocessRules,
        trackNarrativeNpcs: settings.trackNarrativeNpcs, maxUpdatedCharacters: settings.maxUpdatedCharacters };
}

function affectDigest(state, judgeInput, candidates) {
    const states = promptStates(state, candidates);
    return inputSignature([judgeInput.contextMessages.map(m => [m.name, m.isUser, m.text]),
        Object.keys(states).sort().map(id => [id, states[id] || null])]);
}

async function judgeEmotionFloor({ state, candidates, known, turnId, judgeInput, settings, userPersona, trace, excludes }) {
    const currentStates = promptStates(state, candidates);
    const worldInfoSnapshot = worldSnapshotForTurn(state, turnId);
    const prompt = buildJudgeMessages({
        turnId,
        targetMessage: judgeInput.targetMessage,
        contextMessages: judgeInput.contextMessages,
        candidates,
        currentStates,
        trackNarrativeNpcs: settings.trackNarrativeNpcs,
        excludedCharacterNames: excludes || excludedCharacterNames(),
        maxNewNpcs: Math.min(4, settings.maxUpdatedCharacters),
        maxUpdatedCharacters: settings.maxUpdatedCharacters,
        userPersona,
        activatedWorldInfoEntries: worldInfoSnapshot.entries,
        worldInfoContext: { status: worldInfoSnapshot.status, turnId },
    });
    const raw = await requestAppraisal(prompt, settings, getEmotionAppraisalSchema(currentStates), { kind: 'emotion', turnId, trace });
    const appraisal = normalizeAppraisal(parseAppraisalJson(raw), {
        targetText: judgeInput.targetMessage.text,
        backgroundTexts: [
            ...judgeInput.contextMessages.map((entry) => entry.text),
            ...worldInfoSnapshot.entries.map((entry) => entry.content),
            ...candidates.map((entry) => entry.profile),
            ...Object.values(currentStates).map((entry) => entry?.profile),
            userPersona.description,
        ],
        reservedEvidenceIds: worldInfoSnapshot.entries.flatMap((entry) => [entry.entryId, entry.uid, entry.title]),
        currentStates,
        allowedCharacterIds: known.map((candidate) => candidate.characterId),
        knownCharacters: known,
        allowNarrativeNpcs: settings.trackNarrativeNpcs,
        excludedCharacterNames: excludes || excludedCharacterNames(),
        maxNewNpcs: Math.min(4, settings.maxUpdatedCharacters),
        maxUpdatedCharacters: settings.maxUpdatedCharacters,
    });
    if (appraisal.turnId !== turnId) throw new Error('判定结果 turnId 不一致，已放弃本次结算。');
    return appraisal;
}

function affectSettings(settings) {
    return { padHalfLifeMinutes: settings.padHalfLifeMinutes, aftershockMultiplier: settings.aftershockMultiplier };
}

async function analyzeMessage(manual, messageIndex, turnId, current, staticFrame) {
    const settings = getSettings();
    if (!settings.enabled && !manual) return;
    const message = context.chat[messageIndex];
    const state = getChatState();
    if (state.processedTurns.includes(turnId) || state.affectHistory?.rows.some(r => r.turnId === turnId && !r.pending)) {
        if (manual) notify('这条正文已经完成结算，无需重复处理。', 'info');
        return;
    }
    const candidates = getCandidates();
    const known = knownCharacters(state, candidates);
    if (!known.length && !settings.trackNarrativeNpcs) {
        if (manual) notify('没有找到角色卡或已建档 NPC；也可以启用正文 NPC 追踪。', 'warning');
        return;
    }

    const trace = {};
    setStatus(`正在判定 ${message.name || '角色'} 的最新正文……`);
    try {
        const userPersona = getUserPersona();
        const judgeInput = buildJudgeInput({
            chat: context.chat,
            targetMessageIndex: messageIndex,
            historyLength: settings.historyLength,
            preprocessRules: settings.judgePreprocessRules,
        });
        if (!judgeInput.targetMessage.text) {
            const playerKey = getPersonalityPlayer().key;
            const end = state.relationshipSourceSnapshots.find(row => row.turnId === turnId && row.playerKey === playerKey)?.end || [];
            const actors = end.filter(source => source.readings?.length && candidates.some(row => row.characterId === source.actor)).map(source => source.actor);
            if (actors.length) {
                if (!state.personalityTimeline.some(row => row.turnId === turnId && row.playerKey === playerKey)) {
                    state.personalityTimeline.push({ turnId, minutes: 0, playerKey, characterIds: [], relationshipCharacterIds: actors });
                    state.revision++;
                    await saveChatState(state);
                }
                await analyzeRelationships(actors, current, turnId);
                if (current()) setStatus('本楼只有状态读数，已记录关系来源。');
                return;
            }
            throw new Error('最新正文经过预处理后为空，已取消判定。请检查提取／排除规则。');
        }
        const appraisal = await judgeEmotionFloor({ state, candidates, known, turnId, judgeInput, settings, userPersona, trace });
        if (!current()) return;
        const result = recordAffect(getChatState(), appraisal, affectSettings(settings), getPersonalityPlayer().key, {
            frame: affectFrame(candidates, userPersona, settings), digest: affectDigest(state, judgeInput, candidates) });

        if (!result.applied) return;
        setRelationshipFrame(result.state, staticFrame);
        const participants = timelineParticipants(candidates, appraisal, message, judgeInput.targetMessage.text);
        const personalityIds = participants.filter(id => personalityFields(candidates.find(entry => entry.characterId === id)));
        const relationIds = [...new Set([...participants, ...appraisal.characters.map(row => row.characterId)])]
            .filter(id => result.state.characters[id]?.characterKind !== 'user' && result.state.characters[id]?.trackingEnabled !== false);
        result.state.personalityTimeline.push({ turnId, minutes: appraisal.storyTimeAdvanceMinutes,
            playerKey: getPersonalityPlayer().key, characterIds: personalityIds, relationshipCharacterIds: relationIds });
        const createdAt = new Date().toISOString();
        result.state.judgeInputLog = [
            ...(result.state.judgeInputLog || []).filter((entry) => entry.turnId !== turnId),
            {
                turnId,
                createdAt,
                targetMessage: clone(judgeInput.targetMessage),
                filterReport: clone(judgeInput.filterReport),
                contextMessages: judgeInput.contextMessages.map((entry) => ({
                    messageIndex: entry.messageIndex,
                    name: entry.name,
                    isUser: entry.isUser,
                    filteredLength: entry.text.length,
                })),
            },
        ].slice(-20);
        const injection = getInjectionPreview(result.state);
        result.state.injectionLog = [
            ...(result.state.injectionLog || []).filter((entry) => entry.turnId !== turnId),
            {
                kind: 'next-injection',
                turnId,
                createdAt,
                ...injectionSnapshot(injection),
            },
        ].slice(-100);
        await saveChatState(result.state);
        if (!current()) return;
        refreshInjection();
        const count = result.appliedCharacterIds?.length || 0;
        setStatus(`判定完成：${count} 名角色进入结算，${result.changedCharacterIds.length} 名角色状态变化。`);
        if (manual) notify('最新正文判定完成。', 'success');
        await analyzePersonalities(personalityIds, current);
        await analyzeRelationships(relationIds, current, turnId);
    } catch (error) {
        if (!current()) return;
        trace.fail?.(error);
        console.error('[EmotionSystem] Appraisal failed:', error);
        setStatus(`判定失败：${error.message}`);
        notify(`情绪判定失败：${error.message}`, 'error');
    }
}

async function restoreSnapshot() {
    const result = restoreLatestSnapshot(getChatState());
    if (!result.restored) {
        notify('没有可撤销的情绪结算。', 'warning');
        return;
    }
    await saveChatState(result.state, { cancelPending: true });
    refreshInjection();
    setStatus(`已撤销 ${result.restoredTurnId} 的情绪结算。`);
    notify('已恢复最近一次结算前的状态。', 'success');
}

async function resetChat() {
    if (!globalThis.confirm('确定清空当前聊天所有角色的情绪、欲望、关系与人格档案、压力、疲劳和名单吗？清空前会自动备份，正文和其他聊天不受影响。')) return;
    await saveChatState(createChatState(), { backupReason: 'before-reset', cancelPending: true });
    refreshInjection();
    setStatus('当前聊天的情绪状态已重置，清空前状态已保留在自动备份中。');
    notify('当前聊天状态已重置，可从备份恢复。', 'success');
}

function installWandEntry() {
    const menu = document.getElementById('extensionsMenu');
    if (!menu) {
        console.warn('[EmotionSystem] #extensionsMenu not found; use the settings button to open the panel.');
        return;
    }
    if (document.getElementById('emotion-system-wand-button')) return;
    menu.insertAdjacentHTML('beforeend', `
        <div id="emotion-system-wand-entry" class="extension_container">
            <div id="emotion-system-wand-button" class="list-group-item flex-container flexGap5" role="button" tabindex="0">
                <i class="fa-solid fa-heart-pulse"></i>
                <span>长线情绪面板</span>
            </div>
        </div>`);
    const button = document.getElementById('emotion-system-wand-button');
    const open = (event) => {
        event.preventDefault();
        void openPanel();
    };
    button?.addEventListener('click', open);
    button?.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') open(event);
    });
}

async function readUiTemplate(name, anchor) {
    // These are static HTML files shipped alongside index.js. Resolve from the
    // loaded module so renamed, case-sensitive and user-scoped installs work.
    const response = await fetch(new URL(`./${name}.html`, import.meta.url), { cache: 'no-cache' });
    if (!response.ok) throw new Error(`${name}.html 加载失败（HTTP ${response.status}）`);
    const fragment = document.createRange().createContextualFragment(await response.text());
    if (!fragment.querySelector(anchor)) throw new Error(`${name}.html 缺少面板入口 ${anchor}`);
    return fragment;
}

async function mountPanel() {
    const fragment = await readUiTemplate('panel', '#emotion-system-floating-panel');
    const element = fragment.querySelector('#emotion-system-floating-panel');
    document.body.append(fragment);
    try {
        let autoBuild = getSettings().enabled && getSettings().relationshipAutoAnalysis;
        const controller = createEmotionPanelController({
            getChatState,
            getSettings,
            getInjectionPreview,
            saveSettings: () => {
                context.saveSettingsDebounced();
                refreshInjection();
                const settings = getSettings();
                const nextAutoBuild = settings.enabled && settings.relationshipAutoAnalysis;
                if (nextAutoBuild && !autoBuild) buildInitialPersonalities();
                autoBuild = nextAutoBuild;
                setStatus(`${settings.enabled ? '自动判定已启用' : '自动判定已关闭，可手动分析'}；状态注入${settings.injectionEnabled ? '已启用' : '已关闭'}。`);
            },
            onAnalyze: () => void analyzeLatestMessage(true),
            onPersonalityAnalyze: analyzePersonality,
            onRelationshipAnalyze: analyzeRelationship,
            getRelationshipSources: sourceConfig,
            getRelationshipPrompts: () => listRelationshipPrompts(liveContext()),
            onRelationshipSourcesChange: setSourceConfig,
            getPersonalityPlayer,
            onUndo: () => void restoreSnapshot(),
            onReset: () => void resetChat(),
            onTestApi: testApiConnection,
            onFetchModels: fetchApiModels,
            onExportLog: exportTestLog,
            getIORecords,
            onInjectionPreferencesChange: updateInjectionPreferences,
            onCreateNpc: createManualNpc,
            getRoster,
            getWorldbookSources, getWorldbookRows, onWorldbookPreferencesChange,
            onSyncRoster: syncCharacterRoster,
            onCharacterTrackingChange: setCharacterTracking,
            onImportWorldCharacter: importWorldCharacter,
            getBackups: getStateBackups,
            onExportBackup: exportStateBackup,
            onImportBackup: importStateBackup,
            onRestoreBackup: restoreStateBackup,
        });
        controller.bind();
        panelController = controller;
        return controller;
    } catch (error) {
        element.remove();
        throw error;
    }
}

async function openPanel() {
    if (panelLoading) return;
    try {
        if (!panelController) {
            panelLoading = mountPanel();
            await panelLoading;
        }
        panelController.open();
    } catch (error) {
        const message = `无法打开情绪面板：${error.message}。点击入口可重试。`;
        const status = document.getElementById('emotion-system-status');
        if (status) status.textContent = message;
        notify(message, 'error');
        console.error('[EmotionSystem] Panel open failed:', error);
    } finally {
        panelLoading = undefined;
    }
}

async function mountSettings(container) {
    let button;
    try {
        const fragment = await readUiTemplate('settings', '#emotion-system-open-panel');
        button = fragment.querySelector('#emotion-system-open-panel');
        container.append(fragment);
    } catch (error) {
        console.error('[EmotionSystem] Settings template unavailable:', error);
        button = document.createElement('button');
        button.id = 'emotion-system-open-panel';
        button.type = 'button';
        button.className = 'menu_button';
        button.textContent = '打开独立情绪面板';
        container.append(button);
    }
    button.addEventListener('click', () => void openPanel());
    const settings = getSettings();
    setStatus(`${settings.enabled ? '自动判定已启用' : '自动判定默认关闭'}；状态注入${settings.injectionEnabled ? '已启用' : '已关闭'}。`);
}

function initializeUi() {
    installWandEntry();
    const container = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (container && !document.getElementById('emotion-system-open-panel')) {
        settingsLoading ??= mountSettings(container).finally(() => { settingsLoading = undefined; });
    }
    return settingsLoading;
}

// Only undo a turn belonging to the message actually replaced by the host.
// An unprocessed swipe must not roll back an earlier, unrelated floor.
function undoReplacedTurn(messageIndex) {
    const state = getChatState();
    const previous = state.snapshots.at(-1)?.turnId;
    if (!previous?.startsWith(`m${messageIndex}-s`)) return;
    const message = context.chat?.[messageIndex];
    if (message && createTurnId(messageIndex, message) === previous) return;
    const restored = restoreLatestSnapshot(state);
    return saveChatState(restored.state, { backupReason: 'before-branch-change', cancelPending: true }).then(refreshInjection);
}

function relatedHistoryTurns(state, matches) {
    const ids = new Set(), actors = new Set();
    for (const character of Object.values(state.characters)) {
        for (const profile of character.relationship?.profiles || []) {
            const history = [...profile.initializationHistory, ...profile.processedTurns, profile.cutoffTurnId];
            for (const id of history) {
                if (!id || !matches(id)) continue;
                ids.add(id);
                actors.add(character.characterId);
            }
        }
    }
    for (const frame of state.relationshipSourceSnapshots) if (matches(frame.turnId)) ids.add(frame.turnId);
    return { ids, actors };
}

function sourceSnapshotForVariant(state, index, turnId, playerKey) {
    const previousFrame = state.relationshipSourceSnapshots.findLast(row =>
        row.playerKey === playerKey && row.turnId.startsWith(`m${index}-s`));
    const priorOwner = state.personalityTimeline.find(row => row.turnId.startsWith(`m${index}-s`))?.playerKey;
    if (priorOwner && priorOwner !== playerKey) return null;
    const end = recoverVariantRelationshipSources({ context: liveContext(), state, previousFrame, turnId,
        messageIndex: index, playerKey, characters: getRoster(state).characters.filter(row => row.trackingEnabled !== false && row.characterKind !== 'user'),
        allowCurrentBindings: index === latestCharacterMessageIndex() });
    return end.length ? { turnId, playerKey, pre: [], end } : null;
}

function affectWork(state) {
    return Boolean(state.affectHistory?.rows.some(row => row.pending || row.check) || state.deferredAffectTurns?.length);
}

async function resumeAffectEdits(manual = false) {
    const originSession = session, owner = chatIdentity(), player = getPersonalityPlayer().key;
    const live = () => session === originSession && chatIdentity() === owner && player === getPersonalityPlayer().key;
    const settings = getSettings();
    if (!settings.enabled && !manual) return false;
    const rows = getChatState().affectHistory?.rows.filter(row => row.pending || row.check) || [];
    for (const row of rows) {
        if (!live()) return false;
        const index = Number(/^m(\d+)-s/.exec(row.turnId)?.[1]);
        const matches = () => live() && context.chat?.[index] && createTurnId(index, context.chat[index]) === row.turnId;
        if (!matches()) return false;
        const state = getChatState();
        if (!state.affectHistory?.rows.some(r => r.turnId === row.turnId && (r.pending || r.check))) continue;
        const before = affectBefore(state, row.turnId);
        const frame = state.affectHistory.frames?.[row.frameKey];
        // Modern rows retain their own source roster and player, even after a
        // persona switch. Legacy rows have only their checkpoint and owner.
        if (!frame && (!row.playerKey || row.playerKey !== player)) return false;
        const historicalSettings = frame ? { ...settings, ...frame } : settings;
        const candidates = frame ? frame.candidates.filter(c => c.profileSource !== 'narrative' || Object.hasOwn(before.characters,c.characterId))
            : Object.values(before.characters).filter(c => c.trackingEnabled);
        const known = knownCharacters(before, candidates);
        const judgeInput = buildJudgeInput({ chat: context.chat, targetMessageIndex: index,
            historyLength: historicalSettings.historyLength, preprocessRules: historicalSettings.preprocessRules || settings.judgePreprocessRules });
        const digest = affectDigest(before, judgeInput, candidates);
        const commit = (update) => {
            const latest = getChatState();
            if (!update(latest)) return;
            latest.revision++;
            return saveChatState(latest);
        };
        if (!row.pending && row.check && row.digest && row.digest === digest) {
            await commit(latest => keepAffectInput(latest, row.turnId));
            continue;
        }
        const trace = {};
        try {
            const appraisal = judgeInput.targetMessage.text
                ? await judgeEmotionFloor({ state: before, candidates, known,
                    turnId: row.turnId, judgeInput, settings: historicalSettings, userPersona: frame?.userPersona || {name: row.playerKey},
                    excludes: frame?.excludes || [], trace })
                : { turnId: row.turnId, characters: [], storyTimeAdvanceMinutes: 0, sceneTransition: false };
            if (!matches()) return false;
            await commit(latest => {
                if (!settleAffectEdit(latest, appraisal, {digest: affectDigest(before,judgeInput,candidates)})) return false;
                updatePersonalityMinutes(latest, row.turnId, appraisal.storyTimeAdvanceMinutes || 0);
                return true;
            });
        } catch (error) {
            if (matches()) {
                trace.fail?.(error);
                notify(`历史楼情绪与欲望判定未完成，后续楼层已暂停，可重试判定：${error.message}`, 'warning');
            }
            return false;
        }
    }
    if (rows.length && live()) refreshInjection();
    return live();
}

async function retryAffectQueue(manual = false) {
    if (!affectWork(getChatState())) return true;
    if (!await resumeAffectEdits(manual)) return false;
    const state = getChatState(), owner = chatIdentity(), version = session, player = getPersonalityPlayer().key;
    for (const row of state.deferredAffectTurns || []) {
        const index = Number(/^m(\d+)-s/.exec(row.turnId)?.[1]);
        const current = () => session === version && owner === chatIdentity() && getPersonalityPlayer().key === player
            && context.chat?.[index] && createTurnId(index, context.chat[index]) === row.turnId;
        if (version !== session || owner !== chatIdentity() || getPersonalityPlayer().key !== player) return false;
        if (!current()) {
            const latest = getChatState();
            latest.deferredAffectTurns = latest.deferredAffectTurns.filter(r => r.turnId !== row.turnId);
            await saveChatState(latest);
            continue;
        }
        if (row.playerKey !== player) {
            setStatus('有之前玩家身份下尚未处理的正文，切回该身份后将继续结算。');
            return false;
        }
        const saved = getChatState();
        const frame = saved.relationshipSourceSnapshots.find(r => r.turnId === row.turnId && r.playerKey === player);
        await analyzeMessage(manual, index, row.turnId, current, frame);
        if (!current()) return false;
        const latest = getChatState();
        if (!latest.processedTurns.includes(row.turnId) && !latest.personalityTimeline.some(r => r.turnId === row.turnId)) return false;
        latest.deferredAffectTurns = latest.deferredAffectTurns.filter(r => r.turnId !== row.turnId);
        await saveChatState(latest);
    }
    return true;
}

async function deferAffect(turnId, frame) {
    const state = getChatState();
    state.deferredAffectTurns ||= [];
    if (state.deferredAffectTurns.some(r => r.turnId === turnId)) return;
    const position = turnId.split('-s')[0];
    const replaced = state.deferredAffectTurns.find(r => r.turnId.split('-s')[0] === position);
    if (replaced) replaced.turnId = turnId;
    else state.deferredAffectTurns.push({ turnId, playerKey: getPersonalityPlayer().key });
    setRelationshipFrame(state, frame);
    await saveChatState(state);
}

function scheduleHistoricalEdit(index) {
    const owner = chatIdentity(), version = session;
    const wanted = context.chat[index] && createTurnId(index,context.chat[index]);
    const run = () => owner === chatIdentity() && version === session && context.chat[index]
        && createTurnId(index,context.chat[index]) === wanted && refreshEditedPersonality(index);
    analysisQueue = analysisQueue.then(run,run);
    return analysisQueue;
}

async function refreshEditedPersonality(index) {
    const state = getChatState(), playerKey = getPersonalityPlayer().key;
    const position = state.personalityTimeline.findIndex(row => row.turnId.startsWith(`m${index}-s`));
    const previous = state.personalityTimeline[position];
    const message = context.chat?.[index];
    const turnId = message && createTurnId(index, message);
    const related = relatedHistoryTurns(state, id => id.startsWith(`m${index}-s`) && id !== turnId);
    if (previous && previous.turnId !== turnId) related.ids.add(previous.turnId);
    const sameFloor = id => id.startsWith(`m${index}-s`) && id !== turnId;
    const oldAffect = state.affectHistory?.rows.find(r => sameFloor(r.turnId))?.turnId
        || state.snapshots.find(r => sameFloor(r.turnId))?.turnId || state.processedTurns.find(sameFloor);
    if (oldAffect) related.ids.add(oldAffect);
    const deferred = state.deferredAffectTurns?.find(row => sameFloor(row.turnId));
    if (deferred) deferred.turnId = turnId;
    const contextChange = !oldAffect && checkAffectAfter(state, index);
    if (!related.ids.size && !deferred && !contextChange) return retryAffectQueue();
    if (oldAffect && turnId && !message?.is_user && !message?.is_system) {
        if (prepareAffectHistory(state, oldAffect, playerKey, affectSettings(getSettings()))) {
            replaceAffectFloor(state, oldAffect, turnId);
        } else {
            notify('这条旧版存档的情绪结算早于可恢复快照，当前无法无损重算它对情绪和欲望的影响。', 'warning');
        }
    }
    const frame = turnId && !message.is_user && !message.is_system && sourceSnapshotForVariant(state,index,turnId,playerKey);
    prunePersonalityTurns(state, related.ids);
    if (frame) state.relationshipSourceSnapshots.push(frame);
    const ids = [];
    if (previous && turnId && !message.is_user && !message.is_system) {
        const text = personalityInput(index).targetMessage.text;
        const roster = getCandidates();
        const participants = text ? timelineParticipants(roster, { characters: [] }, message, text) : [];
        ids.push(...participants.filter(id => personalityFields(roster.find(entry => entry.characterId === id))));
        state.personalityTimeline.splice(position, 0, { turnId, minutes: 0, playerKey: previous.playerKey,
            characterIds: ids, relationshipCharacterIds: participants });
        for (const id of participants) related.actors.add(id);
    }
    state.revision++;
    const origin = chatIdentity(), originSession = session;
    await saveChatState(state, { backupReason: 'before-history-edit' });
    if (origin !== chatIdentity() || originSession !== session) return;
    await retryAffectQueue();
    if (origin !== chatIdentity() || originSession !== session) return;
    panelController?.render();
    if (getSettings().enabled && (!previous || previous.playerKey === playerKey)) {
        const current = () => origin === chatIdentity() && originSession === session && getPersonalityPlayer().key === playerKey;
        await analyzePersonalities(ids, current);
        await analyzeRelationships([...related.actors].filter(id => getCandidates().some(entry => entry.characterId === id)), current, turnId);
    }
    refreshInjection();
}

async function onMessageSwiped(index) {
    const messageIndex = Number(index);
    if (!Number.isInteger(messageIndex)) return;
    rememberChatMessages();
    if (messageIndex < latestCharacterMessageIndex()) return scheduleHistoricalEdit(messageIndex);
    const message = context.chat?.[messageIndex];
    if (message?.swipes?.[message.swipe_id] === message?.mes && message?.mes) {
        return onMessageReceived(messageIndex, 'selected-swipe');
    }
    // A new swipe is attributed to the generation that supplies its final text.
    await undoReplacedTurn(messageIndex);
}

function captureRelationshipFrame(state, playerKey, options) {
    return getRoster(state).characters.filter(row => row.characterKind !== 'user' && row.trackingEnabled !== false)
        .map(entry => currentRelationshipSources(liveContext(), state, entry, playerKey, options))
        .filter(meaningfulSources);
}

function onGenerationAfterCommands(type, _args, dryRun) {
    if (dryRun) return;
    if (type === 'quiet' || type === 'impersonate') {
        // The activation event has no request ID. A nested auxiliary scan makes
        // attribution ambiguous, so let the target floor report a missing snapshot.
        pendingWorldGeneration = undefined;
        pendingRelationshipGeneration = undefined;
        return;
    }
    const preview = refreshInjection({ generationType: type });
    rememberChatMessages();
    const previousCharacterMessageIndex = latestCharacterMessageIndex();
    let lastVisibleIndex = -1;
    for (let index = (context.chat || []).length - 1; index >= 0; index -= 1) {
        if (!context.chat[index]?.is_system) {
            lastVisibleIndex = index;
            break;
        }
    }
    const replacesExistingMessage = type == null
        ? lastVisibleIndex >= 0 && !context.chat[lastVisibleIndex]?.is_user
        : ['swipe', 'regenerate', 'continue', 'append'].includes(type);
    pendingInjectionOwner = chatIdentity();
    const anchor = {
        expectedMessageIndex: replacesExistingMessage ? lastVisibleIndex : (context.chat || []).length,
        generationKind: replacesExistingMessage ? 'existing-message' : 'new-message',
    };
    const playerKey = getPersonalityPlayer().key;
    const pre = captureRelationshipFrame(getChatState(), playerKey, { phase: 'pre', generationType: type });
    pendingRelationshipGeneration = { ...anchor, owner: pendingInjectionOwner, playerKey, pre, generationType: type };
    pendingWorldGeneration = context.event_types.WORLD_INFO_ACTIVATED
        ? { ...anchor, owner: pendingInjectionOwner, preferences: getChatState().worldbookPreferences, activated: [] }
        : undefined;
    pendingGenerationInjection = preview ? {
        kind: 'generation-input',
        capturedAt: new Date().toISOString(),
        ...anchor,
        previousCharacterMessageIndex,
        ...injectionSnapshot(preview),
    } : null;
    panelController?.renderIO?.();
    if (pendingWorldGeneration && pendingWorldGeneration.preferences.pins.length) {
        return refreshWorldDecision(pendingWorldGeneration);
    }
}

async function refreshWorldDecision(world) {
    const frame = pendingRelationshipGeneration;
    if (!frame || frame.owner !== world.owner) return;
    const host = liveContext();
    const snapshot = await resolveWorldbookSnapshot({ turnId: '', activated: world.activated,
        preferences: world.preferences, loadBook: book => loadHostBook(host, book) });
    if (world !== pendingWorldGeneration || frame !== pendingRelationshipGeneration ||
        frame.owner !== chatIdentity() || frame.playerKey !== getPersonalityPlayer().key) return;
    const options = { worldEntries: snapshot.entries, generationType: frame.generationType };
    const preview = refreshInjection(options);
    if (preview && pendingGenerationInjection) Object.assign(pendingGenerationInjection, injectionSnapshot(preview));
}

async function onMessageReceived(index, type) {
    const chat = chatIdentity();
    const variant = type === 'edited' || type === 'selected-swipe';
    const generated = !variant && type !== 'first_message';
    const relation = generated && chat === pendingRelationshipGeneration?.owner ? pendingRelationshipGeneration : null;
    const capture = generated && chat === pendingInjectionOwner ? pendingGenerationInjection : null;
    const world = generated && chat === pendingWorldGeneration?.owner ? pendingWorldGeneration : null;
    if (!variant) {
        pendingRelationshipGeneration = undefined;
        pendingWorldGeneration = undefined;
        pendingGenerationInjection = null;
        pendingInjectionOwner = undefined;
    }
    const messageIndex = Number.isInteger(index) ? index : latestCharacterMessageIndex();
    const received = context.chat?.[messageIndex];
    const sameMessage = received === observedMessages.at(-1);
    rememberChatMessages();
    if (!received || received.is_user || received.is_system) return;
    const turnId = createTurnId(messageIndex, received);
    const replacesMessage = ['continue', 'append', 'regenerate', 'swipe', 'edited'].includes(type)
        || (type == null && (sameMessage || capture?.generationKind === 'existing-message'));
    const playerKey = getPersonalityPlayer().key;
    const savedState = variant ? getChatState() : null;
    const variantFrame = variant && sourceSnapshotForVariant(savedState, messageIndex, turnId, playerKey);
    const undo = (replacesMessage || variant) && undoReplacedTurn(messageIndex);
    const originSession = session;
    const current = () => originSession === session && chat === chatIdentity() && getPersonalityPlayer().key === playerKey && context.chat?.[messageIndex]
        && createTurnId(messageIndex, context.chat[messageIndex]) === turnId;
    // A newly composed user message may arrive after AFTER_COMMANDS. Only
    // intervening user/system rows can legitimately move the generated floor.
    const matches = (frame) => frame && (frame.expectedMessageIndex === messageIndex ||
        (frame.generationKind === 'new-message' && messageIndex > frame.expectedMessageIndex
        && context.chat.slice(frame.expectedMessageIndex, messageIndex).every((row) => row?.is_user || row?.is_system)));
    const matchingCapture = matches(capture);
    const matchingWorld = matches(world);
    if (matches(relation) && relation.playerKey !== playerKey) return;
    const relationPre = matches(relation) && relation.playerKey === playerKey ? relation.pre : [];
    const roster = getRoster().characters.filter(row => row.characterKind !== 'user' && row.trackingEnabled !== false);
    const speakerAvatar = received.original_avatar || received.avatar;
    const names = roster.filter(row => row.characterName === received.name);
    const speakerId = roster.find(row => row.characterId === speakerAvatar)?.characterId ||
        (names.length === 1 ? names[0].characterId : '');
    // Capture the end reading on arrival, before queued requests or the next floor can change host variables.
    const relationEnd = variant ? [] : captureRelationshipFrame(getChatState(), playerKey, {
        phase: 'end', turnId, rawMessage: String(received.mes || ''), messageActorId: speakerId,
        generationType: relation?.generationType || type,
    });
    const relationshipSnapshot = variantFrame || (relationPre.length || relationEnd.length
        ? { turnId, playerKey, pre: relationPre, end: relationEnd } : null);
    const host = liveContext();
    const snapshotRead = matchingWorld && resolveWorldbookSnapshot({
        turnId, activated: world.activated, preferences: world.preferences,
        loadBook: (book) => loadHostBook(host, book),
    });
    // Reserve the floor's position before waiting on lorebook I/O. A subsequent
    // group reply with faster sources must still settle after this one.
    async function settleReceived() {
        if (undo) await undo;
        const snapshot = await snapshotRead;
        if (!current()) return;
        const historical = savedState && relatedHistoryTurns(savedState, id => id.startsWith(`m${messageIndex}-s`) && id !== turnId);
        const bound = relationshipSnapshot && [...relationshipSnapshot.pre, ...relationshipSnapshot.end].some(row =>
            row.bindings?.length || row.readings?.length || Object.keys(row.definitions || {}).length);
        // Persist volatile readings immediately. Static card context can share the
        // ordinary successful appraisal write and must not consume its retry.
        const captureNow = snapshot || matchingCapture || bound || historical?.ids.size;
        if (captureNow) {
            const state = getChatState();
            if (historical?.ids.size) prunePersonalityTurns(state, historical.ids);
            setRelationshipFrame(state, relationshipSnapshot);
            if (snapshot) {
                state.worldInfoSnapshots = [...state.worldInfoSnapshots.filter((row) => row.turnId !== turnId), snapshot].slice(-20);
            }
            if (matchingCapture) {
                state.generationInjectionLog = [
                    ...state.generationInjectionLog.filter((entry) => entry.turnId !== turnId),
                    { ...capture, expectedMessageIndex: messageIndex, turnId, messageIndex },
                ].slice(-100);
            }
            state.revision += 1;
            try { await saveChatState(state); }
            catch (error) { notify(`生成来源记录保存失败：${error.message}`, 'warning'); }
        }
        if (current() && affectWork(getChatState())) {
            await deferAffect(turnId, captureNow ? null : relationshipSnapshot);
            await retryAffectQueue();
            return;
        }
        if (current()) await analyzeMessage(false, messageIndex, turnId, current, captureNow ? null : relationshipSnapshot);
    }
    analysisQueue = analysisQueue.then(settleReceived, settleReceived);
    return analysisQueue;
}

function onChatChanged() {
    rememberChatMessages();
    invalidateAnalysis();
    observedBookScopes = new Map();
    pendingRelationshipGeneration = undefined;
    pendingWorldGeneration = undefined;
    pendingGenerationInjection = null;
    pendingInjectionOwner = undefined;
    panelController?.resetSelection();
    buildInitialPersonalities();
    analysisQueue = analysisQueue.then(() => retryAffectQueue(), () => retryAffectQueue());
    refreshInjection();
    panelController?.render();
}

export function onActivate() {
    if (initialized) return;
    initialized = true;
    context = globalThis.SillyTavern.getContext();
    rememberChatMessages();
    getSettings();
    const { eventSource, event_types } = context;
    eventSource.on(event_types.APP_READY, () => {
        buildInitialPersonalities();
        analysisQueue = analysisQueue.then(() => retryAffectQueue(), () => retryAffectQueue());
        return initializeUi();
    });
    if (document.getElementById('extensions_settings2') || document.getElementById('extensionsMenu')) {
        void initializeUi();
    }
    if (event_types.MESSAGE_SENT) {
        eventSource.on(event_types.MESSAGE_SENT, rememberChatMessages);
    }
    eventSource.on(event_types.MESSAGE_RECEIVED, (index, type) => void onMessageReceived(index, type).catch((error) => console.error('[EmotionSystem] Message processing failed:', error)));
    eventSource.on(event_types.GENERATION_AFTER_COMMANDS, onGenerationAfterCommands);
    if (event_types.WORLDINFO_ENTRIES_LOADED) {
        eventSource.on(event_types.WORLDINFO_ENTRIES_LOADED, (groups) => { observedBookScopes = readBookScopes(groups); });
    }
    if (event_types.GENERATION_STOPPED) {
        eventSource.on(event_types.GENERATION_STOPPED, () => { pendingWorldGeneration = undefined; pendingRelationshipGeneration = undefined; });
    }
    if (event_types.WORLD_INFO_ACTIVATED) eventSource.on(event_types.WORLD_INFO_ACTIVATED, (entries) => {
        if (!pendingWorldGeneration || pendingWorldGeneration.owner !== chatIdentity()) return;
        pendingWorldGeneration.activated = prepareWorldActivations(entries);
        return refreshWorldDecision(pendingWorldGeneration);
    });
    eventSource.on(event_types.CHAT_CHANGED, onChatChanged);
    eventSource.on(event_types.MESSAGE_SWIPED, onMessageSwiped);
    if (event_types.MESSAGE_EDITED) {
        eventSource.on(event_types.MESSAGE_EDITED, (index) => {
            rememberChatMessages();
            if (Number(index) === latestCharacterMessageIndex()) return onMessageReceived(Number(index), 'edited');
            return scheduleHistoricalEdit(Number(index)).catch((error) => notify(`人格资料更新失败：${error.message}`, 'warning'));
        });
    }
    if (event_types.MESSAGE_DELETED) {
        eventSource.on(event_types.MESSAGE_DELETED, async () => {
            const chat = liveContext().chat || [];
            const range = deletedRange(observedMessages, chat);
            rememberChatMessages();
            let state = getChatState();
            if (range && range.start < chat.length) {
                if (!state.processedTurns.length && !state.personalityTimeline.length && !Object.values(state.characters).some(row => row.relationship)
                    && !state.generationInjectionLog.length && !state.worldInfoSnapshots.length && !state.relationshipSourceSnapshots.length) return;
                const inRange = id => {
                    const index = Number(/^m(\d+)-s/.exec(id)?.[1]);
                    return index >= range.start && index < range.start + range.count;
                };
                const old = state.personalityTimeline.find(row => inRange(row.turnId))?.turnId
                    || state.processedTurns.find(inRange);
                if (old && !prepareAffectHistory(state, old, getPersonalityPlayer().key, affectSettings(getSettings()))
                    && state.eventLog.some(e => inRange(e.turnId))) {
                    notify('删除的旧版楼层早于可恢复快照，其情绪与欲望影响无法无损重算。', 'warning');
                }
                reindexChatHistory(state, range.start, range.count);
                await saveChatState(state, { backupReason: 'before-message-delete', cancelPending: true });
                analysisQueue = retryAffectQueue();
                await analysisQueue;
                refreshInjection();
                return;
            }
            const firstRemoved = state.snapshots.findIndex((snapshot) => {
                const match = /^m(\d+)-s/.exec(snapshot?.turnId);
                return match && Number(match[1]) >= chat.length;
            });
            const removed = id => Number(/^m(\d+)-s/.exec(id)?.[1]) >= chat.length;
            const { ids: discarded } = relatedHistoryTurns(state, removed);
            for (const item of state.personalityTimeline) if (removed(item.turnId)) discarded.add(item.turnId);
            const retainedSources = state.worldInfoSnapshots.filter((row) => {
                const match = /^m(\d+)-s/.exec(row.turnId);
                return match && Number(match[1]) < chat.length;
            });
            const deferredRemoved = state.deferredAffectTurns?.some(row => removed(row.turnId));
            if (firstRemoved >= 0 || discarded.size || retainedSources.length !== state.worldInfoSnapshots.length || deferredRemoved) {
                if (deferredRemoved) state.deferredAffectTurns = state.deferredAffectTurns.filter(row => !removed(row.turnId));
                state.worldInfoSnapshots = retainedSources;
                if (firstRemoved >= 0) while (state.snapshots.length > firstRemoved) state = restoreLatestSnapshot(state).state;
                prunePersonalityTurns(state, discarded);
                if (state.affectHistory?.rows.some(row => removed(row.turnId))) {
                    remapAffectHistory(state, id => removed(id) ? null : id);
                }
                await saveChatState(state, { backupReason: 'before-message-delete', cancelPending: true });
                // Regeneration removes the old message before creating its replacement.
                // Update the pre-generation capture to the state that the host now uses.
                const preview = refreshInjection();
                if (preview && pendingGenerationInjection?.generationKind === 'existing-message') {
                    Object.assign(pendingGenerationInjection, injectionSnapshot(preview));
                }
            }
        });
    }
    refreshInjection();
    console.log('[EmotionSystem] Extension activated.');
}

if (typeof globalThis.SillyTavern !== 'undefined') onActivate();
