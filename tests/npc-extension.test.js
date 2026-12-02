import { appraisalJson } from './appraisal-fixture.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { STORAGE_KEY } from '../core/constants.js';
import { createTurnId } from '../core/prompt.js';
import { onActivate } from '../index.js';

test('没有角色卡时也能从正文创建 NPC，并使用人设和已激活世界书判定', async () => {
    const handlers = new Map();
    const message = { name: '旁白', mes: '酒馆老板听见旅人失约，沉下脸。', is_user: false, swipe_id: 0 };
    const turnId = createTurnId(0, message);
    const injections = [];
    let saves = 0;
    let judgePrompt = '';
    const context = {
        extensionSettings: { [STORAGE_KEY]: { enabled: true, relationshipAutoAnalysis: false, trackNarrativeNpcs: true, injectionEnabled: true } },
        chatMetadata: {}, chat: [message], characterId: undefined, characters: [], name1: '旅人',
        powerUserSettings: { persona_description: '旅人是医师' },
        event_types: {
            APP_READY: 'APP_READY', MESSAGE_RECEIVED: 'MESSAGE_RECEIVED', WORLD_INFO_ACTIVATED: 'WORLD_INFO_ACTIVATED',
            GENERATION_AFTER_COMMANDS: 'GENERATION_AFTER_COMMANDS', CHAT_CHANGED: 'CHAT_CHANGED', MESSAGE_SWIPED: 'MESSAGE_SWIPED',
        },
        eventSource: { on: (name, handler) => handlers.set(name, handler) },
        extension_prompt_types: { IN_CHAT: 1 }, extension_prompt_roles: { SYSTEM: 0 },
        setExtensionPrompt: (...args) => injections.push(args),
        saveMetadata: async () => { saves += 1; }, saveSettingsDebounced: () => {},
        generateRaw: async ({ prompt }) => {
            judgePrompt = JSON.stringify(prompt);
            return appraisalJson({
                contractVersion: 'evidence.v1', timeQuote: '', sceneQuote: '',
                turnId, storyTimeAdvanceMinutes: 0, sceneTransition: false,
                characters: [{
                    characterId: 'npc:酒馆老板', characterName: '酒馆老板', characterKind: 'npc', eventId: 'broken-promise', appraisal: {},
                    facts: [{ evidenceId: 'promise', type: 'present', anchorQuote: message.mes, reactionQuote: '', connection: '' }],
                    stateEvidenceId: 'promise', stateEvidenceQuote: message.mes,
                    padDelta: { P: -0.2, A: 0.2, D: 0 }, stressDelta: 10, fatigueDelta: 0,
                    emotionUpdates: [{ emotionId: 'anger', S: 50, R: 0, cause: '旅人失约', rootId: 'promise', evidenceId: 'promise', evidenceQuote: message.mes, importantUnresolved: true }],
                    releaseUpdates: [],
                }],
            });
        },
    };
    globalThis.SillyTavern = { getContext: () => context };
    globalThis.document = { getElementById: () => null };
    onActivate();
    handlers.get('GENERATION_AFTER_COMMANDS')();
    handlers.get('WORLD_INFO_ACTIVATED')([{ uid: 7, comment: '老板', key: ['酒馆老板'], content: '经营街角酒馆' }]);
    handlers.get('MESSAGE_RECEIVED')();
    for (let attempt = 0; attempt < 30 && !context.chatMetadata[STORAGE_KEY]?.processedTurns.includes(turnId); attempt += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(saves, 2);
    const npc = context.chatMetadata[STORAGE_KEY].characters['npc:酒馆老板'];
    assert.equal(npc.characterKind, 'npc');
    assert.equal(npc.profileSource, 'narrative');
    assert.equal(npc.emotions.anger.value, 30);
    assert.match(judgePrompt, /旅人是医师/);
    assert.match(judgePrompt, /经营街角酒馆/);
    assert.match(injections.at(-1)[1], /<角色 名称="酒馆老板"[^>]*>[\s\S]*?<情绪[^>]*名称="愤怒"[^>]*延续="背景"/);
});
