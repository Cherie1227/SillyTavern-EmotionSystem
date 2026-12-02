import { DEFAULT_SETTINGS, EXTENSION_VERSION, STORAGE_KEY } from './core/constants.js';
import { addRollingStateBackup, createBackupDownload, listStateBackups, parseStateBackup } from './core/backup.js';
import { clone, createCharacterState, createChatState, ensureChatState } from './core/state.js';
import { applyAppraisal, restoreLatestSnapshot } from './core/update.js';
import { EMOTION_APPRAISAL_SCHEMA, normalizeAppraisal, normalizeCharacterName, npcCharacterId, parseAppraisalJson } from './core/schema.js';
import { buildInjectionPlan } from './core/injection.js';
import { buildJudgeMessages, createTurnId } from './core/prompt.js';
import { fetchIndependentModels, requestIndependentAppraisal, testIndependentConnection } from './core/api.js';
import { createEmotionPanelController } from './ui/panel.js';
import { discoverCandidates } from './core/candidates.js';
import { normalizeWorldInfoEntries, readUserPersona } from './core/profiles.js';
import { ensureApiProfiles, getActiveApiProfile } from './core/api-profiles.js';
import { buildTestLog } from './core/log-export.js';
import { buildJudgeInput } from './core/judge-input.js';
import { buildCharacterRoster, createWorldCharacter, synchronizeCharacterRoster } from './core/roster.js';

const EXTENSION_FOLDER = 'SillyTavern-EmotionSystem';
const PROMPT_ID = STORAGE_KEY;
let context;
let initialized = false;
let uiInitialized = false;
let processing = false;
let panelController;
let activatedWorldInfoEntries = [];
let pendingGenerationInjection = null;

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
    const store = context.extensionSettings;
    if (!store[STORAGE_KEY]) store[STORAGE_KEY] = clone(DEFAULT_SETTINGS);
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
        if (!Object.hasOwn(store[STORAGE_KEY], key)) store[STORAGE_KEY][key] = clone(value);
    }
    return ensureApiProfiles(store[STORAGE_KEY]);
}

function getChatState() {
    if (!context.chatMetadata) return createChatState();
    // Reading or previewing must not replace the stored object. Keeping it detached
    // also lets saveChatState capture the actual pre-write state as a backup.
    return ensureChatState(context.chatMetadata[STORAGE_KEY]);
}

async function saveChatState(state, { backupReason = 'before-save' } = {}) {
    if (!context.chatMetadata) throw new Error('当前没有可保存状态的聊天。');
    addRollingStateBackup(context.chatMetadata, context.chatMetadata[STORAGE_KEY], {
        extensionVersion: EXTENSION_VERSION,
        reason: backupReason,
    });
    context.chatMetadata[STORAGE_KEY] = ensureChatState(state);
    await context.saveMetadata();
    panelController?.renderBackups?.();
}

function latestCharacterMessageIndex() {
    if (!Array.isArray(context.chat)) return -1;
    for (let index = context.chat.length - 1; index >= 0; index -= 1) {
        const message = context.chat[index];
        if (!message?.is_user && !message?.is_system && String(message?.mes || '').trim()) return index;
    }
    return -1;
}

function getCandidates() {
    const cards = discoverCandidates({
        characters: context.characters,
        characterId: context.characterId,
        groups: context.groups,
        groupId: context.groupId,
        chat: context.chat,
        historyLength: getSettings().historyLength,
    });
    return buildCharacterRoster({
        state: getChatState(),
        candidates: cards,
        userPersona: getUserPersona(),
        worldInfoEntries: activatedWorldInfoEntries,
    }).characters;
}

function getRoster(state = getChatState()) {
    return buildCharacterRoster({
        state,
        candidates: getCandidates(),
        userPersona: getUserPersona(),
        worldInfoEntries: activatedWorldInfoEntries,
    });
}

async function syncCharacterRoster() {
    const result = synchronizeCharacterRoster(getChatState(), {
        candidates: getCandidates(),
        userPersona: getUserPersona(),
        worldInfoEntries: activatedWorldInfoEntries,
    });
    if (result.addedCharacterIds.length) await saveChatState(result.state);
    panelController?.render();
    return result.roster;
}

async function setCharacterTracking(characterId, enabled) {
    const state = getChatState();
    const character = state.characters[characterId];
    if (!character) throw new Error('当前聊天还没有这名角色的状态，请先刷新角色来源。');
    character.trackingEnabled = enabled === true;
    state.revision += 1;
    await saveChatState(state);
    refreshInjection();
}

async function importWorldCharacter(entryId) {
    const state = getChatState();
    const character = createWorldCharacter(state, entryId, activatedWorldInfoEntries);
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
            emotions: character.emotions,
            desires: character.desires,
            processedEvents: character.processedEvents.slice(-60),
        } : null];
    }));
}

function relevantCharacterIds(state = getChatState(), candidates = getCandidates()) {
    const index = latestCharacterMessageIndex();
    const name = index >= 0 ? context.chat[index]?.name : '';
    return knownCharacters(state, candidates)
        .filter((candidate) => candidate.characterName === name)
        .map((candidate) => candidate.characterId);
}

function getInjectionPreview(rawState = getChatState()) {
    const settings = getSettings();
    const candidates = getCandidates();
    const plan = buildInjectionPlan(rawState, {
        maxCharacters: settings.maxInjectedCharacters,
        maxEmotions: settings.maxInjectedEmotions,
        maxDesires: settings.maxInjectedDesires,
        maxChars: settings.maxInjectionChars,
        relevantCharacterIds: relevantCharacterIds(rawState, candidates),
        availableCharacters: candidates,
    });
    return { ...plan, enabled: settings.injectionEnabled };
}

function refreshInjection() {
    if (!context?.setExtensionPrompt) return null;
    const settings = getSettings();
    const preview = getInjectionPreview();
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
    character.profile = String(profile || '').trim().slice(0, 14000);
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

async function requestAppraisal(prompt, settings) {
    if (settings.independentApiEnabled) {
        return requestIndependentAppraisal({
            ...independentApiOptions(settings),
            messages: prompt,
            jsonSchema: EMOTION_APPRAISAL_SCHEMA,
        });
    }
    if (typeof context.generateRaw !== 'function') {
        throw new Error('当前酒馆版本不支持 generateRaw；也可以改用独立判定 API。');
    }
    return context.generateRaw({ prompt, jsonSchema: EMOTION_APPRAISAL_SCHEMA });
}

async function testApiConnection() {
    const result = await testIndependentConnection(independentApiOptions(getSettings()));
    notify(`独立 API 连接成功：${result.model || '模型已响应'}`, 'success');
    return result;
}

async function fetchApiModels() {
    return fetchIndependentModels(independentApiOptions(getSettings()));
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

async function importStateBackup(text) {
    const imported = parseStateBackup(text);
    const current = getChatState();
    if ((Object.keys(current.characters).length || current.processedTurns.length)
        && !globalThis.confirm('导入会替换当前聊天的情绪系统状态，但会先自动备份当前状态。确定继续吗？')) return { cancelled: true };
    await saveChatState(imported, { backupReason: 'before-import' });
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
    await saveChatState(restored, { backupReason: 'before-restore' });
    refreshInjection();
    setStatus(`已恢复 ${Object.keys(restored.characters).length} 名角色的状态；恢复前状态仍可找回。`);
    notify('已恢复所选聊天状态备份。', 'success');
    return { characterCount: Object.keys(restored.characters).length };
}

async function analyzeLatestMessage(manual = false) {
    const settings = getSettings();
    if (processing) {
        if (manual) notify('正在判定上一条正文，请稍候。', 'warning');
        return;
    }
    if (!settings.enabled && !manual) return;
    const messageIndex = latestCharacterMessageIndex();
    if (messageIndex < 0) {
        if (manual) notify('当前聊天没有可分析的角色正文。', 'warning');
        return;
    }
    const message = context.chat[messageIndex];
    const turnId = createTurnId(messageIndex, message);
    const state = getChatState();
    if (state.processedTurns.includes(turnId)) {
        if (manual) notify('这条正文已经完成结算，无需重复处理。', 'info');
        return;
    }
    const candidates = getCandidates();
    const known = knownCharacters(state, candidates);
    if (!known.length && !settings.trackNarrativeNpcs) {
        if (manual) notify('没有找到角色卡或已建档 NPC；也可以启用正文 NPC 追踪。', 'warning');
        return;
    }

    processing = true;
    setStatus(`正在判定 ${message.name || '角色'} 的最新正文……`);
    try {
        const judgeInput = buildJudgeInput({
            chat: context.chat,
            targetMessageIndex: messageIndex,
            historyLength: settings.historyLength,
            preprocessRules: settings.judgePreprocessRules,
        });
        if (!judgeInput.targetMessage.text) {
            throw new Error('最新正文经过预处理后为空，已取消判定。请检查提取／排除规则。');
        }
        const prompt = buildJudgeMessages({
            turnId,
            targetMessage: judgeInput.targetMessage,
            contextMessages: judgeInput.contextMessages,
            candidates,
            currentStates: promptStates(state, candidates),
            trackNarrativeNpcs: settings.trackNarrativeNpcs,
            excludedCharacterNames: excludedCharacterNames(),
            maxNewNpcs: Math.min(4, settings.maxUpdatedCharacters),
            maxUpdatedCharacters: settings.maxUpdatedCharacters,
            userPersona: getUserPersona(),
            activatedWorldInfoEntries,
        });
        const raw = await requestAppraisal(prompt, settings);
        const appraisal = normalizeAppraisal(parseAppraisalJson(raw), {
            allowedCharacterIds: known.map((candidate) => candidate.characterId),
            knownCharacters: known,
            allowNarrativeNpcs: settings.trackNarrativeNpcs,
            excludedCharacterNames: excludedCharacterNames(),
            maxNewNpcs: Math.min(4, settings.maxUpdatedCharacters),
            maxUpdatedCharacters: settings.maxUpdatedCharacters,
        });
        if (appraisal.turnId !== turnId) throw new Error('判定结果 turnId 不一致，已放弃本次结算。');
        const result = applyAppraisal(state, appraisal, {
            padHalfLifeMinutes: settings.padHalfLifeMinutes,
            aftershockMultiplier: settings.aftershockMultiplier,
        });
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
        refreshInjection();
        const count = result.appliedCharacterIds?.length || 0;
        setStatus(`判定完成：${count} 名角色进入结算，${result.changedCharacterIds.length} 名角色状态变化。`);
        if (manual) notify('最新正文判定完成。', 'success');
    } catch (error) {
        console.error('[EmotionSystem] Appraisal failed:', error);
        setStatus(`判定失败：${error.message}`);
        notify(`情绪判定失败：${error.message}`, 'error');
    } finally {
        processing = false;
    }
}

async function restoreSnapshot() {
    const result = restoreLatestSnapshot(getChatState());
    if (!result.restored) {
        notify('没有可撤销的情绪结算。', 'warning');
        return;
    }
    await saveChatState(result.state);
    refreshInjection();
    setStatus(`已撤销 ${result.restoredTurnId} 的情绪结算。`);
    notify('已恢复最近一次结算前的状态。', 'success');
}

async function resetChat() {
    if (!globalThis.confirm('确定清空当前聊天所有角色的情绪、欲望、压力、疲劳和名单吗？清空前会自动备份，正文和其他聊天不受影响。')) return;
    await saveChatState(createChatState(), { backupReason: 'before-reset' });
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
        panelController?.open();
    };
    button?.addEventListener('click', open);
    button?.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') open(event);
    });
}

async function initializeUi() {
    if (uiInitialized) return;
    uiInitialized = true;
    try {
        const [settingsHtml, panelHtml] = await Promise.all([
            context.renderExtensionTemplateAsync(`third-party/${EXTENSION_FOLDER}`, 'settings', {}),
            context.renderExtensionTemplateAsync(`third-party/${EXTENSION_FOLDER}`, 'panel', {}),
        ]);
        const container = document.getElementById('extensions_settings2');
        if (!container) throw new Error('找不到酒馆扩展设置容器。');
        container.insertAdjacentHTML('beforeend', settingsHtml);
        document.body.insertAdjacentHTML('beforeend', panelHtml);
        panelController = createEmotionPanelController({
            getChatState,
            getSettings,
            getInjectionPreview,
            saveSettings: () => {
                context.saveSettingsDebounced();
                refreshInjection();
                const settings = getSettings();
                setStatus(`${settings.enabled ? '自动判定已启用' : '自动判定已关闭，可手动分析'}；状态注入${settings.injectionEnabled ? '已启用' : '已关闭'}。`);
            },
            onAnalyze: () => void analyzeLatestMessage(true),
            onUndo: () => void restoreSnapshot(),
            onReset: () => void resetChat(),
            onTestApi: testApiConnection,
            onFetchModels: fetchApiModels,
            onExportLog: exportTestLog,
            onInjectionPreferencesChange: updateInjectionPreferences,
            onCreateNpc: createManualNpc,
            getRoster,
            onSyncRoster: syncCharacterRoster,
            onCharacterTrackingChange: setCharacterTracking,
            onImportWorldCharacter: importWorldCharacter,
            getBackups: getStateBackups,
            onExportBackup: exportStateBackup,
            onImportBackup: importStateBackup,
            onRestoreBackup: restoreStateBackup,
        });
        panelController.bind();
        installWandEntry();
        const settings = getSettings();
        setStatus(`${settings.enabled ? '自动判定已启用' : '自动判定默认关闭'}；状态注入${settings.injectionEnabled ? '已启用' : '已关闭'}。`);
        refreshInjection();
    } catch (error) {
        console.error('[EmotionSystem] Failed to initialize settings UI:', error);
    }
}

function onMessageSwiped() {
    void restoreSnapshot().catch((error) => console.error('[EmotionSystem] Snapshot restore failed:', error));
}

function onGenerationAfterCommands() {
    activatedWorldInfoEntries = [];
    const preview = refreshInjection();
    if (!preview) {
        pendingGenerationInjection = null;
        return;
    }
    const previousCharacterMessageIndex = latestCharacterMessageIndex();
    let lastVisibleIndex = -1;
    for (let index = (context.chat || []).length - 1; index >= 0; index -= 1) {
        if (!context.chat[index]?.is_system) {
            lastVisibleIndex = index;
            break;
        }
    }
    const replacesExistingMessage = lastVisibleIndex >= 0 && !context.chat[lastVisibleIndex]?.is_user;
    pendingGenerationInjection = {
        kind: 'generation-input',
        capturedAt: new Date().toISOString(),
        expectedMessageIndex: replacesExistingMessage ? lastVisibleIndex : (context.chat || []).length,
        previousCharacterMessageIndex,
        generationKind: replacesExistingMessage ? 'existing-message' : 'new-message',
        ...injectionSnapshot(preview),
    };
}

async function onMessageReceived() {
    const capture = pendingGenerationInjection;
    pendingGenerationInjection = null;
    const messageIndex = latestCharacterMessageIndex();
    if (capture && messageIndex >= 0) {
        if (capture.expectedMessageIndex !== messageIndex) {
            console.warn('[EmotionSystem] Generation injection capture did not match the received message index.', {
                expectedMessageIndex: capture.expectedMessageIndex,
                messageIndex,
            });
        } else {
            const message = context.chat[messageIndex];
            const turnId = createTurnId(messageIndex, message);
            const state = getChatState();
            state.generationInjectionLog = [
                ...(state.generationInjectionLog || []).filter((entry) => entry.turnId !== turnId),
                { ...capture, turnId, messageIndex },
            ].slice(-100);
            state.revision += 1;
            try {
                await saveChatState(state);
            } catch (error) {
                console.error('[EmotionSystem] Failed to save generation injection:', error);
                notify(`生成前注入日志保存失败：${error.message}`, 'warning');
            }
        }
    }
    await analyzeLatestMessage(false);
}

function onChatChanged() {
    activatedWorldInfoEntries = [];
    pendingGenerationInjection = null;
    panelController?.resetSelection();
    refreshInjection();
    panelController?.render();
}

export function onActivate() {
    if (initialized) return;
    initialized = true;
    context = globalThis.SillyTavern.getContext();
    getSettings();
    const { eventSource, event_types } = context;
    eventSource.on(event_types.APP_READY, initializeUi);
    eventSource.on(event_types.MESSAGE_RECEIVED, () => void onMessageReceived());
    eventSource.on(event_types.GENERATION_AFTER_COMMANDS, onGenerationAfterCommands);
    eventSource.on(event_types.WORLD_INFO_ACTIVATED, (entries) => {
        activatedWorldInfoEntries = normalizeWorldInfoEntries(entries);
    });
    eventSource.on(event_types.CHAT_CHANGED, onChatChanged);
    eventSource.on(event_types.MESSAGE_SWIPED, onMessageSwiped);
    refreshInjection();
    console.log('[EmotionSystem] Extension activated.');
}

if (typeof globalThis.SillyTavern !== 'undefined') onActivate();
