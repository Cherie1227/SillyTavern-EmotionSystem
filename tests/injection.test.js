import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatState } from '../core/state.js';
import { applyAppraisal } from '../core/update.js';
import { buildInjection } from '../core/injection.js';

function stateWithEmotions() {
    return applyAppraisal(createChatState(), {
        turnId: 'turn-1',
        storyTimeAdvanceMinutes: 0,
        sceneTransition: false,
        characters: [{
            characterId: 'A',
            characterName: '角色 A',
            eventId: 'event-1',
            appraisal: {},
            padDelta: { P: -0.4, A: 0.8, D: -0.2 },
            stressDelta: 70,
            fatigueDelta: 65,
            emotionUpdates: [
                { emotionId: 'jealousy', S: 100, R: 0, cause: '测试', rootId: 'r1', importantUnresolved: true },
                { emotionId: 'security', S: 100, R: 0, cause: '测试', rootId: 'r2', importantUnresolved: false },
            ],
            releaseUpdates: [],
        }],
    }, { appliedAt: '2026-01-01T00:00:00Z' }).state;
}

test('注入包含状态语义，不包含具体行为命令', () => {
    const prompt = buildInjection(stateWithEmotions());
    assert.match(prompt, /角色 A/);
    assert.match(prompt, /<身心状态>[^<]*压力[^<]*强烈/);
    assert.match(prompt, /<身心状态>[^<]*疲惫[^<]*强烈/);
    assert.match(prompt, /<情绪[^>]*名称="嫉妒"[^>]*延续="明确"/);
    assert.match(prompt, /<情绪[^>]*名称="安心"[^>]*延续="明确"/);
    assert.equal((prompt.match(/<情绪 /g) || []).length, 2);
    assert.match(prompt, /可共存/);
    assert.doesNotMatch(prompt, /摔门|冷战|哭泣|停下休息/);
});

test('空状态不注入，输出长度受限', () => {
    assert.equal(buildInjection(createChatState()), '');
    const prompt = buildInjection(stateWithEmotions(), { maxChars: 300 });
    assert.ok(prompt.length <= 300);
});
