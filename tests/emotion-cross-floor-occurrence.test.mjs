import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareTurnFrame, settleTurn } from '../src/domain/turn.js';
import { parseJudgeResponse } from '../src/judge/response.js';

const role = { characterId: 'river', name: '河', modules: ['emotion'] };
const root = state => state.characters.river.emotion.roots.anxiety;
function floor(previous, turn, text, makeObservation) {
    const messageRef = 'turn-' + turn;
    const frame = prepareTurnFrame(previous, { currentUserId: 'p', currentUserName: '池', roles: [role],
        current: [{ text, speakerId: 'river', speaker: '河', messageIndex: turn, messageRef }], emotionTimingVersion: 1 }, {});
    const previousSource = frame.emotionSources?.[0];
    const raw = makeObservation(previousSource);
    const op = raw.operation ?? 'stimulus';
    const parsed = parseJudgeResponse(JSON.stringify({ emotion: { characters: [{ characterId: 'river', roots: [{
        rootId: 'anxiety', [op]: [{ sourceId: '渡船赴约', strength: 37, quote: text, messageRef, ...raw }] }] }] } }), frame);
    return { state: settleTurn(previous, { frame, sections: parsed.sections }), parsed, frame };
}

const original = () => floor(null, 1, '池约河明天乘渡船，河担心赶不上。', () => ({})).state;
const former = '河转述昨日的安排，说池早就邀他搭船。';

test('现有来源被跨楼换词重述不再累计，当前独立反应与再次发生仍沿原来源更新', () => {
    const prior = original();
    const initial = root(prior);
    const linked = previous => ({ sourceId: '船上的约定', previousEvidenceId: previous.evidenceId });
    for (const extra of [{}, { occurrence: 'recalled', factQuote: '池早就邀他搭船' },
        { occurrence: 'new' }, { occurrence: 'reaction' }, { occurrence: 'other', factQuote: '池早就邀他搭船' }]) {
        const repeated = floor(prior, 2, former, previous => ({ ...linked(previous), ...extra }));
        assert.deepEqual(root(repeated.state), initial);
    }
    for (const [occurrence, factQuote] of [['reaction', '河手指发颤把车票掉进水中'], ['new', '池又打来电话把会面提前到天亮前']]) {
        const text = former + factQuote + '。';
        const update = floor(prior, 2, text, previous => ({ ...linked(previous), occurrence, factQuote }));
        assert.ok(root(update.state).value > initial.value);
        assert.deepEqual(root(update.state).sources.map(x => x.sourceId), ['渡船赴约']);
        const repeat = floor(update.state, 3, '旁白又说起那次渡船邀约。', previous => ({ ...linked(previous) }));
        assert.equal(repeat.frame.emotionSources[0].evidenceId, root(update.state).sources[0].evidenceId);
        assert.equal(root(repeat.state).value, root(update.state).value);
    }
});
