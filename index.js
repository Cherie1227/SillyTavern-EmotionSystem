import { findLast, findLastIndex } from './core/array-search.js';
import { messageAnchor, reconcileBranch } from './core/branch-history.js';
import { DEFAULT_SETTINGS, EXTENSION_VERSION, STORAGE_KEY } from './core/constants.js';
import { BACKUP_STORAGE_KEY, addRollingStateBackup, createBackupDownload, listStateBackups, parseStateBackup } from './core/backup.js';
import { clone, createCharacterState, createChatState, ensureChatState } from './core/state.js';
import { packRelationshipState } from './core/relationship-storage.js';
import { affectBefore, checkAffectAfter, inputSignature, keepAffectInput, prepareAffectHistory, recordAffect, remapAffectHistory, replaceAffectFloor, replaceAffectModules, settleAffectEdit } from './core/affect-history.js';
import { restoreLatestSnapshot } from './core/update.js';
import { getDriveId, getMotivationView } from './core/motivation.js';
import { deletedRange, prunePersonalityTurns, reindexChatHistory, updatePersonalityMinutes } from './core/chat-history.js';
import { normalizeCharacterName, npcCharacterId } from './core/schema.js';
import { buildInjectionPlan } from './core/injection.js';
import { filterJudgeText } from './core/input-filter.js';
import { createTurnId } from './core/prompt.js';
import { judgeAffectModules } from './core/affect-routing.js';
import { apiCredentialRedactor, fetchIndependentModels, requestIndependentAppraisal, testIndependentConnection } from './core/api.js';
import { createIOInspector, generationIORecord } from './core/io-inspector.js';
import { createEmotionPanelController } from './ui/panel.js';
import { discoverCandidates } from './core/candidates.js';
import { personalityFields, runPersonalityAnalysis } from './core/personality-workflow.js';
import { runRelationshipAnalysis } from './core/relationship-workflow.js';
import { rejudgeObservationModules } from './core/observation-rejudge.js';
import { recoverVariantRelationshipSources } from './core/relationship-variant.js';
import { listRelationshipPrompts, normalizeRelationshipSettings } from './core/relationship-sources.js';
import { currentRelationshipSources, meaningfulSources, relationshipConfig, sourcesForRecordedTurn } from './core/relationship-context.js';
import { messageBelongsToPlayer, personaIdentity, readUserPersona } from './core/profiles.js';
import { MAX_PINNED, normalizeWorldbookPreferences, prepareWorldActivations, resolveWorldbookSnapshot, worldbookRoleRows, worldEntryId } from './core/worldbooks.js';
import { listHostBooks, listHostRows, loadHostBook, readBookScopes, worldbookCapabilities } from './core/worldbook-host.js';
import { worldbookImportCandidates } from './core/worldbook-import.js';
import { API_MODULES, ensureApiProfiles, getActiveApiProfile, getModuleApiProfileId } from './core/api-profiles.js';
import { buildTestLog } from './core/log-export.js';
import { buildJudgeInput, FLOOR_HISTORY_MODE, SAVED_READABLE_HISTORY_MODE } from './core/judge-input.js';
import { readHostVariableMacro } from './core/host-macros.js';
import { buildCharacterRoster, createWorldCharacter, synchronizeCharacterRoster } from './core/roster.js';

const PROMPT_ID = STORAGE_KEY;
let context;
let initialized = false;
let observedPersonaAvatar = '';
let personaHost;
if (typeof globalThis.SillyTavern !== 'undefined') {
    // Older hosts expose the selected avatar only through this live module binding.
    import('/scripts/personas.js').then(module => {
        const previous = initialized && getPersonalityPlayer().key;
        personaHost = module;
        if (previous && previous !== getPersonalityPlayer().key) onChatChanged();
    }).catch(() => {});
}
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
let pendingInjectionOptions;
let latestRegistration = null;
let generationSequence = 0;
let pendingInjectionOwner;
let observedMessages = [];
let observedAnchors = [];
const unsavedAppraisals = new Map();
const ioInspector = createIOInspector(() => panelController?.renderIO?.());

function rememberChatMessages() {
    observedMessages = (liveContext().chat || []).slice();
    observedAnchors = observedMessages.map(messageAnchor);
}

function invalidateAnalysis(keepIO = false) {
    if (keepIO) ioInspector.cancelPending();
    else ioInspector.clear();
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
        : JSON.stringify([current.groupId, current.groupId == null ? current.characterId : null, current.chatId]);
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
    const needsTimeoutMigration = store[STORAGE_KEY].apiTimeoutPolicyVersion !== 2;
    const needsRouteMigration = !store[STORAGE_KEY].moduleApiProfileIds;
    const settings = ensureApiProfiles(store[STORAGE_KEY]);
    if (needsTimeoutMigration || needsRouteMigration) context.saveSettingsDebounced?.();
    return settings;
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
    if (['before-import', 'before-restore'].includes(backupReason) && next.messageHistory) {
        reconcileBranch(next, context.chat || [], observedAnchors);
    }
    next.messageHistory = observedAnchors;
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
        if (metadata[STORAGE_KEY] === stored && backupReason !== 'before-branch-reconcile') {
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
    });
}

function getCandidates() {
    return getRoster().characters.filter((character) => character.trackingEnabled !== false);
}

function worldSnapshotForTurn(state, turnId) {
    return state.worldInfoSnapshots.find((snapshot) => snapshot.turnId === turnId)
        || { turnId, status: 'missing', entries: [], omitted: [] };
}

function worldJudgeReferences(state, turnId) {
    const snapshot = worldSnapshotForTurn(state, turnId);
    const prefs = state.worldbookPreferences;
    return { ...snapshot, entries: snapshot.entries.filter(row => !row.disabled
        && (prefs.mode === 'follow' || prefs.books.includes(row.book))
        && (row.sourceType !== 'anima-history' || prefs.animaHistory !== 'ignore')) };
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
    const capabilities = await worldbookCapabilities(live);
    if (origin !== chatIdentity()) throw new Error('聊天已切换，请刷新来源。');
    const last = latestWorldSnapshot(state);
    const latest = last && { ...last, entries: last.entries.map(({ content, keys, ...row }) => row) };
    return { preferences: state.worldbookPreferences, books, capabilities, maxPinned: MAX_PINNED, latest };
}

async function getWorldbookRows(book) {
    const origin = chatIdentity();
    const rows = await listHostRows(liveContext(), book);
    if (origin !== chatIdentity()) throw new Error('聊天已切换，请重新展开世界书。');
    return rows;
}

async function getWorldbookRoleCandidates() {
    const origin = chatIdentity(), ticket = session, host = liveContext();
    const state = getChatState();
    const preferences = state.worldbookPreferences;
    const catalog = await listHostBooks(host, observedBookScopes, preferences);
    const byId = new Map(rosterWorldEntries(state).map(entry => [entry.entryId, { ...entry, fromActiveSnapshot: true }]));
    const selected = new Set([...preferences.books, ...preferences.pins.map(pin => pin.book)]);
    for (const entry of byId.values()) if (entry.book) selected.add(entry.book);
    const books = catalog.filter(book => !book.missing && (selected.has(book.name)
        || (preferences.mode === 'follow' && book.scopes.length))).map(book => book.name);
    const loaded = await Promise.allSettled(books.map(async book => {
        const data = await loadHostBook(host, book);
        if (!data?.entries) throw new Error('没有可读条目');
        return worldbookRoleRows(book, data);
    }));
    if (origin !== chatIdentity() || ticket !== session) throw new Error('聊天已切换，请重新读取世界书。');
    const failedBooks = [];
    for (const [index, result] of loaded.entries()) {
        if (result.status === 'fulfilled') {
            for (const entry of result.value) byId.set(entry.entryId, entry);
        } else {
            failedBooks.push(books[index]);
        }
    }
    return { entries: worldbookImportCandidates([...byId.values()], getRoster().characters), failedBooks };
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
    return personaIdentity(getUserPersona(), context.powerUserSettings?.personas, context.chat);
}

function judgePreprocessOptions(settings, frame) {
    const host = liveContext();
    return {
        preprocessRules: frame?.preprocessRules ?? settings.judgePreprocessRules,
        excludeVariableUpdates: frame?.excludeVariableUpdates ?? settings.excludeVariableUpdates,
        preprocessingVersion: frame ? frame.preprocessingVersion ?? 'v1' : 'v2',
        expandReadMacro: expression => readHostVariableMacro(host, expression),
    };
}

function personalityInput(index) {
    const settings = getSettings();
    return buildJudgeInput({ chat: context.chat, targetMessageIndex: index,
        historyLength: settings.historyLength, ...judgePreprocessOptions(settings) });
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
        directCharacterId: () => {
            const host = liveContext();
            const card = host.groupId == null && host.characterId != null ? host.characters?.[host.characterId] : null;
            return card?.avatar || card?.name || '';
        },
        getEntry: (id) => getRoster().characters.find((entry) => entry.characterId === id),
        input: personalityInput,
        historyText: message => filterJudgeText(message.mes, judgePreprocessOptions(getSettings())).text,
        preprocessOptions: frame => judgePreprocessOptions(getSettings(), frame),
        worldInfoForTurn: turnId => worldJudgeReferences(getChatState(), turnId),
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
        async readRelationshipWorldSources(keys) {
            const prefs = getChatState().worldbookPreferences, live = liveContext();
            const byBook = new Map();
            for (const key of keys) {
                let pair;
                try { pair = JSON.parse(key.slice('world:'.length)); } catch { continue; }
                if (!Array.isArray(pair) || pair.length !== 2 || pair.some(value => typeof value !== 'string' || !value)) continue;
                const [book, uid] = pair;
                if ('world:' + worldEntryId(book, uid) !== key) continue;
                if (!byBook.has(book)) byBook.set(book, []);
                byBook.get(book).push([key, uid]);
            }
            const checked = await Promise.all([...byBook].map(async ([book, entries]) => {
                if (prefs.mode === 'manual' && !prefs.books.includes(book)) return entries.map(([key]) => [key, null]);
                let data;
                try { data = await loadHostBook(live, book); } catch { return []; }
                if (!data?.entries || typeof data.entries !== 'object') return [];
                const rows = new Map(Object.entries(data.entries).filter(([, row]) => row && typeof row === 'object')
                    .map(([id, row]) => [String(row.uid ?? row.id ?? id), row]));
                return entries.map(([key, uid]) => {
                    const row = rows.get(uid);
                    const text = typeof row?.content === 'string' && !row.disable && !row.disabled ? row.content.trim() : '';
                    return [key, text || null];
                });
            }));
            return Object.fromEntries(checked.flat());
        },
        request: (messages, schema, metadata) => requestAppraisal(messages, getSettings(), schema, metadata),
        save: async (state) => {
            await saveChatState(state);
            if (current()) panelController?.render();
        },
    };
}

function runPersonality(characterId, current, options) {
    return runPersonalityAnalysis(characterId, participantHost(current), current, options);
}

function runRelationship(characterId, current, options) {
    return runRelationshipAnalysis(characterId, participantHost(current), current, options);
}

function analyzeRelationship(characterId) {
    const owner = chatIdentity(), originSession = session;
    const playerKey = getPersonalityPlayer().key;
    const current = () => owner === chatIdentity() && originSession === session && getPersonalityPlayer().key === playerKey;
    const run = async () => {
        if (!current()) return;
        const result = await runRelationship(characterId, current, { refreshBaseline: true });
        if (current()) refreshInjection();
        return result;
    };
    analysisQueue = analysisQueue.then(run, run);
    return analysisQueue;
}

function analyzePersonality(characterId, { refreshBaseline = true } = {}) {
    const origin = chatIdentity();
    const originSession = session, player = getPersonalityPlayer().key;
    const current = () => originSession === session && origin === chatIdentity() && player === getPersonalityPlayer().key;
    const run = () => current() ? runPersonality(characterId, current, { refreshBaseline }) : { baseline: false, observed: false };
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
        if (personalityFields(entry)) void analyzePersonality(entry.characterId, { refreshBaseline: false }).catch(error => {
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

function importWorldCharacter({ entryId, book, characterName, expectedContent }) {
    const origin = chatIdentity(), ticket = session, host = liveContext();
    const run = async () => {
        const isCurrent = () => origin === chatIdentity() && ticket === session;
        if (!isCurrent()) throw new Error('聊天已切换，请重新选择条目。');
        const source = book ? worldbookRoleRows(book, await loadHostBook(host, book)) : rosterWorldEntries(getChatState());
        if (!isCurrent()) throw new Error('聊天已切换，请重新选择条目。');
        if (source.find(entry => entry.entryId === entryId)?.content !== expectedContent) {
            throw new Error('条目内容已更新，请重新读取后再确认。');
        }
        const state = getChatState();
        const character = createWorldCharacter(state, entryId, source, {
            characterName,
            knownCharacters: getRoster(state).characters,
            trackingEnabled: false,
        });
        state.characters[character.characterId] = character;
        state.revision += 1;
        await saveChatState(state);
        if (isCurrent()) refreshInjection();
        return character;
    };
    const imported = analysisQueue.then(run, run);
    analysisQueue = imported.catch(() => {});
    return imported;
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
        activeAvatar: context.userAvatar || context.user_avatar || personaHost?.user_avatar || observedPersonaAvatar,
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

function messageSpeakerId(message, known) {
    if (!message || message.is_user || message.is_system) return '';
    const avatar = message.original_avatar || message.avatar;
    if (avatar) return known.some(c => c.characterId === avatar) ? avatar : '';
    const matches = known.filter(c => c.characterName === message.name);
    return matches.length === 1 ? matches[0].characterId : '';
}

function generationSpeakerId(args) {
    const index = args?.force_chid ?? context.characterId;
    const card = index == null ? null : context.characters?.[index];
    return card?.avatar || card?.name || '';
}

function currentHabitContext(state, player, settings, excludedTurnId) {
    const chat = context.chat || [];
    let index = findLastIndex(chat, message => message && !message.is_system && String(message.mes || '').trim());
    // A discarded alternative is not the scene used to generate its replacement.
    if (index >= 0 && excludedTurnId && createTurnId(index,chat[index]) === excludedTurnId) {
        do { index--; } while (index >= 0 && (!chat[index] || chat[index].is_system || !String(chat[index].mes || '').trim()));
    }
    if (index < 0) return null;
    const message = chat[index], turnId = createTurnId(index, message);
    if (message.is_user) {
        if (!messageBelongsToPlayer(message, player)) return null;
    } else {
        const owner = findLast(state.personalityTimeline, row => row.turnId === turnId)?.playerKey;
        if (owner && owner !== player.key) return null;
    }
    const { text } = filterJudgeText(message.mes, judgePreprocessOptions(settings));
    if (!text) return null;
    const directCard = context.groupId == null && context.characterId != null
        ? context.characters?.[context.characterId] : null;
    return { text, speakerName: message.name || '', isUser: Boolean(message.is_user), turnId,
        directCharacterId: directCard?.avatar || directCard?.name || '' };
}

function getInjectionPreview(rawState = getChatState(), sourceOptions = {}) {
    const settings = getSettings();
    if (sourceOptions.excludedTurnId && rawState.snapshots?.at(-1)?.turnId === sourceOptions.excludedTurnId) {
        rawState = restoreLatestSnapshot(rawState).state;
    }
    const candidates = getCandidates();
    const chat = context.chat || [];
    const recent = [];
    let index = -1;
    let relationshipSceneTurnId = '';
    for (let i = chat.length - 1; i >= 0 && (index < 0 || recent.length < 2); i--) {
        const message = chat[i];
        if (!message || message.is_system || !String(message.mes || '').trim()) continue;
        const turnId = createTurnId(i, message);
        if (sourceOptions.excludedTurnId === turnId) continue;
        if (!relationshipSceneTurnId) relationshipSceneTurnId = turnId;
        if (index < 0 && !message.is_user) index = i;
        if (recent.length < 2) recent.push(message);
    }
    const latestNarrativeTurnId = index >= 0 ? createTurnId(index, chat[index]) : '';
    const player = getPersonalityPlayer();
    const lookup = new Map(candidates.map(row => [row.characterId, row]));
    const known = knownCharacters(rawState, candidates);
    const nextSpeakerId = sourceOptions.nextSpeakerId || (context.groupId == null ? generationSpeakerId() : '');
    const playerPresent = recent.some(message => message.is_user && messageBelongsToPlayer(message, player));
    const plan = buildInjectionPlan(rawState, {
        playerKey: player.key, playerName: player.name, playerAliases: player.aliases,
        injectHabits: settings.injectHabits,
        habitContext: settings.injectHabits ? currentHabitContext(rawState, player, settings, sourceOptions.excludedTurnId) : null,
        relationshipSeed: relationshipSeed(rawState),
        relationshipSources: id => lookup.has(id) ? currentRelationshipSources(liveContext(), rawState, lookup.get(id), player.key, sourceOptions) : {},
        relationshipLastSources: id => {
            const frame = findLast(rawState.relationshipSourceSnapshots, row => row.playerKey === player.key && row.end.some(src => src.actor === id));
            return frame?.end.find(src => src.actor === id) || null;
        },
        latestNarrativeTurnId, relationshipSceneTurnId,
        maxCharacters: settings.maxInjectedCharacters,
        currentSpeakerNames: recent.filter(m => m.is_user ? messageBelongsToPlayer(m,player) : messageSpeakerId(m,known)).map(m => m.name).filter(Boolean),
        nextSpeakerId, groupGeneration: context.groupId != null && Boolean(nextSpeakerId), playerPresent,
        maxEmotions: settings.maxInjectedEmotions,
        maxDesires: settings.maxInjectedDesires,
        relevantCharacterIds: [...new Set(recent.map(m => messageSpeakerId(m,known)).filter(Boolean))],
        availableCharacters: candidates,
    });
    const owner = chatIdentity();
    const registered = latestRegistration?.owner === owner && latestRegistration.playerKey === player.key ? latestRegistration : null;
    const generation = findLast(rawState.generationInjectionLog, row => {
        const i = row.messageIndex;
        if (!chat[i] || createTurnId(i,chat[i]) !== row.turnId) return false;
        const recordedOwner = row.playerKey || rawState.personalityTimeline?.find(r => r.turnId === row.turnId)?.playerKey;
        return recordedOwner === player.key;
    }) || null;
    return { ...plan, enabled: settings.injectionEnabled, registered, generation };
}

function refreshInjection(sourceOptions = {}) {
    if (!context?.setExtensionPrompt) return null;
    const settings = getSettings();
    const preview = getInjectionPreview(getChatState(), sourceOptions);
    const position = context.extension_prompt_types?.IN_CHAT ?? 1;
    const role = context.extension_prompt_roles?.SYSTEM ?? 0;
    const text = preview.enabled ? preview.text : '';
    context.setExtensionPrompt(PROMPT_ID, text, position, settings.injectionDepth, false, role);
    latestRegistration = { owner: chatIdentity(), playerKey: getPersonalityPlayer().key, text, registeredAt: new Date().toISOString() };
    preview.registered = latestRegistration;
    panelController?.renderInjectionPreview(preview);
    return preview;
}

function refreshSentInjection() {
    const active = pendingGenerationInjection && pendingInjectionOwner === chatIdentity()
        && pendingGenerationInjection.playerKey === getPersonalityPlayer().key;
    const preview = refreshInjection(active ? pendingInjectionOptions : {});
    if (active && preview) Object.assign(pendingGenerationInjection, registeredGeneration(preview));
    return preview;
}

function registeredGeneration(preview) {
    const snapshot = injectionSnapshot(preview);
    if (snapshot.enabled) return snapshot;
    return { ...snapshot, text: '', fullLength: 0, truncated: false, includedCharacters: [] };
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

function currentApiProfile(settings, profileId) {
    return panelController?.getActiveApiProfile?.(profileId) || getActiveApiProfile(settings, undefined, profileId);
}

function independentApiOptions(settings, profileId) {
    const profile = currentApiProfile(settings, profileId);
    return {
        profileName: profile.name,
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
    const capture = ioInspector.begin({ ...metadata, backend, profileName: api?.profileName, redact: apiCredentialRedactor(api), owner: chatIdentity() });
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

async function requestAppraisal(prompt, settings, jsonSchema, metadata = { kind: 'emotion' }, preparedApi) {
    if (settings.independentApiEnabled) {
        const module = metadata.kind.split('-')[0];
        if (!Object.hasOwn(API_MODULES, module)) throw new Error('无法识别判定模块。');
        const api = preparedApi ?? independentApiOptions(settings, getModuleApiProfileId(settings, module));
        const controller = new AbortController();
        return tracedRequest({ ...metadata, cancelRequest:() => controller.abort() }, 'independent', api, (capture) =>
            requestIndependentAppraisal({ ...api, messages: prompt, jsonSchema, capture, requestKind: metadata.kind, signal: controller.signal }));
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
    notify(`独立 API 短请求连接成功 · ${result.model || '模型已响应'}`, 'success');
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
    checkVisibleHistory();
    const settings = getSettings();
    if (!settings.enabled && !manual) return;
    const message = context.chat?.[messageIndex];
    if (!message || message.is_user || message.is_system || !String(message.mes || '').trim()) {
        if (manual) notify('当前聊天没有可分析的角色正文。', 'warning');
        return;
    }
    const turnId = createTurnId(messageIndex, message), anchor = messageAnchor(message);
    const chat = chatIdentity();
    const originSession = session;
    const playerKey = getPersonalityPlayer().key;
    const current = () => originSession === session && chat === chatIdentity() && getPersonalityPlayer().key === playerKey
        && context.chat?.[messageIndex] && messageAnchor(context.chat[messageIndex]) === anchor;
    const run = async () => {
        if (!current()) return;
        if (!await restoreUnsavedAppraisal() || !current()) return;
        if (affectWork(getChatState()) && !await retryAffectQueue(manual)) return;
        if (current()) return analyzeMessage(manual, messageIndex, turnId, current);
    };
    analysisQueue = analysisQueue.then(run, run);
    return analysisQueue;
}

function getManualAnalysisTarget() {
    const messageIndex = latestCharacterMessageIndex();
    if (messageIndex < 0) return null;
    const message = context.chat[messageIndex], turnId = createTurnId(messageIndex, message);
    const raw = context.chatMetadata?.[STORAGE_KEY];
    const settled = Boolean(raw && !affectWork(raw) && (raw.processedTurns?.includes(turnId)
        || raw.affectHistory?.rows?.some(row => row.turnId === turnId)
        || raw.personalityTimeline?.some(row => row.turnId === turnId)));
    return { messageIndex, turnId, anchor: messageAnchor(message), sessionId: session, playerKey: getPersonalityPlayer().key,
        speakerName: message.name, settled };
}

function reanalyzeCurrentModules(target) {
    const labels = { emotion: '情绪', desire: '欲望', personality: '人格', relationship: '关系' };
    const modules = Object.keys(labels).filter(key => target.modules?.includes(key));
    if (!modules.length) throw new Error('请先选择要重新分析的模块。');
    checkVisibleHistory();
    const owner = chatIdentity();
    function sameTarget() {
        if (session !== target.sessionId || chatIdentity() !== owner
            || getPersonalityPlayer().key !== target.playerKey || latestCharacterMessageIndex() !== target.messageIndex) return false;
        return messageAnchor(context.chat[target.messageIndex]) === target.anchor;
    }
    async function run() {
        if (!sameTarget()) throw new Error('当前聊天、正文或人设已切换，请重新选择要分析的楼层。');
        const original = context.chatMetadata?.[STORAGE_KEY];
        const current = () => sameTarget() && context.chatMetadata?.[STORAGE_KEY] === original;
        let draft = getChatState();
        const row = draft.affectHistory?.rows.find(row => row.turnId === target.turnId);
        const timeline = draft.personalityTimeline.find(row => row.turnId === target.turnId);
        const evidenceOwner = row?.playerKey || timeline?.playerKey;
        if (!evidenceOwner || evidenceOwner !== target.playerKey) throw new Error('无法核对这层正文与当前人设的归属，已保留原分析。');
        if (affectWork(draft)) throw new Error('还有未完成的楼层，请先重试判定，再覆盖本楼结果。');
        const options = { turnId: target.turnId, messageIndex: target.messageIndex, modules, current };
        if (modules.includes('emotion') || modules.includes('desire')) {
            draft = await rejudgeAffectModules(draft, options);
        }
        if (!current()) throw new Error('分析期间聊天状态已变化，本次结果已放弃。');
        if (modules.includes('personality') || modules.includes('relationship')) {
            draft = await rejudgeObservationModules(draft, { ...options, host: participantHost(current) });
        }
        if (!current()) throw new Error('分析期间聊天状态已变化，本次结果已放弃。');
        const preview = getInjectionPreview(draft);
        draft.injectionLog = draft.injectionLog.filter(entry => entry.turnId !== target.turnId);
        draft.injectionLog.push({ kind: 'next-injection', turnId: target.turnId, createdAt: new Date().toISOString(),
            ...injectionSnapshot(preview) });
        draft.injectionLog = draft.injectionLog.slice(-100);
        draft.revision++;
        await saveChatState(draft, { backupReason: 'before-manual-reanalysis' });
        const message = '本楼已重新分析并覆盖' + modules.map(key => labels[key]).join('、') + '。';
        if (sameTarget()) {
            refreshInjection();
            setStatus(message);
        }
        return { message };
    }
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
        historyLength: settings.historyLength, historyMode: FLOOR_HISTORY_MODE, preprocessRules: settings.judgePreprocessRules,
        preprocessingVersion: 'v2', excludeVariableUpdates: settings.excludeVariableUpdates,
        trackNarrativeNpcs: settings.trackNarrativeNpcs, maxUpdatedCharacters: settings.maxUpdatedCharacters };
}

function affectDigest(state, judgeInput, candidates) {
    const states = promptStates(state, candidates);
    return inputSignature([judgeInput.contextMessages.map(m => [m.name, m.isUser, m.text]),
        Object.keys(states).sort().map(id => [id, states[id] || null])]);
}

async function judgeEmotionFloor({ state, candidates, known, turnId, judgeInput, settings, userPersona, trace, excludes, modules, savedEmotions, current }) {
    const currentStates = promptStates(state, candidates);
    const worldInfoSnapshot = worldJudgeReferences(state, turnId);
    const input = {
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
        worldInfoContext: { status: worldInfoSnapshot.status, ...(worldInfoSnapshot.activationStatus ? { activationStatus: worldInfoSnapshot.activationStatus } : {}), turnId },
    };
    const options = {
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
    };
    const independent = settings.independentApiEnabled;
    const profileIds = {}, endpoints = new Map();
    if (independent) {
        for (const module of ['emotion', 'desire']) {
            if (modules && !modules.includes(module)) continue;
            const id = getModuleApiProfileId(settings, module);
            profileIds[module] = id;
            if (!endpoints.has(id)) endpoints.set(id, independentApiOptions(settings, id));
        }
    }
    const separate = independent && profileIds.emotion !== profileIds.desire;
    return judgeAffectModules({ input, options, modules, savedEmotions, separate,
        request: (messages, schema, kind) => {
            if (!current()) throw new Error('本楼的聊天、正文或人设已切换，已停止判定。');
            const profileId = profileIds[kind === 'desire' ? 'desire' : 'emotion'];
            return requestAppraisal(messages, { independentApiEnabled: independent }, schema,
                { kind, turnId, trace, profileId }, endpoints.get(profileId));
        } });
}

async function rejudgeAffectModules(state, {turnId, modules, current, messageIndex}) {
    const journal = state.affectHistory, row = journal?.rows.at(-1);
    if (!row?.appraisal || row.turnId !== turnId || row.pending || row.check) {
        throw new Error('这层正文缺少可核对的楼前账本，或其后已产生新的判定，已保留原分析。');
    }
    if (!current()) throw new Error('当前正文或人设已切换。');
    const before = affectBefore(state, turnId);
    const frame = journal.frames?.[row.frameKey], settings = getSettings();
    const historical = frame ? {...settings, ...frame} : settings;
    const candidates = (frame?.candidates || getCandidates()).filter(c => c.profileSource !== 'narrative'
        || Object.hasOwn(before.characters,c.characterId));
    const judgeInput = buildJudgeInput({chat:context.chat, targetMessageIndex:messageIndex,
        historyLength: historical.historyLength, historyMode: frame ? frame.historyMode ?? SAVED_READABLE_HISTORY_MODE : FLOOR_HISTORY_MODE,
        ...judgePreprocessOptions(settings, frame) });
    if (!judgeInput.targetMessage.text) throw new Error('该楼预处理后没有可重新分析的正文。');
    const trace = {};
    try {
        const report = await judgeEmotionFloor({state:before, candidates, known:knownCharacters(before,candidates), turnId, judgeInput,
            settings:historical, userPersona:frame?.userPersona || getUserPersona(), excludes:frame?.excludes, trace, current, modules, savedEmotions:row.moduleAppraisals?.emotion || row.appraisal });
        if (!current()) throw new Error('重新分析期间正文或人设已切换，已保留原分析。');
        return replaceAffectModules(state, report, modules);
    } catch (error) {
        trace.fail?.(error);
        throw error;
    }
}

function affectSettings(settings) {
    return { padHalfLifeMinutes: settings.padHalfLifeMinutes, aftershockMultiplier: settings.aftershockMultiplier };
}

async function analyzeMessage(manual, messageIndex, turnId, current, staticFrame) {
    const settings = getSettings();
    if (!settings.enabled && !manual) return;
    const message = context.chat[messageIndex];
    if (!message || message.is_user || message.is_system || !String(message.mes || '').trim()) return 'skipped';
    const state = getChatState();
    if (state.processedTurns.includes(turnId) || state.affectHistory?.rows.some(r => r.turnId === turnId && !r.pending)) {
        if (manual) notify('这条正文已经完成结算，无需重复处理。', 'info');
        return;
    }
    const candidates = getCandidates();
    const known = knownCharacters(state, candidates);
    if (!known.length && !settings.trackNarrativeNpcs) {
        if (manual) notify('没有找到角色卡或已建档 NPC；也可以启用正文 NPC 追踪。', 'warning');
        return 'skipped';
    }

    const trace = {};
    let savingAppraisal = false;
    setStatus(`正在判定 ${message.name || '角色'} 的最新正文……`);
    try {
        const userPersona = getUserPersona();
        const judgeInput = buildJudgeInput({
            chat: context.chat,
            targetMessageIndex: messageIndex,
            historyLength: settings.historyLength,
            ...judgePreprocessOptions(settings),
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
            setStatus('本楼经过预处理后没有可判定正文，已跳过。');
            return 'skipped';
        }
        const appraisal = await judgeEmotionFloor({ state, candidates, known, turnId, judgeInput, settings, userPersona, trace, current });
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
                evidenceDiagnostics: clone(appraisal.evidenceDiagnostics || []),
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
        savingAppraisal = true;
        await saveChatState(result.state);
        savingAppraisal = false;
        if (!current()) return;
        refreshInjection();
        const count = result.appliedCharacterIds?.length || 0;
        const rejected = appraisal.evidenceDiagnostics?.length || 0;
        const evidenceStatus = rejected ? `另有 ${rejected} 项未通过证据核对，可在测试日志查看原因。` : '';
        setStatus(`判定完成：${count} 名角色进入结算，${result.changedCharacterIds.length} 名角色状态变化。${evidenceStatus}`);
        if (manual) notify('最新正文判定完成。' + evidenceStatus, rejected ? 'warning' : 'success');
        await analyzePersonalities(personalityIds, current);
        await analyzeRelationships(relationIds, current, turnId);
    } catch (error) {
        if (!current()) return;
        trace.fail?.(error);
        // Retry a failed first appraisal before later floors acquire dependent state.
        // The error itself belongs only to the transient request inspector.
        if (savingAppraisal) {
            // A rejected host save must leave its original metadata untouched.
            // Retry the receipt at the next opportunity to write in this chat.
            rememberUnsaved(chatIdentity(), { turnId, frame: staticFrame, playerKey: getPersonalityPlayer().key });
        } else if (!getChatState().processedTurns.includes(turnId)) {
            try { await deferAffect(turnId, staticFrame); }
            catch (saveError) { console.error('[EmotionSystem] Could not save pending appraisal:', saveError); }
        }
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

function installWandEntry(menu) {
    menu.insertAdjacentHTML('beforeend', `
        <div id="emotion-system-wand-entry" class="extension_container">
            <div id="emotion-system-wand-button" class="list-group-item flex-container flexGap5" role="button" tabindex="0">
                <i class="fa-solid fa-heart-pulse"></i>
                <span>长线情绪面板</span>
            </div>
        </div>`);
}

// SillyTavern can rebuild either launcher while switching drawers or layouts.
function bindPanelLaunchers() {
    const selector = '#emotion-system-wand-button, #emotion-system-open-panel';
    document.addEventListener?.('click', event => {
        const trigger = event.target?.closest?.(selector);
        if (!trigger) return;
        event.preventDefault();
        void openPanel(trigger);
    }, true);
    document.addEventListener?.('keydown', event => {
        const trigger = event.target?.closest?.('#emotion-system-wand-button');
        if (!trigger || !['Enter', ' '].includes(event.key)) return;
        event.preventDefault();
        void openPanel(trigger);
    }, true);
    if (document.body && typeof MutationObserver === 'function') {
        let wand;
        let settings;
        // During ordinary chat updates these two connectivity checks suffice.
        // Resolve host IDs again only while one of our launchers is missing.
        new MutationObserver(() => {
            if (wand?.isConnected && settings?.isConnected) return;
            wand = document.getElementById('emotion-system-wand-button');
            settings = document.getElementById('emotion-system-open-panel');
            if (!wand || (!settings && !settingsLoading)) initializeUi();
        }).observe(document.body, { childList: true, subtree: true });
    }
}

async function readUiTemplate(name, anchor) {
    // These are static HTML files shipped alongside index.js. Resolve from the
    // loaded module so renamed, case-sensitive and user-scoped installs work.
    const url = new URL(`./${name}.html`, import.meta.url);
    url.searchParams.set('v', EXTENSION_VERSION);
    const response = await fetch(url, { cache: 'no-cache' });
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
        let autoEnabled = getSettings().enabled;
        let autoBuild = autoEnabled && getSettings().relationshipAutoAnalysis;
        const controller = createEmotionPanelController({
            getHostContext: liveContext,
            getPreprocessOptions: () => judgePreprocessOptions(getSettings()),
            getChatState,
            getSettings,
            getInjectionPreview,
            saveSettings: () => {
                context.saveSettingsDebounced();
                refreshInjection();
                const settings = getSettings();
                const nextAutoBuild = settings.enabled && settings.relationshipAutoAnalysis;
                if (nextAutoBuild && !autoBuild) buildInitialPersonalities();
                if (settings.enabled && !autoEnabled) {
                    scheduleAffectRetry();
                }
                autoEnabled = settings.enabled;
                autoBuild = nextAutoBuild;
                setStatus(`${settings.enabled ? '自动判定已启用' : '自动判定已关闭，可手动分析'}；状态注入${settings.injectionEnabled ? '已启用' : '已关闭'}。`);
            },
            onAnalyze: () => void analyzeLatestMessage(true),
            getManualAnalysisTarget,
            onReanalyze: reanalyzeCurrentModules,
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
            cancelIORequest: id => ioInspector.cancel(chatIdentity(),id),
            onInjectionPreferencesChange: updateInjectionPreferences,
            onCreateNpc: createManualNpc,
            getRoster,
            getWorldbookSources, getWorldbookRows, onWorldbookPreferencesChange,
            onSyncRoster: syncCharacterRoster,
            onCharacterTrackingChange: setCharacterTracking,
            getWorldbookRoleCandidates,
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

async function openPanel(trigger) {
    if (panelLoading) return;
    try {
        if (!panelController) {
            panelLoading = mountPanel();
            await panelLoading;
        }
        panelController.open(trigger);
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

function settingsContainer() {
    return document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
}

async function mountSettings() {
    let content;
    try {
        content = await readUiTemplate('settings', '#emotion-system-open-panel');
    } catch (error) {
        console.error('[EmotionSystem] Settings template unavailable:', error);
        const button = document.createElement('button');
        button.id = 'emotion-system-open-panel';
        button.type = 'button';
        button.className = 'menu_button';
        button.textContent = '打开独立情绪面板';
        content = button;
    }
    // The host can replace the settings drawer while its template is in flight.
    const container = settingsContainer();
    if (!container || document.getElementById('emotion-system-open-panel')) return;
    container.append(content);
    const settings = getSettings();
    setStatus(`${settings.enabled ? '自动判定已启用' : '自动判定默认关闭'}；状态注入${settings.injectionEnabled ? '已启用' : '已关闭'}。`);
}

function initializeUi() {
    const menu = document.getElementById('extensionsMenu');
    if (menu && !document.getElementById('emotion-system-wand-button')) installWandEntry(menu);
    if (settingsContainer() && !document.getElementById('emotion-system-open-panel')) {
        settingsLoading ??= mountSettings().finally(() => { settingsLoading = undefined; });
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
    const previousFrame = findLast(state.relationshipSourceSnapshots, row =>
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
        const anchor = context.chat?.[index] && messageAnchor(context.chat[index]);
        const matches = () => live() && context.chat?.[index] && messageAnchor(context.chat[index]) === anchor && createTurnId(index, context.chat[index]) === row.turnId;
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
            historyLength: historicalSettings.historyLength, historyMode: frame ? frame.historyMode ?? SAVED_READABLE_HISTORY_MODE : FLOOR_HISTORY_MODE,
            ...judgePreprocessOptions(settings, frame) });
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
                    excludes: frame?.excludes || [], trace, current: matches })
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

function scheduleAffectRetry() {
    const owner = chatIdentity(), version = session, player = getPersonalityPlayer().key;
    const run = () => owner === chatIdentity() && session === version && getPersonalityPlayer().key === player && retryAffectQueue();
    analysisQueue = analysisQueue.then(run, run);
    return analysisQueue;
}

async function retryAffectQueue(manual = false) {
    if (!affectWork(getChatState())) return true;
    if (!await resumeAffectEdits(manual)) return false;
    const state = getChatState(), owner = chatIdentity(), version = session, player = getPersonalityPlayer().key;
    for (const row of state.deferredAffectTurns || []) {
        const index = Number(/^m(\d+)-s/.exec(row.turnId)?.[1]);
        const anchor = context.chat?.[index] && messageAnchor(context.chat[index]);
        const current = () => session === version && owner === chatIdentity() && getPersonalityPlayer().key === player
            && context.chat?.[index] && messageAnchor(context.chat[index]) === anchor && createTurnId(index, context.chat[index]) === row.turnId;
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
        const outcome = await analyzeMessage(manual, index, row.turnId, current, frame);
        if (!current()) return false;
        const latest = getChatState();
        if (outcome !== 'skipped' && !latest.processedTurns.includes(row.turnId) && !latest.personalityTimeline.some(r => r.turnId === row.turnId)) return false;
        latest.deferredAffectTurns = latest.deferredAffectTurns.filter(r => r.turnId !== row.turnId);
        await saveChatState(latest);
    }
    return true;
}

function rememberUnsaved(owner, row) {
    const pending = unsavedAppraisals.get(owner) || new Map();
    pending.set(row.turnId, row);
    unsavedAppraisals.set(owner, pending);
}

function addDeferred(state, {turnId, frame, playerKey}) {
    state.deferredAffectTurns ||= [];
    if (state.deferredAffectTurns.some(r => r.turnId === turnId)) return false;
    const position = turnId.split('-s')[0];
    const replaced = state.deferredAffectTurns.find(r => r.turnId.split('-s')[0] === position);
    if (replaced) replaced.turnId = turnId;
    else state.deferredAffectTurns.push({ turnId, playerKey });
    setRelationshipFrame(state, frame);
    return true;
}

async function restoreUnsavedAppraisal(next) {
    const owner = chatIdentity(), pending = unsavedAppraisals.get(owner);
    if (!pending) return true;
    if (next) rememberUnsaved(owner, next);
    const rows = [...pending.values()], state = getChatState();
    let changed = false;
    for (const row of rows) {
        const index = Number(/^m(\d+)-s/.exec(row.turnId)?.[1]), msg = context.chat?.[index];
        if (msg && !msg.is_user && !msg.is_system && createTurnId(index, msg) === row.turnId &&
            !state.processedTurns.includes(row.turnId)) changed = addDeferred(state, row) || changed;
    }
    try {
        if (changed) await saveChatState(state);
        for (const row of rows) if (pending.get(row.turnId) === row) pending.delete(row.turnId);
        if (!pending.size) unsavedAppraisals.delete(owner);
        return true;
    } catch (error) {
        notify(`正文队列仍未保存：${error.message}`, 'warning');
        return false;
    }
}

async function deferAffect(turnId, frame, playerKey = getPersonalityPlayer().key) {
    const owner = chatIdentity(), state = getChatState(), row = {turnId, frame, playerKey};
    if (!addDeferred(state, row)) return;
    try { await saveChatState(state); }
    catch (error) { rememberUnsaved(owner, row); throw error; }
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

function onGenerationAfterCommands(type, args, dryRun) {
    if (dryRun) return;
    if (type === 'quiet' || type === 'impersonate') {
        // The activation event has no request ID. A nested auxiliary scan makes
        // attribution ambiguous, so let the target floor report a missing snapshot.
        pendingWorldGeneration = undefined;
        pendingRelationshipGeneration = undefined;
        return;
    }
    if (!['swipe', 'continue', 'regenerate', 'append'].includes(type)) checkVisibleHistory();
    const generationId = `${Date.now().toString(36)}-${++generationSequence}`;
    const last = findLastIndex(context.chat, message => message && !message.is_system);
    const tail = context.chat?.[last];
    const excludedTurnId = ['regenerate','swipe'].includes(type) && tail && !tail.is_user && tail.mes?.trim()
        ? createTurnId(last,tail) : '';
    const injectionOptions = { generationType: type, nextSpeakerId: generationSpeakerId(args), excludedTurnId };
    pendingInjectionOptions = injectionOptions;
    const preview = refreshInjection(injectionOptions);
    rememberChatMessages();
    const previousCharacterMessageIndex = latestCharacterMessageIndex();
    const lastVisibleIndex = last;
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
    pendingRelationshipGeneration = { ...anchor, owner: pendingInjectionOwner, playerKey, pre, generationType: type, generationId, injectionOptions };
    const preferences = getChatState().worldbookPreferences;
    const hasActivationEvent = Boolean(context.event_types.WORLD_INFO_ACTIVATED);
    pendingWorldGeneration = hasActivationEvent || preferences.pins.length
        ? { ...anchor, owner: pendingInjectionOwner, preferences, activated: [],
            activationStatus: hasActivationEvent ? 'not-reported' : 'unavailable' }
        : undefined;
    pendingGenerationInjection = preview ? {
        kind: 'generation-input', generationId, playerKey,
        capturedAt: new Date().toISOString(),
        ...anchor,
        previousCharacterMessageIndex,
        ...registeredGeneration(preview),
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
    frame.injectionOptions.worldEntries = snapshot.entries;
    refreshSentInjection();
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
        pendingInjectionOptions = undefined;
        pendingInjectionOwner = undefined;
    }
    const messageIndex = Number.isInteger(index) ? index : latestCharacterMessageIndex();
    const received = context.chat?.[messageIndex];
    const sameMessage = received === observedMessages.at(-1);
    rememberChatMessages();
    if (!received || received.is_user || received.is_system) return;
    const turnId = createTurnId(messageIndex, received), anchor = messageAnchor(received);
    const replacesMessage = ['continue', 'append', 'regenerate', 'swipe', 'edited'].includes(type)
        || (type == null && (sameMessage || capture?.generationKind === 'existing-message'));
    const playerKey = getPersonalityPlayer().key;
    const savedState = variant ? getChatState() : null;
    const variantFrame = variant && sourceSnapshotForVariant(savedState, messageIndex, turnId, playerKey);
    const undo = (replacesMessage || variant) && undoReplacedTurn(messageIndex);
    const originSession = session;
    const current = () => originSession === session && chat === chatIdentity() && getPersonalityPlayer().key === playerKey && context.chat?.[messageIndex]
        && messageAnchor(context.chat[messageIndex]) === anchor;
    // A newly composed user message may arrive after AFTER_COMMANDS. Only
    // intervening user/system rows can legitimately move the generated floor.
    const matches = (frame) => frame && (frame.expectedMessageIndex === messageIndex ||
        (frame.generationKind === 'new-message' && messageIndex > frame.expectedMessageIndex
        && context.chat.slice(frame.expectedMessageIndex, messageIndex).every((row) => row?.is_user || row?.is_system)));
    const matchingCapture = matches(capture) && capture.playerKey === playerKey;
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
        turnId, activated: world.activated, preferences: world.preferences, activationStatus: world.activationStatus,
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
        if (!getSettings().enabled) return;
        if (current() && !await restoreUnsavedAppraisal({ turnId, frame: relationshipSnapshot, playerKey })) return;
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

// Native move/copy controls may persist changed ordering without an edit event.
function checkVisibleHistory() {
    const chat = liveContext().chat || [];
    const changed = observedAnchors.length > chat.length || observedAnchors.some((anchor,i) => anchor !== messageAnchor(chat[i]));
    if (!changed) return;
    invalidateAnalysis(true);
    const saved = reconcileVisibleHistory();
    scheduleAffectRetry();
    return saved;
}

function reconcileVisibleHistory() {
    rememberChatMessages();
    const raw = context.chatMetadata?.[STORAGE_KEY];
    if (!raw) return;
    // Opening an unchanged long chat needs no copy or replay of its models.
    if (Array.isArray(raw.messageHistory) && raw.messageHistory.length <= observedAnchors.length
        && raw.messageHistory.every((anchor,i) => anchor === observedAnchors[i])) return;
    const state = getChatState();
    const reconciliation = reconcileBranch(state, observedMessages, observedAnchors);
    if (reconciliation) {
        if (reconciliation.missingCheckpoint) {
            notify('这段旧聊天缺少分支前的情绪快照，无法还原的旧强度已撤下，原状态保存在自动备份中。', 'warning');
        }
        // saveChatState replaces in-memory metadata synchronously, before the
        // host is allowed to render or assemble the next generation.
        return saveChatState(state, { backupReason: 'before-branch-reconcile' })
            .catch(error => notify(`当前聊天已按可见正文恢复，保存失败：${error.message}`, 'warning'));
    }
}

function onChatChanged() {
    invalidateAnalysis();
    const saved = reconcileVisibleHistory();
    observedBookScopes = new Map();
    pendingRelationshipGeneration = undefined;
    pendingWorldGeneration = undefined;
    pendingGenerationInjection = null;
    pendingInjectionOptions = undefined;
    pendingInjectionOwner = undefined;
    panelController?.resetSelection();
    buildInitialPersonalities();
    scheduleAffectRetry();
    refreshInjection();
    panelController?.render();
    return saved;
}

export function onActivate() {
    if (initialized) return;
    initialized = true;
    context = globalThis.SillyTavern.getContext();
    bindPanelLaunchers();
    getSettings();
    reconcileVisibleHistory();
    const { eventSource, event_types } = context;
    eventSource.on(event_types.APP_READY, () => {
        reconcileVisibleHistory();
        buildInitialPersonalities();
        scheduleAffectRetry();
        return initializeUi();
    });
    if (document.getElementById('extensions_settings2') || document.getElementById('extensionsMenu')) {
        void initializeUi();
    }
    if (event_types.MESSAGE_SENT) {
        eventSource.on(event_types.MESSAGE_SENT, () => {
            const saved = checkVisibleHistory();
            rememberChatMessages();
            refreshSentInjection();
            return saved;
        });
    }
    eventSource.on(event_types.MESSAGE_RECEIVED, (index, type) => void onMessageReceived(index, type).catch((error) => console.error('[EmotionSystem] Message processing failed:', error)));
    eventSource.on(event_types.GENERATION_AFTER_COMMANDS, onGenerationAfterCommands);
    if (event_types.WORLDINFO_ENTRIES_LOADED) {
        eventSource.on(event_types.WORLDINFO_ENTRIES_LOADED, (groups) => { observedBookScopes = readBookScopes(groups); });
    }
    if (event_types.GENERATION_STOPPED) {
        eventSource.on(event_types.GENERATION_STOPPED, () => {
            pendingWorldGeneration = pendingRelationshipGeneration = undefined;
            pendingGenerationInjection = null;
            pendingInjectionOptions = undefined;
            pendingInjectionOwner = undefined;
            panelController?.renderIO?.();
        });
    }
    if (event_types.WORLD_INFO_ACTIVATED) eventSource.on(event_types.WORLD_INFO_ACTIVATED, (entries) => {
        if (!pendingWorldGeneration || pendingWorldGeneration.owner !== chatIdentity()) return;
        pendingWorldGeneration.activationStatus = 'reported';
        pendingWorldGeneration.activated = prepareWorldActivations(entries);
        return refreshWorldDecision(pendingWorldGeneration);
    });
    eventSource.on(event_types.CHAT_CHANGED, onChatChanged);
    if (event_types.PERSONA_CHANGED) eventSource.on(event_types.PERSONA_CHANGED, avatar => {
        observedPersonaAvatar = typeof avatar === 'string' ? avatar : '';
        return onChatChanged();
    });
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
                const owner = chatIdentity();
                const saving = saveChatState(state, { backupReason: 'before-message-delete', cancelPending: true });
                const version = session;
                await saving;
                if (owner !== chatIdentity() || version !== session) return;
                await scheduleAffectRetry();
                if (owner === chatIdentity() && version === session) refreshInjection();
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
                const owner = chatIdentity();
                const saving = saveChatState(state, { backupReason: 'before-message-delete', cancelPending: true });
                const version = session;
                await saving;
                if (owner !== chatIdentity() || version !== session) return;
                // Regeneration removes the old message before creating its replacement.
                // Update the pre-generation capture to the state that the host now uses.
                refreshSentInjection();
            }
        });
    }
    refreshInjection();
    console.log('[EmotionSystem] Extension activated.');
}

if (typeof globalThis.SillyTavern !== 'undefined') onActivate();
