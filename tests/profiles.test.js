import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeWorldInfoEntries, readUserPersona } from '../core/profiles.js';
import { buildJudgeMessages } from '../core/prompt.js';

test('读取当前用户人设描述，不遍历其他用户档案', () => {
    const persona = readUserPersona({
        name: '旅人',
        chatMetadata: { persona: 'current.png' },
        powerUserSettings: {
            default_persona: 'other.png',
            persona_description: '正在旅行的医师',
            persona_descriptions: {
                'current.png': { description: '旧的存档描述' },
                'other.png': { description: '不应读取' },
            },
        },
    });
    assert.equal(persona.name, '旅人');
    assert.equal(persona.description, '正在旅行的医师');
    assert.doesNotMatch(JSON.stringify(persona), /不应读取/);
});

test('世界书只规范化已激活条目，并限制数量和字符', () => {
    const entries = normalizeWorldInfoEntries([
        { uid: 1, comment: '老板档案', key: ['老板'], content: '经营街角酒馆' },
        { uid: 2, comment: '空条目', content: '' },
        { uid: 3, comment: '第二条', content: 'x'.repeat(100) },
    ], { maxEntries: 1, maxChars: 100 });
    assert.equal(entries.length, 1);
    assert.equal(entries[0].title, '老板档案');
    assert.equal(entries[0].content, '经营街角酒馆');
});

test('判定资料同时包含角色卡、用户人设、NPC 档案和已激活世界书', () => {
    const messages = buildJudgeMessages({
        turnId: 't1',
        recentMessages: [{ name: '老板', text: '老板收走酒杯。' }],
        candidates: [{ characterId: 'A.png', characterName: '甲', profile: '角色卡事实' }],
        currentStates: { 'npc:老板': { characterKind: 'npc', profile: '手动 NPC 档案' } },
        trackNarrativeNpcs: true,
        userPersona: { name: '旅人', description: '用户人设事实' },
        activatedWorldInfoEntries: [{ title: '老板档案', content: '世界书事实' }],
    });
    assert.match(messages[1].content, /角色卡事实/);
    assert.match(messages[1].content, /用户人设事实/);
    assert.match(messages[1].content, /手动 NPC 档案/);
    assert.match(messages[1].content, /世界书事实/);
    assert.match(messages[0].content, /不直接等于本轮情绪变化/);
});
