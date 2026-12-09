import test from 'node:test';
import assert from 'node:assert/strict';
import { parseJudgeResponse } from '../src/judge/response.js';
import { runJudgement } from '../src/judge/run.js';
import { settleTurn } from '../src/domain/turn.js';
import { resolveStoryClock } from '../src/domain/time/index.js';

const actor = { characterId: 'mara', name: '阿夏', modules: ['emotion', 'personality', 'state'] };
const player = '小池';
function run(text, payload, options = {}) {
    const frame = { current: [{ messageRef: 'm', text, speakerId: actor.characterId, speaker: actor.name }],
        currentUserId: 'u', currentUserName: player, roles: [actor], separationEligible: [actor.characterId],
        emotionTimingVersion: 1, ...options };
    const parsed = parseJudgeResponse(JSON.stringify(payload), frame);
    assert.equal(parsed.ok, true);
    return { parsed, frame };
}
const character = props => ({ characters: [{ characterId: actor.characterId, ...props }] });
const ref = quote => ({ messageRef: 'm', quote });

test('辨别列车两端的已分离双方、定向感受及单独值夜的来源，拒绝错人和非现实决定', () => {
    const quote = '阿夏在北站下了车，小池的末班车却驶往南城。';
    const basis = { kind: 'apart', actual: true, actorQuote: '阿夏', targetId: 'u', targetQuote: player, factQuote: '末班车却驶往南城' };
    const observe = basis => run(quote, { emotion: character({ roots: [], separation: { ...ref(quote), targetId: 'u', basis } }) })
        .parsed.sections.emotion.characters[0]?.separation;
    assert.equal(observe(basis).targetId, 'u');
    assert.equal(observe({ ...basis, targetId: 'other' }), undefined);
    assert.equal(observe({ ...basis, actual: false }), undefined);
    const imagined = '如果' + quote;
    assert.equal(run(imagined, { emotion: character({ roots: [],
        separation: { ...ref(imagined), targetId: 'u', basis } }) }).parsed.sections.emotion.characters[0]?.separation, undefined);
    const blame = '阿夏把这笔账全记在小池头上。';
    const targeted = { kind: 'directed', actual: true, actorQuote: '阿夏', targetQuote: player, targetId: 'u', factQuote: '把这笔账全记在小池头上' };
    const emotion = basis => run(blame, { emotion: character({ roots: [{ rootId: 'anger', stimulus: [
        { sourceId: '欠账', strength: 30, ...ref(blame), targetId: 'u', targetEvidence: { ...ref(blame), basis } },
    ] }] }) }).parsed.sections.emotion.characters[0].roots[0].stimulus[0];
    assert.equal(emotion(targeted).directedTarget, true);
    assert.equal(emotion({ ...targeted, targetQuote: '第三人' }).directedTarget, undefined);
    const solo = '阿夏包下了整栋无人值守的旧楼，逐层核对每一扇窗。';
    const source = { kind: 'solo', actual: true, actorQuote: '阿夏', factQuote: '整栋无人值守的旧楼' };
    const personality = sourceBasis => run(solo, { personality: character({ observations: [{ ...ref(solo), code: '17',
        direction: 1, contextId: '夜巡', sourceType: 'present', sourceTag: 'nonUser', sourceBasis }] }) })
        .parsed.sections.personality.characters[0].observations[0];
    assert.equal(personality(source).sourceTag, 'nonUser');
    assert.equal(personality({ ...source, kind: 'user' }).sourceTag, undefined);
    const narrated = run(solo, { personality: character({ observations: [{ ...ref(solo), code: '17',
        direction: 1, contextId: '夜巡', sourceType: 'present', sourceTag: 'nonUser', sourceBasis: source }] }) },
    { current: [{ messageRef: 'm', text: solo, speakerId: 'narrator', speaker: '旁白' }] });
    assert.equal(narrated.parsed.sections.personality.characters[0].observations[0].sourceTag, 'nonUser');
});

test('同一长句的独立动作和情绪各自入账，同一刺激换名不重复，历史转述与当下的新反应分开', () => {
    const text = '阿夏把账单一张张排齐，想到旧事手指又开始发抖。';
    const emotion = { sourceId: '旧事', strength: 40, occurrence: 'reaction', ...ref(text), factQuote: '手指又开始发抖' };
    const p = { ...ref(text), factQuote: '把账单一张张排齐', code: '17', direction: 1, contextId: '账单', sourceType: 'present' };
    const evaluate = rows => {
        const { frame, parsed } = run(text, { emotion: character({ roots: [{ rootId: 'fear', stimulus: rows }] }),
            personality: character({ observations: [p] }) });
        return settleTurn(null, { frame, sections: parsed.sections });
    };
    const one = evaluate([emotion]);
    const twice = evaluate([emotion, { ...emotion, sourceId: '另一个概括' }]);
    assert.equal(one.evidenceAtoms.length, 2);
    assert.ok(one.characters.mara.emotion.roots.fear.value > 0);
    assert.equal(twice.characters.mara.emotion.roots.fear.value, one.characters.mara.emotion.roots.fear.value);
    assert.equal(evaluate([{ ...emotion, occurrence: 'recalled' }]).characters.mara.emotion.roots.fear.value, 0);
});

test('一周后、实际跨过一周、未来约定、虚数、绝对戳、无时锚分别结算', async () => {
    assert.equal(resolveStoryClock(100, '一周后。').delta, 10080);
    assert.equal(resolveStoryClock(100, '一周后再来。').source, 'none');
    const text = '两次钟声之间整整一周悄无声息地溜走，阿夏重新打开大门。';
    const elapsed = { ...ref(text), actual: true, durationQuote: '一周', transitionQuote: '一周悄无声息地溜走' };
    const { frame, parsed } = run(text, { elapsed });
    assert.equal(parsed.elapsedEvidence.minutes, 10080);
    assert.equal(resolveStoryClock(null, text, { elapsedEvidence: parsed.elapsedEvidence }).source, 'none');
    assert.equal(resolveStoryClock(100, text, { elapsedEvidence: parsed.elapsedEvidence }).delta, 10080);
    assert.equal(resolveStoryClock(100, '时间：2026年1月5日 10:00', { elapsedText: text, elapsedEvidence: parsed.elapsedEvidence }).source, 'absolute');
    assert.equal(run(text, { elapsed: { ...elapsed, durationQuote: '三周' } }).parsed.elapsedEvidence, undefined);
    const enough = text + '窗前的记录还在，门旁的灯也是旧时的模样。'.repeat(5);
    const result = await runJudgement({ ...frame, current: [{ ...frame.current[0], text: enough }] },
        { mode: 'two-stage', call: async () => ({ content: JSON.stringify({ candidates: [], elapsed }) }) });
    assert.equal(result.status, 'no-change');
    assert.equal(result.elapsedEvidence.minutes, 10080);
});

test('睡足恢复按每轴证据和实际差值，开关、上界、重复报告和仅写经过八小时的对照', () => {
    const text = '阿夏睡足八小时醒来，精神与体力都恢复了。';
    const recovery = { ...ref(text), actual: true, kind: 'sleep', completedQuote: '睡足八小时醒来', actorQuote: '阿夏', stress: 47, fatigue: 81 };
    const previous = { characters: { mara: { realtime: { load: { stress: 70, fatigue: 85 } } } } };
    const evaluate = (props, loadEnabled = true) => {
        const { parsed, frame } = run(text, { state: character(props) }, { loadEnabled });
        return settleTurn(previous, { sections: parsed.sections, frame }).characters.mara;
    };
    const delta = { ...ref(text), cause: '休息', amount: -8 };
    const result = evaluate({ recovery, fatigueDelta: delta });
    assert.deepEqual(result.realtime.load, { stress: 23, fatigue: 4 });
    assert.deepEqual(result.loadChanges, { stress: -47, fatigue: -81 });
    assert.deepEqual(evaluate({ recovery }, false).loadChanges, {});
    assert.deepEqual(evaluate({ recovery: { ...recovery, completedQuote: '八小时' } }).loadChanges, {});
    assert.deepEqual(evaluate({ stressDelta: { ...delta, amount: 40 } }).loadChanges, { stress: 30 });
    assert.deepEqual(evaluate({ stressDelta: { ...delta, cause: '长'.repeat(21) } }).loadChanges, {});
});
