import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatState, ensureChatState } from '../core/state.js';
import { applyAppraisal, restoreLatestSnapshot } from '../core/update.js';
import { normalizeAppraisal } from '../core/schema.js';
import { createBackupDownload, parseStateBackup } from '../core/backup.js';

function settle(state, id, updates = [], minutes = 0) {
    const result = normalizeAppraisal({ turnId: id, storyTimeAdvanceMinutes: minutes, characters: updates });
    return applyAppraisal(state, result).state;
}

function person(id, eventId, fields = {}) {
    return { characterId: id, eventId, ...fields };
}

function drive(kind, delta, target = '', label = '') {
    return { kind, label, target, delta, cause: '本轮明确表达了这份感受' };
}

function goal(label, extra = {}) {
    return {
        operation: 'create', label, target: '事项', rootId: '自由／自主',
        cause: '正文表明角色重视这个目标', successCriteria: '取得独立决定权',
        polarity: 'constructive', direction: 'approach', status: 'active',
        eventTypes: ['commitment'], delta: { strength: 70, urgency: 60, frustration: 20 }, ...extra,
    };
}

test('即时冲动、无对象性欲和定向吸引独立计分并跨楼留存', () => {
    const rows = [drive('impulse', 50, '书', '想再读一会儿'), drive('sexualUrge', 60), drive('attraction', 40, '乙')];
    const first = settle(createChatState(), 't1', [person('甲', 'e1', {
        driveUpdates: [...rows, drive('attraction', 40), drive('sexualUrge', 25)],
    }), person('乙', 'e1-b', { padDelta: { A: 1 }, stressDelta: 60 })]);
    assert.deepEqual(first.characters.甲.drives.map((d) => [d.kind, d.target, d.value]),
        [['impulse', '书', 50], ['sexualUrge', '', 60], ['attraction', '乙', 40]]);
    assert.deepEqual(first.characters.乙.drives, []);
    assert.equal(Object.keys(first.characters.甲.desires).length, 0);
    const next = settle(first, 't2', [person('甲', 'e2', { driveUpdates: [drive('impulse', 50, '书', '想再读一会儿')] })]);
    assert.equal(next.characters.甲.drives[0].value, 75);
    const later = settle(next, 't3', [], 60);
    assert.deepEqual(later.characters.甲.drives.map((d) => d.value), [37.5, 30, 40]);
    assert.deepEqual(later.characters.甲.drives.map((d) => d.lastChangedTurn), ['t2', 't1', 't1']);
    assert.deepEqual(restoreLatestSnapshot(later).state.characters.甲.drives, next.characters.甲.drives);
    assert.deepEqual(parseStateBackup(createBackupDownload(later).content).characters.甲.drives, later.characters.甲.drives);
    assert.deepEqual(settle(later, 't3', [], 60).characters.甲.drives, later.characters.甲.drives);
});

test('线索消失的迫切回落，持续期限、执着和受挫保留', () => {
    const first = settle(createChatState(), 't1', [person('甲', 'e1', { desireUpdates: [
        goal('自由安排工作', { urgencyCue: 'ongoing', domains: ['relationship', 'work', 'invalid', 'work'] }),
        goal('尝试一种体验', { urgencyCue: 'fading', domains: ['experience', 'intimacy'] }),
    ] })]);
    const next = settle(first, 't2', [], 120);
    const [deadline, fading] = Object.values(next.characters.甲.desires);
    assert.deepEqual([deadline.urgency, fading.urgency, fading.strength, fading.frustration], [60, 15, 70, 20]);
    assert.deepEqual(deadline.domains, ['relationship', 'work']);
    assert.deepEqual(fading.domains, ['experience', 'intimacy']);
    assert.equal(next.characters.甲.drives.length, 0);
    const legacy = structuredClone(first);
    for (const desire of Object.values(legacy.characters.甲.desires)) delete desire.urgencyCue;
    assert.equal(Object.values(settle(legacy, 'old', [], 120).characters.甲.desires)[1].urgency, 60);
});

test('同根事件仅复述同一即时欲求不再增益，新证据可以重新激活', () => {
    const cue = drive('impulse', 50, '书', '想再读一会儿');
    const first = settle(createChatState(), 't1', [person('甲', 'e1', { driveUpdates: [cue] })]);
    const replay = settle(first, 't2', [person('甲', 'e1', { driveUpdates: [cue] })]);
    assert.equal(replay.characters.甲.drives[0].value, 50);
    const recalled = settle(replay, 't3', [person('甲', 'e1', {
        driveUpdates: [{ ...cue, cause: '角色当下再次明确表达该欲求' }],
    })]);
    assert.equal(recalled.characters.甲.drives[0].value, 75);
});

test('短时冲动关联已有目标时只更新同一 ID 的迫切，拒绝重计和无关证据', () => {
    const initial = settle(createChatState(), 't1', [person('甲', 'e1', { desireUpdates: [goal('自由安排工作')] })]);
    const id = Object.keys(initial.characters.甲.desires)[0];
    const linked = { ...drive('impulse', 10, '事项', '自由安排工作'), desireId: id };
    const next = settle(initial, 't2', [person('甲', 'e2', {
        driveUpdates: [linked, linked, { ...linked, desireId: '不存在' }, { ...drive('attraction', 50, '乙'), cause: '' }],
    })]);
    assert.equal(next.characters.甲.desires[id].urgency, 64);
    assert.deepEqual(next.characters.甲.drives, []);
    const after = settle(next, 't3', [person('甲', 'e3', {
        desireUpdates: [goal('自由安排工作', { operation: 'update', desireId: id, eventTypes: ['activation'], delta: { urgency: 8 } })],
        driveUpdates: [linked, { ...linked, desireId: '' }],
    })]);
    assert.equal(after.characters.甲.desires[id].urgency, 72);
    assert.deepEqual(after.characters.甲.drives, []);
    const repeated = settle(after, 't4', [person('甲', 'e3', { driveUpdates: [{ ...linked, desireId: '' }, drive('attraction', 50, '乙')] })]);
    assert.equal(repeated.characters.甲.desires[id].urgency, 72);
    assert.deepEqual(repeated.characters.甲.drives, []);
});

test('长期对话超过一百个欲望后新目标不会在保存或载入时消失', () => {
    const desireUpdates = Array.from({ length: 101 }, (_, index) => goal(`目标 ${index}`));
    const state = settle(createChatState(), 't1', [person('甲', 'e1', { desireUpdates })]);
    assert.equal(Object.keys(ensureChatState(state).characters.甲.desires).length, 101);
    assert.equal(Object.keys(parseStateBackup(createBackupDownload(state).content).characters.甲.desires).length, 101);
});

test('百分比按当下余量及强度结算，旧点数协议仍按直接增减', () => {
    let state = settle(createChatState(), 't0', [person('甲', 'e0', { desireUpdates: [goal('独立完成设计')] })]);
    const id = Object.keys(state.characters.甲.desires)[0];
    const tick = (n, delta, mode) => {
        const item = goal('', { operation: 'update', desireId: id, delta, ...(mode ? { deltaMode: mode } : {}) });
        state = settle(state, 't' + n, [person('甲', 'e' + n, { desireUpdates: [item] })]);
        const { strength, urgency, frustration } = state.characters.甲.desires[id];
        return [strength, urgency, frustration];
    };
    assert.deepEqual(tick(1, { strength: 50, urgency: -50, frustration: 50 }, 'relative'), [85, 30, 60]);
    assert.deepEqual(tick(2, { strength: 50, urgency: -50, frustration: 50 }, 'relative'), [92.5, 15, 80]);
    assert.deepEqual(tick(3, { strength: 5, urgency: -5, frustration: -10 }), [97.5, 10, 70]);
    assert.deepEqual(tick(4, { strength: -1, urgency: 1 }, 'points'), [96.5, 11, 70]);
    assert.deepEqual(tick(5, { strength: 200, urgency: -200, frustration: -99.99 }, 'relative'), [100, 0, 0]);
    assert.deepEqual(tick(6, { strength: 50, urgency: -50, frustration: 0.75 }, 'relative'), [100, 0, 0.75]);
    assert.deepEqual(tick(7, { strength: -100, urgency: 100, frustration: -100 }, 'relative'), [0, 100, 0]);
});

test('行动尝试和目标的实际结果分别判定，后续普通刺激保留最近进展', () => {
    const first = settle(createChatState(), 't1', [person('甲', 'e1', { desireUpdates: [goal('希望有独立决定权')] })]);
    const id = Object.keys(first.characters.甲.desires)[0];
    const result = (observedOutcome, status) => goal('', {
        operation: 'update', desireId: id, eventTypes: ['fulfillment'], status,
        cause: '角色提出了请求', observedOutcome, delta: { urgency: -20 },
    });
    const attempt = settle(first, 't2', [person('甲', 'e2', { desireUpdates: [result('', 'satisfied')] })]);
    assert.equal(attempt.characters.甲.desires[id].status, 'active');
    assert.equal(attempt.characters.甲.desires[id].urgency, 60);
    const progress = settle(attempt, 't3', [person('甲', 'e3', { desireUpdates: [result('获得部分权限', 'active')] })]);
    const cue = settle(progress, 't4', [person('甲', 'e4', { desireUpdates: [goal('', {
        operation: 'update', desireId: id, cause: '新线索', eventTypes: ['activation'], observedOutcome: '', delta: { urgency: 2 },
    })] })]);
    assert.equal(cue.characters.甲.desires[id].lastOutcome, '获得部分权限');
    const achieved = settle(cue, 't5', [person('甲', 'e5', { desireUpdates: [
        { ...result('正式取得独立决定权', 'satisfied'), eventTypes: ['activation', 'fulfillment'] },
    ] })]);
    assert.equal(achieved.characters.甲.desires[id].lastOutcome, '正式取得独立决定权');
    assert.equal(achieved.characters.甲.desires[id].status, 'satisfied');
    const unrelated = settle(achieved, 't6', [person('甲', 'e6', { desireUpdates: [goal('', {
        operation: 'update', desireId: id, eventTypes: ['blockage'], delta: { urgency: 25, frustration: 40 },
    })] })]);
    assert.equal(unrelated.characters.甲.desires[id].status, 'satisfied');
    assert.equal(unrelated.characters.甲.desires[id].urgency, 0);
});
