import { appraisalJson } from './appraisal-fixture.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { STORAGE_KEY } from '../core/constants.js';
import { createTurnId } from '../core/prompt.js';
import { onActivate } from '../index.js';

test('酒馆事件完成判定、聊天保存与下一轮注入闭环', async () => {
    const handlers = new Map();
    const message = { name: '角色 A', mes: '她看见对方转身离开。', is_user: false, swipe_id: 0 };
    const turnId = createTurnId(0, message);
    const injections = [];
    let saves = 0;
    const context = {
        extensionSettings: {
            [STORAGE_KEY]: {
                enabled: true,
                historyLength: 12,
                injectionDepth: 2,
                maxInjectedCharacters: 3,
                maxInjectedEmotions: 4,
                maxInjectionChars: 3500,
                padHalfLifeMinutes: 180,
                aftershockMultiplier: 0.5,
            },
        },
        chatMetadata: {},
        chat: [message],
        characterId: 0,
        groupId: null,
        characters: [{ avatar: 'A.png', name: '角色 A', data: { description: '敏感而克制' } }],
        event_types: {
            APP_READY: 'APP_READY',
            MESSAGE_RECEIVED: 'MESSAGE_RECEIVED',
            GENERATION_AFTER_COMMANDS: 'GENERATION_AFTER_COMMANDS',
            CHAT_CHANGED: 'CHAT_CHANGED',
            MESSAGE_SWIPED: 'MESSAGE_SWIPED',
        },
        eventSource: { on: (name, handler) => handlers.set(name, handler) },
        extension_prompt_types: { IN_CHAT: 1 },
        extension_prompt_roles: { SYSTEM: 0 },
        setExtensionPrompt: (...args) => injections.push(args),
        saveMetadata: async () => { saves += 1; },
        saveSettingsDebounced: () => {},
        generateRaw: async () => appraisalJson({
            contractVersion: 'evidence.v1', timeQuote: '', sceneQuote: '',
            turnId,
            storyTimeAdvanceMinutes: 0,
            sceneTransition: false,
            characters: [{
                characterId: 'A.png',
                characterName: '角色 A',
                eventId: 'event-goodbye',
                appraisal: {},
                facts: [{ evidenceId: 'goodbye', type: 'present', anchorQuote: message.mes, reactionQuote: '', connection: '' }],
                stateEvidenceId: 'goodbye', stateEvidenceQuote: message.mes,
                padDelta: { P: -0.3, A: 0.4, D: -0.2 },
                stressDelta: 30,
                fatigueDelta: 0,
                emotionUpdates: [{ emotionId: 'sadness', S: 50, R: 0, cause: '对方离开', rootId: 'goodbye', evidenceId: 'goodbye', evidenceQuote: message.mes, importantUnresolved: true }],
                releaseUpdates: [],
            }],
        }),
    };
    globalThis.SillyTavern = { getContext: () => context };
    globalThis.document = { getElementById: () => null };

    onActivate();
    handlers.get('GENERATION_AFTER_COMMANDS')();
    handlers.get('MESSAGE_RECEIVED')();
    for (let attempt = 0; attempt < 50 && saves < 2; attempt += 1) {
        await new Promise((resolve) => setImmediate(resolve));
    }

    assert.equal(saves, 2);
    assert.equal(context.chatMetadata[STORAGE_KEY].characters['A.png'].emotions.sadness.value, 30);
    assert.equal(context.chatMetadata[STORAGE_KEY].characters['A.png'].stress, 30);
    const state = context.chatMetadata[STORAGE_KEY];
    assert.equal(state.generationInjectionLog.length, 1);
    assert.equal(state.generationInjectionLog[0].turnId, turnId);
    assert.equal(state.generationInjectionLog[0].expectedMessageIndex, 0);
    assert.equal(state.generationInjectionLog[0].previousCharacterMessageIndex, 0);
    assert.equal(state.generationInjectionLog[0].text, '');
    assert.equal(state.judgeInputLog[0].targetMessage.text, '她看见对方转身离开。');
    const injectionLog = state.injectionLog;
    assert.equal(injectionLog.length, 1);
    assert.equal(injectionLog[0].turnId, turnId);
    assert.equal(injectionLog[0].kind, 'next-injection');
    assert.match(injectionLog[0].text, /<情绪[^>]*名称="悲伤"[^>]*延续="背景"/);
    handlers.get('GENERATION_AFTER_COMMANDS')();
    const latestInjection = injections.at(-1);
    assert.equal(injectionLog[0].text, latestInjection[1]);
    assert.match(latestInjection[1], /<情绪[^>]*名称="悲伤"[^>]*延续="背景"/);
    assert.match(latestInjection[1], /<身心状态>[^<]*高唤醒/);
    assert.doesNotMatch(latestInjection[1], /摔门|哭泣/);
});

test('普通新楼按新索引保存生成前注入，自动判定关闭也不丢记录', async () => {
    globalThis.SillyTavern = undefined;
    const { onActivate: activate } = await import('../index.js?normal-generation');
    const handlers = new Map();
    const message = { name: '角色 A', mes: '新正文', is_user: false, swipe_id: 0 };
    const expectedTurnId = createTurnId(1, message);
    let saves = 0;
    const context = {
        extensionSettings: { [STORAGE_KEY]: { enabled: false, injectionEnabled: true } },
        chatMetadata: { [STORAGE_KEY]: { characters: { 'A.png': {
            characterId: 'A.png', characterName: '角色 A', pad: { P: 0, A: 0, D: 0 },
            emotions: { anger: { id: 'anger', label: '愤怒', value: 45, cause: '旧事件' } },
        } } } },
        chat: [{ name: '用户', mes: '玩家输入', is_user: true }],
        characterId: 0,
        characters: [{ avatar: 'A.png', name: '角色 A' }],
        event_types: {
            APP_READY: 'APP_READY', MESSAGE_RECEIVED: 'MESSAGE_RECEIVED', WORLD_INFO_ACTIVATED: 'WORLD_INFO_ACTIVATED',
            GENERATION_AFTER_COMMANDS: 'GENERATION_AFTER_COMMANDS', CHAT_CHANGED: 'CHAT_CHANGED', MESSAGE_SWIPED: 'MESSAGE_SWIPED',
        },
        eventSource: { on: (name, handler) => handlers.set(name, handler) },
        extension_prompt_types: { IN_CHAT: 1 }, extension_prompt_roles: { SYSTEM: 0 },
        setExtensionPrompt: () => {},
        saveMetadata: async () => { saves += 1; }, saveSettingsDebounced: () => {},
    };
    globalThis.SillyTavern = { getContext: () => context };
    globalThis.document = { getElementById: () => null };
    activate();
    handlers.get('GENERATION_AFTER_COMMANDS')();
    context.chat.push(message);
    handlers.get('MESSAGE_RECEIVED')();
    for (let attempt = 0; attempt < 30 && saves === 0; attempt += 1) await new Promise((resolve) => setImmediate(resolve));
    const state = context.chatMetadata[STORAGE_KEY];
    assert.equal(saves, 1);
    assert.equal(state.generationInjectionLog.length, 1);
    assert.equal(state.generationInjectionLog[0].turnId, expectedTurnId);
    assert.equal(state.generationInjectionLog[0].expectedMessageIndex, 1);
    assert.equal(state.generationInjectionLog[0].previousCharacterMessageIndex, -1);
    assert.equal(state.generationInjectionLog[0].generationKind, 'new-message');
    assert.match(state.generationInjectionLog[0].text, /<情绪[^>]*名称="愤怒"[^>]*延续="明确"/);
    assert.deepEqual(state.processedTurns, []);
});
