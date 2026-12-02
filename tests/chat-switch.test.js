import test from 'node:test';
import assert from 'node:assert/strict';
import { STORAGE_KEY } from '../core/constants.js';

function chatState(name, value) {
    return {
        characters: {
            'A.png': {
                characterId: 'A.png', characterName: name, characterKind: 'card',
                pad: { P: 0, A: 0, D: 0 }, stress: 0, fatigue: 0,
                emotions: { sadness: { id: 'sadness', label: '悲伤', value, cause: '旧事件' } },
                desires: {}, processedEvents: [],
            },
        },
    };
}

test('切换聊天时重新读取各聊天状态与注入，来回切换不串数值', async () => {
    globalThis.SillyTavern = undefined;
    const { onActivate } = await import('../index.js?chat-switch-test');
    const handlers = new Map();
    const chats = { first: chatState('甲聊天角色', 25), second: chatState('乙聊天角色', 70) };
    const injections = [];
    const context = {
        extensionSettings: { [STORAGE_KEY]: { enabled: false, injectionEnabled: true } },
        chatMetadata: { [STORAGE_KEY]: chats.first },
        chat: [], characters: [{ avatar: 'A.png', name: '共同角色卡' }], characterId: 0,
        event_types: {
            APP_READY: 'APP_READY', MESSAGE_RECEIVED: 'MESSAGE_RECEIVED', WORLD_INFO_ACTIVATED: 'WORLD_INFO_ACTIVATED',
            GENERATION_AFTER_COMMANDS: 'GENERATION_AFTER_COMMANDS', CHAT_CHANGED: 'CHAT_CHANGED', MESSAGE_SWIPED: 'MESSAGE_SWIPED',
        },
        eventSource: { on: (name, handler) => handlers.set(name, handler) },
        extension_prompt_types: { IN_CHAT: 1 }, extension_prompt_roles: { SYSTEM: 0 },
        setExtensionPrompt: (...args) => injections.push(args),
        saveMetadata: async () => {}, saveSettingsDebounced: () => {},
    };
    globalThis.SillyTavern = { getContext: () => context };
    globalThis.document = { getElementById: () => null };
    onActivate();
    assert.match(injections.at(-1)[1], /<情绪[^>]*名称="悲伤"[^>]*延续="背景"/);

    context.chatMetadata = { [STORAGE_KEY]: chats.second };
    handlers.get('CHAT_CHANGED')();
    assert.match(injections.at(-1)[1], /<情绪[^>]*名称="悲伤"[^>]*延续="强烈"/);
    assert.doesNotMatch(injections.at(-1)[1], /<情绪[^>]*名称="悲伤"[^>]*延续="背景"/);

    context.chatMetadata = { [STORAGE_KEY]: chats.first };
    handlers.get('CHAT_CHANGED')();
    assert.match(injections.at(-1)[1], /<情绪[^>]*名称="悲伤"[^>]*延续="背景"/);
    assert.equal(context.chatMetadata[STORAGE_KEY].characters['A.png'].emotions.sadness.value, 25);
    assert.equal(chats.second.characters['A.png'].emotions.sadness.value, 70);
});
