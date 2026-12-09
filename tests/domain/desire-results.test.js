import assert from 'node:assert/strict';
import test from 'node:test';
import { createDesire } from '../../src/domain/desire/records.js';
import { reduceRelationshipTurn } from '../../src/domain/relationship/index.js';
import { prepareTurnFrame, settleTurn } from '../../src/domain/turn.js';
import { parseJudgeResponse } from '../../src/judge/response.js';

const actor = 'chen', player = 'lin', goal = '查看对方的游戏实力';
const role = { characterId: actor, name: '陈序', modules: ['desire', 'emotion', 'relationship'] };
const record = createDesire(actor, { type: goal, goalOrigin: 'first', goalCriterion: { quote: goal },
    quote: goal, rootCategory: '求证', polarity: 0, target: player });
const scores = { liking: 32, trust: 24, respect: 28, attachment: 12, tension: 9, resentment: 4 };
const relationship = reduceRelationshipTurn(undefined, { characterId: actor, currentUserId: player, targetId: player,
    relationshipInputVersion: 2, turnId: 'before', effects: [], baselines: Object.entries(scores).map(([field, value]) =>
        ({ field, value, source: 'card', materialIndex: 0, evidenceId: 'prior-' + field, quote: '已有关系资料。' })) });
const seed = { characters: { [actor]: { characterId: actor, relationshipState: relationship.state,
    desire: { desires: [{ ...record, drive: 60, urgency: 40 }] } } }, currentUserId: player };
const read = state => state.characters[actor].desire.desires[0];

function floor(previous, ref, body, { status, actionQuote, resultQuote = body, old = false, strength = 50, additionalConsequence } = {}) {
    const at = quote => ({ messageRef: ref, quote });
    const frame = prepareTurnFrame(previous, { bootstrapVersion: 1, roles: [role], currentUserId: player, currentUserName: '林澄',
        current: [{ messageRef: ref, speakerId: actor, speaker: role.name, text: body }] }, {});
    if (old) delete frame.desireTimingVersion;
    const observations = status || actionQuote ? [{ id: record.id, goalMatch: { goal, ...at(body) },
        ...(status && { outcome: { status, strength, ...at(resultQuote), ...(additionalConsequence && { additionalConsequence }) } }),
        ...(actionQuote && { response: 'acted', actionImpact: 50, responseEvidence: at(actionQuote) }),
    }] : [];
    const raw = { desire: { characters: [{ characterId: actor, desires: observations }] } };
    const parsed = parseJudgeResponse(JSON.stringify(raw), frame);
    const input = { frame, sections: parsed.sections, failedSections: parsed.failedSections };
    return { parsed, input, state: settleTurn(previous, input) };
}

test('重复述说同一次受阻不再抬高挫败度，十次独立的弱失败与强失败按剩余空间增长', () => {
    const request = '陈序提交查看对方的游戏实力的申请。';
    const blocked = '查看对方的游戏实力的申请被驳回。';
    const other = '系统还冻结了查看对方的游戏实力的权限；查看资料失败。';
    const fail = (state, ref, strength = 10) => floor(state, ref, request + blocked,
        { status:'failure', strength, actionQuote: request, resultQuote: blocked }).state;
    const first = fail(seed, 'first');
    assert.equal(read(first).frustration, 3);
    const repeated = floor(first, 'again', blocked, { status:'failure', strength:10 }).state;
    assert.equal(read(repeated).frustration, 3);
    const newLoss = floor(first, 'newloss', other, { status:'failure', strength:70,
        additionalConsequence: { priorQuote:'申请被驳回', changeQuote:'冻结了查看对方的游戏实力的权限', reason:'冻结访问权限是新的持久损失。' } }).state;
    assert.ok(read(newLoss).frustration > 3);
    function ten(strength) {
        let state = seed;
        for (let i = 0; i < 10; i++) state = fail(state, 'attempt-' + i, strength);
        return read(state).frustration;
    }
    assert.ok(ten(10) > 25 && ten(10) < 27);
    assert.ok(ten(80) > 85 && ten(80) < 90);
    assert.equal(ten(0), 0);
    assert.deepEqual(first.characters[actor].relationship.fields, scores);
});

test('无关动作、其他目标的失败和离线状态都不能给查游戏实力记结果', () => {
    for (const [text, statuses] of [
        ['陈序合上杯盖。', ['unknown', 'partial', 'failure']],
        ['陈序没能合上杯盖。', ['failure']],
        ['他只拿到一半餐具。', ['partial']],
        ['对方的头像显示离线。', ['unknown', 'partial', 'failure']],
        ['陈序想着也许下次能查看对方的游戏实力。', ['failure', 'partial']],
    ]) {
        const control = floor(seed, 'scene', text).state.characters[actor];
        assert.deepEqual(control.relationship.fields, scores);
        for (const status of statuses) {
            const { state, parsed } = floor(seed, 'scene', text, { status });
            assert.ok(parsed.diagnostics.some(d => d.code === 'unobserved-desire-outcome'), text + status);
            assert.equal(parsed.sections.desire?.characters[0]?.desires[0]?.outcome, undefined);
            const character = state.characters[actor];
            assert.deepEqual(character.desire, control.desire, text + status);
            assert.deepEqual(character.pendingEmotionFeedback, control.pendingEmotionFeedback);
            assert.deepEqual(character.relationshipState, control.relationshipState);
            assert.deepEqual(character.relationship, control.relationship);
        }
    }
});

test('已尝试而结果尚未确定时只保留本楼观察；真实的失败、部分和行动继续独立结算', () => {
    const action = '陈序打开资料开始查看对方的游戏实力。';
    const uncertain = '游戏实力的查询结果不明。';
    const partial = '陈序查看对方的游戏实力，只查到一部分。';
    const failure = '陈序点开资料，系统提示权限不足，无法查看对方的游戏实力。';
    const attempt = floor(seed, 'query', action + uncertain, { actionQuote: action }).state;
    const { parsed, state, input } = floor(seed, 'query', action + uncertain, { status: 'unknown', actionQuote: action, resultQuote: uncertain });
    assert.equal(parsed.sections.desire.characters[0].desires[0].outcome.status, 'unknown');
    assert.deepEqual(state.characters[actor], attempt.characters[actor]);
    assert.deepEqual(state.characters[actor].pendingEmotionFeedback, []);
    assert.equal(read(state).motivation.response, 'acted');
    assert.deepEqual(settleTurn(seed, JSON.parse(JSON.stringify(input))), state);
    for (const [status, text, frustration, urgency] of [
        ['failure', failure, 15, 50], ['partial', partial, 5.5, 40],
    ]) {
        const outcome = floor(seed, 'effect', text, { status }).state;
        const desire = read(outcome);
        assert.equal(desire.motivation.lastOutcomeStatus, status);
        assert.deepEqual([desire.drive, desire.frustration, desire.urgency], [60, frustration, urgency]);
        assert.deepEqual(outcome.characters[actor].pendingEmotionFeedback, []);
        const next = floor(outcome, 'later', uncertain, { status: 'unknown' }).state;
        const control = floor(outcome, 'later', uncertain).state;
        assert.deepEqual(next.characters[actor], control.characters[actor]);
        assert.deepEqual(next.characters[actor].relationship, state.characters[actor].relationship);
        assert.equal(read(next).motivation.lastOutcomeStatus, status);
    }
    // When the author describes an observable result in their own terms, two cited facts can support it.
    const resultQuote = '游戏实力报告的后二页仍只是空框。';
    const documented = floor(seed, 'custom', action + resultQuote, { status: 'partial', actionQuote: action, resultQuote });
    assert.equal(read(documented.state).motivation.lastOutcomeStatus, 'partial');
});

test('冻结的旧帧仍按旧规则重放，下一楼的未知不会再次加分或覆盖决定', () => {
    const body = '陈序合上杯盖。';
    const { input, state } = floor(seed, 'legacy', body, { status: 'unknown', old: true });
    assert.equal(read(state).frustration, 5.5);
    assert.deepEqual(settleTurn(seed, JSON.parse(JSON.stringify(input))), state);
    const uncertain = '游戏实力的查询结果仍不明朗。';
    const updated = floor(JSON.parse(JSON.stringify(state)), 'next', uncertain, { status: 'unknown' }).state;
    const control = floor(state, 'next', uncertain).state;
    assert.deepEqual(updated.characters[actor], control.characters[actor]);
    assert.equal(read(updated).frustration, 5.5);
});
