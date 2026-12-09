import assert from 'node:assert/strict';
import test from 'node:test';
import { createDesire } from '../src/domain/desire/records.js';
import { prepareTurnFrame, settleTurn } from '../src/domain/turn.js';
import { parseJudgeResponse } from '../src/judge/response.js';

const actor = 'mei', player = 'qing', goal = '查出真相';
const role = { characterId: actor, name: '梅离', modules: ['desire'] };
const prior = '梅离约好黄昏到图书馆拿手稿。';
const base = createDesire(actor, { type: goal, rootCategory: '求证', target: player, polarity: 0,
    goalOrigin: 'first', goalCriterion: { quote: goal }, quote: goal });
const seed = { currentUserId: player, characters: { [actor]: { desire: { desires: [{ ...base, drive: 80, urgency: 40,
    motivation: { response: 'deferred', lastActionEvidence: 'old', lastAction: { quote: prior, messageRef: 'old',
        plan: { mode: 'single', conditions: [{ kind: 'fact', quote: '馆员到场', status: 'pending' }] } } } }] } } } };

const e = quote => ({ messageRef: 'current', quote });
function read(text, changes, speakerId = actor) {
    const frame = prepareTurnFrame(seed, { bootstrapVersion: 1, desireOpportunityPlanVersion: 1, roles: [role],
        knownTargets: [{ characterId: 'ru', name: '茹望' }], currentUserId: player, currentUserName: '青澄',
        current: [{ messageRef: 'current', text, speakerId, isUser: speakerId === player }] }, {});
    const raw = { desire: { characters: [{ characterId: actor, desires: [{ id: base.id, goalMatch: { goal, ...e(text) }, ...changes }] }] } };
    const parsed = parseJudgeResponse(JSON.stringify(raw), frame);
    const next = settleTurn(seed, { frame, sections: parsed.sections });
    return next.characters[actor].desire.desires[0];
}
function basis(scope, subjectQuote, decisionQuote, priorQuote = goal) {
    return { scope, actuality: 'asserted', actorId: actor, subjectQuote, decisionQuote, priorQuote,
        reason: '人物表明了对这一具体事项作出的决定。' };
}

test('01 永久放弃整项目标可以没有放弃词；暂缓、否定和错误归属保留它', () => {
    const statement = '查出真相这件事，到此为止。';
    const event = basis('wholeGoal', goal, '到此为止');
    const decide = (body, decisionBasis) => read(body, { abandon: { ...e(body), decisionBasis } }).lifecycle;
    assert.equal(decide(statement, event), 'abandoned');
    assert.equal(decide('查出真相这件事，今天先到此为止。', event), 'active');
    assert.equal(decide('查出真相这件事，茹望决定到此为止。', event), 'active');
    assert.equal(decide('梅离明确决定放弃查出真相。', { ...event, actuality: 'hypothetical' }), 'active');
    assert.equal(decide(statement, { ...event, scope: 'thisAction' }), 'active');
});

test('02 撤销一个约定保留目标，03 对方拒绝也仅关闭该次机会', () => {
    const text = '黄昏图书馆之约，从日程上划去了。';
    const cancellation = { ...e(text), actionRef: 'old',
        decisionBasis: basis('appointment', '黄昏图书馆之约', '从日程上划去了', '黄昏到图书馆拿手稿') };
    const cancelled = read(text, { cancelOpportunity: cancellation });
    assert.ok(cancelled.motivation.lastAction.cancelled);
    assert.equal(cancelled.drive, 80);
    assert.equal(cancelled.lifecycle, 'active');
    const refusal = '图书馆的手稿想拿走？我的答复是免谈。';
    const declined = read(refusal, { outcome: { status: 'failure', strength: 40, ...e(refusal),
        decisionBasis: { ...basis('thisRequest', '手稿', '我的答复是免谈', '图书馆拿手稿'), actorId: player } } }, player);
    assert.ok(declined.motivation.decisionRefused);
    assert.equal(declined.lifecycle, 'active');
    const next = prepareTurnFrame({ currentUserId: player, characters: { [actor]: { desire: { desires: [declined] } } } },
        { bootstrapVersion: 1, roles: [role], currentUserId: player }, {});
    assert.equal(next.roles[0].unresolvedDesires[0].id, declined.id);
    assert.equal(next.roles[0].unresolvedDesires[0].opportunityClosed, true);
});

test('04 证实一个已开始的行动被主动收住；仅仅保持沉默不能产生克制代价', () => {
    const text = '梅离为了查出真相，已经把手稿移到扫描仪前，又亲手把它塞回档案袋。';
    const trace = { ...basis('thisAction', '手稿', '把它塞回档案袋'), actorQuote: '梅离', startedQuote: '把手稿移到扫描仪前' };
    const event = decisionBasis => ({ silenceKind: 'restrained', actionImpact: 60, silenceEvidence: { ...e(text), decisionBasis } });
    assert.equal(read(text, event(trace)).motivation.response, 'restrained');
    assert.equal(read(text, event({ ...trace, startedQuote: '没有实际出现的动作' })).motivation.response, 'deferred');
});

test('同一机会条件用不同措辞，只在新事实真正成立时开放', () => {
    const body = '图书馆的馆员推门走进了大厅。';
    const change = { actionRef: 'old', status: 'met', conditionQuote: '馆员到场', ...e(body),
        factBasis: { actuality: 'observed', status: 'met', requiredSubject: '馆员', actualSubject: '图书馆的馆员',
            actualState: '推门走进了大厅', reason: '履约所需的人已亲自抵达。' } };
    assert.equal(read(body, { conditionUpdates: [change] }).motivation.response, 'none');
    assert.equal(read(body, { conditionUpdates: [{ ...change, factBasis: { ...change.factBasis, actuality: 'expected' } }] })
        .motivation.response, 'deferred');
});
