import assert from 'node:assert/strict';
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

function assess(row, anchors = [], request = frame) {
    const raw = { relationship: { characters: [{ characterId: actor, targetId, ...row }] },
        personality: { characters: [{ characterId: actor, anchors }] } };
    const parsed = parseJudgeResponse(JSON.stringify(raw), request);
    const projection = calculateJudgementPreview({ sections: parsed.sections, frame: request, timing: {} });
    return { parsed, ...projection, actor: projection.calculation?.characters.find(row => row.characterId === actor) };
}

test('D7 latest-floor preview shows six sampled scores and settles an explicit light shift once', () => {
    const rules = JSON.parse(buildJudgeRequest(frame)[3].content);
    assert.ok(rules.relationshipInitialization);
    const res = assess({ initialization, effects: [liking, { ...liking, matter: '同一次谈心的另一说法' }] });
    assert.deepEqual(res.parsed.diagnostics, []);
    assert.deepEqual(Object.keys(res.actor.relationship.fields).sort(),
        ['attachment', 'liking', 'resentment', 'respect', 'tension', 'trust']);
    assert.equal(res.actor.relationship.fields.trust, 53.75);
    assert.equal(res.actor.relationship.fields.attachment, 55);
    assert.equal(res.actor.relationship.fields.resentment, 0);
    assert.ok(res.actor.relationship.fields.liking > 53.75);
    assert.equal(res.actor.relationship.changes.length, 1);
    assert.deepEqual(assess({ initialization, effects: [liking] }).actor, res.actor);
});

test('D7 preview does not build numerical state from a bare native score, a mismatched player or an absent start', () => {
    const req = { ...frame, roles: [{ ...role, materials: ['好感 85'] }] };
    const forged = { source: 'card', materialIndex: 0, quote: '好感 85', stage: 3, position: 1 };
    for (const row of [{ effects: [liking] }, { initialization: forged, effects: [liking] },
        { initialization, targetId: 'other', effects: [liking] }]) {
        const res = assess(row, [], req);
        assert.equal(res.actor?.relationship, undefined);
    }
    const failed = calculateJudgementPreview({ frame, timing: {}, failedSections: ['relationship'],
        sections: { relationship: { characters: [{ characterId: actor, targetId, initialization, effects: [] }] } } });
    assert.equal(failed.calculation, undefined);
});

test('D7 binds an exact card condition at the normal decode/preview entry, with one shared current', () => {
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
