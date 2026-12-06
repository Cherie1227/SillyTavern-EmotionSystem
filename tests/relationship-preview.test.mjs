import assert from 'node:assert/strict';
import { assertNear } from './support/numeric.js';
import test from 'node:test';
import { calculateJudgementPreview } from '../src/domain/judgement-preview.js';
import { buildJudgeRequest } from '../src/judge/request.js';
import { parseJudgeResponse } from '../src/judge/response.js';

const actor = 'xu.png';
const player = 'persona:lin.png';
const starting = '许秋与林澄是熟人。';
const change = '许秋对林澄多了一分好感。';
const inScene = '在救援现场，许秋更信任林澄。';
const shared = '许秋一贯愿意坦诚相待。';
const withPlayer = '许秋只对林澄才会格外坦诚。';
const atScene = '许秋在救援现场时很少坦白自己的想法。';
const targetId = player;
const role = { characterId: actor, name: '许秋', modules: ['relationship', 'personality'],
    materials: [shared, withPlayer, atScene] };
const frame = {
    currentUserId: player, currentUserName: '林澄', roles: [role],
    current: [{ messageRef: 'm', speakerId: actor, speaker: '许秋', text: starting + change + inScene }],
    allowRelationshipInitialization: true, initializePersonality: true,
};
const cited = quote => ({ messageRef: 'm', quote });
const initialization = { source: 'current', stage: 2, position: 0.75, ...cited(starting) };
const liking = { field: 'liking', direction: 1, grade: 'light', strength: 50, matter: '初次谈心', ...cited(change) };
const trust = { ...liking, field: 'trust', ...cited(inScene) };
const anchor = (level, materialIndex, selector) => ({
    code: '01', level, materialIndex, stability: 'general', quote: role.materials[materialIndex],
    scope: selector ? 'conditional' : 'shared', ...selector,
});

function assess(row, anchors = [], request = frame, observations = []) {
    const raw = { relationship: { characters: [{ characterId: actor, targetId, ...row }] },
        personality: { characters: [{ characterId: actor, anchors, observations }] } };
    const parsed = parseJudgeResponse(JSON.stringify(raw), request);
    const projection = calculateJudgementPreview({ sections: parsed.sections, frame: request, timing: {} });
    return { parsed, ...projection, actor: projection.calculation?.characters.find(row => row.characterId === actor) };
}

test('repeated relationship introductions can be located by exact offsets (R-X-07)', () => {
    const text = starting + '许秋收起杯子。' + starting;
    const request = { ...frame, current: [{ ...frame.current[0], text }] };
    assert.match(JSON.parse(buildJudgeRequest(request)[3].content).repeatedQuoteGuide, /passageStart/);
    const result = assess({ initialization: { ...initialization, passageStart: text.lastIndexOf(starting) } }, [], request);
    assert.deepEqual(result.parsed.diagnostics, []);
    assert.equal(result.parsed.sections.relationship.characters[0].initialization.passageStart, text.lastIndexOf(starting));
    assert.ok(assess({ initialization }, [], request).parsed.diagnostics.some(d => d.code === 'ambiguous-evidence'));
});

test('D7 latest-floor preview shows six separate scores and settles an explicit light shift once（R-REL-02）', () => {
    const rules = JSON.parse(buildJudgeRequest(frame)[3].content);
    assert.ok(rules.relationshipInitialization);
    const res = assess({ initialization, effects: [liking, { ...liking, matter: '同一次谈心的另一说法' }] });
    assert.deepEqual(res.parsed.diagnostics, []);
    assert.deepEqual(Object.keys(res.actor.relationship.fields).sort(),
        ['attachment', 'liking', 'resentment', 'respect', 'tension', 'trust']);
    assert.equal(res.actor.relationship.fields.trust, 0);
    assert.equal(res.actor.relationship.fields.attachment, 0);
    assert.equal(res.actor.relationship.fields.resentment, 0);
    assertNear(res.actor.relationship.fields.liking, 0.55);
    assert.equal(res.actor.relationship.changes.length, 1);
    assert.deepEqual(assess({ initialization, effects: [liking] }).actor, res.actor);
});

test('an explicit feeling of greater trust can precede an intention; the intention is no independent proof（R-REL-03）', () => {
    const withWillingness = '许秋感到更信任林澄，愿意把驿站钥匙交给她。';
    function evaluate(sentence) {
        const request = { ...frame, current: [{ ...frame.current[0], text: starting + sentence }] };
        return assess({ initialization, effects: [{ ...trust, ...cited(sentence) }] }, [], request);
    }
    const accepted = evaluate(withWillingness);
    assert.ok(accepted.actor.relationship.fields.trust > 0);
    assert.equal(accepted.actor.relationship.changes.length, 1);
    assert.deepEqual(accepted.actor.relationship.changes[0].corroboration, []);
    for (const sentence of [
        '许秋以为林澄更信任自己，愿意把驿站钥匙交给她。',
        '许秋假装更信任林澄，愿意把驿站钥匙交给她。',
        '许秋感到更信任林澄，愿意把驿站钥匙交给她其实没有这回事。',
        '林澄感到更信任许秋，愿意把驿站钥匙交给她。',
        '许秋感到更信任陶夏，愿意把驿站钥匙交给她。',
        '许秋愿意把驿站钥匙交给林澄。',
    ]) assertNear(evaluate(sentence).actor.relationship.fields.trust, 0, sentence);
});

for (const { field, stage, start, attitude, shift, boundary } of [
    { field: 'trust', stage: 2, start: starting, attitude: '许秋向来信任林澄。', shift: '许秋更信任林澄。', boundary: 60 },
    { field: 'attachment', stage: 3, start: '许秋与林澄十分亲近。', attitude: '许秋一直依恋林澄。', shift: '许秋更依恋林澄。', boundary: 80 },
]) {
    test(`D8 native ${field} ${stage}→${stage + 1} stays in the relationship; independent behavior votes once（R-X-05）`, () => {
        const behavior = '许秋独自把工具按编号分门别类地收进柜子。';
        const request = { ...frame, current: [{ ...frame.current[0], text: start + attitude + shift + behavior }] };
        const anchors = [anchor(1, 0)];
        const effect = { field, direction: 1, grade: 'light', strength: 80, matter: '态度变化', ...cited(shift) };
        const observation = { code: '17', direction: 1, contextId: '收纳工具', sourceType: 'present',
            sourceTag: 'nonUser', ...cited(behavior) };
        for (const [value, expectedBand] of [[boundary - 0.2, stage + 1], [boundary - 5, stage]]) {
            const row = { initialization: { source: 'current', stage, position: 0.5, ...cited(start) },
                baselines: [{ field, value, source: 'current', ...cited(attitude) }] };
            const baseline = assess(row, anchors, request).actor;
            const changed = { ...row, effects: [effect] };
            const relationOnly = assess(changed, anchors, request);
            assert.deepEqual(relationOnly.parsed.diagnostics, []);
            const [event] = relationOnly.actor.relationship.changes;
            assert.deepEqual([event.beforeBand, event.afterBand], [stage, expectedBand]);
            assert.equal(event.primary.quote, shift);
            assert.ok(relationOnly.actor.relationship.fields[field] > baseline.relationship.fields[field]);
            assert.deepEqual(relationOnly.actor.personality, baseline.personality);

            const targeted = { code: '08', direction: 1, contextId: '与林澄相处', sourceType: 'present',
                targetSpecific: true, ...cited(shift) };
            const mixed = assess(changed, anchors, request, [targeted, observation, { ...observation, contextId: '整理器材' }]);
            assert.deepEqual(mixed.parsed.diagnostics.map(issue => issue.code), ['target-specific-personality-observation']);
            assert.deepEqual(mixed.actor.relationship, relationOnly.actor.relationship);
            const accepted = mixed.actor.personality.facets['17'].pendingEvidence;
            assert.equal(accepted.length, 1);
            assert.deepEqual([accepted[0].messageRef, accepted[0].quote, accepted[0].sourceTag], ['m', behavior, 'nonUser']);
            const direct = assess(row, anchors, request, [observation]);
            assert.deepEqual(mixed.actor.personality, direct.actor.personality);
            assert.deepEqual(mixed.actor.personality.facets['08'], baseline.personality.facets['08']);
        }
    });
}

test('D7 preview excludes unverified stages and another player while retaining independent current evidence（R-REL-01）', () => {
    const req = { ...frame, roles: [{ ...role, materials: ['好感 85'] }] };
    const forged = { source: 'card', materialIndex: 0, quote: '好感 85', stage: 3, position: 1 };
    for (const row of [{ effects: [liking] }, { initialization: forged, effects: [liking] },
        { initialization, targetId: 'other', effects: [liking] }]) {
        const res = assess(row, [], req);
        const relation = res.actor.relationship;
        assert.equal(relation.stage, null);
        assert.equal(relation.targetId, targetId);
        assert.equal(relation.fields.trust, 0);
        assertNear(relation.fields.liking, row.targetId ? 0 : 0.55);
        assert.equal(relation.changes.length, row.targetId ? 0 : 1);
    }
    const failed = calculateJudgementPreview({ frame, timing: {}, failedSections: ['relationship'],
        sections: { relationship: { characters: [{ characterId: actor, targetId, initialization, effects: [] }] } } });
    const relation = failed.calculation.characters.find(row => row.characterId === actor).relationship;
    assert.deepEqual(Object.values(relation.fields), [0, 0, 0, 0, 0, 0]);
    assert.deepEqual(relation.changes, []);
});

test('D7 binds an exact card condition at the normal decode/preview entry, with one shared current（R-REL-04）', () => {
    const generic = anchor(1, 0);
    const target = anchor(5, 1, { targetId });
    const scene = anchor(-4, 2, { contextId: '救援现场' });
    const row = { initialization, effects: [trust] };
    const both = assess(row, [generic, scene, target]);
    assert.deepEqual(both.parsed.diagnostics, []);
    const getChange = result => result.actor.relationship.changes[0];
    assert.equal(both.actor.personality.facets['01'].baseline, 58);
    assert.equal(Object.keys(both.actor.personality.facets).length, 59);
    assert.equal(both.actor.personality.relationshipProfiles.length, 2);
    assert.deepEqual(getChange(both).matchedProfiles.map(p => p.quote), [withPlayer]);
    const onlyScene = assess(row, [generic, scene]);
    assert.deepEqual(getChange(onlyScene).matchedProfiles.map(p => p.quote), [atScene]);
    assert.ok(getChange(both).speed > getChange(onlyScene).speed);
    const wrong = assess(row, [generic, { ...scene, contextId: '别处' }]);
    assert.deepEqual(getChange(wrong).matchedProfiles, []);
    assert.ok(wrong.parsed.diagnostics.some(issue => issue.code === 'invalid-personality-condition'));
});
