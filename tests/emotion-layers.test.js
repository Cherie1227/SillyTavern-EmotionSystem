import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeAppraisal } from '../core/schema.js';
import { createChatState, ensureChatState } from '../core/state.js';
import { applyAppraisal, restoreLatestSnapshot } from '../core/update.js';

function settle(state, turnId, characters, minutes = 0) {
    return applyAppraisal(state, normalizeAppraisal({ turnId, storyTimeAdvanceMinutes: minutes, characters }));
}

function event(eventId, updates = {}) {
    return { characterId: 'actor', characterName: '演员', eventId, ...updates };
}

function persistent(rootId, S, R = 0) {
    return { emotionId: 'anxiety', rootId, S, R, cause: rootId, importantUnresolved: false };
}

test('不同起因分开衰减与缓解，未知起因不会扣除已有贡献', () => {
    const first = settle(createChatState(), '1', [event('news', {
        emotionUpdates: [persistent('场地', 50), persistent('排练', 50)],
    })]).state;
    const emotion = first.characters.actor.emotions.anxiety;
    assert.deepEqual(emotion.roots.map((root) => root.value), [30, 30]);
    assert.equal(emotion.value, 51);
    const second = settle(first, '2', [event('clear', {
        emotionUpdates: [persistent('场地', 0, 100), persistent('天气', 0, 100)],
    })]).state;
    assert.deepEqual(second.characters.actor.emotions.anxiety.roots.map((root) => root.rootId), ['排练']);
    assert.equal(second.characters.actor.emotions.anxiety.value, 30);
});

test('释放必须匹配已到临界的起因，不能把别的待释放起因一并清零', () => {
    let state = createChatState();
    for (const [id, strength] of [['1', 100], ['2', 75]]) {
        state = settle(state, id, [event(id, { emotionUpdates: [persistent('A', strength), persistent('B', strength)] })]).state;
    }
    const resolve = (id) => ({ emotionId: 'anxiety', rootId: id, Q: 100, importantUnresolved: false, note: '危机解除' });
    state = settle(state, '3', [event('3', { releaseUpdates: [resolve('')] })]).state;
    assert.equal(state.characters.actor.emotions.anxiety.roots.filter((root) => root.pendingRelease).length, 2);
    state = settle(state, '4', [event('4', { releaseUpdates: [resolve('A'), resolve('')] })]).state;
    assert.equal(state.characters.actor.emotions.anxiety.value, 100);
    assert.deepEqual(state.characters.actor.emotions.anxiety.roots.map((root) => root.rootId), ['B']);
});

test('新楼可再次唤起即时反应，旧事件的长线影响不会重算；时间经过一次可衰减未列入本轮的人物', () => {
    const reaction = { emotionId: 'anxiety', rootId: '排练', cause: '响起开场铃', value: 50 };
    const initial = settle(createChatState(), '1', [event('old', {
        emotionUpdates: [persistent('排练', 50)], immediateEmotionUpdates: [reaction],
    })]).state;
    const next = settle(initial, '2', [event('old', {
        emotionUpdates: [persistent('排练', 50)], immediateEmotionUpdates: [{ ...reaction, value: 70 }],
    })]).state;
    assert.equal(next.characters.actor.emotions.anxiety.value, 30);
    assert.equal(next.characters.actor.immediateEmotions[0].value, 70);
    const after = settle(next, '3', [], 30).state;
    assert.equal(after.characters.actor.immediateEmotions[0].value, 35);
    assert.ok(after.characters.actor.emotions.anxiety.value < 30);
    assert.deepEqual(settle(after, '3', [], 30).state, after);
    assert.deepEqual(restoreLatestSnapshot(after).state.characters, next.characters);
    const empty = settle(after, '4', []);
    assert.equal(restoreLatestSnapshot(empty.state).restoredTurnId, '4');
});

test('旧存档和旧快照升为单一贡献，沿用根 ID 保持数值曲线', () => {
    const oldCharacters = { actor: {
        characterId: 'actor', characterName: '演员', emotions: {
            anxiety: { value: 25, rootId: '排练', cause: '尚未合排' },
            desire: { value: 100, pendingRelease: true, rootId: '旧目标' },
        },
    } };
    const old = ensureChatState({ characters: oldCharacters, snapshots: [{ turnId: 'legacy', characters: oldCharacters }] });
    const restored = restoreLatestSnapshot(old).state.characters.actor;
    assert.equal(restored.emotions.anxiety.roots[0].rootId, '排练');
    assert.equal(restored.emotions.desire.pendingRelease, false);
    assert.equal(restored.emotions.desire.value, 100);
    const next = settle(old, 'new', [event('new', { emotionUpdates: [persistent('排练', 10)] })]).state;
    assert.equal(next.characters.actor.emotions.anxiety.value, 33);
    assert.equal(next.characters.actor.emotions.anxiety.roots.length, 1);
    assert.deepEqual(next.characters.actor, ensureChatState(next).characters.actor);
});
