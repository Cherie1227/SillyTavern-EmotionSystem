import { appraisalJson } from './appraisal-fixture.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { STORAGE_KEY } from '../core/constants.js';
import { createTurnId } from '../core/prompt.js';

const tick = () => new Promise((resolve) => setImmediate(resolve));

async function until(predicate) {
    for (let i = 0; i < 40 && !predicate(); i++) await tick();
    assert.ok(predicate(), '等待的宿主事件没有完成');
}

function message(text) {
    return { name: '甲', mes: text, is_user: false, swipe_id: 0 };
}

async function host(name, messages, chatMetadata = {}) {
    const handlers = new Map();
    const calls = [];
    const injections = [];
    let rejectSave = false;
    let room = { chat: messages, chatMetadata, chatId: 'original' };
    const extensionSettings = { [STORAGE_KEY]: { enabled: true, relationshipAutoAnalysis: false, injectionEnabled: true } };
    const events = ['APP_READY', 'MESSAGE_RECEIVED', 'WORLD_INFO_ACTIVATED', 'GENERATION_AFTER_COMMANDS',
        'CHAT_CHANGED', 'MESSAGE_SWIPED', 'MESSAGE_EDITED', 'MESSAGE_DELETED'];
    const common = {
        event_types: Object.fromEntries(events.map((e) => [e, e])),
        eventSource: { on: (event, handler) => handlers.set(event, handler) },
        extensionSettings, characterId: 0, characters: [{ name: '甲', avatar: 'a.png' }],
        saveMetadata: async () => {
            if (rejectSave) {
                rejectSave = false;
                throw new Error('保存失败');
            }
        },
        setExtensionPrompt: (_id, text) => injections.push(text),
        generateRaw: ({ prompt }) => {
            const payload = JSON.parse(prompt[1].content.slice(prompt[1].content.indexOf('{')));
            const quote = payload.targetMessage.text;
            return new Promise((resolve) => calls.push({ id: payload.turnId, finish: () => resolve(appraisalJson({
                contractVersion: 'evidence.v1', storyTimeAdvanceMinutes: 0, sceneTransition: false, timeQuote: '', sceneQuote: '',
                turnId: payload.turnId, characters: [{ characterId: 'a.png', characterName: '甲',
                    eventId: payload.turnId, stateEvidenceId: payload.turnId, stateEvidenceQuote: quote,
                    facts: [{ evidenceId: payload.turnId, type: 'present', anchorQuote: quote, reactionQuote: '', connection: '' }],
                    emotionUpdates: [], stressDelta: 10 }],
            })) }));
        },
    };
    globalThis.SillyTavern = undefined;
    const { onActivate } = await import(`../index.js?lifecycle-${name}`);
    globalThis.document = { getElementById: () => null };
    // The real host returns a fresh object of current values, not a shared mutable context.
    globalThis.SillyTavern = { getContext: () => ({ ...common, ...room }) };
    onActivate();
    return {
        calls, injections, settings: extensionSettings[STORAGE_KEY],
        get room() { return room; },
        failNextSave() { rejectSave = true; },
        switch(next) { room = next; handlers.get('CHAT_CHANGED')(); },
        emit: (event, ...args) => handlers.get(event)?.(...args),
    };
}

test('未返回的判定不能写进已切换的聊天，新聊天可以立即开始处理', async () => {
    const h = await host('switch', [message('第一间')]);
    const oldRoom = h.room;
    h.emit('MESSAGE_RECEIVED', 0);
    await until(() => h.calls.length === 1);
    h.switch({ chat: [message('第二间')], chatMetadata: {}, chatId: 'second' });
    h.emit('MESSAGE_RECEIVED', 0);
    await until(() => h.calls.length === 2);
    h.calls[1].finish();
    await until(() => h.room.chatMetadata[STORAGE_KEY]?.processedTurns?.length === 1);
    h.calls[0].finish();
    await tick();
    assert.equal(oldRoom.chatMetadata[STORAGE_KEY], undefined);
    assert.deepEqual(h.room.chatMetadata[STORAGE_KEY].processedTurns, [createTurnId(0, h.room.chat[0])]);
    h.switch(oldRoom);
    assert.equal(h.injections.at(-1), '');
});

test('同聊连续两条正文逐楼按序结算，重复通知只处理一次', async () => {
    const h = await host('queue', [message('第一条')]);
    h.emit('MESSAGE_RECEIVED', 0);
    await until(() => h.calls.length === 1);
    h.room.chat.push(message('第二条'));
    h.emit('MESSAGE_RECEIVED', 1);
    h.emit('MESSAGE_RECEIVED', 1);
    h.calls[0].finish();
    await until(() => h.calls.length === 2);
    h.calls[1].finish();
    await until(() => h.room.chatMetadata[STORAGE_KEY]?.processedTurns?.length === 2);
    assert.equal(h.room.chatMetadata[STORAGE_KEY].characters['a.png'].stress, 20);
    assert.deepEqual(h.calls.map((call) => call.id), h.room.chat.map((message, index) => createTurnId(index, message)));
});

test('切换未判定楼层的 swipe 不撤回上一个已结算楼层；切换已结算楼层只撤回该楼', async () => {
    const h = await host('swipe', [message('第一条')]);
    h.emit('MESSAGE_RECEIVED', 0);
    await until(() => h.calls.length === 1);
    h.calls[0].finish();
    await until(() => h.room.chatMetadata[STORAGE_KEY]?.processedTurns?.length === 1);
    h.settings.enabled = false;
    h.room.chat.push(message('未结算的第二条'));
    await h.emit('MESSAGE_SWIPED', 1);
    assert.equal(h.room.chatMetadata[STORAGE_KEY].characters['a.png'].stress, 10);
    h.room.chat.pop();
    h.room.chat[0] = { ...message('替代正文'), swipe_id: 1 };
    await h.emit('MESSAGE_SWIPED', 0);
    assert.deepEqual(h.room.chatMetadata[STORAGE_KEY].processedTurns, []);
});

test('编辑正在判定的最新正文时丢弃迟到结果', async () => {
    const h = await host('edit', [message('初稿')]);
    h.emit('MESSAGE_RECEIVED', 0);
    await until(() => h.calls.length === 1);
    h.room.chat[0].mes = '改稿';
    const edited = h.emit('MESSAGE_EDITED', 0);
    h.calls[0].finish();
    await until(() => h.calls.length === 2);
    h.calls[1].finish();
    await edited;
    assert.deepEqual(h.room.chatMetadata[STORAGE_KEY].processedTurns, [createTurnId(0, h.room.chat[0])]);
    assert.equal(h.room.chatMetadata[STORAGE_KEY].characters['a.png'].stress, 10);
});

test('宿主保存失败后同一楼可重试且只结算一次', async () => {
    const h = await host('save-retry', [message('正文')]);
    h.failNextSave();
    h.emit('MESSAGE_RECEIVED', 0);
    await until(() => h.calls.length === 1);
    h.calls[0].finish();
    await tick();
    assert.equal(h.room.chatMetadata[STORAGE_KEY], undefined);
    h.emit('MESSAGE_RECEIVED', 0);
    await until(() => h.calls.length === 2);
    h.calls[1].finish();
    await until(() => h.room.chatMetadata[STORAGE_KEY]?.processedTurns.length === 1);
    assert.equal(h.room.chatMetadata[STORAGE_KEY].characters['a.png'].stress, 10);
});

test('普通生成在宿主插入用户输入后记录实际收到的角色楼层', async () => {
    const h = await host('capture-normal', [message('前文')]);
    h.settings.enabled = false;
    h.emit('GENERATION_AFTER_COMMANDS', 'normal', {}, false);
    h.room.chat.push({ mes: '我的输入', name: '我', is_user: true }, message('本次回复'));
    h.emit('MESSAGE_RECEIVED', 2);
    await until(() => h.room.chatMetadata[STORAGE_KEY]?.generationInjectionLog.length === 1);
    const entry = h.room.chatMetadata[STORAGE_KEY].generationInjectionLog[0];
    assert.equal(entry.turnId, createTurnId(2, h.room.chat[2]));
    assert.equal(entry.expectedMessageIndex, 2);
    assert.equal(entry.generationKind, 'new-message');
});

test('删除中间楼保留仍在聊天中的最新结算，同序号新增楼不会误撤前一楼', async () => {
    const h = await host('delete-middle', [{ mes: '删除这条前文', is_user: true }, message('保留此条')]);
    h.emit('MESSAGE_RECEIVED', 1, 'normal');
    await until(() => h.calls.length === 1);
    h.calls[0].finish();
    await until(() => h.room.chatMetadata[STORAGE_KEY]?.processedTurns.length === 1);
    h.room.chat.shift();
    await h.emit('MESSAGE_DELETED', 1);
    const retainedId = createTurnId(0, h.room.chat[0]);
    const shifted = h.room.chatMetadata[STORAGE_KEY];
    assert.equal(shifted.characters['a.png'].stress, 10);
    assert.deepEqual(shifted.processedTurns, [retainedId]);
    assert.equal(shifted.judgeInputLog[0].turnId, retainedId);
    assert.equal(shifted.judgeInputLog[0].targetMessage.messageIndex, 0);
    assert.equal(shifted.snapshots[0].turnId, retainedId);
    const reloaded = await host('middle-reloaded', structuredClone(h.room.chat), structuredClone(h.room.chatMetadata));
    reloaded.emit('MESSAGE_RECEIVED', 0, 'normal');
    await tick();
    assert.equal(reloaded.calls.length, 0);
    reloaded.room.chat.push(message('新增'));
    reloaded.emit('MESSAGE_RECEIVED', 1, 'normal');
    await until(() => reloaded.calls.length === 1);
    reloaded.calls[0].finish();
    await until(() => reloaded.room.chatMetadata[STORAGE_KEY]?.processedTurns.length === 2);
    assert.equal(reloaded.room.chatMetadata[STORAGE_KEY].characters['a.png'].stress, 20);
    reloaded.room.chat.pop();
    await reloaded.emit('MESSAGE_DELETED', 1);
    assert.deepEqual(reloaded.room.chatMetadata[STORAGE_KEY].processedTurns, [retainedId]);
    assert.equal(reloaded.room.chatMetadata[STORAGE_KEY].characters['a.png'].stress, 10);
});

test('尾部批量删除仅撤回被删的已结算楼，同文不同楼也能区分', async () => {
    const h = await host('delete-tail', [message('重复文本')]);
    for (let index = 0; index < 3; index++) {
        if (index) h.room.chat.push(message('重复文本'));
        h.emit('MESSAGE_RECEIVED', index, 'normal');
        await until(() => h.calls.length === index + 1);
        h.calls[index].finish();
        await until(() => h.room.chatMetadata[STORAGE_KEY]?.processedTurns.length === index + 1);
    }
    h.room.chat.splice(1);
    await h.emit('MESSAGE_DELETED', 1);
    assert.deepEqual(h.room.chatMetadata[STORAGE_KEY].processedTurns, [createTurnId(0, h.room.chat[0])]);
    assert.equal(h.room.chatMetadata[STORAGE_KEY].characters['a.png'].stress, 10);
});
