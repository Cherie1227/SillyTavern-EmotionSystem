import assert from 'node:assert/strict';
import { assertNear } from './support/numeric.js';
import test from 'node:test';
import { calculateJudgementPreview } from '../src/domain/judgement-preview.js';
import { buildJudgeRequest } from '../src/judge/request.js';
import { parseJudgeResponse } from '../src/judge/response.js';
import { reduceDesireTurn } from '../src/domain/desire/index.js';
import { rankWeightFor } from '../src/domain/desire/ranking.js';
import { missingPersonalityAnchorCodes, relationshipPersonalityAnchor } from '../src/domain/personality/index.js';
import { matchesPersonalityContext } from '../src/domain/relationship/context.js';

const characterId = 'qiao.png';
const description = '乔宁把守信看得很重，一贯按约行事。';
const quote = '乔宁向宋初承诺下次依约到场。';
const other = '宋初只在陌生人面前感到紧张。';
const frame = {
    roles: [
        { characterId, name: '乔宁', materials: [description], modules: ['personality'] },
        { characterId: 'song.png', name: '宋初', materials: [other], modules: ['personality'] },
    ],
    current: [{ messageRef: 'm', speakerId: characterId, speaker: '乔宁', isUser: false, text: quote }],
    currentUserId: 'user', currentUserName: '玩家', initializePersonality: true,
};
const anchor = { code: '59', level: 3, stability: 'core', materialIndex: 0, quote: description };
const observation = { code: '59', direction: 0, sourceTag: 'nonUser', sourceType: 'present',
    contextId: '约定', messageRef: 'm', quote };
const read = (rows, options = frame) => parseJudgeResponse(JSON.stringify({ personality: { characters: rows } }), options);

test('A07 范围限定贯穿建档与使用，省略、截断或反转条件不会污染通用人格', () => {
    const text = '对陶艺之外的课程缺乏耐心';
    const contextId = '陶艺之外的课程';
    const record = { code:'16', level:-3, stability:'general', scope:'conditional', materialIndex:0, contextId, quote:text };
    const run = (candidate, material = text) => {
        const input = { ...frame, roles:[{ ...frame.roles[0], materials:[material] }] };
        const { sections } = read([{ characterId, anchors:[candidate] }], input);
        return calculateJudgementPreview({ frame:input, timing:{}, sections }).calculation.characters[0].personality;
    };
    for (const candidate of [record, { ...record, contextId:undefined }, { ...record, scope:'shared', contextId:undefined }]) {
        const profile = run(candidate);
        assert.equal(profile.facets['16'].baselineSource, 'unknown');
        assert.equal(profile.facets['16'].current, 58);
        assert.equal(profile.relationshipProfiles[0].baseline, 26);
        assert.equal(profile.relationshipProfiles[0].contextId, contextId);
        assert.equal(profile.relationshipProfiles[0].quote, text);
    }
    for (const [candidate, material] of [
        [{ ...record, contextId:'陶艺' }, text],
        [{ ...record, contextId:'课外活动' }, text],
        [{ ...record, quote:'缺乏耐心', contextId:undefined, scope:'shared' }, text],
        [{ ...record, quote:'他缺乏耐心', contextId:undefined, scope:'shared' }, '对陶艺之外的课程，他缺乏耐心。'],
        [{ ...record, quote:'他缺乏耐心', contextId:undefined, scope:'shared' }, '除了下棋以外，他缺乏耐心。'],
        [record, '如果乔宁' + text + '，他就会离开。'],
        [record, '乔宁并非' + text + '。'],
        [record, '乔宁真的' + text + '吗？'],
    ]) {
        const profile = run(candidate, material);
        assert.equal(profile.relationshipProfiles, undefined);
        assert.equal(profile.facets['16'].baselineSource, 'unknown');
    }
    assert.equal(run({ ...record, quote:'对排球训练格外认真', contextId:'排球训练' }, '乔宁对排球训练格外认真。')
        .relationshipProfiles[0].contextId, '排球训练');
    assert.equal(run({ ...record, quote:'除了下棋以外，他缺乏耐心', contextId:'除了下棋以外' }, '除了下棋以外，他缺乏耐心。')
        .relationshipProfiles[0].contextId, '除了下棋以外');
    assert.equal(run({ ...record, quote:'遵守承诺', code:'59', scope:'shared', contextId:undefined },
        '他一贯遵守承诺，对陶艺之外的课程缺乏耐心。').facets['59'].baselineSource, 'card');
    assert.equal(matchesPersonalityContext('他对陶艺之外的课程显得很烦躁。', contextId), true);
    for (const line of ['他正在陶艺课上练习拉坯。','他整理完账单。','如果他对陶艺之外的课程缺乏耐心……',
        '他对陶艺之外的课程缺乏耐心吗？']) assert.equal(matchesPersonalityContext(line, contextId), false);
});

test('已有人格部分锚仍可补缺项，剧情能建档但不能改写其它已确认的维度', () => {
    const prior = { facets: { '01': { baselineSource: 'card' }, '17': { baselineSource: 'story' } } };
    const cardCodes = missingPersonalityAnchorCodes(prior), storyCodes = missingPersonalityAnchorCodes(prior, 'story');
    assert.equal(cardCodes.length, 58);
    assert.equal(storyCodes.length, 57);
    assert.ok(cardCodes.includes('17') && !storyCodes.includes('17') && !cardCodes.includes('01'));
    const historicalQuote = '乔宁许多年来都把守约当作自己的责任。';
    const f = { ...frame, personalityInitIds: [characterId], personalityInitCodes: { [characterId]: cardCodes },
        personalityStoryInitCodes: { [characterId]: storyCodes }, allowStoryInitialization: true,
        bootstrapHistory: [{ messageIndex: 7, messageRef: 'old', speakerId: characterId, text: historicalQuote }] };
    const fromStory = { source: 'story', messageIndex: 7, level: 3, stability: 'general', code: '59', quote: historicalQuote };
    const result = read([{ characterId, anchors: [fromStory, { ...fromStory, code: '17' }, { ...anchor, code: '01' }] }], f);
    assert.deepEqual(result.sections.personality.characters[0].anchors.map(a => a.code), ['59']);
    assert.equal(result.sections.personality.characters[0].anchors[0].messageRef, 'old');
    const reassign = { ...f, bootstrapHistory: [{ ...f.bootstrapHistory[0], speakerId: 'song.png' }] };
    assert.deepEqual(read([{ characterId, anchors: [fromStory] }], reassign).sections.personality.characters[0]?.anchors ?? [], []);
});

test('manual profile initialization admits own material only and keeps card evidence separate from current votes（R-PER-03）', () => {
    const parsed = read([{ characterId, anchors: [anchor, { ...anchor, code: '05', quote: other }],
        observations: [observation, { ...observation, quote: description }] }]);
    const row = parsed.sections.personality.characters[0];
    assert.equal(row.anchors.length, 1);
    assert.equal(row.observations.length, 1);
    assert.equal(row.observations[0].sourceTag, 'nonUser');
    assert.notEqual(row.anchors[0].evidenceId, row.observations[0].evidenceId);
    const preview = calculateJudgementPreview({ frame, sections: parsed.sections, timing: {} });
    const facet = preview.calculation.characters[0].personality.facets['59'];
    assert.equal(facet.current, 74);
    assert.equal(facet.baseline, 74);
    assert.equal(facet.pendingEvidence.length, 1);
    assert.equal(facet.pendingEvidence[0].direction, 0);
    assert.equal(facet.pendingEvidence[0].absMinutes, null);
    assert.deepEqual(parsed.diagnostics.map(row => row.code).sort(), ['invalid-evidence', 'invalid-personality-anchor']);
    const rules = value => JSON.parse(value[3].content).personalityInitialization;
    assert.ok(rules(buildJudgeRequest(frame)));
    assert.equal(rules(buildJudgeRequest(frame, { stage: 'scout' })), undefined);
    assert.equal(rules(buildJudgeRequest({ ...frame, initializePersonality: false })), undefined);
    assert.equal(read([{ characterId, anchors: [anchor] }], { ...frame, initializePersonality: false })
        .sections.personality.characters[0].anchors, undefined);
});

test('split rows with conflicting anchors cannot choose the baseline by output order（R-PER-03）', () => {
    const rows = [anchor, { ...anchor, level: -3 }].map(value => ({ characterId, anchors: [value] }));
    for (const input of [rows, [...rows].reverse()]) {
        const result = read(input);
        assert.ok(result.sections.personality.characters.every(row => !row.anchors));
        assert.ok(result.diagnostics.some(row => row.code === 'conflicting-personality-anchor'));
    }
    const specific = read([{ characterId, observations: [{ ...observation, targetSpecific: true }] }]);
    assert.equal(specific.sections.personality.characters[0].observations.length, 0);
});

test('a conditional profile retains its qualifying quote and is excluded from general projections（R-X-02）', () => {
    const condition = '只有在长期合作的团队里，乔宁才会很在意归属感。';
    const scoped = { ...frame, roles: [{ ...frame.roles[0], materials: [condition] }] };
    const row = { characterId, anchors: [{ ...anchor, quote: condition, code: '41', scope: 'conditional' }] };
    const sections = read([row], scoped).sections;
    const { calculation } = calculateJudgementPreview({ frame: scoped, timing: {}, sections });
    const { personality } = calculation.characters[0];
    const facet = personality.facets['41'];
    assert.equal(facet.current, 74);
    assert.equal(facet.scope, 'conditional');
    assert.equal(facet.anchorEvidence.quote, condition);
    assert.equal(relationshipPersonalityAnchor(facet), null);
    assert.equal(rankWeightFor(personality, '亲近／融合'), 1);
});

test('only the previous personality projection changes desire sorting across the five families（R-SEQ-02）', () => {
    const facets = Object.fromEntries(['29', '31', '32', '35', '36', '38', '39', '41'].map(code => [code, { current: 90 }]));
    const personality = { facets };
    for (const [category, expected] of [
        ['亲近／融合', 1.15], ['保护', 1.1], ['逃避', 1.05], ['报复／惩罚', 1], ['施虐／以痛为乐', 1.03],
    ]) assertNear(rankWeightFor(personality, category), expected);
    const desire = { id: 'want', rootCategory: '亲近／融合', lifecycle: 'active', drive: 80, urgency: 10,
        frustration: 0, target: 'user', silentTurns: 0, motivation: { response: 'none' } };
    const settle = previousPersonality => reduceDesireTurn({ desires: [desire] }, { characterId, previousPersonality });
    const base = settle(undefined);
    const weighted = settle(personality);
    assert.deepEqual(weighted.state, base.state);
    assert.equal(weighted.projections[0].window, 'background');
    assert.equal(weighted.projections[0].impulse, 0);
    assertNear(weighted.projections[0].rankScore, 92);
});
test('a location before a solitary action retains its verified source without transferring another person’s action（R-CALL-06）', () => {
    const classify = text => parseJudgeResponse(JSON.stringify({ personality: { characters: [{ characterId,
        observations: [{ code: '17', direction: 1, contextId: '后台', sourceType: 'present', sourceTag: 'nonUser',
            messageRef: 'm', quote: text }] }] } }), { roles: [{ characterId, name: '乔宁', modules: ['personality'] }],
        currentUserId: 'user', currentUserName: '小舟', knownTargets: [{ characterId: 'other', name: '许秋' }],
        current: [{ messageRef: 'm', text, speakerId: characterId, isUser: false }] }).sections.personality.characters[0].observations[0];
    assert.equal(classify('乔宁在后台独自把工具按编号收进柜子。').sourceTag, 'nonUser');
    assert.equal(classify('乔宁在后台看见许秋独自把工具按编号收进柜子。').sourceTag, undefined);
    assert.equal(classify('乔宁在后台独自等小舟回来。').sourceTag, undefined);
});
