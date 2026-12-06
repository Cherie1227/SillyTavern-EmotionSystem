import assert from 'node:assert/strict';
import test from 'node:test';
import { buildJudgeRequest } from '../src/judge/request.js';
import { parseJudgeResponse } from '../src/judge/response.js';
import { runJudgement } from '../src/judge/run.js';

const actor = 'xu.png';
const targetId = 'persona:lin';
const oldQuote = '许秋在午餐时坦言，她一直很珍视与朋友们的相聚。';
const currentQuote = '许秋独自在工作间按编号放好整套工具，转身关上柜门。';
const candidate = {
    candidateId: 'liked', characterId: actor, targetId, field: 'liking', beforeBand: 2, afterBand: 3,
    code: '41', quote: oldQuote, contextId: '午餐', turnId: 'old-turn', storyMinute: 12,
    messageRef: 'archived-message', evidenceId: 'accepted-old-evidence', lineage: [],
};
const frame = {
    roles: [{ characterId: actor, name: '许秋', modules: ['personality'] },
        { characterId: 'friend', name: '友人', modules: ['relationship'] }],
    currentUserId: targetId,
    current: [{ messageRef: 'new-message', speakerId: actor, text: currentQuote }],
    personalityCandidates: [candidate],
};
const review = { candidateRef: 'liked', code: '41', direction: -1 };
const reply = (candidateReviews, observations = []) => JSON.stringify({
    personality: { characters: [{ characterId: actor, candidateReviews, observations }] },
});
const roster = (input, options) => JSON.parse(buildJudgeRequest(input, options)[3].content);

test('T2 sends only the focused actor and player’s attested candidates, without archived message handles（R-X-05）', () => {
    const other = (candidateId, extra) => ({ ...candidate, candidateId, ...extra });
    const input = { ...frame, personalityCandidates: [candidate, other('wrong-player', { targetId: 'someone' }),
        other('wrong-actor', { characterId: 'friend' }), other('cycle', { lineage: [{ characterId: actor, code: '41' }] }),
        other('dup', {}), other('dup', {}), other('trust', { field: 'trust' }), other('no-quote', { quote: '' })] };
    assert.deepEqual(roster(input).personalityCandidates, [{ candidateRef: 'liked', code: '41', quote: oldQuote,
        characterId: actor, targetId, field: 'liking', contextId: '午餐' }]);
    const scout = roster(input, { stage: 'scout' });
    assert.deepEqual(scout.personalityReviewActors, [actor]);
    assert.equal(JSON.stringify(scout).includes(oldQuote), false);
    assert.equal(roster(input, { focus: [{ characterId: 'friend', modules: ['personality'] }] }).personalityCandidates, undefined);
    const restricted = { ...input, roles: [{ characterId: actor, modules: ['emotion'] }] };
    assert.equal(roster(restricted).personalityCandidates, undefined);
});

test('T2 decoding accepts only the delivered candidate, its facet and original setting（R-X-05）', () => {
    const input = { ...frame, personalityCandidates: [candidate,
        { ...candidate, candidateId: 'grudge', field: 'resentment', code: '13', contextId: null }] };
    const grudge = { candidateRef: 'grudge', code: '13', direction: -1, contextId: '午餐' };
    const direct = { code: '17', direction: 1, contextId: '工作间', sourceType: 'present',
        messageRef: 'new-message', quote: currentQuote };
    const rejected = [{ ...review, code: '07' }, { ...grudge, direction: 1 }, { ...review, candidateRef: 'missing' },
        { ...grudge, contextId: '工作间' }, { ...review, contextId: '工作间' }, { ...grudge, contextId: undefined },
        { ...review, quote: currentQuote, messageRef: 'new-message' }, { ...review, targetSpecific: true },
        { ...review, evidenceRefs: ['another-event'] }];
    const echoed = { ...review, targetId, quote: oldQuote, sourceTag: 'nonUser', lineage: [{ characterId: 'invented' }] };
    const raw = reply([echoed, grudge, ...rejected], [direct, { ...direct, candidateRef: 'liked' },
        { ...direct, quote: oldQuote, messageRef: 'archived-message' }]);
    const parsed = parseJudgeResponse(raw, input);
    const [row] = parsed.sections.personality.characters;
    assert.deepEqual(row.candidateReviews, [{ ...review, contextId: '午餐' }, grudge]);
    assert.equal(row.observations.length, 1);
    assert.equal(row.observations[0].quote, currentQuote);
    assert.equal(parsed.diagnostics.filter(issue => issue.code === 'unverified-personality-candidate').length, rejected.length + 1);
    assert.ok(parsed.diagnostics.some(issue => issue.code === 'invalid-evidence'));
    const wrongPlayer = parseJudgeResponse(reply([review]), { ...input, currentUserId: 'other' });
    assert.equal(wrongPlayer.sections.personality.characters[0].candidateReviews, undefined);
});

test('T2 shares the two-stage frozen frame and consumes no extra judgement calls（R-X-03）', async () => {
    const input = structuredClone(frame);
    const result = await runJudgement(input, { mode: 'two-stage', call(messages, { stage }) {
        const scope = JSON.parse(messages[3].content);
        if (stage === 'scout') {
            assert.deepEqual(scope.personalityReviewActors, [actor]);
            input.personalityCandidates[0].targetId = 'another';
            return { content: JSON.stringify({ candidates: [{ characterId: actor, modules: ['personality'] }] }) };
        }
        assert.deepEqual(scope.personalityCandidates.map(item => item.candidateRef), ['liked']);
        return { content: reply([review]) };
    } });
    assert.equal(result.calls, 2);
    assert.equal(result.status, 'accepted');
    assert.deepEqual(result.parsed.sections.personality.characters[0].candidateReviews, [{ ...review, contextId: '午餐' }]);
});
