import test from 'node:test';
import assert from 'node:assert/strict';
import { createCharacterState, createChatState, ensureChatState } from '../core/state.js';
import { buildInjection, buildInjectionPlan } from '../core/injection.js';

function fixture() {
    const state = createChatState();
    for (const [id, name, value] of [['A', '甲', 70], ['B', '乙', 60], ['C', '丙', 50], ['D', '丁', 40]]) {
        const character = createCharacterState(id, name);
        character.emotions.anger = { id: 'anger', label: '愤怒', value, pendingRelease: false, aftershock: false };
        character.emotions.joy = { id: 'joy', label: '喜悦', value: value - 10, pendingRelease: false, aftershock: false };
        state.characters[id] = character;
    }
    return state;
}

test('默认构建文本保持原接口，手动模式不受自动角色上限影响', () => {
    const state = fixture();
    const automatic = buildInjectionPlan(state, { maxCharacters: 2, maxEmotions: 1 });
    assert.equal(buildInjection(state, { maxCharacters: 2, maxEmotions: 1 }), automatic.text);
    assert.equal(automatic.includedCharacters.length, 2);
    assert.equal(automatic.excludedCharacters.filter((character) => character.reason.includes('自动筛选')).length, 2);

    state.injection = { mode: 'custom', characterIds: ['D', 'B', 'A'] };
    const custom = buildInjectionPlan(state, { maxCharacters: 1, maxEmotions: 1 });
    assert.deepEqual(custom.includedCharacters.map((character) => character.characterId), ['D', 'B', 'A']);
    assert.equal(custom.includedCharacters[0].reason, '手动勾选');
    assert.ok(custom.excludedCharacters.some((character) => character.characterId === 'C' && character.reason === '未勾选手动注入'));
});

test('预览列出情绪上限排除与最终字符截断', () => {
    const plan = buildInjectionPlan(fixture(), { maxCharacters: 4, maxEmotions: 1, maxChars: 160 });
    assert.equal(plan.includedCharacters[0].includedEmotions.length, 1);
    assert.equal(plan.includedCharacters[0].excludedEmotions[0].label, '喜悦');
    assert.ok(plan.includedCharacters[0].excludedEmotions[0].reason.includes('上限'));
    assert.equal(plan.truncated, true);
    assert.equal(plan.text.length, 160);
    assert.ok(plan.fullLength > plan.text.length);
});

test('聊天注入偏好和 NPC 类型经过清洗后保留', () => {
    const state = fixture();
    state.injection = { mode: 'custom', characterIds: ['D', 'A'] };
    const npc = createCharacterState('npc:老板', '老板', 'npc');
    npc.profile = '经营街角酒馆';
    npc.profileSource = 'manual';
    state.characters[npc.characterId] = npc;
    const cleaned = ensureChatState(JSON.parse(JSON.stringify(state)));
    assert.deepEqual(cleaned.injection, state.injection);
    assert.equal(cleaned.characters['npc:老板'].characterKind, 'npc');
    assert.equal(cleaned.characters['npc:老板'].profileSource, 'manual');
    const plan = buildInjectionPlan(cleaned, { availableCharacters: [{ characterId: 'A', characterName: '甲' }] });
    assert.ok(plan.availableCharacters.some((character) => character.characterId === 'npc:老板' && character.characterKind === 'npc'));
});
