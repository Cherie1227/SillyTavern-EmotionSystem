import { appraisalJson } from './appraisal-fixture.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { STORAGE_KEY } from '../core/constants.js';
import { createTurnId } from '../core/prompt.js';
import { onActivate } from '../index.js';

test('独立 API 不调用 generateRaw，也能完成正文结算和保存', async () => {
    const handlers = new Map();
    const message = { name: '角色 A', mes: '她听见对方终于道歉。', is_user: false, swipe_id: 0 };
    const turnId = createTurnId(0, message);
    let saves = 0;
    const apiCalls = [];
    const context = {
        extensionSettings: {
            [STORAGE_KEY]: {
                enabled: true, relationshipAutoAnalysis: false,
                independentApiEnabled: true,
                apiEndpoint: 'https://api.example.com/v1',
                apiModel: 'emotion-judge',
                apiKey: 'mock-key-only',
                rememberApiKey: true,
                historyLength: 12,
                injectionDepth: 2,
                maxInjectedCharacters: 3,
                maxInjectedEmotions: 4,
                maxInjectionChars: 3500,
                padHalfLifeMinutes: 180,
                aftershockMultiplier: 0.5,
                apiTimeoutMs: 60000,
            },
        },
        chatMetadata: {},
        chat: [message],
        characterId: 0,
        groupId: null,
        characters: [{ avatar: 'A.png', name: '角色 A', data: { description: '敏感而克制' } }],
        event_types: {
            APP_READY: 'APP_READY', MESSAGE_RECEIVED: 'MESSAGE_RECEIVED',
            GENERATION_AFTER_COMMANDS: 'GENERATION_AFTER_COMMANDS', CHAT_CHANGED: 'CHAT_CHANGED', MESSAGE_SWIPED: 'MESSAGE_SWIPED',
        },
        eventSource: { on: (name, handler) => handlers.set(name, handler) },
        extension_prompt_types: { IN_CHAT: 1 },
        extension_prompt_roles: { SYSTEM: 0 },
        setExtensionPrompt: () => {},
        saveMetadata: async () => { saves += 1; },
        saveSettingsDebounced: () => {},
        generateRaw: async () => { throw new Error('独立 API 模式不应调用 generateRaw'); },
    };
    globalThis.SillyTavern = { getContext: () => context };
    globalThis.document = { getElementById: () => null };
    globalThis.fetch = async (url, options) => {
        assert.equal(url, 'https://api.example.com/v1/chat/completions');
        assert.equal(options.headers.Authorization, 'Bearer mock-key-only');
        const body = JSON.parse(options.body);
        assert.equal(body.model, 'emotion-judge');
        const payload = JSON.parse(body.messages.at(-1).content.replace(/^[^{]*/, ''));
        if (payload.cardKey || Object.hasOwn(payload, 'history')) {
            const answer = payload.cardKey
                ? { characterId: payload.characterId, cardKey: payload.cardKey, baselines: [] }
                : { characterId: payload.characterId, turnId: payload.turnId, observations: [] };
            apiCalls.push(payload.cardKey ? 'baseline' : 'observation');
            return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }) };
        }
        apiCalls.push('emotion');
        assert.match(body.messages[0].content, /"contractVersion"/);
        assert.match(body.messages[0].content, /"evidenceQuote"/);
        return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
                choices: [{ message: { content: appraisalJson({
                    contractVersion: 'evidence.v1', timeQuote: '', sceneQuote: '',
                    turnId,
                    storyTimeAdvanceMinutes: 0,
                    sceneTransition: false,
                    characters: [{
                        characterId: 'A.png', characterName: '角色 A', eventId: 'event-apology', appraisal: {},
                        facts: [{ evidenceId: 'apology', type: 'present', anchorQuote: message.mes, reactionQuote: '', connection: '' }],
                        stateEvidenceId: 'apology', stateEvidenceQuote: message.mes,
                        padDelta: { P: 0.2, A: -0.1, D: 0.1 }, stressDelta: -10, fatigueDelta: 0,
                        emotionUpdates: [{ emotionId: 'security', S: 50, R: 0, cause: '对方道歉', rootId: 'apology', evidenceId: 'apology', evidenceQuote: message.mes, importantUnresolved: false }],
                        releaseUpdates: [],
                    }],
                }) } }],
            }),
        };
    };

    onActivate();
    handlers.get('MESSAGE_RECEIVED')();
    for (let attempt = 0; attempt < 30 && !context.chatMetadata[STORAGE_KEY]?.characters['A.png']?.personalityProcessedTurns?.includes(turnId); attempt += 1) await new Promise((resolve) => setImmediate(resolve));

    assert.deepEqual(apiCalls, ['emotion', 'baseline', 'observation']);
    assert.equal(saves, 3);
    assert.equal(context.chatMetadata[STORAGE_KEY].characters['A.png'].emotions.security.value, 30);
    assert.equal(context.chatMetadata[STORAGE_KEY].characters['A.png'].stress, 0);
});
