import { DEFAULT_SETTINGS, STORAGE_KEY } from './core/constants.js';
import { clone, createChatState, ensureChatState } from './core/state.js';
import { applyAppraisal, restoreLatestSnapshot } from './core/update.js';
import { EMOTION_APPRAISAL_SCHEMA, normalizeAppraisal, parseAppraisalJson } from './core/schema.js';
import { buildInjection } from './core/injection.js';
import { buildJudgeMessages, createTurnId } from './core/prompt.js';
import { requestIndependentAppraisal, testIndependentConnection } from './core/api.js';
import { createEmotionPanelController } from './ui/panel.js';

const EXTENSION_FOLDER = 'SillyTavern-EmotionSystem';
const PROMPT_ID = STORAGE_KEY;
let context;
let initialized = false;
let uiInitialized = false;
let processing = false;
let panelController;

function notify(message, type = 'info') {
    globalThis.toastr?.[type]?.(message, '长线情绪系统');
}

function setStatus(message) {
    const element = document.getElementById('emotion-system-status');
    if (element) element.textContent = message;
    panelController?.render();
}

function getSettings() {
    const store = context.extensionSettings;
    if (!store[STORAGE_KEY]) store[STORAGE_KEY] = clone(DEFAULT_SETTINGS);
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
        if (!Object.hasOwn(store[STORAGE_KEY], key)) store[STORAGE_KEY][key] = value;
    }
    return store[STORAGE_KEY];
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

function characterProfile(character) {
    const data = character.data || {};
    return [
        data.description || character.description,
        data.personality || character.personality,
        data.scenario || character.scenario,
        data.mes_example || character.mes_example,
    ].filter(Boolean).join('\n\n').slice(0, 14000);
}

function getCandidates() {
    const candidates = new Map();
    const add = (character) => {
        if (!character) return;
        const characterId = String(character.avatar || character.name || '');
        if (!characterId || candidates.has(characterId)) return;
        candidates.set(characterId, {
            characterId,
            characterName: String(character.name || characterId),
            profile: characterProfile(character),
        });
    };

    if (context.groupId !== null && context.groupId !== undefined) {
        const group = context.groups?.find((item) => String(item.id) === String(context.groupId));
        for (const member of group?.members || []) {
            add(context.characters?.find((character) => String(character.avatar) === String(member)));
        }
    }
    if (!candidates.size && context.characterId !== null && context.characterId !== undefined) {
        add(context.characters?.[context.characterId]);
    }
    return [...candidates.values()];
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

function promptStates(state, candidates) {
    return Object.fromEntries(candidates.map(({ characterId }) => {
        const character = state.characters[characterId];
        return [characterId, character ? {
            pad: character.pad,
            stress: character.stress,
            fatigue: character.fatigue,
            emotions: character.emotions,
            processedEvents: character.processedEvents.slice(-60),
        } : null];
    }));
}

function relevantCharacterIds() {
    const index = latestCharacterMessageIndex();
    const name = index >= 0 ? context.chat[index]?.name : '';
    return getCandidates()
        .filter((candidate) => candidate.characterName === name)
        .map((candidate) => candidate.characterId);
}

function refreshInjection() {
    if (!context?.setExtensionPrompt) return;
    const settings = getSettings();
    let prompt = '';
    if (settings.enabled) {
        prompt = buildInjection(getChatState(), {
            maxCharacters: settings.maxInjectedCharacters,
            maxEmotions: settings.maxInjectedEmotions,
            maxChars: settings.maxInjectionChars,
            relevantCharacterIds: relevantCharacterIds(),
        });
    }
    const position = context.extension_prompt_types?.IN_CHAT ?? 1;
    const role = context.extension_prompt_roles?.SYSTEM ?? 0;
    context.setExtensionPrompt(PROMPT_ID, prompt, position, settings.injectionDepth, false, role);
}

function independentApiOptions(settings) {
    return {
        endpoint: settings.apiEndpoint,
        model: settings.apiModel,
        apiKey: panelController?.getApiKey() || settings.apiKey,
        timeoutMs: settings.apiTimeoutMs,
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
    if (!candidates.length) {
        if (manual) notify('没有找到可判定的角色。', 'warning');
        return;
    }

    processing = true;
    setStatus(`正在判定 ${message.name || '角色'} 的最新正文……`);
    try {
        const prompt = buildJudgeMessages({
            turnId,
            recentMessages: recentMessages(settings.historyLength),
            candidates,
            currentStates: promptStates(state, candidates),
        });
        const raw = await requestAppraisal(prompt, settings);
        const appraisal = normalizeAppraisal(parseAppraisalJson(raw), {
            allowedCharacterIds: candidates.map((candidate) => candidate.characterId),
        });
        if (appraisal.turnId !== turnId) throw new Error('判定结果 turnId 不一致，已放弃本次结算。');
        const result = applyAppraisal(state, appraisal, {
            padHalfLifeMinutes: settings.padHalfLifeMinutes,
            aftershockMultiplier: settings.aftershockMultiplier,
        });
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

async function initializeUi() {
    if (uiInitialized) return;
    uiInitialized = true;
    try {
        const html = await context.renderExtensionTemplateAsync(`third-party/${EXTENSION_FOLDER}`, 'settings', {});
        const container = document.getElementById('extensions_settings2');
        if (!container) throw new Error('找不到酒馆扩展设置容器。');
        container.insertAdjacentHTML('beforeend', html);
        panelController = createEmotionPanelController({
            getChatState,
            getSettings,
            saveSettings: () => {
                context.saveSettingsDebounced();
                refreshInjection();
                setStatus(getSettings().enabled ? '自动判定已启用。' : '自动判定已关闭；仍可使用手动分析。');
            },
            onAnalyze: () => void analyzeLatestMessage(true),
            onUndo: () => void restoreSnapshot(),
            onReset: () => void resetChat(),
            onTestApi: testApiConnection,
        });
        panelController.bind();
        setStatus(getSettings().enabled ? '自动判定已启用。' : '尚未启用自动判定。');
    } catch (error) {
        console.error('[EmotionSystem] Failed to initialize settings UI:', error);
    }
}

function onMessageSwiped() {
    void restoreSnapshot().catch((error) => console.error('[EmotionSystem] Snapshot restore failed:', error));
}

function onChatChanged() {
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
    eventSource.on(event_types.GENERATION_AFTER_COMMANDS, refreshInjection);
    eventSource.on(event_types.CHAT_CHANGED, onChatChanged);
    eventSource.on(event_types.MESSAGE_SWIPED, onMessageSwiped);
    refreshInjection();
    console.log('[EmotionSystem] Extension activated.');
}

if (typeof globalThis.SillyTavern !== 'undefined') onActivate();
