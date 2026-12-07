import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareTurnFrame, settleTurn } from '../src/domain/turn.js';
import { parseJudgeResponse } from '../src/judge/response.js';

const actor = 'actor', user = 'user', scope = { rootCategory: '亲近／融合', polarity: 0, target: user };
function turn(previous, text, observations, isUser = false) {
    const frame = prepareTurnFrame(previous, { bootstrapVersion: 1, currentUserId: user, currentUserName: '林禾',
        roles: [{ characterId: actor, name: '卓棠', modules: ['desire'] }],
        knownTargets: [{ characterId: 'npc', name: '江桐' }],
        current: [{ messageRef: 'current', text, isUser, speakerId: isUser ? user : actor, speaker: isUser ? '林禾' : '卓棠' }] }, {});
    const parsed = parseJudgeResponse(JSON.stringify({ desire: { characters: [{ characterId: actor, desires: observations }] } }), frame);
    return settleTurn(previous, { frame, sections: parsed.sections });
}
const citation = quote => ({ messageRef: 'current', quote });
const read = state => state.characters[actor].desire.desires;

test('拒绝提议的原句和截句均不建立该欲望，换目标、拒绝一个方法及后来改主意独立判断', () => {
    const positive = '想阅读课程安排';
    const q = '我并不想当会员，只是' + positive + '。';
    const candidate = (type, quote, raw) => ({ ...scope, type, ...citation(quote), ...raw });
    for (const [text, bad] of [
        ['当会员？算了吧。', candidate('当会员', '当会员？算了吧。', { objective: { name: '当会员', criterionQuote: '当会员' } })],
        ['当会员？算了吧。', candidate('申请正式会员资格', '当会员')],
        [q, candidate('申请正式会员资格', '我并不想当会员')],
    ]) assert.deepEqual(read(turn(null, text, [bad])), []);
    const good = candidate('阅读课程安排', q);
    assert.deepEqual(read(turn(null, q, [good])).map(item => item.type), [good.type]);
    const changed = '当会员？算了吧。隔天他改了主意，决定添加她为好友。';
    const later = candidate('添加她为好友', '决定添加她为好友');
    assert.equal(read(turn(null, changed, [later]))[0].type, later.type);
    const two = '当会员？算了吧。我只想参加比赛。';
    assert.equal(read(turn(null, two, [candidate('参加比赛', two)]))[0].type, '参加比赛');
});

test('同名愿望只在拥有者本人决定放弃整个目标时退役', () => {
    const goal = '建立长期搭档关系', anchor = '卓棠想和林禾建立长期搭档关系。';
    const before = turn(null, anchor, [{ ...scope, type: goal, ...citation(anchor) }]);
    const id = read(before)[0].id;
    const cases = [
        ['卓棠明确决定放弃建立长期搭档关系。', false, true],
        ['卓棠明确决定不放弃建立长期搭档关系。', false, false],
        ['林禾明确决定放弃建立长期搭档关系。', false, false],
        ['江桐明确决定放弃建立长期搭档关系。', false, false],
        ['我明确决定放弃建立长期搭档关系。', true, false],
        ['林禾说：“我明确决定放弃建立长期搭档关系。”', false, false],
        ['卓棠对林禾说：“我决定放弃建立长期搭档关系。”', false, true],
        ['我看见卓棠明确决定放弃建立长期搭档关系。', true, true],
        ['林禾说卓棠明确决定放弃建立长期搭档关系。', true, true],
        ['卓棠放弃了直接发消息的办法，却仍想建立长期搭档关系。', false, false],
        ['卓棠放弃了通过发消息建立长期搭档关系的做法。', false, false],
    ];
    for (const [text, isUser, retired] of cases) {
        const e = citation(text);
        const after = turn(before, text, [{ id, goalMatch: { goal, ...e }, abandon: { goalQuote: goal, ...e } }], isUser);
        assert.equal(read(after)[0].lifecycle, retired ? 'abandoned' : 'active', text);
    }
});
