import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPanelModel } from '../core/panel.js';
import { createCharacterState, createChatState } from '../core/state.js';
import { applyAppraisal } from '../core/update.js';

test('空聊天显示空面板而不是虚构角色', () => {
    assert.deepEqual(buildPanelModel(createChatState()), { characters: [], selectedCharacterId: '', selected: null });
});

test('面板按角色隔离，默认仅显示激活情绪并可展开全部 26 条', () => {
    const state = createChatState();
    const a = createCharacterState('A', '角色 A');
    a.emotions.sadness = { id: 'sadness', label: '悲伤', value: 30, pendingRelease: false, aftershock: false, cause: '离别' };
    a.emotions.jealousy = { id: 'jealousy', label: '嫉妒', value: 100, pendingRelease: true, aftershock: false, cause: '被忽视' };
    a.pad = { P: -0.3, A: 0.4, D: -0.2 };
    a.stress = 30;
    a.fatigue = 20;
    state.characters.A = a;
    state.characters.B = createCharacterState('B', '角色 B');

    const model = buildPanelModel(state, 'A');
    assert.equal(model.characters.length, 2);
    assert.equal(model.selected.emotions.length, 2);
    assert.equal(model.selected.emotions[0].id, 'jealousy');
    assert.equal(model.selected.emotions[0].weight, '达到对应临界类型');
    assert.equal(model.selected.energy, 80);
    assert.deepEqual(model.selected.pad.map((item) => item.value), [-0.3, 0.4, -0.2]);
    assert.equal(buildPanelModel(state, 'A', { showAll: true }).selected.emotions.length, 26);
    assert.equal(buildPanelModel(state, 'B').selected.emotions.length, 0);
});

test('最近变化包含结算前后数值与原因', () => {
    const result = applyAppraisal(createChatState(), {
        turnId: 't1',
        storyTimeAdvanceMinutes: 0,
        sceneTransition: false,
        characters: [{
            characterId: 'A', characterName: '角色 A', eventId: 'e1', appraisal: {},
            padDelta: { P: 0, A: 0, D: 0 }, stressDelta: 10, fatigueDelta: 0,
            emotionUpdates: [{ emotionId: 'sadness', S: 50, R: 0, cause: '对方离开', rootId: 'goodbye', importantUnresolved: true }],
            releaseUpdates: [],
        }],
    }, { appliedAt: '2026-01-01T00:00:00Z' });
    const event = buildPanelModel(result.state, 'A').selected.recentEvents[0];
    assert.equal(event.changes[0].label, '悲伤');
    assert.equal(event.changes[0].before, 0);
    assert.equal(event.changes[0].after, 30);
    assert.equal(event.changes[0].delta, 30);
    assert.equal(event.changes[0].cause, '对方离开');
});

test('面板区分即时情绪、不同起因、无对象冲动和定向吸引，亲密目标仅存一项', () => {
    const a = createCharacterState('A', '角色 A');
    a.immediateEmotions = [{ emotionId: 'anger', rootId: 'message', cause: '读到回复', value: 59.16798 }];
    a.emotions.anxiety = { roots: [
        { rootId: 'audience', value: 30, cause: '等待反馈' },
        { rootId: 'weather', value: 20, cause: '演出当日的天气预报' },
    ] };
    a.drives = [
        { kind: 'impulse', label: '透口气', target: '', value: 29, cause: '房间闷热' },
        { kind: 'sexualUrge', target: '', value: 37, cause: '本轮明确写到自身感受' },
        { kind: 'attraction', target: '乙', value: 70, cause: '明确持续受到乙吸引' },
    ];
    a.desires.d1 = {
        id: 'd1', label: '亲密关系', target: '乙', polarity: 'constructive', direction: 'approach', status: 'active',
        domains: ['intimacy', 'relationship'], strength: 66, urgencyCue: 'fading', lastOutcome: '双方表达了心意',
    };
    const { selected } = buildPanelModel({ characters: { A: a } }, 'A');
    assert.deepEqual(selected.emotions[0].roots.map((root) => root.cause), ['等待反馈', '演出当日的天气预报']);
    assert.equal(selected.immediateEmotions[0].label, '愤怒');
    assert.equal(selected.immediateEmotions[0].value, 59.17);
    assert.deepEqual(selected.impulses.map((item) => item.label), ['透口气']);
    assert.deepEqual(selected.intimateDrives.map((item) => [item.kind, item.target]), [['attraction', '乙'], ['sexualUrge', '']]);
    assert.equal(selected.desires.length, 1);
    assert.equal(selected.desires[0].id, 'd1');
    assert.deepEqual(selected.desires[0].domainLabels, ['亲密', '关系']);
    assert.equal(selected.desires[0].lastOutcome, '双方表达了心意');
    assert.equal(selected.desires[0].urgencyCue, 'fading');
});
