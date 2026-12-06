import assert from 'node:assert/strict';
import test from 'node:test';
import { advanceEmotionCandidates, emotionCandidateTargets, emotionReviewVotes,
    validateEmotionCandidateTargets } from '../src/domain/emotion/candidates.js';
import { reduceEmotionTurn } from '../src/domain/emotion/index.js';
import { reduceRelationshipTurn } from '../src/domain/relationship/index.js';
import { parseJudgeResponse } from '../src/judge/response.js';
import { buildJudgeRequest } from '../src/judge/request.js';

const characterId = 'xu', user = 'lin', targetId = user;
const roles = [{ characterId, name: '许秋', modules: ['emotion', 'relationship', 'personality'] }];
const change = '许秋对林澄多了一分好感。';
function floor(previous, turnId, quote, sceneQuote, { sourceId = '同行', operation = 'stimulus',
    rootId = 'joy', strength = 65, target = user, minute = 100, spanTier } = {}) {
    const messageRef = 'message-' + turnId;
    const current = [{ messageRef, speakerId: characterId, turnId, text: (sceneQuote ?? '') + quote }];
    const source = { sourceId, strength, quote, messageRef, targetId: target, targetEvidence: { messageRef, quote },
        ...(sceneQuote && { sceneEvidence: { kind: 'start', messageRef, quote: sceneQuote } }) };
    const frame = { roles, currentUserId: user, currentUserName: '林澄', current };
    const raw = { emotion: { characters: [{ characterId, roots: [{ rootId, [operation]: [source] }] }] } };
    const { sections } = parseJudgeResponse(JSON.stringify(raw), frame);
    const emotion = reduceEmotionTurn(previous?.emotion, { characterId, observations: sections.emotion.characters[0].roots,
        storyMinute: minute, consumedKeys: previous?.consumedKeys });
    const input = { sections, events: emotion.events, turnId, storyMinute: minute, current, currentUserId: user, spanTier };
    return { ...frame, emotion: emotion.state, consumedKeys: emotion.consumedKeys, input,
        queue: advanceEmotionCandidates(previous?.queue, input) };
}

test('T-X-01/03 distinct scenes form one cross-scene group, only verified targets reach A27（R-X-04）', () => {
    const a = floor(null, 'a', change, '两人刚抵达车站。');
    const b = floor(a, 'b', change, null);
    assert.deepEqual(b.queue.personalityCandidates, []);
    assert.deepEqual(b.queue.relationshipCandidates, []);
    const c = floor(b, 'c', change, '次日两人回到家中。', { minute: 160 });
    assert.deepEqual(c.queue.personalityCandidates.map(item => item.code), ['08', '49', '51']);
    const [personality] = c.queue.personalityCandidates;
    assert.deepEqual(personality.payload, { emotionId: personality.payload.emotionId, rootId: 'joy',
        次数: 3, 场景数: 2, 持续剧情分钟: 60 });
    assert.equal(c.queue.relationshipCandidates.length, 1);
    assert.deepEqual(advanceEmotionCandidates(c.queue, c.input), c.queue);
    const invalid = floor(a, 'c', '林澄在场，许秋对陈新生气。', '下午大家返回办公室。');
    assert.deepEqual(invalid.queue.relationshipCandidates, []);
    assert.ok(invalid.queue.personalityCandidates.length);
    const reset = floor(a, 'c', change, '一周后大家返回车站。', { spanTier: 'epoch' });
    assert.deepEqual(reset.queue.relationshipCandidates, []);
    const feedback = { ...c.input, events: c.input.events.map(e => ({ ...e, phase: 'queuedFeedback' })) };
    assert.equal(advanceEmotionCandidates(b.queue, feedback).relationshipCandidates.length, 0);
});

test('A27 accepted historical ref retains original D7 fact identity, and settled batches cannot recirculate（R-X-04）', () => {
    const a = floor(null, 'a', change, '两人刚抵达车站。');
    const b = floor(a, 'b', change, '次日回到家中。', { minute: 140 });
    const [candidate] = b.queue.relationshipCandidates;
    const frame = { roles, currentUserId: user, currentUserName: '林澄', relationshipCandidates: [candidate],
        current: [{ messageRef: 'next', turnId: 'c', speakerId: characterId, text: '今天他们各自在家工作。' }] };
    const raw = effect => JSON.stringify({ relationship: { characters: [{ characterId, targetId, effects: [effect] }] } });
    const primary = candidate.evidenceRefs[0];
    const effect = { field: 'liking', direction: 1, grade: 'light', strength: 55, matter: '态度改变' };
    const old = parseJudgeResponse(raw({ ...effect, messageRef: primary.messageRef, quote: primary.quote }), a)
        .sections.relationship.characters[0].effects[0];
    const reviewed = parseJudgeResponse(raw({ ...effect, candidateRef: candidate.candidateId, evidenceRefs: [primary.evidenceId] }), frame)
        .sections.relationship.characters[0].effects[0];
    assert.equal(reviewed.factKey, old.factKey);
    assert.equal(reviewed.evidenceId, old.evidenceId);
    assert.equal(reviewed.quote, change);
    assert.equal(reviewed.storyMinute, 100);
    const initial = { source: 'current', stage: 2, position: 0.4, quote: '许秋与林澄相识多年。', evidenceId: 'init' };
    const relationship = reduceRelationshipTurn(undefined, { characterId, targetId, currentUserId: user,
        turnId: 'c', effects: [reviewed], initialization: initial, storyMinute: 185 });
    assert.equal(relationship.changes[0].primary.evidenceId, primary.evidenceId);
    assert.equal(relationship.changes[0].minute, 185);
    const done = advanceEmotionCandidates(b.queue, { currentUserId: user, relationshipReviewsComplete: [candidate.candidateId] });
    assert.deepEqual(done.relationshipCandidates, []);
    assert.equal(done.personalityCandidates.length, b.queue.personalityCandidates.length);
});

test('A27 keeps an unresolved player-directed fact across an overnight gap; time alone cannot supply a new scene（R-X-04）', () => {
    const a = floor(null, 'a', change, '两人刚抵达车站。');
    const gap = { minute: 1200, spanTier: 'gap' };
    const unknownScene = floor(a, 'b', change, null, gap);
    assert.deepEqual(unknownScene.queue.relationshipCandidates, []);
    const nextScene = floor(a, 'b', change, '次日两人回到家中。', gap);
    assert.equal(nextScene.queue.relationshipCandidates.length, 1);
    assert.deepEqual(nextScene.queue.relationshipCandidates[0].evidenceRefs.map(ref => ref.turnId), ['a', 'b']);
    assert.deepEqual(nextScene.queue.personalityCandidates, []);
    assert.deepEqual(advanceEmotionCandidates(nextScene.queue, nextScene.input), nextScene.queue);
    const third = floor(nextScene, 'c', change, '下班后两人来到球场。', { minute: 1235 });
    assert.deepEqual(third.queue.personalityCandidates[0].evidenceRefs.map(ref => ref.turnId), ['b', 'c']);
});

test('T1 review preserves the selected original, can support multiple B.14 dimensions and rejects invented refs（R-X-17）', () => {
    const a = floor(null, 'a', change, '两人刚抵达车站。');
    const b = floor(a, 'b', change, '次日回到家中。', { minute: 140 });
    const candidates = b.queue.personalityCandidates;
    const frame = { ...b, personalityCandidates: candidates };
    const sent = JSON.parse(buildJudgeRequest(frame)[3].content).personalityCandidates;
    assert.equal(sent.length, 3);
    assert.ok(sent.every(c => c.evidenceRefs.every(ref => !Object.hasOwn(ref, 'message'))));
    const reviews = candidates.map(c => ({ candidateRef: c.candidateId, code: c.code, direction: c.direction,
        evidenceRef: c.evidenceRefs[0].evidenceId }));
    const parsed = parseJudgeResponse(JSON.stringify({ personality: { characters: [{ characterId,
        candidateReviews: [...reviews, { ...reviews[0], evidenceRef: 'current-floor-invention' }] }] } }), frame);
    assert.equal(parsed.diagnostics.length, 1);
    const votes = emotionReviewVotes(candidates, parsed.sections.personality.characters[0].candidateReviews);
    assert.deepEqual(votes.map(v => v.code), ['08', '49', '51']);
    assert.ok(votes.every(v => v.kind === 'emotion' && v.turnId === 'a' && v.absMinutes === 100
        && v.quote === change && v.evidenceId === reviews[0].evidenceRef));
    assert.deepEqual(emotionCandidateTargets('guilt').map(([code]) => code), ['08', '49', '46']);
    assert.deepEqual(emotionCandidateTargets('relief'), []);
    for (const items of [[['09', 1]], [['48', 1]], [['08', 1], ['08', 1]]]) {
        assert.throws(() => validateEmotionCandidateTargets('guilt', items), RangeError);
    }
    assert.throws(() => validateEmotionCandidateTargets('relief', [['08', 1]]), RangeError);
});
