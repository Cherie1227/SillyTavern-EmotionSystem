import assert from 'node:assert/strict';
import test from 'node:test';
import { parseJudgeResponse } from '../src/judge/response.js';
import { buildJudgeRequest } from '../src/judge/request.js';
import { reconcileRelationshipBaselines } from '../src/judge/relationship-baselines.js';

const actor = 'one.png', target = 'persona:lin';
function frame(text, extra = {}) {
    return { currentUserId: target, currentUserName: '林澄', relationshipInitIds: [actor], allowRelationshipInitialization: true,
        roles: [{ characterId: actor, name: '许秋', aliases: ['Qiu'], modules: ['relationship'],
            materials: ['{{char}}对{{user}}一直心存积怨。'], relationshipMaterials: ['许秋和林澄是夫妻。'] }],
        knownTargets: [{ characterId: 'third', name: '叶可' }],
        current: [{ messageRef: 'm', speaker: '许秋', speakerId: actor, text }], ...extra };
}
const input = (field, value, quote) => ({ source: 'current', field, value, quote, messageRef: 'm' });
const row = (baselines, extra = {}) => ({ characterId: actor, targetId: target, baselines, ...extra });
function parse(frame, rows) { return parseJudgeResponse(JSON.stringify({ relationship: { characters: rows } }), frame); }
const readings = result => result.sections.relationship?.characters.flatMap(row => row.baselines ?? []) ?? [];

test('六项原有态度逐项归属、保留区间内数值，积怨和英文都可单独取证', () => {
    const facts = [
        input('liking', 34.7, '许秋一直很喜欢林澄。'), input('trust', -42.3, '许秋对林澄一向心存戒备。'),
        input('respect', 66.1, '许秋敬重林澄。'), input('attachment', 43, '许秋一直很依赖林澄。'),
        input('tension', 26, '许秋与林澄相处时总是感到不自在。'),
        { source: 'card', materialIndex: 0, field: 'resentment', value: 51, quote: '{{char}}对{{user}}一直心存积怨。' },
    ];
    const result = parse(frame(facts.slice(0, -1).map(x => x.quote).join('')), [row(facts)]);
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(readings(result).map(({ field, value }) => [field, value]), facts.map(({ field, value }) => [field, value]));
    assert.ok(readings(result).every(x => x.evidenceId.length === 64));
    assert.equal(result.sections.relationship.characters[0].initialization, undefined);
    for (const [field, value, quote] of [
        ['trust', 86, 'Qiu has always trusted Lin.'], ['respect', -48, 'Qiu looks down on Lin.'],
        ['attachment', 61, 'Qiu is deeply attached to Lin.'], ['resentment', 0, 'Qiu holds no grudge against Lin.'],
        ['trust', 100, 'Qiu trusts Lin completely.'],
    ]) assert.equal(readings(parse(frame(quote, { currentUserName: 'Lin' }), [row([input(field, value, quote)])]))[0]?.value, value, quote);
});

test('只采有依据的字段和方向，不将单次事件、角色身份、作者值或别人的态度作基线', () => {
    for (const [field, value, quote] of [
        ['liking', 80, '许秋约林澄去看电影。'], ['attachment', 60, '许秋和林澄是恋人。'], ['trust', 23, '许秋的攻略值：23%。'],
        ['trust', 55, '林澄很信任许秋。'], ['trust', 55, '许秋很信任叶可。'], ['trust', 55, '如果许秋信任林澄，他就会留下。'],
        ['trust', -54, '许秋非常信任林澄。'], ['trust', 72, '许秋对林澄毫无信任。'], ['respect', 50, '许秋敬重林澄的老师。'], ['resentment', 23, '许秋对林澄很生气。'],
        ['liking', 101, '许秋有些喜欢林澄。'], ['trust', -101, '许秋完全不信任林澄。'], ['tension', -1, '许秋对林澄很紧张。'],
        ['trust', 36, '许秋对林澄多了一分信任。'], ['trust', 36, '据说许秋很信任林澄。'],
    ]) assert.deepEqual(readings(parse(frame(quote), [row([input(field, value, quote)])])), [], quote);
    const quote = '许秋非常信任林澄。';
    assert.deepEqual(readings(parse(frame('叶可否认' + quote), [row([input('trust', 65, quote)])])), []);
    assert.deepEqual(readings(parse(frame(quote), [row([{ ...input('trust', 65, quote), messageRef: 'another' }])])), []);
    const fleeting = '许秋对林澄很紧张，这一刻她说不出话。';
    assert.deepEqual(readings(parse(frame(fleeting), [row([input('tension', 52, fleeting)])])), []);
});

test('自由叙述和日文可凭精确引文取证，模型在量表中取值，复杂句证据片段可选并复核', () => {
    const long = '许秋从来只敢把备用钥匙交给林澄保管，常说她是自己唯一信得过的人。';
    const japanese = '許秋は林澄になら、何年も守り続けた秘密さえ迷わず預けられる。';
    const jp = frame(japanese);
    jp.roles[0].aliases.push('許秋');
    for (const [f, quote, value] of [[frame(long), long, 73.9], [jp, japanese, 91.4], [frame('许秋信任林澄。'), '许秋信任林澄。', 100]]) {
        assert.equal(readings(parse(f, [row([input('trust', value, quote)])]))[0].value, value);
    }
    const witness = { actorQuote: '许秋', targetQuote: '林澄', predicateQuote: '她是自己唯一信得过的人', reason: '长期把重要物品交付给同一人。' };
    const value = { ...input('trust', 79, long), fieldEvidence: witness };
    assert.equal(readings(parse(frame(long), [row([value])]))[0].fieldEvidence.predicateQuote, witness.predicateQuote);
    assert.deepEqual(readings(parse(frame(long), [row([{ ...value, fieldEvidence: { ...witness, predicateQuote: '编造的依据' } }])])), []);
    const pronouns = '他那些绝不示人的旧信，多年来也只有她能读。';
    const bound = { ...input('trust', 77, pronouns), fieldEvidence: { actorQuote: '他', targetQuote: '她', predicateQuote: '多年来也只有她能读' } };
    assert.equal(readings(parse(frame('许秋和林澄坐在屋里。' + pronouns), [row([bound])]))[0]?.value, 77);
    assert.deepEqual(readings(parse(frame('许秋、林澄和叶可都坐在屋里。' + pronouns), [row([bound])])), []);
});

test('相互矛盾的原有态度不任取，重复基线只记一次；相同引句不能再作同项事件', () => {
    const like = input('liking', 42, '许秋喜欢林澄。'), dislike = input('liking', -42, '许秋不喜欢林澄。');
    const trust = input('trust', 47, '许秋信任林澄。');
    const effect = { field: 'trust', direction: 1, strength: 36, matter: '原有的信任', messageRef: 'm', quote: trust.quote };
    const change = { ...effect, quote: '许秋对林澄多了一分信任。' };
    const result = parse(frame(like.quote + dislike.quote + trust.quote + change.quote),
        [row([like, trust]), row([dislike, trust], { effects: [effect, change] })]);
    assert.deepEqual(readings(result).map(x => x.field), ['trust']);
    assert.deepEqual(result.sections.relationship.characters.flatMap(x => x.effects).map(x => x.quote), [change.quote]);
    assert.ok(result.diagnostics.some(x => x.code === 'conflicting-relationship-baseline'));
    const source = frame(trust.quote);
    source.roles[0].materials = [trust.quote];
    const repeated = parse(source, [row([{ source: 'card', materialIndex: 0, field: 'trust', value: 47, quote: trust.quote }], { effects: [effect] })]);
    assert.equal(readings(repeated).length, 1);
    assert.deepEqual(repeated.sections.relationship.characters[0].effects, []);
    for (const proof of [{ explicitShift: true }, { proof: { reaction: { evidenceId: 'same' } } }, { factKind: 'actor:key-entrustment' }]) {
        const action = { field: 'trust', evidenceId: 'same', ...proof };
        const matches = [row([{ field: 'trust', value: 47, evidenceId: 'same' }], { effects: [action] })];
        reconcileRelationshipBaselines(matches, assert.fail);
        assert.equal(matches[0].baselines, undefined);
        assert.deepEqual(matches[0].effects, [action]);
    }
});

test('已有阶段仍可只补尚无来源的字段；侦察、细判与接收使用相同范围', () => {
    const quote = '许秋信任林澄。';
    const f = frame(quote, { relationshipStageInitIds: [], relationshipBaselineFields: { [actor]: ['trust'] } });
    for (const stage of ['scout','detail']) {
        const roster = JSON.parse(buildJudgeRequest(f, { stage })[3].content);
        assert.deepEqual(roster.relationshipBaselineFields[actor], ['trust']);
        assert.deepEqual(roster.relationshipStageInitIds, []);
        const complete = JSON.parse(buildJudgeRequest({ ...f, relationshipBaselineFields: { [actor]: [] } }, { stage })[3].content);
        assert.equal(complete.relationshipInitIds, undefined);
        assert.equal(complete.relationshipMaterials, undefined);
    }
    const blocked = { source: 'card', materialIndex: 0, field: 'resentment', value: 20, quote: '{{char}}对{{user}}一直心存积怨。' };
    const result = parse(f, [row([blocked, input('trust', 37, quote)],
        { initialization: { source: 'card', materialIndex: 1, stage: 4, position: 0.4, quote: '许秋和林澄是夫妻。' } })]);
    assert.deepEqual(readings(result).map(x => x.field), ['trust']);
    assert.equal(result.sections.relationship.characters[0].initialization, undefined);
});
