import test from 'node:test';
import assert from 'node:assert/strict';
import { buildJudgeMessages, createTurnId } from '../core/prompt.js';

test('turnId 区分正文和 swipe，并保持一致性', () => {
    const message = { mes: '正文', swipe_id: 0 };
    assert.equal(createTurnId(4, message), createTurnId(4, message));
    assert.notEqual(createTurnId(4, message), createTurnId(4, { mes: '正文', swipe_id: 1 }));
    assert.notEqual(createTurnId(4, message), createTurnId(4, { mes: '不同正文', swipe_id: 0 }));
});

test('判定输入包含人物、状态、近期正文和完整目录', () => {
    const messages = buildJudgeMessages({
        turnId: 'turn-1',
        recentMessages: [{ name: '角色 A', mes: '正文' }],
        candidates: [{ characterId: 'A', characterName: '角色 A', profile: '人物卡' }],
        currentStates: {},
    });
    assert.equal(messages[0].role, 'system');
    assert.match(messages[1].content, /emotionCatalog/);
    assert.match(messages[1].content, /jealousy/);
    assert.match(messages[1].content, /人物卡/);
});
