import assert from 'node:assert/strict';
import test from 'node:test';
import { parseJudgeResponse } from '../src/judge/response.js';
import { buildJudgeRequest } from '../src/judge/request.js';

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
    const material = '与{{user}}的关系：多年好友。';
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
