import test from 'node:test';
import assert from 'node:assert/strict';
import { buildInjectionPlan } from '../core/injection.js';
import { normalizeAppraisal } from '../core/schema.js';
import { createChatState } from '../core/state.js';
import { applyAppraisal, restoreLatestSnapshot } from '../core/update.js';

function desire(overrides = {}) {
    return {
        operation: 'create',
        desireId: '',
        eventTypes: ['activation'],
        label: '被对方坚定选择',
        target: '对方',
        rootId: '联结／归属',
        successCriteria: '对方明确承认关系并持续维护它',
        cause: '对方明确承诺会选择角色',
        polarity: 'constructive',
        direction: 'approach',
        status: 'active',
        delta: { strength: 75, urgency: 70, frustration: 0 },
        ...overrides,
    };
}

function update(characterId, eventId, desireUpdates = [], emotionUpdates = []) {
    return {
        characterId,
        characterName: characterId,
        characterKind: 'card',
        eventId,
        appraisal: {},
        padDelta: { P: 0, A: 0, D: 0 },
        stressDelta: 0,
        fatigueDelta: 0,
        emotionUpdates,
        releaseUpdates: [],
        desireUpdates,
    };
}

function settle(state, turnId, characters) {
    return applyAppraisal(state, { turnId, storyTimeAdvanceMinutes: 0, sceneTransition: false, characters });
}

function firstDesire(state, characterId = 'A') {
    return Object.values(state.characters[characterId].desires)[0];
}

test('建设性与破坏性欲望独立共存，不会相互抵消或自动生成情绪', () => {
    const result = settle(createChatState(), 't1', [update('A', 'e1', [
        desire(),
        desire({
            label: '让对方不再把关注分给别人', rootId: '占有／排他', polarity: 'destructive',
            successCriteria: '对方主动停止把关注分给其他人', cause: '角色明确要求独占关注',
            delta: { strength: 60, urgency: 80, frustration: 65 },
        }),
    ])]);
    const values = Object.values(result.state.characters.A.desires);
    assert.equal(values.length, 2);
    assert.deepEqual(values.map((item) => item.polarity), ['constructive', 'destructive']);
    assert.equal(values[1].frustration, 65);
    assert.deepEqual(result.state.characters.A.emotions, {});
    assert.deepEqual(result.state.eventLog[0].desireIds, values.map((item) => item.id));
    assert.equal(result.state.eventLog[0].desireChanges.length, 7);
});

test('同一 turn、同一 event 和同一响应重复 ID 不重复累计', () => {
    const first = settle(createChatState(), 't1', [update('A', 'e1', [desire(), desire()])]);
    assert.equal(firstDesire(first.state).strength, 75);
    const duplicateTurn = settle(first.state, 't1', [update('A', 'e1', [desire()])]);
    assert.equal(duplicateTurn.applied, false);
    const duplicateEvent = settle(first.state, 't2', [update('A', 'e1', [desire()])]);
    assert.equal(firstDesire(duplicateEvent.state).strength, 75);
    assert.deepEqual(duplicateEvent.appliedCharacterIds, []);
});

test('更新未知 ID 不会虚构目标，归一化兼容旧响应并过滤非法欲望事件', () => {
    const unknown = settle(createChatState(), 't1', [update('A', 'e1', [desire({ operation: 'update', desireId: 'desire:none' })])]);
    assert.deepEqual(unknown.state.characters.A.desires, {});
    const raw = {
        turnId: 't2', storyTimeAdvanceMinutes: 0, sceneTransition: false,
        characters: [update('A', 'e2', [desire({ eventTypes: ['invalid'], delta: { strength: 999, urgency: -500, frustration: 0 } })])],
    };
    const normalized = normalizeAppraisal(raw, { allowedCharacterIds: ['A'] });
    assert.deepEqual(normalized.characters[0].desireUpdates, []);
    delete raw.characters[0].desireUpdates;
    assert.deepEqual(normalizeAppraisal(raw, { allowedCharacterIds: ['A'] }).characters[0].desireUpdates, []);
});

test('部分满足保留执着；无满足事件或原因不能强行满足，非重估不能放弃', () => {
    let state = settle(createChatState(), 't1', [update('A', 'e1', [desire({ delta: { strength: 80, urgency: 85, frustration: 70 } })])]).state;
    const id = firstDesire(state).id;
    state = settle(state, 't2', [update('A', 'e2', [desire({
        operation: 'update', desireId: id, eventTypes: ['fulfillment'], status: 'active',
        cause: '对方这次公开支持，但尚未承认并持续维护关系',
        delta: { strength: 0, urgency: -40, frustration: -35 },
    })])]).state;
    assert.equal(firstDesire(state).strength, 80);
    assert.equal(firstDesire(state).urgency, 45);
    assert.equal(firstDesire(state).frustration, 35);
    assert.equal(firstDesire(state).status, 'active');

    for (const [turnId, eventTypes, status, cause] of [
        ['t3', ['activation'], 'satisfied', '并未达成条件'],
        ['t4', ['fulfillment'], 'satisfied', ''],
        ['t5', ['blockage'], 'abandoned', '只是暂时无法行动'],
    ]) {
        state = settle(state, turnId, [update('A', `event-${turnId}`, [desire({
            operation: 'update', desireId: id, eventTypes, status, cause, delta: { strength: 0, urgency: 0, frustration: 0 },
        })])]).state;
        assert.equal(firstDesire(state).status, 'active');
    }
});

test('完全满足保留历史并清零当前压力，明确重估可以放弃', () => {
    let state = settle(createChatState(), 't1', [update('A', 'e1', [desire({ delta: { strength: 80, urgency: 85, frustration: 70 } })])]).state;
    const id = firstDesire(state).id;
    state = settle(state, 't2', [update('A', 'e2', [desire({
        operation: 'update', desireId: id, eventTypes: ['fulfillment'], status: 'satisfied',
        cause: '对方明确承认关系并持续以实际行动维护它', delta: { strength: 0, urgency: -20, frustration: -10 },
    })])]).state;
    assert.equal(firstDesire(state).status, 'satisfied');
    assert.equal(firstDesire(state).strength, 80);
    assert.equal(firstDesire(state).urgency, 0);
    assert.equal(firstDesire(state).frustration, 0);
    assert.equal(firstDesire(state).successCriteria, '对方明确承认关系并持续维护它');
    assert.ok(state.eventLog[0].desireChanges.some((change) => change.field === 'status'));

    state = settle(state, 't3', [update('A', 'e3', [desire({
        operation: 'update', desireId: id, eventTypes: ['activation'], status: 'active',
        cause: '对方公开推翻承认，原有目标重新激活', delta: { strength: 0, urgency: 75, frustration: 40 },
    })])]).state;
    assert.equal(firstDesire(state).status, 'active');
    state = settle(state, 't4', [update('A', 'e4', [desire({
        operation: 'update', desireId: id, eventTypes: ['reappraisal'], status: 'abandoned',
        cause: '角色理解代价并明确解除这一目标', delta: { strength: -30, urgency: -20, frustration: 0 },
    })])]).state;
    assert.equal(firstDesire(state).status, 'abandoned');
    assert.equal(firstDesire(state).strength, 50);
});

test('高执着低迫切可潜伏保存，激活只唤醒对应目标', () => {
    let state = settle(createChatState(), 't1', [update('A', 'e1', [desire({
        label: '让家族承认自己的能力', target: '家族', rootId: '认可／地位', status: 'dormant',
        successCriteria: '家族明确承认角色的独立成就', delta: { strength: 90, urgency: 15, frustration: 30 },
    })])]).state;
    const id = firstDesire(state).id;
    state = settle(state, 't2', [update('A', 'e2', [desire({
        operation: 'update', desireId: id, eventTypes: ['activation'], status: 'dormant',
        cause: '家族突然现身并再次否定角色', delta: { strength: 0, urgency: 60, frustration: 15 },
    })])]).state;
    assert.equal(firstDesire(state).status, 'active');
    assert.equal(firstDesire(state).strength, 90);
    assert.equal(firstDesire(state).urgency, 75);
    assert.equal(firstDesire(state).frustration, 45);
});

test('多角色欲望隔离，快照撤销与 Swipe 分支恢复一致', () => {
    let state = settle(createChatState(), 't1', [
        update('A', 'eA1', [desire()]),
        update('B', 'eB1', [desire({ label: '让背叛者痛苦', rootId: '报复／惩罚', polarity: 'destructive' })]),
    ]).state;
    const aId = firstDesire(state).id;
    state = settle(state, 't2', [update('A', 'eA2', [desire({
        operation: 'update', desireId: aId, eventTypes: ['blockage'], delta: { strength: 0, urgency: 10, frustration: 40 },
    })])]).state;
    const restored = restoreLatestSnapshot(state);
    assert.equal(firstDesire(restored.state).frustration, 0);
    assert.equal(firstDesire(restored.state, 'B').polarity, 'destructive');
    assert.equal(restored.state.eventLog.some((event) => event.turnId === 't2'), false);

    const branch = settle(restored.state, 'm2-s1-alternative', [update('A', 'eA3', [desire({
        operation: 'update', desireId: aId, eventTypes: ['commitment'], delta: { strength: 10, urgency: 0, frustration: 0 },
    })])]);
    assert.equal(firstDesire(branch.state).strength, 85);
    assert.equal(firstDesire(restoreLatestSnapshot(branch.state).state).strength, 75);
});

test('欲望可独立触发注入，按当下迫切提示应对并给角色保留具体选择', () => {
    const state = settle(createChatState(), 't1', [update('A', 'e1', [
        desire({ label: '目标一', delta: { strength: 75, urgency: 70, frustration: 55 } }),
        desire({ label: '目标二', rootId: '占有／排他', polarity: 'destructive', delta: { strength: 60, urgency: 80, frustration: 65 } }),
        desire({ label: '目标三', rootId: '报复／惩罚', polarity: 'destructive', delta: { strength: 100, urgency: 30, frustration: 20 } }),
    ])]).state;
    const plan = buildInjectionPlan(state, { maxDesires: 2 });
    assert.match(plan.text, /目标一/);
    assert.match(plan.text, /目标二/);
    assert.doesNotMatch(plan.text, /目标三/);
    assert.match(plan.text, /<决策时机>当前相关场景<\/决策时机>/);
    assert.doesNotMatch(plan.text, /建设性·趋近|破坏性·趋近/);
    assert.match(plan.text, /预期代价、风险与主观成功可能/);
    assert.match(plan.text, /角色性格、价值观、关系与当前认知/);
    assert.doesNotMatch(plan.text, /应该报复|应该挽留|必须冷战/);
    assert.equal(plan.includedCharacters[0].includedDesires.length, 2);
    assert.equal(plan.includedCharacters[0].excludedDesires.length, 1);

    const satisfied = settle(state, 't2', [update('A', 'e2', Object.values(state.characters.A.desires).map((item) => desire({
        operation: 'update', desireId: item.id, eventTypes: ['fulfillment'], status: 'satisfied',
        cause: '满足条件已达成', delta: { strength: 0, urgency: 0, frustration: 0 },
    })))]).state;
    assert.equal(buildInjectionPlan(satisfied).text, '');
});
