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

function floor(previous, ref, body, { status, actionQuote, resultQuote = body, old = false } = {}) {
    const at = quote => ({ messageRef: ref, quote });
    const frame = prepareTurnFrame(previous, { bootstrapVersion: 1, roles: [role], currentUserId: player, currentUserName: '林澄',
        current: [{ messageRef: ref, speakerId: actor, speaker: role.name, text: body }] }, {});
    if (old) delete frame.desireTimingVersion;
    const observations = status || actionQuote ? [{ id: record.id, goalMatch: { goal, ...at(body) },
        ...(status && { outcome: { status, strength: 50, ...at(resultQuote) } }),
        ...(actionQuote && { response: 'acted', actionImpact: 50, responseEvidence: at(actionQuote) }),
    }] : [];
    const raw = { desire: { characters: [{ characterId: actor, desires: observations }] } };
    const parsed = parseJudgeResponse(JSON.stringify(raw), frame);
    const input = { frame, sections: parsed.sections, failedSections: parsed.failedSections };
    return { parsed, input, state: settleTurn(previous, input) };
}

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
    assert.deepEqual(state.characters[actor].pendingEmotionFeedback.map(e => e.rootId), ['hope']);
    assert.equal(read(state).motivation.response, 'acted');
    assert.deepEqual(settleTurn(seed, JSON.parse(JSON.stringify(input))), state);
    for (const [status, text, frustration, urgency, roots] of [
        ['failure', failure, 15, 50, ['anxiety']], ['partial', partial, 5.5, 40, []],
    ]) {
        const outcome = floor(seed, 'effect', text, { status }).state;
        const desire = read(outcome);
        assert.equal(desire.motivation.lastOutcomeStatus, status);
        assert.deepEqual([desire.drive, desire.frustration, desire.urgency], [60, frustration, urgency]);
        assert.deepEqual(outcome.characters[actor].pendingEmotionFeedback.map(e => e.rootId), roots);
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
