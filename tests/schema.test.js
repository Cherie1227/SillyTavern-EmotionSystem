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
