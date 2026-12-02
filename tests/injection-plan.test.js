import test from 'node:test';
import assert from 'node:assert/strict';
import { createCharacterState, createChatState, ensureChatState } from '../core/state.js';
import { buildInjection, buildInjectionPlan } from '../core/injection.js';

function fixture() {
    const state = createChatState();
    for (const [id, name, value] of [['A', '甲', 70], ['B', '乙', 60], ['C', '丙', 50], ['D', '丁', 40]]) {
        const character = createCharacterState(id, name);
        character.emotions.anger = { id: 'anger', label: '愤怒', value, cause: '旧事件', pendingRelease: false, aftershock: false };
        character.emotions.joy = { id: 'joy', label: '愉悦', value: value - 10, cause: '旧事件', pendingRelease: false, aftershock: false };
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
    const plan = buildInjectionPlan(fixture(), { maxCharacters: 4, maxEmotions: 1, maxChars: 66 });
    assert.equal(plan.includedCharacters[0].includedEmotions.length, 1);
    assert.equal(plan.includedCharacters[0].excludedEmotions[0].label, '愉悦');
    assert.ok(plan.includedCharacters[0].excludedEmotions[0].reason.includes('上限'));
    assert.equal(plan.truncated, true);
    assert.ok(plan.text.length > 0 && plan.text.length <= 66);
    assert.match(plan.text, /甲｜持续情绪：愤怒 70/);
    assert.ok(plan.excludedCharacters.some((item) => item.reason.includes('字符上限')));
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

test('即时感受与持续情绪共用条数预算，吸引按方向和当前对话筛选', () => {
    const state = {
        processedTurns: ['first', 'later'],
        characters: {
            a: {
                characterId: 'a', characterName: '甲',
                emotions: { joy: { value: 30, cause: '收到了消息' } },
                immediateEmotions: [{ emotionId: 'fear', rootId: 'sound', cause: '窗外响声', value: 65 }],
                drives: [
                    { kind: 'sexualUrge', value: 12, target: '', cause: '本轮明确感受', lastChangedTurn: 'first' },
                    { kind: 'attraction', value: 80, target: '乙', cause: '早已确立', lastChangedTurn: 'first' },
                ],
            },
        },
    };
    const options = { maxEmotions: 1, maxDesires: 1 };
    const away = buildInjectionPlan(state, options);
    assert.match(away.text, /即时感受.*恐惧 65/);
    assert.match(away.text, /当下性欲 12/);
    assert.doesNotMatch(away.text, /持续性吸引|持续情绪：愉悦/);
    const together = buildInjectionPlan(state, { ...options, currentSpeakerNames: ['甲', '乙'] });
    assert.match(together.text, /持续性吸引.*乙.*80/);
    assert.doesNotMatch(together.text, /当下性欲 12/);
    assert.equal(together.includedCharacters[0].includedDrives.length, 1);
    assert.equal(together.includedCharacters[0].includedImmediateEmotions.length, 1);
    assert.equal(together.includedCharacters[0].excludedEmotions[0].label, '愉悦');
});
