import { DEFAULT_SETTINGS, STORAGE_KEY } from './core/constants.js';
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

const EXTENSION_FOLDER = 'SillyTavern-EmotionSystem';
const PROMPT_ID = STORAGE_KEY;
let context;
let initialized = false;
let uiInitialized = false;
let processing = false;
let panelController;
let activatedWorldInfoEntries = [];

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
    const current = context.chatMetadata[STORAGE_KEY];
    const state = ensureChatState(current);
    context.chatMetadata[STORAGE_KEY] = state;
    return state;
}

async function saveChatState(state) {
    if (!context.chatMetadata) throw new Error('当前没有可保存状态的聊天。');
    context.chatMetadata[STORAGE_KEY] = state;
    await context.saveMetadata();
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
    return discoverCandidates({
        characters: context.characters,
        characterId: context.characterId,
        groups: context.groups,
        groupId: context.groupId,
        chat: context.chat,
        historyLength: getSettings().historyLength,
    });
}

function recentMessages(limit) {
    return (context.chat || [])
        .filter((message) => String(message?.mes || '').trim() && !message?.is_system)
        .slice(-limit)
        .map((message) => ({
            name: String(message.name || (message.is_user ? '用户' : '角色')),
            isUser: Boolean(message.is_user),
            text: String(message.mes),
        }));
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
    return [
        ...candidates.map((candidate) => ({ ...candidate, characterKind: 'card' })),
        ...Object.values(state.characters).filter((character) => character.characterKind === 'npc'),
    ];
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
        maxChars: settings.maxInjectionChars,
        relevantCharacterIds: relevantCharacterIds(rawState, candidates),
        availableCharacters: candidates,
    });
    return { ...plan, enabled: settings.injectionEnabled };
}

function refreshInjection() {
    if (!context?.setExtensionPrompt) return;
    const settings = getSettings();
    const preview = getInjectionPreview();
    const position = context.extension_prompt_types?.IN_CHAT ?? 1;
    const role = context.extension_prompt_roles?.SYSTEM ?? 0;
    context.setExtensionPrompt(PROMPT_ID, preview.enabled ? preview.text : '', position, settings.injectionDepth, false, role);
    panelController?.renderInjectionPreview(preview);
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
        extensionVersion: '0.1.3',
        recentCount,
        format,
    });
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
        const userPersona = getUserPersona();
        const prompt = buildJudgeMessages({
            turnId,
            recentMessages: recentMessages(settings.historyLength),
            candidates,
            currentStates: promptStates(state, candidates),
            trackNarrativeNpcs: settings.trackNarrativeNpcs,
            excludedCharacterNames: excludedCharacterNames(),
            maxNewNpcs: 4,
            userPersona,
            activatedWorldInfoEntries,
        });
        const raw = await requestAppraisal(prompt, settings);
        const appraisal = normalizeAppraisal(parseAppraisalJson(raw), {
            allowedCharacterIds: known.map((candidate) => candidate.characterId),
            knownCharacters: known,
            allowNarrativeNpcs: settings.trackNarrativeNpcs,
            excludedCharacterNames: excludedCharacterNames(),
            maxNewNpcs: 4,
        });
        if (appraisal.turnId !== turnId) throw new Error('判定结果 turnId 不一致，已放弃本次结算。');
        const result = applyAppraisal(state, appraisal, {
            padHalfLifeMinutes: settings.padHalfLifeMinutes,
            aftershockMultiplier: settings.aftershockMultiplier,
        });
        const injection = getInjectionPreview(result.state);
        result.state.injectionLog = [
            ...(result.state.injectionLog || []).filter((entry) => entry.turnId !== turnId),
            {
                turnId,
                createdAt: new Date().toISOString(),
                enabled: injection.enabled,
                text: injection.text,
                truncated: injection.truncated,
                fullLength: injection.fullLength,
                maxChars: injection.maxChars,
                includedCharacters: injection.includedCharacters,
                excludedCharacters: injection.excludedCharacters,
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
    if (!globalThis.confirm('确定清空当前聊天所有角色的情绪、压力和疲劳状态吗？此操作不会影响正文。')) return;
    await saveChatState(createChatState());
    refreshInjection();
    setStatus('当前聊天的情绪状态已重置。');
    notify('当前聊天状态已重置。', 'success');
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
    refreshInjection();
}

function onChatChanged() {
    activatedWorldInfoEntries = [];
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
    eventSource.on(event_types.MESSAGE_RECEIVED, () => void analyzeLatestMessage(false));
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
