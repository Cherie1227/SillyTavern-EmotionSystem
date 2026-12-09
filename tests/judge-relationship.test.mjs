import assert from 'node:assert/strict';
import test from 'node:test';
import { parseJudgeResponse } from '../src/judge/response.js';
import { buildJudgeRequest } from '../src/judge/request.js';
import { buildJudgeTurn } from '../src/platform/judge-turn.js';
import { readRelationshipStatus } from '../src/judge/relationship-status.js';

const actor = { characterId: 'actor', name: '许秋', modules: ['relationship'] };
const user = 'persona:player';
const E = (quote, messageRef = 'reply') => ({ quote, messageRef });
const F = (quote, extra = {}) => ({ field: 'liking', grade: 'light', direction: 1, strength: 50, matter: '相处', ...E(quote), ...extra });
const row = (effects, initialization) => ({ characterId: 'actor', targetId: user, effects, initialization });
const frame = (text, extra) => ({
    roles: [actor], knownTargets: [{ characterId: 'other', name: '叶可' }], allowRelationshipInitialization: true,
    currentUserId: user, currentUserName: '林澄',
    current: [{ messageRef: 'reply', speakerId: 'actor', speaker: '许秋', text }],
    ...extra,
});
function parse(input, rows) {
    return parseJudgeResponse(JSON.stringify({ relationship: { characters: rows } }), input);
}

test('only a verified actor-to-user change in the nominated direction qualifies as explicit light（R-REL-01）', () => {
    const sentences = ['许秋对林澄多了一分好感。', '许秋对林澄少了一分好感。', '许秋不再信任林澄。', '许秋喜欢林澄。',
        '林澄更喜欢许秋。', '许秋更喜欢叶可。', '许秋喜欢林澄的外套。', '如果许秋更喜欢林澄。', '许秋更喜欢林澄吗？',
        '许秋说：“许秋更喜欢林澄。”', '在救援现场，许秋更信任林澄。'];
    const effects = [F(sentences[0]), F(sentences[1], { direction: -1 }), F(sentences[2], { field: 'trust', direction: -1 }),
        F(sentences[3], { explicitShift: true }), F(sentences[1]), F(sentences[2], { field: 'trust' }),
        ...sentences.slice(4,10).map(s => F(s)), F(sentences[10], { field: 'trust' })];
    const out = parse(frame(sentences.join('\n')), [row(effects)]).sections.relationship.characters[0].effects;
    assert.deepEqual(out.map(effect => effect.explicitShift), [true, true, true, undefined, true]);
    assert.deepEqual(out.map(effect => effect.direction), [1, -1, -1, 1, 1]);
    assert.equal(out.at(-1).quote, sentences[10]);
});

test('graded proof binds to the subject, field, reality, and main event; provenance comes from frozen data（R-REL-03）', () => {
    const msg = '林澄兑现了对许秋的承诺，许秋因此更喜欢林澄。';
    const other = '许秋对林澄多了一分好感。';
    const input = frame(msg + other);
    input.current[0].sceneId = 'frozen-scene';
    const archived = {
        characterId: 'actor', targetId: user, field: 'liking', direction: 1, factKey: 'fact', factKind: 'actor:apology',
        evidenceId: 'approved', messageRef: 'old', matter: '另一事项', quote: '已核验片段', sourceId: 'previous-source',
    };
    input.relationshipFacts = [archived, { ...archived, evidenceId: 'another-user', targetId: 'unknown' }];
    const effects = [
        F(msg, { grade: 'major', proof: { reaction: E(msg), judgement: E(msg), irreversible: E(other) },
            corroboration: [{ evidenceRef: 'approved' }, { evidenceRef: 'another-user' }, { evidenceRef: 'fabricated' }],
            sceneId: 'forged', sourceId: 'forged' }),
        F(other, { grade: 'meaningful', proof: { reaction: E(other), judgement: E(msg) } }),
    ];
    const [one, two] = parse(input, [row(effects)]).sections.relationship.characters[0].effects;
    assert.equal(one.proof.reaction.evidenceId, one.evidenceId);
    assert.equal(one.proof.judgement, undefined);
    assert.equal(one.proof.irreversible, undefined);
    assert.equal(one.sceneId, 'frozen-scene');
    assert.equal(one.sourceId, undefined);
    assert.equal(one.messageOrder, 0);
    assert.equal(two.position, msg.length);
    assert.deepEqual(one.corroboration, [archived]);
    assert.equal(two.proof, undefined);
});

test('a real irreversible consequence and judgement keep distinct required roles（R-REL-03）', () => {
    const text = '许秋与林澄完成了离婚登记，许秋从此不再依赖林澄。';
    const effect = F(text, { field: 'attachment', direction: -1, grade: 'decisive',
        proof: { reaction: E(text), judgement: E(text), irreversible: E(text) } });
    const result = parse(frame(text), [row([effect])]).sections.relationship.characters[0].effects[0];
    assert.deepEqual(Object.keys(result.proof).sort(), ['irreversible','judgement','reaction']);
    assert.equal(result.factKind, 'actor:divorce-registration');
    assert.equal(result.corroboration, undefined);
});

test('an entrustment and its paraphrase count as one weak fact, a completed directed gesture alone supplies no grade proof（R-REL-03）', () => {
    const sentences = ['许秋把备用钥匙交给林澄保管。', '许秋将备用钥匙托付给林澄保管。', '许秋向林澄托付了唯一的备用钥匙。', '许秋向林澄托付了保密文件。',
        '许秋没有向林澄托付了备用钥匙。', '许秋向叶可托付了备用钥匙。', '林澄把备用钥匙交给许秋保管。'];
    const effects = sentences.map((quote, index) => F(quote, { field: 'trust', matter: 'same-' + index,
        grade: 'major', actionQuote: '托付', explicitShift: true, proof: { judgement: E(quote), reaction: E(quote) } }));
    const out = parse(frame(sentences.join('')), [row(effects)]).sections.relationship.characters[0].effects;
    assert.equal(out.length, 4);
    assert.equal(out[0].factKey, out[1].factKey);
    assert.notEqual(out[0].evidenceId, out[1].evidenceId);
    assert.equal(out[1].factKey, out[2].factKey);
    assert.notEqual(out[2].factKey, out[3].factKey);
    assert.ok(out.every(effect => !effect.explicitShift && !effect.proof));
});

test('a greeting has no field-specific direction and a legal consequence only supports its relevant irreversible claim（R-REL-03）', () => {
    const greeting = '许秋向林澄挥了挥手。';
    const divorce = '许秋与林澄完成了离婚登记，许秋因此更喜欢林澄。';
    const effects = ['trust','resentment'].flatMap(field => [-1, 1].map(direction =>
        F(greeting, { field, direction, actionQuote: '挥' })));
    effects.push(F(divorce, { grade: 'decisive', proof: { irreversible: E(divorce) } }));
    const result = parse(frame(greeting + divorce), [row(effects)]).sections.relationship.characters[0].effects;
    assert.equal(result.length, 1);
    assert.equal(result[0].field, 'liking');
    assert.equal(result[0].proof, undefined);
});

test('same-call creation requires sourced stage and position; an unrelated or raw number never creates an attitude（R-REL-02）', () => {
    const current = '许秋和林澄是熟人。';
    const material = '与{{user}}的关系：十分亲近。';
    const options = frame(current + '许秋和叶可是恋人。好感85。', { roles: [{ ...actor, materials: [material] }] });
    const init = { source: 'current', stage: 2, position: 0.7, ...E(current) };
    const card = { source: 'card', stage: 3, position: 0.7, materialIndex: 0, quote: material };
    const run = (spec, input = options) => parse(input, [row([], spec)]).sections.relationship.characters[0].initialization;
    assert.match(run(init).evidenceId, /^[a-f0-9]{64}$/);
    assert.equal(run(card).source, 'card');
    for (const bad of [{ ...init, stage: 4 }, { ...init, quote: '许秋和叶可是恋人。', stage: 4 },
        { ...init, quote: '好感85。' }, { ...init, position: null }, { ...init, position: 1.1 },
        { ...card, materialIndex: 1 }, { ...card, messageRef: 'reply' }]) assert.equal(run(bad), undefined);
    assert.equal(run(card, { ...options, allowRelationshipInitialization: false }), undefined);
    const conflict = parse(options, [row([], init), row([], card)]);
    assert.ok(conflict.sections.relationship.characters.every(item => !item.initialization));
    assert.ok(conflict.diagnostics.some(d => d.code === 'conflicting-relationship-initialization'));
    const same = parse(options, [row([], card), row([], card)]);
    assert.equal(same.sections.relationship.characters.filter(item => item.initialization).length, 1);
});

test('only eligible detail requests include archived relation facts or initialization instructions（R-CALL-03）', () => {
    const input = frame('许秋喜欢林澄。');
    const ref = { characterId: 'actor', targetId: user, field: 'liking', direction: 1, matter: 'm',
        evidenceId: 'old', factKey: 'fk', messageRef: 'ref', quote: '只供佐证' };
    input.relationshipFacts = [ref, { ...ref, characterId: 'other', evidenceId: 'hidden-id' }];
    input.relationshipCandidates = [{ characterId: 'actor', targetId: user, candidateId: 'received', evidenceRefs: ['old'] }];
    const roster = opts => JSON.parse(buildJudgeRequest(input, opts)[3].content);
    assert.deepEqual(roster().relationshipFacts.map(x => x.evidenceId), ['old']);
    assert.equal(roster().relationshipFacts[0].messageRef, undefined);
    for (const view of [roster({ stage: 'scout' }), roster({ focus: [] })]) {
        assert.equal(view.relationshipFacts, undefined);
        assert.equal(view.relationshipCandidates, undefined);
        assert.equal(view.relationshipInitialization, undefined);
    }
});

test('熟识、亲近和亲密都可由一句可归属的原文建立，无需第二段措辞', () => {
    for (const [stage, indicator] of [[2, '已熟识多年'], [3, '总能向对方敞开心扉'], [4, '关系很亲密']]) {
        const fact = '许秋和林澄' + indicator;
        const quote = fact + '。';
        const stageBasis = { owner: '许秋', target: '林澄', observed: true, fact, indicator, reason: '原文直接描述了两人的相处程度。' };
        const init = { source: 'current', stage, position: 0.5, ...E(quote), stageBasis };
        const read = candidate => parse(frame(quote), [row([], candidate)]).sections.relationship.characters[0]?.initialization;
        assert.equal(read(init)?.stage, stage);
        assert.equal(read({ ...init, stageBasis: { ...stageBasis, target: '叶可' } }), undefined);
    }
});

test('已有相处事实可以建立熟悉度，单次接送、第三人、疑问和玩法阶段各有边界', () => {
    const result = (quote, stage, text = quote) => parse(frame(text),
        [row([], { source: 'current', stage, position: 0.37, ...E(quote) })]).sections.relationship.characters[0]?.initialization;
    const repeat = '在门廊等车的林澄点头，老实交代最近常碰到许秋并约好傍晚一起散步，随后问：“要下雨吗？”';
    const joint = '许秋和林澄每周末都一起吃饭。';
    for (const quote of [repeat, joint, '许秋经常接林澄。']) {
        const finding = result(quote, 2);
        assert.equal(finding?.basis, 'interaction', quote);
        assert.equal(finding.position, 0.37);
        assert.equal(finding.quote, quote);
    }
    const invitation = '许秋邀请林澄一起遛狗。';
    assert.equal(result(invitation, 1)?.basis, 'interaction');
    for (const stage of [2, 3, 4]) assert.equal(result(invitation, stage), undefined);
    for (const quote of ['许秋邀请叶可一起出门，林澄留在家里。', '许秋邀请林澄的朋友。', '许秋经常接林澄吗？',
        '如果许秋经常接林澄，两个人就熟悉了。', '许秋和林澄的攻略值27%，阶段三。', '林澄告诉叶可许秋心情不错。']) {
        assert.equal(result(quote, 1), undefined, quote);
    }
    assert.equal(result('许秋经常接林澄。', 2, '如果许秋经常接林澄。'), undefined);
    assert.equal(result('许秋邀请林澄去探望多年未见的朋友。', 2), undefined);
    assert.equal(result('许秋和林澄是恋人。', 4), undefined);
});

test('身份与通用起点分别取证，首见是初识，冷淡或敌对的配偶不自动获得亲密分', () => {
    const numerical = (input, quote, stage) => parse(input, [row([], {
        source: 'current', stage, position: 0.31, ...E(quote),
    })]).sections.relationship.characters[0]?.initialization;
    for (const [quote, stage, label] of [
        ['许秋与林澄素不相识。', 0, '尚无往来'], ['许秋 与 林澄 初次见面。', 1, '初次接触'],
        ['许秋与林澄刚刚认识。', 1, '初次接触'], ['许秋与林澄很熟悉。', 2, '熟识'],
        ['许秋与林澄认识已久。', 2, '熟识'],
    ]) {
        const input = frame(quote);
        assert.equal(readRelationshipStatus(input, 'actor').states[0].label, label);
        assert.equal(numerical(input, quote, stage)?.stage, stage);
        assert.equal(numerical(input, quote, stage === 0 ? 1 : 0), undefined);
    }
    for (const [identity, clause, level] of [
        ['配偶', '是夫妻', 4], ['恋人', '是恋人', 4], ['恋人', '是伴侣', 4], ['恋人', '是情侣', 4], ['好友', '是好友', 3], ['密友', '是挚友', 3],
    ]) {
        const identityQuote = '许秋和林澄' + clause + '。';
        const input = frame(identityQuote + '许秋和林澄是仇敌。许秋对林澄十分冷淡。');
        assert.ok(readRelationshipStatus(input, 'actor').states.some(state => state.identity === identity));
        assert.equal(numerical(input, identityQuote, level), undefined);
        assert.equal(numerical(input, '许秋和林澄是仇敌。', 4), undefined);
    }
    const close = '许秋与林澄关系十分亲密。';
    assert.equal(numerical(frame('许秋和林澄是夫妻。' + close), close, 4)?.stage, 4);
});

test('场景资料只给获准的关系侦察和细判，角色资料索引稳定，人格不能引用场景', () => {
    const premise = '许秋（Qiu）二十岁。原文开场在城外的小镇。为了帮朋友找人，他开始接近{{user}}。';
    const quote = '为了帮朋友找人，他开始接近{{user}}。';
    const character = { characterId: 'actor', characterName: '许秋', materials: ['许秋不喜欢甜食。'],
        relationshipMaterials: [premise], modules: { relation: { analyze: true }, personality: { analyze: true } } };
    const turn = buildJudgeTurn({ chat: [{ original_avatar: 'actor', name: '许秋', mes: '傍晚屋里安静下来，许秋回到窗边整理今天刚收到的一叠文件。' }],
        roles: [character], currentUserId: user, currentUserName: '林澄' });
    const options = { ...turn.frame, initializePersonality: true, allowRelationshipInitialization: true, relationshipInitIds: ['actor'] };
    const roster = (frame, request) => JSON.parse(buildJudgeRequest(frame, request)[3].content);
    for (const stage of ['scout', 'detail']) {
        const sent = roster(options, { stage });
        assert.deepEqual(sent.relationshipInitIds, ['actor']);
        assert.deepEqual(sent.roles[0].materials, ['许秋不喜欢甜食。']);
        assert.deepEqual(sent.relationshipMaterials, [{ characterId: 'actor', materialIndex: 1, text: premise }]);
    }
    assert.equal(roster(options, { focus: [{ characterId: 'actor', modules: ['personality'] }] }).relationshipMaterials, undefined);
    assert.equal(roster({ ...options, relationshipInitIds: [] }).relationshipMaterials, undefined);
    const init = { source: 'card', quote, materialIndex: 1, stage: 1, position: 0.16 };
    const data = { relationship: { characters: [row([], init)] },
        personality: { characters: [{ characterId: 'actor', anchors: [{ code: '11', level: 2, stability: 'general', scope: 'shared', quote, materialIndex: 1 }] }] } };
    const out = parseJudgeResponse(JSON.stringify(data), options);
    assert.equal(out.sections.relationship.characters[0].initialization.basis, 'interaction');
    assert.ok(out.diagnostics.some(item => item.code === 'invalid-personality-anchor'));
    const other = { ...options, roles: [{ ...options.roles[0], relationshipMaterials: ['叶可（Ke）二十岁。' + quote] }] };
    assert.equal(parse(other, [row([], init)]).sections.relationship.characters[0].initialization, undefined);
    const status = readRelationshipStatus({ ...options, roles: [{ ...options.roles[0], relationshipMaterials: ['许秋和林澄是朋友。'] }] }, 'actor');
    assert.equal(status.states[0].materialIndex, 1);
    assert.equal(status.states[0].identity, '朋友');
});
