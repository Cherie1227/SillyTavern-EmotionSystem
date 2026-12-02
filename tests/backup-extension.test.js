import { appraisalJson } from './appraisal-fixture.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { STORAGE_KEY } from '../core/constants.js';
import { BACKUP_STORAGE_KEY } from '../core/backup.js';
import { createTurnId } from '../core/prompt.js';

test('读取预览不改写原始聊天，下一次结算前保留更新前的旧状态', async () => {
    globalThis.SillyTavern = undefined;
    const { onActivate } = await import('../index.js?backup-extension-test');
    const handlers = new Map();
    const message = { name: '角色 A', mes: '对方再次转身离开。', is_user: false, swipe_id: 0 };
    const turnId = createTurnId(0, message);
    const previousRaw = {
        schemaVersion: 1,
        revision: 7,
        futureCompatibilityField: { keepMe: true },
        characters: { 'A.png': {
            characterId: 'A.png', characterName: '角色 A', characterKind: 'card',
            pad: { P: 0, A: 0, D: 0 }, stress: 10, fatigue: 0,
            emotions: { sadness: { id: 'sadness', label: '悲伤', value: 25 } },
            desires: {}, processedEvents: [],
        } },
    };
    let saves = 0;
    const context = {
        extensionSettings: { [STORAGE_KEY]: { enabled: true, injectionEnabled: true } },
        chatMetadata: { [STORAGE_KEY]: previousRaw },
        chat: [message], characterId: 0, groupId: null,
        characters: [{ avatar: 'A.png', name: '角色 A', data: { description: '敏感而克制' } }],
        event_types: {
            APP_READY: 'APP_READY', MESSAGE_RECEIVED: 'MESSAGE_RECEIVED', WORLD_INFO_ACTIVATED: 'WORLD_INFO_ACTIVATED',
            GENERATION_AFTER_COMMANDS: 'GENERATION_AFTER_COMMANDS', CHAT_CHANGED: 'CHAT_CHANGED', MESSAGE_SWIPED: 'MESSAGE_SWIPED',
        },
        eventSource: { on: (name, handler) => handlers.set(name, handler) },
        extension_prompt_types: { IN_CHAT: 1 }, extension_prompt_roles: { SYSTEM: 0 },
        setExtensionPrompt: () => {},
        saveMetadata: async () => { saves += 1; }, saveSettingsDebounced: () => {},
        generateRaw: async () => appraisalJson({
            contractVersion: 'evidence.v1', timeQuote: '', sceneQuote: '',
            turnId, storyTimeAdvanceMinutes: 0, sceneTransition: false,
            characters: [{
                characterId: 'A.png', characterName: '角色 A', eventId: 'backup-event', appraisal: {},
                facts: [{ evidenceId: 'goodbye', type: 'present', anchorQuote: message.mes, reactionQuote: '', connection: '' }],
                stateEvidenceId: 'goodbye', stateEvidenceQuote: message.mes,
                padDelta: { P: 0, A: 0, D: 0 }, stressDelta: 5, fatigueDelta: 0,
                emotionUpdates: [{ emotionId: 'sadness', S: 10, R: 0, cause: '再次离开', rootId: 'goodbye', evidenceId: 'goodbye', evidenceQuote: message.mes, importantUnresolved: true }],
                releaseUpdates: [], desireUpdates: [],
            }],
        }),
    };
    globalThis.SillyTavern = { getContext: () => context };
    globalThis.document = { getElementById: () => null };

    onActivate();
    assert.strictEqual(context.chatMetadata[STORAGE_KEY], previousRaw, '初始化预览不应清洗并覆盖原对象');
    handlers.get('MESSAGE_RECEIVED')();
    for (let attempt = 0; attempt < 50 && saves === 0; attempt += 1) await new Promise((resolve) => setImmediate(resolve));

    assert.equal(saves, 1);
    const sadness = context.chatMetadata[STORAGE_KEY].characters['A.png'].emotions.sadness;
    // A v1 aggregate with no known cause remains distinct from the newly identified cause.
    assert.deepEqual(sadness.roots.map(({ rootId, value }) => [rootId, value]), [
        ['legacy:sadness', 25], ['goodbye', 6],
    ]);
    assert.equal(sadness.value, 29.5);
    const backups = context.chatMetadata[BACKUP_STORAGE_KEY];
    assert.equal(backups.length, 1);
    assert.equal(backups[0].revision, 7);
    assert.equal(backups[0].state.characters['A.png'].emotions.sadness.value, 25);
    assert.equal(backups[0].state.characters['A.png'].stress, 10);
    assert.deepEqual(backups[0].state.futureCompatibilityField, { keepMe: true });
    assert.deepEqual(backups[0].state.judgeInputLog, []);
});
