import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareTurnFrame, settleTurn } from '../src/domain/turn.js';
import { parseJudgeResponse } from '../src/judge/response.js';

const characterId = 'actor';
const player = 'player';
const binding = { rootCategory: '好奇／探知', target: player, polarity: 0 };

function observe({ goal = '查看对方的竞赛排名', action = '', actionQuote = action, fact, quote = fact, status, strength = 55, scope }) {
    const desireQuote = '他想' + goal + '。';
    const text = [desireQuote, action, fact].join('');
    const frame = prepareTurnFrame(undefined, { bootstrapVersion: 1, currentUserId: player, currentUserName: '林禾',
        roles: [{ characterId, name: '卓棠', modules: ['desire'] }],
        current: [{ messageRef: 'm', messageIndex: 6, speakerId: characterId, text }] }, {});
    const row = { ...binding, type: goal, messageRef: 'm', quote: desireQuote,
        ...(action && { response: 'acted', actionImpact: 30, responseEvidence: { messageRef: 'm', quote: actionQuote } }),
        ...(status && { outcome: { status, strength, ...(scope && { scope }), messageRef: 'm', quote } }) };
    const parsed = parseJudgeResponse(JSON.stringify({ desire: { characters: [{ characterId, desires: [row] }] } }), frame);
    const state = settleTurn(undefined, { frame, sections: parsed.sections });
    const actor = state.characters[characterId];
    return { desire: actor.desire.desires[0], approved: parsed.sections.desire.characters[0].desires[0],
        feedback: actor.pendingEmotionFeedback, diagnostics: parsed.diagnostics };
}

test('同一次准备动作被提名为不同强度的失败时，保留外显准备和目标，离线不产生任何结果或下轮失败反馈', () => {
    const action = '他翻开报名册，移到上一届的选手栏，正要点开详细记录。';
    const fact = '值班屏上的参赛者头像显示离线。';
    const expected = observe({ action, fact });
    for (const strength of [42, 60]) {
        const result = observe({ action, fact, status: 'failure', strength });
        assert.equal(result.approved.response, 'acted');
        assert.equal(result.approved.outcome, undefined);
        assert.equal(result.desire.frustration, 0);
        assert.deepEqual(result.desire, expected.desire);
        assert.deepEqual(result.feedback, expected.feedback);
    }
});

test('明确访问结果、状态查询本身与场所或人物是否可用分别核验', () => {
    const cases = [
        ['查看对方的资料', '他看见对方离线了。', 'success', false],
        ['查看离线玩家的资料', '对方的头像变灰了。', 'success', false],
        ['确认她是否在线', '他看到她已经离线。', 'success', true],
        ['查看对方的资料', '对方离线，他点开资料，页面提示“无权访问”。', 'failure', true],
        ['查看对方的资料', '她掉线了，他的购票申请却被驳回。', 'failure', false],
        ['查看对方的资料', '他的购票申请被驳回。', 'failure', false],
        ['查看对方的资料', '她掉线了，他查看资料的申请却被驳回。', 'failure', true],
        ['查看对方的资料', '尽管对方离线，资料页仍显示出了最近十场战绩。', 'success', true],
        ['查看对方的资料', '对方离线，资料只看到了第一页。', 'partial', true],
        ['取回包裹', '驿站已打烊。', 'failure', false],
        ['取回包裹', '驿站已打烊，他未能取回包裹。', 'failure', true],
        ['邀请队长参赛', '队长不在家。', 'failure', false],
        ['邀请队长参赛', '队长明确拒绝了邀请。', 'failure', true],
        ['等到队长来信', '仍未收到回复。', 'failure', false],
        ['等到队长来信', '仍未收到回复。', 'unknown', false],
    ];
    for (const [goal, fact, status, accepted] of cases) {
        const { approved } = observe({ goal, fact, status });
        assert.equal(approved.outcome?.status, accepted ? status : undefined, fact);
    }
});

test('截掉句首的准备或假设也不能让未做的事得到已行动或已成功', () => {
    for (const scope of [undefined, 'step', 'goal']) {
        const action = '他准备点开资料。';
        const fact = '他正打算打开战绩。';
        const { approved } = observe({ action, actionQuote: '点开资料', fact, quote: '打开战绩', status: 'success', scope });
        assert.equal(approved.response, 'none');
        assert.equal(approved.outcome, undefined);
    }
    assert.equal(observe({ fact: '假如资料查询失败，他会再想办法。', quote: '资料查询失败', status: 'failure' }).approved.outcome, undefined);
    assert.equal(observe({ goal: '联系队长', fact: '如果他离线，就联系不上队长。', quote: '联系不上队长', status: 'failure' }).approved.outcome, undefined);
    assert.equal(observe({ fact: '他已经拿到票，打算回家。', status: 'success', goal: '买到戏票' }).approved.outcome?.status, 'success');
});
