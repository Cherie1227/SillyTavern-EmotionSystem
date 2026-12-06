import assert from 'node:assert/strict';
import { assertNear } from './support/numeric.js';
import test from 'node:test';
import { calculateJudgementPreview } from '../src/domain/judgement-preview.js';
import { buildJudgeRequest } from '../src/judge/request.js';
import { parseJudgeResponse } from '../src/judge/response.js';
import { reduceDesireTurn } from '../src/domain/desire/index.js';
import { rankWeightFor } from '../src/domain/desire/ranking.js';
import { relationshipPersonalityAnchor } from '../src/domain/personality/index.js';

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
