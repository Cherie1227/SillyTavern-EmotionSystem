import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAppraisal, parseAppraisalJson } from '../core/schema.js';

const valid = {
    turnId: 'turn-1',
    storyTimeAdvanceMinutes: 0,
    sceneTransition: false,
    characters: [{
        characterId: 'A',
        characterName: '角色 A',
        eventId: 'event-1',
        appraisal: {},
        padDelta: { P: 0, A: 0, D: 0 },
        stressDelta: 0,
        fatigueDelta: 0,
        emotionUpdates: [{ emotionId: 'jealousy', S: 25, R: 0 }],
        releaseUpdates: [],
    }],
};

test('可解析 Markdown JSON 代码块', () => {
    const parsed = parseAppraisalJson(`\`\`\`json\n${JSON.stringify(valid)}\n\`\`\``);
    assert.equal(parsed.turnId, 'turn-1');
});

test('本地归一化限制数值并过滤未知情绪', () => {
    const input = structuredClone(valid);
    input.characters[0].emotionUpdates[0].cause = input.turnId;
    input.characters[0].padDelta.P = 99;
    input.characters[0].stressDelta = 'not-a-number';
    input.characters[0].emotionUpdates.push({ emotionId: 'made-up-emotion', S: 100 });
    const result = normalizeAppraisal(input, { allowedCharacterIds: ['A'] });
    assert.equal(result.characters[0].padDelta.P, 1);
    assert.equal(result.characters[0].stressDelta, 0);
    assert.equal(result.characters[0].emotionUpdates.length, 1);
});

test('拒绝候选范围外角色、重复角色和损坏 JSON', () => {
    assert.throws(() => normalizeAppraisal(valid, { allowedCharacterIds: ['B'] }), /候选范围外/);
    const duplicate = { ...valid, characters: [valid.characters[0], valid.characters[0]] };
    assert.throws(() => normalizeAppraisal(duplicate), /重复返回角色/);
    assert.throws(() => parseAppraisalJson('not-json'), /无法解析/);
});

function npcInput(id = 'npc:酒馆老板', name = '酒馆老板') {
    const input = structuredClone(valid);
    Object.assign(input.characters[0], { characterId: id, characterName: name, characterKind: 'npc' });
    return input;
}

test('允许正文 NPC 并拒绝玩家名、错误 ID 和未登记的普通角色', () => {
    const options = {
        allowedCharacterIds: [],
        knownCharacters: [],
        allowNarrativeNpcs: true,
        excludedCharacterNames: ['旅人'],
    };
    const result = normalizeAppraisal(npcInput(), options);
    assert.equal(result.characters[0].characterId, 'npc:酒馆老板');
    assert.equal(result.characters[0].characterKind, 'npc');
    assert.throws(() => normalizeAppraisal(npcInput('npc:旅人', '旅人'), options), /玩家/);
    assert.throws(() => normalizeAppraisal(npcInput('wrong-id', '酒馆老板'), options), /候选范围外|规范名称/);
    const unknownCard = npcInput('unregistered.png', '未登记角色');
    unknownCard.characters[0].characterKind = 'card';
    assert.throws(() => normalizeAppraisal(unknownCard, options), /候选范围外/);
    assert.throws(() => normalizeAppraisal(npcInput(), { ...options, allowNarrativeNpcs: false }), /候选范围外/);
});

test('同名角色卡优先于 NPC，已有 NPC 可跨轮更新且不能重复', () => {
    const knownCharacters = [{ characterId: 'boss.png', characterName: '酒馆老板', characterKind: 'card' }];
    const result = normalizeAppraisal(npcInput(), {
        allowedCharacterIds: ['boss.png'], knownCharacters, allowNarrativeNpcs: true,
    });
    assert.equal(result.characters[0].characterId, 'boss.png');
    assert.equal(result.characters[0].characterKind, 'card');

    const existing = [{ characterId: 'npc:酒馆老板', characterName: '酒馆老板', characterKind: 'npc' }];
    const options = { allowedCharacterIds: ['npc:酒馆老板'], knownCharacters: existing, allowNarrativeNpcs: true };
    assert.equal(normalizeAppraisal(npcInput(), options).characters[0].characterKind, 'npc');
    assert.throws(() => normalizeAppraisal({ ...npcInput(), characters: [npcInput().characters[0], npcInput().characters[0]] }, options), /重复返回角色/);
});

test('本轮新 NPC 数量受限', () => {
    const input = npcInput();
    const second = structuredClone(input.characters[0]);
    Object.assign(second, { characterId: 'npc:医生', characterName: '医生', eventId: 'event-2' });
    input.characters.push(second);
    assert.throws(() => normalizeAppraisal(input, {
        allowedCharacterIds: [], knownCharacters: [], allowNarrativeNpcs: true, maxNewNpcs: 1,
    }), /超过 1 名上限/);
});
