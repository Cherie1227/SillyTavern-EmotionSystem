import test from 'node:test';
import assert from 'node:assert/strict';
import { createCharacterState, createChatState, ensureChatState } from '../core/state.js';
import { applyAppraisal } from '../core/update.js';
import { buildPanelModel } from '../core/panel.js';

test('NPC 情绪跨轮累计、持久化，手动档案不会被判定覆盖', () => {
    const initial = createChatState();
    const manual = createCharacterState('npc:老板', '老板', 'npc');
    manual.profile = '经营街角酒馆，重视承诺';
    manual.profileSource = 'manual';
    initial.characters[manual.characterId] = manual;
    const update = (turnId, eventId, value) => ({
        turnId, storyTimeAdvanceMinutes: 0, sceneTransition: false,
        characters: [{
            characterId: 'npc:老板', characterName: '老板', characterKind: 'npc', eventId, appraisal: {},
            padDelta: { P: 0, A: 0, D: 0 }, stressDelta: 0, fatigueDelta: 0,
            emotionUpdates: [{ emotionId: 'anger', S: value, R: 0, cause: '被失约', rootId: 'promise', importantUnresolved: false }],
            releaseUpdates: [],
        }],
    });
    const first = applyAppraisal(initial, update('t1', 'e1', 50), { appliedAt: '2026-01-01T00:00:00Z' }).state;
    const second = applyAppraisal(first, update('t2', 'e2', 50), { appliedAt: '2026-01-01T00:01:00Z' }).state;
    const restored = ensureChatState(JSON.parse(JSON.stringify(second)));
    assert.equal(first.characters['npc:老板'].emotions.anger.value, 30);
    assert.equal(restored.characters['npc:老板'].emotions.anger.value, 70);
    assert.equal(restored.characters['npc:老板'].profile, '经营街角酒馆，重视承诺');
    assert.equal(restored.characters['npc:老板'].profileSource, 'manual');
    assert.equal(buildPanelModel(restored, 'npc:老板').selected.characterKind, 'npc');
});
