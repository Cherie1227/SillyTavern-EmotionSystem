import assert from 'node:assert/strict';
import test from 'node:test';
import { parseJudgeResponse } from '../../src/judge/response.js';
import { buildJudgeRequest } from '../../src/judge/request.js';
import { prepareTurnFrame, settleTurn } from '../../src/domain/turn.js';
import { relationshipPersonalityCandidates } from '../../src/domain/relationship/candidates.js';
import { createRoleSwitch } from '../../src/domain/roles/index.js';
import { chatDiagnostics } from '../../src/panel/diagnostics.js';
import { currentPlayerRelationships } from '../../src/domain/relationship/index.js';
import { buildTurnInjection } from '../../src/domain/injection/index.js';

const characterId = 'xu.png', currentUserId = 'lin';
const role = { characterId, name: '许秋', modules: ['emotion', 'desire', 'state', 'relationship', 'personality'] };
const stages = '许秋与林澄是熟人。';
const quote = '许秋对林澄多了一分好感，也坦言自己一直把与亲友相伴看得很重。';
const injectionConfig = { roles: [{ ...createRoleSwitch({ characterId, role: 'char' }).characterSwitch, characterName: '许秋' }] };
function input(previous, floor, text, stamp = '2026-12-01 12:00') {
    const [date, time] = stamp.split(' ');
    const timing = { absoluteText: '<!-- SDC-start | date=' + date + ' | time=' + time + ' -->', elapsedText: text };
    const frame = prepareTurnFrame(previous, { currentUserId, currentUserName: '林澄', roles: [role],
        current: [{ messageRef: floor, turnId: floor, speakerId: characterId, speaker: '许秋', isUser: false, text }],
        allowRelationshipInitialization: true, initializePersonality: true }, timing);
    return { timing, frame, injectionConfig };
}
function decodeTurn(previous, input, raw) {
    const result = parseJudgeResponse(JSON.stringify(raw), input.frame);
    assert.deepEqual(result.diagnostics, []);
    return settleTurn(previous, { ...input, sections: result.sections, failedSections: result.failedSections });
}
function start() {
    const baseline = '许秋一直很喜欢林澄。';
    const attachment = '许秋一直很依恋林澄。';
    const body = stages + baseline + attachment + quote;
    const first = input(undefined, 'first', body);
    first.frame.current[0].sceneId = '茶室';
    const res = decodeTurn(undefined, first, { relationship: { characters: [{ characterId, targetId: currentUserId,
        initialization: { source: 'current', stage: 2, position: 0.99, messageRef: 'first', quote: stages },
        baselines: [
            { source: 'current', field: 'liking', value: 59.5, messageRef: 'first', quote: baseline },
            { source: 'current', field: 'attachment', value: 58, messageRef: 'first', quote: attachment },
        ],
        effects: [{ field: 'liking', direction: 1, matter: '相识', grade: 'light', strength: 80, messageRef: 'first', quote }],
    }] } });
    return res;
}

test('T-X-04/T-SEQ-05 a genuine event crossing is eligible on the following turn and keeps its source clock（R-X-05、R-REL-13、R-SEQ-05）', () => {
    const previous = start();
    assert.deepEqual(previous.relationshipPersonalityCandidates.map(c => c.code), ['41', '07']);
    assert.equal(Object.keys(previous.characters[characterId].personality.facets).length, 59);
    assert.ok(Object.values(previous.characters[characterId].personality.facets).every(facet => !facet.pendingEvidence.length));
    const next = input(previous, 'second', '许秋端起茶杯，轻轻把杯盖搁在桌面上。', '2026-12-01 12:10');
    const offered = JSON.parse(buildJudgeRequest(next.frame)[3].content).personalityCandidates;
    const candidateRef = offered.find(c => c.code === '41').candidateRef;
    const raw = { personality: { characters: [{ characterId, candidateReviews: [{ candidateRef, code: '41', direction: 1 }] }] } };
    const result = decodeTurn(previous, next, raw);
    const facet = result.characters[characterId].personality.facets['41'];
    assert.equal(facet.pendingEvidence.length, 1);
    assert.deepEqual([facet.pendingEvidence[0].turnId, facet.pendingEvidence[0].absMinutes, facet.pendingEvidence[0].quote],
        ['first', previous.storyMinute, quote]);
    assert.notEqual(result.storyMinute, previous.storyMinute);
    assert.equal(facet.current, facet.baseline);
    assert.deepEqual(result.relationshipPersonalityCandidates, []);
    assert.deepEqual(decodeTurn(previous, next, raw), result);
    const later = input(previous, 'future', '许秋向窗外看去。', '2026-12-12 12:00');
    assert.deepEqual(later.frame.personalityCandidates, []);
});

test('T2 rejects self-attribution, descent and two incompatible facet nominations from a single event（R-X-05、R-X-07）', () => {
    const prior = start();
    const [event] = prior.characters[characterId].relationship.changes;
    const meta = { currentUserId, turnId: 'first', storyMinute: null };
    const candidates = relationshipPersonalityCandidates([{ ...event, lineage: [{ characterId, code: '41' }] },
        { ...event, beforeBand: 3, afterBand: 2 }, { ...event, kind: 'decay' }], meta);
    assert.deepEqual(candidates.map(c => [c.code, c.storyMinute]), [['07', null]]);
    const next = input(prior, 'second', '许秋独自在家看书。');
    const raw = { personality: { characters: [{ characterId, candidateReviews:
        next.frame.personalityCandidates.map(c => ({ code: c.code, candidateRef: c.candidateId, direction: 1 })) }] } };
    const result = decodeTurn(prior, next, raw);
    assert.equal(Object.keys(result.characters[characterId].personality.facets).length, 59);
    assert.ok(Object.values(result.characters[characterId].personality.facets).every(facet => !facet.pendingEvidence.length));
    assert.equal(result.relationshipPersonalityCandidates.length, 2);
});

test('legacy checkpoints preserve only this character to this player, including valid author fields (R-REL-01)', () => {
    const good = start();
    assert.equal(currentPlayerRelationships(good, currentUserId), good);
    const old = structuredClone(good);
    const person = old.characters[characterId];
    person.authorRelationship = { state: { characterId, targetId: currentUserId, entries: [] },
        fields: { trust: 27 }, mappedFields: ['trust'] };
    person.relationshipState.targetId = 'npc';
    person.relationship.targetId = 'npc';
    const restored = currentPlayerRelationships(old, currentUserId);
    assert.deepEqual(restored.characters[characterId].relationship.fields, { trust: 27 });
    assert.equal(restored.characters[characterId].relationshipState, undefined);
    assert.equal(person.relationship.targetId, 'npc');
    delete person.authorRelationship;
    for (const mistake of [{ targetId: 'npc' }, { characterId: currentUserId, targetId: characterId }, { targetId: undefined }]) {
        person.relationship = { fields: { trust: 99 }, ...mistake };
        const turn = input(old, 'restore', '许秋翻开书。');
        assert.deepEqual(turn.frame.relationshipFacts, []);
        const reconstructed = settleTurn(old, { ...turn, sections: {} });
        const relation = reconstructed.characters[characterId].relationship;
        assert.deepEqual(Object.values(relation.fields), [0, 0, 0, 0, 0, 0]);
        assert.equal(relation.targetId, currentUserId);
        assert.equal(relation.stage, null);
        assert.deepEqual(reconstructed.characters[characterId].relationshipState.entries, []);
    }
    delete person.relationshipState;
    person.relationship = { targetId: currentUserId, fields: { trust: 27 } };
    assert.deepEqual(currentPlayerRelationships(old, currentUserId).characters[characterId].relationship.fields, { trust: 27 });
});

test('a sourced stage alone leaves all six fields at zero and emits no attitude or trend', () => {
    const prefix = input(undefined, 'first', '许秋独自走到了窗前。');
    const base = settleTurn(undefined, { ...prefix, sections: {} });
    const before = base.characters[characterId].relationship;
    assert.deepEqual(Object.values(before.fields), [0, 0, 0, 0, 0, 0]);
    assert.deepEqual(new Set(before.unobservedFields), new Set(Object.keys(before.fields)));
    assert.doesNotMatch(base.injection, /<relationship\b/u);
    const next = input(base, 'introduced', stages);
    assert.ok(!next.frame.separationEligible.includes(characterId));
    const established = decodeTurn(base, next, { relationship: { characters: [{ characterId, targetId: currentUserId,
        initialization: { source: 'current', stage: 2, position: 0.4, messageRef: 'introduced', quote: stages }, effects: [] }] } });
    assert.deepEqual(established.characters[characterId].relationship.changes, []);
    assert.equal(established.characters[characterId].relationship.stage, 2);
    assert.deepEqual(Object.values(established.characters[characterId].relationship.fields), [0, 0, 0, 0, 0, 0]);
    assert.deepEqual(established.characters[characterId].relationship.unobservedFields, before.unobservedFields);
    assert.doesNotMatch(established.injection, /<relationship\b/u);
});

test('a read-only neutral relationship does not displace a character with sourced scores from the injection quota', () => {
    const ids = ['aaa', 'zzz'];
    const roles = ids.map((id, i) => ({ ...createRoleSwitch({ characterId: id, role: 'char' }).characterSwitch,
        characterName: ['许秋', '林冬'][i] }));
    const unknown = { targetId: currentUserId, fields: { trust: 0 }, unobservedFields: ['trust'] };
    const actual = { targetId: currentUserId, fields: { trust: 0 } };
    const result = buildTurnInjection({ roles, currentUserId, currentUserName: '林澄',
        characters: { aaa: { relationship: unknown }, zzz: { relationship: actual } },
        current: [{ speakerId: 'aaa', text: '许秋和林冬都在场。' }], settings: { injectionRoleLimit: 1 } });
    assert.match(result.xml, /<character name="林冬"/u);
    assert.doesNotMatch(result.xml, /<character name="许秋"/u);
    assert.deepEqual(result.diagnostics, []);
});

test('T-INT-05 shared passage has one primary fact, separate actors and positions have separate identities (R-X-07/08)', () => {
    const text = quote + '她收起茶盏。' + quote;
    const turn = input(undefined, 'shared', text);
    turn.frame.roles.push({ ...role, characterId: 'other', name: '小南' });
    const repeated = { messageRef: 'shared', quote };
    const first = { ...repeated, passageStart: 0, passageEnd: quote.length };
    const last = { ...repeated, passageStart: text.lastIndexOf(quote) };
    const stimulus = e => ({ ...e, sourceId: '等候', strength: 35, relevance: 1 });
    const observation = e => ({ ...e, code: '17', direction: 1, sourceType: 'present', contextId: '茶室' });
    const readings = { personality: { characters: [{ characterId, observations: [observation(first)] }] },
        emotion: { characters: [{ characterId, roots: [{ rootId: 'joy', stimulus: [first, last, repeated].map(stimulus) }] },
            { characterId: 'other', roots: [{ rootId: 'joy', stimulus: [stimulus(first)] }] }] } };
    const accepted = parseJudgeResponse(JSON.stringify(readings), turn.frame);
    assert.deepEqual(accepted.diagnostics.map(d => d.code), ['ambiguous-evidence']);
    const state = settleTurn(undefined, { ...turn, sections: accepted.sections });
    assert.equal(state.evidenceAtoms.length, 3);
    assert.equal(new Set(state.evidenceAtoms.map(row => row.evidenceId)).size, 3);
    const primary = state.evidenceAtoms.find(row => row.primary === 'personality');
    assert.deepEqual(primary.links, [{ module: 'emotion', linkedFrom: primary.evidenceId }]);
    assert.equal(state.characters[characterId].emotion.roots.joy.sources[0].passageStart, last.passageStart);
    assert.equal(state.characters.other.emotion.roots.joy.sources[0].passageStart, 0);
    assert.deepEqual(settleTurn(undefined, { ...turn, sections: accepted.sections }), state);
});

test('明确的当轮事实可分别作用于两个模块，仍排除同一来源的相反情绪变化', () => {
    const fact = '许秋有条不紊地整理物品，看到东西一件件归位便笑了。';
    const turn = input(undefined, 'one-fact', fact);
    turn.frame.turnEvidenceVersion = 1;
    const proof = { quote:fact, factQuote:fact, messageRef:'one-fact' };
    const stimulus = { ...proof, sourceId:'物品归位', strength:50 };
    const raw = {
        personality:{ characters:[{ characterId, observations:[{ ...proof, code:'17', direction:1, sourceType:'present', contextId:'整理' }] }] },
        emotion:{ characters:[{ characterId, roots:[{ rootId:'joy', stimulus:[stimulus] }] }] },
    };
    const parsed = parseJudgeResponse(JSON.stringify(raw), turn.frame);
    assert.deepEqual(parsed.diagnostics, []);
    const settled = settleTurn(undefined, { ...turn, sections:parsed.sections });
    assert.equal(settled.evidenceAtoms.length, 1);
    assert.ok(settled.characters[characterId].emotion.roots.joy.value > 0);
    raw.emotion.characters[0].roots[0].repair = [stimulus];
    const conflict = parseJudgeResponse(JSON.stringify(raw), turn.frame);
    assert.deepEqual(conflict.sections.emotion.characters[0].roots, []);
    assert.ok(conflict.diagnostics.some(row => row.code === 'conflicting-emotion-observation'));
    assert.equal(conflict.sections.personality.characters[0].observations.length, 1);
});

test('同一段正文同时写出缓和与新的焦虑时，两笔独立变化均保留', () => {
    const repair = '他看到对方放下刀，心里少了些慌乱';
    const stimulus = '那句迟迟没有得到回答的问题，却让他更焦躁';
    const quote = repair + '。' + stimulus + '。';
    const turn = input(undefined, 'mixed-emotion', quote);
    turn.frame.turnEvidenceVersion = 1;
    const proof = { quote, messageRef:'mixed-emotion', sourceId:'这次对峙' };
    for (const exact of [true, false]) {
        const root = { rootId:'anxiety', stimulus:[{ ...proof, strength:55, ...(exact && {factQuote:stimulus}) }],
            repair:[{ ...proof, strength:25, ...(exact && {factQuote:repair}) }] };
        const parsed = parseJudgeResponse(JSON.stringify({emotion:{characters:[{characterId, roots:[root]}]}}), turn.frame);
        const [reading] = parsed.sections.emotion.characters[0].roots;
        assert.equal(reading.stimulus.length, 1);
        assert.equal(reading.repair.length, 1);
        const settled = settleTurn(undefined, { ...turn, sections:parsed.sections });
        assert.ok(settled.characters[characterId].emotion.roots.anxiety.value > 0);
    }
});

test('T-INT-13 a removed actor keeps its values, ages at the actual clock and receives no new observations（R-X-19）', () => {
    const base = input(undefined, 'base', stages + quote);
    const fact = { messageRef: 'base', quote };
    const previous = decodeTurn(undefined, base, {
        emotion: { characters: [{ characterId, roots: [{ rootId: 'anxiety', stimulus: [{ ...fact, sourceId: '担心', strength: 85 }] }] }] },
        state: { characters: [{ characterId, pad: { p: { value: -48, ...fact } }, motion: 8, motionEvidence: fact }] },
    });
    const scene = input(previous, 'absent', '这段时间只有林澄在外地生活。', '2028-12-01 12:00');
    scene.frame.roles = [];
    const result = settleTurn(previous, { ...scene, sections: {} });
    const old = previous.characters[characterId], aged = result.characters[characterId];
    assert.ok(old.emotion.roots.anxiety.value > aged.emotion.roots.anxiety.value);
    assert.deepEqual([old.realtime.pad.p, aged.realtime.pad.p, aged.realtime.motion], [-48, 0, 8]);
    assert.equal(result.clock.tier, 'epoch');
    assert.deepEqual(result.evidenceAtoms, []);
});

test('separation floors require this actor actually parting from this player in the current text（R-X-16、R-REL-01）', () => {
    const previous = start();
    for (const [body, quote, accepted] of [
        ['许秋和林澄已经分隔两地。', '许秋和林澄已经分隔两地。', true],
        ['如果许秋和林澄已经分隔两地，她会写信。', '许秋和林澄已经分隔两地', false],
        ['许秋和林澄一起离开了茶馆。', '许秋和林澄一起离开了茶馆。', false],
        ['许秋和小南已经分隔两地。', '许秋和小南已经分隔两地。', false],
    ]) {
        const turn = input(previous, 'sep', body);
        const parsed = parseJudgeResponse(JSON.stringify({ emotion: { characters: [{ characterId,
            separation: { targetId: currentUserId, quote, messageRef: 'sep' } }] } }), turn.frame);
        assert.equal(Boolean(parsed.sections.emotion.characters[0].separation), accepted, body);
    }
});

test('diagnostic export contains verified history coordinates and no chat body or connection credentials（§16.5 诊断、D10 复制诊断验收）', async () => {
    const view = { revision: 4, state: { diagnostics: [{ code: 'error', quote: 'PRIVATE_TEXT' }] },
        activeHeadInput: { apiKey: 'PRIVATE_KEY', failedSections: ['emotion'] },
        historicalReadings: async () => [{ position: 7, turnId: 'a', messageId: 'b', status: 'check', summary: { quote: 'PRIVATE_TEXT' } }] };
    const report = await chatDiagnostics(view);
    assert.equal(report.history[0].status, 'check');
    assert.deepEqual(report.failedSections, ['emotion']);
    assert.ok(!JSON.stringify(report).includes('PRIVATE'));
});
