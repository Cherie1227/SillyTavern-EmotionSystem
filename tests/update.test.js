import test from 'node:test';
import assert from 'node:assert/strict';
import { EMOTION_DEFINITIONS } from '../core/constants.js';
import { createChatState } from '../core/state.js';
import {
    applyAppraisal,
    decayEmotion,
    repair,
    restoreLatestSnapshot,
    settleRelease,
    stimulate,
} from '../core/update.js';

function characterUpdate(characterId, eventId, emotionUpdates = [], extras = {}) {
    return {
        characterId,
        characterName: extras.characterName || characterId,
        eventId,
        appraisal: {},
        padDelta: extras.padDelta || { P: 0, A: 0, D: 0 },
        stressDelta: extras.stressDelta || 0,
        fatigueDelta: extras.fatigueDelta || 0,
        emotionUpdates: emotionUpdates.map((item) => ({
            S: 0,
            R: 0,
            cause: '测试事件',
            rootId: 'root-1',
            importantUnresolved: false,
            ...item,
        })),
        releaseUpdates: extras.releaseUpdates || [],
    };
}

function appraisal(turnId, characters, extras = {}) {
    return {
        turnId,
        storyTimeAdvanceMinutes: extras.storyTimeAdvanceMinutes || 0,
        sceneTransition: extras.sceneTransition || false,
        characters,
    };
}

test('固定目录恰好包含 29 条且 ID 唯一', () => {
    assert.equal(EMOTION_DEFINITIONS.length, 29);
    assert.equal(new Set(EMOTION_DEFINITIONS.map((item) => item.id)).size, 29);
});

test('增长与修复保持非线性锚点', () => {
    assert.equal(stimulate(8, 10), 14);
    assert.equal(stimulate(92, 10), 100);
    assert.equal(stimulate(99.4, 1), 100);
    assert.equal(repair(20, 20), 0);
    assert.equal(repair(92, 20), 84);
});

test('时间衰减连续地靠近日留下限，不低于下限', () => {
    const result = decayEmotion(92, 4320, 20);
    const halfway = decayEmotion(92, 2160, 20);
    assert.ok(result > 20 && result < halfway);
    assert.ok(Math.abs(result - decayEmotion(halfway, 2160, 20)) < 1e-8);
    assert.equal(decayEmotion(20, 99999, 20), 20);
    assert.equal(decayEmotion(92, 0, 20), 92);
});

test('同一 turn 与同一根事件不会重复结算', () => {
    const first = applyAppraisal(
        createChatState(),
        appraisal('turn-1', [characterUpdate('A', 'event-1', [{ emotionId: 'jealousy', S: 25 }])]),
        { appliedAt: '2026-01-01T00:00:00Z' },
    );
    assert.equal(first.state.characters.A.emotions.jealousy.value, 15);

    const duplicateTurn = applyAppraisal(first.state, appraisal('turn-1', [characterUpdate('A', 'event-1', [{ emotionId: 'jealousy', S: 25 }])]));
    assert.equal(duplicateTurn.applied, false);
    assert.equal(duplicateTurn.state.characters.A.emotions.jealousy.value, 15);

    const duplicateEvent = applyAppraisal(first.state, appraisal('turn-2', [characterUpdate('A', 'event-1', [{ emotionId: 'jealousy', S: 25 }])]));
    assert.equal(duplicateEvent.state.characters.A.emotions.jealousy.value, 15);
    assert.deepEqual(duplicateEvent.appliedCharacterIds, []);
});

test('多角色状态独立，正负情绪可以共存', () => {
    const result = applyAppraisal(
        createChatState(),
        appraisal('turn-1', [
            characterUpdate('A', 'event-A', [{ emotionId: 'jealousy', S: 50 }, { emotionId: 'security', S: 50 }]),
            characterUpdate('B', 'event-B', [{ emotionId: 'anger', S: 10 }]),
        ]),
    );
    assert.equal(result.state.characters.A.emotions.jealousy.value, 30);
    assert.equal(result.state.characters.A.emotions.security.value, 30);
    assert.equal(result.state.characters.A.emotions.anger, undefined);
    assert.equal(result.state.characters.B.emotions.anger.value, 6);
    assert.equal(result.state.characters.B.emotions.jealousy, undefined);
});

test('state 型情绪可被削弱，100 也不会机械爆发', () => {
    let state = applyAppraisal(createChatState(), appraisal('t1', [characterUpdate('A', 'e1', [{ emotionId: 'security', S: 100 }])])).state;
    state = applyAppraisal(state, appraisal('t2', [characterUpdate('A', 'e2', [{ emotionId: 'security', S: 75 }])])).state;
    assert.equal(state.characters.A.emotions.security.value, 100);
    assert.equal(state.characters.A.emotions.security.pendingRelease, false);
    state = applyAppraisal(state, appraisal('t3', [characterUpdate('A', 'e3', [{ emotionId: 'security', R: 50 }])])).state;
    assert.equal(state.characters.A.emotions.security.value, 80);
});

test('情绪到顶后可继续结算，起因部分解决时按当前值的 Q 比例留余波', () => {
    let state = applyAppraisal(createChatState(), appraisal('t1', [characterUpdate('A', 'e1', [{ emotionId: 'jealousy', S: 100 }])])).state;
    state = applyAppraisal(state, appraisal('t2', [characterUpdate('A', 'e2', [{ emotionId: 'jealousy', S: 75 }])])).state;
    assert.equal(state.characters.A.emotions.jealousy.value, 100);
    assert.equal(state.characters.A.emotions.jealousy.pendingRelease, false);

    state = applyAppraisal(state, appraisal('t3', [characterUpdate('A', 'e3', [{ emotionId: 'jealousy', S: 10 }])])).state;
    assert.equal(state.characters.A.emotions.jealousy.value, 100);

    state = applyAppraisal(state, appraisal('t4', [characterUpdate('A', 'e4', [], {
        releaseUpdates: [{ emotionId: 'jealousy', rootId: 'root-1', Q: 25, importantUnresolved: true, note: '争吵后只解释了一部分' }],
    })])).state;
    assert.equal(state.characters.A.emotions.jealousy.value, 75);
    assert.equal(state.characters.A.emotions.jealousy.unresolvedFloor, 20);
    assert.equal(state.characters.A.emotions.jealousy.pendingRelease, false);
    assert.equal(state.characters.A.emotions.jealousy.aftershock, true);

    state = applyAppraisal(state, appraisal('t5', [characterUpdate('A', 'e5', [{ emotionId: 'jealousy', S: 10 }])])).state;
    assert.equal(state.characters.A.emotions.jealousy.value, stimulate(75, 10, 0.5));
});

test('完全解决直接归零，释放公式边界正确', () => {
    assert.deepEqual(settleRelease(100, true), { value: 0, floor: 0, aftershock: false });
    assert.deepEqual(settleRelease(0, true), { value: 100, floor: 20, aftershock: false });
    assert.deepEqual(settleRelease(75, true), { value: 25, floor: 20, aftershock: true });
    assert.deepEqual(settleRelease(50, false, 12), { value: 6, floor: 0, aftershock: true });
    assert.deepEqual(settleRelease(50, true, 12), { value: 12, floor: 12, aftershock: true });
});

test('stress 与 fatigue 不会自动生成焦虑，PAD 只按剧情时间衰减', () => {
    let state = applyAppraisal(createChatState(), appraisal('t1', [characterUpdate('A', 'e1', [], {
        stressDelta: 70,
        fatigueDelta: 65,
        padDelta: { P: -0.4, A: 0.8, D: -0.2 },
    })])).state;
    assert.equal(state.characters.A.stress, 70);
    assert.equal(state.characters.A.fatigue, 65);
    assert.equal(state.characters.A.emotions.anxiety, undefined);
    assert.deepEqual(state.characters.A.pad, { P: -0.4, A: 0.8, D: -0.2 });

    state = applyAppraisal(state, appraisal('t2', [characterUpdate('A', 'e2')], { storyTimeAdvanceMinutes: 180 })).state;
    assert.equal(state.characters.A.pad.A, 0.4);
    assert.equal(state.characters.A.stress, 70);
    assert.equal(state.characters.A.fatigue, 65);
});

test('快照可撤销最近一次正文结算', () => {
    const first = applyAppraisal(createChatState(), appraisal('t1', [characterUpdate('A', 'e1', [{ emotionId: 'anger', S: 50 }])]));
    const restored = restoreLatestSnapshot(first.state);
    assert.equal(restored.restored, true);
    assert.equal(restored.state.characters.A, undefined);
    assert.deepEqual(restored.state.processedTurns, []);
    assert.deepEqual(restored.state.eventLog, []);
});
