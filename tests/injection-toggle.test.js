import test from 'node:test';
import assert from 'node:assert/strict';
import { STORAGE_KEY } from '../core/constants.js';
import { createCharacterState, createChatState } from '../core/state.js';
import { onActivate } from '../index.js';

test('自动判定关闭时手动状态仍可注入，注入开关可单独关闭', () => {
    const handlers = new Map();
    const injections = [];
    const state = createChatState();
    const character = createCharacterState('A.png', '角色 A');
    character.emotions.anger = { id: 'anger', label: '愤怒', value: 45, cause: '旧事件', pendingRelease: false, aftershock: false };
    state.characters['A.png'] = character;
    const settings = { enabled: false, injectionEnabled: true, injectionDepth: 2, maxInjectionChars: 3500 };
    const context = {
        extensionSettings: { [STORAGE_KEY]: settings },
        chatMetadata: { [STORAGE_KEY]: state },
        chat: [{ name: '角色 A', mes: '正文', is_user: false }],
        characterId: 0,
        characters: [{ avatar: 'A.png', name: '角色 A' }],
        event_types: {
            APP_READY: 'APP_READY', MESSAGE_RECEIVED: 'MESSAGE_RECEIVED',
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
    assert.match(injections.at(-1)[1], /<情绪[^>]*名称="愤怒"[^>]*延续="明确"/);
    settings.injectionEnabled = false;
    handlers.get('GENERATION_AFTER_COMMANDS')();
    assert.equal(injections.at(-1)[1], '');
});
