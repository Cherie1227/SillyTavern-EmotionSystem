import assert from 'node:assert/strict';
import test from 'node:test';
import { createDesire } from '../../src/domain/desire/records.js';
import { prepareTurnFrame, settleTurn } from '../../src/domain/turn.js';
import { parseJudgeResponse } from '../../src/judge/response.js';
import { CURRENT_DESIRE_CAUSAL_VERSION, reduceDesireTurn } from '../../src/domain/desire/index.js';

const actor = 'chen', player = 'lin', goal = '弄清朋友是否已经平安上岸';
const role = { characterId: actor, name: '陈序', modules: ['desire', 'emotion'] };
const record = createDesire(actor, { type: goal, rootCategory: '求证', target: player, polarity: 0,
    goalOrigin: 'first', goalCriterion: { quote: goal }, quote: goal });
const seed = { currentUserId: player, characters: { [actor]: { characterId: actor,
    desire: { desires: [{ ...record, drive: 72, urgency: 100 }] } } } };
const resultText = '陈序打开了写明救援结果的来信。';
const mark = quote => ({ messageRef: 'm', quote });
function reaction(rootId, quote, extra = {}) {
    return { phase: 'outcome', rootId, operation: 'stimulus', strength: 58,
        goalMeaning: '得到了自己一直想确认的消息', causeQuote: '打开了写明救援结果的来信', ...mark(quote), ...extra };
}

function settle(feeling, reactions, observations = [], event = {}, previous = seed) {
    const body = resultText + feeling;
    const frame = prepareTurnFrame(previous, { bootstrapVersion: 1, roles: [role], currentUserId: player,
        currentUserName: '林澄', current: [{ ...mark(body), text: body, speakerId: actor, speaker: role.name }] }, {});
    const raw = { desire: { characters: [{ characterId: actor, desires: [{ id: record.id, goalMatch: { goal, ...mark(body) },
        outcome: { status: 'success', scope: 'step', strength: 60, ...mark(resultText) }, reactions, ...event }] }] },
        emotion: { characters: [{ characterId: actor, roots: observations }] } };
    const parsed = parseJudgeResponse(JSON.stringify(raw), frame);
    const input = { frame, sections: parsed.sections };
    const state = settleTurn(previous, input);
    assert.deepEqual(settleTurn(previous, JSON.parse(JSON.stringify(input))), state);
    return { state, character: state.characters[actor], parsed };
}

test('同一已求证目标，成功获知消息的实际感受可不同，也可没有可确认的情绪', () => {
    for (const [root, feeling] of [['joy', '陈序看见平安二字，笑得停不下来。'], ['sadness', '陈序得知朋友遇难，泪水浸湿信纸。']]) {
        const { character, parsed } = settle(feeling, [reaction(root, feeling)]);
        assert.equal(parsed.ok, true);
        assert.equal(character.desire.desires[0].motivation.lastOutcomeStatus, 'success');
        assert.deepEqual(character.pendingEmotionFeedback.map(x => [x.rootId, x.quote]), [[root, feeling]]);
    }
    assert.deepEqual(settle('陈序把信放进抽屉。', undefined).character.pendingEmotionFeedback, []);
});

test('29 同一恐惧来源的实际修复可以产生宽慰；另一忧虑变强不抵消此修复', () => {
    const previous = structuredClone(seed);
    const sourceId = '担心朋友被困', current = '陈序终于知道朋友已上岸，不再担心朋友被困，松了口气。';
    const elsewhere = '陈序又担心一场新的风暴会毁掉渔船。';
    previous.characters[actor].emotion = { roots: { anxiety: { rootId: 'anxiety', value: 40,
        sources: [{ sourceId, value: 40, relevance: 1, quote: '担心朋友被困', evidenceId: 'earlier' }] } } };
    const roots = [{ rootId: 'anxiety', repair: [{ sourceId, strength: 40, ...mark('不再担心朋友被困') }],
        stimulus: [{ sourceId: '新的风暴', strength: 90, relevance: 1, ...mark(elsewhere) }] }];
    const record = reaction('relief', current, { concern: { rootId: 'anxiety', sourceId, ...mark('不再担心朋友被困') } });
    const { character } = settle(current + elsewhere, [record], roots, {}, previous);
    assert.ok(character.emotion.roots.anxiety.value > 40);
    assert.deepEqual(character.pendingEmotionFeedback.map(row => row.rootId), ['relief']);
    assert.deepEqual(settle(current + elsewhere, [{ ...record, concern: { ...record.concern, sourceId: '另一件事' } }],
        roots, {}, previous).character.pendingEmotionFeedback, []);
    const unrelated = reaction('relief', elsewhere, { concern: record.concern });
    assert.deepEqual(settle(current + elsewhere, [unrelated], roots, {}, previous).character.pendingEmotionFeedback, []);
});

test('21 语义能修正矩阵方向，强烈但无关的情绪不放大目标，克制行动单独不构成意愿改变', () => {
    const previous = structuredClone(seed);
    previous.characters[actor].desire.desires[0].urgency = 10;
    const feeling = '陈序为朋友仍然活着而欣喜若狂。';
    const pursuit = '这份喜悦反而使他越发想弄清朋友到底是否平安上岸。';
    const unrelated = '老师递来的获奖通知令陈序狂喜。';
    const emotion = quote => ({ rootId: 'joy', stimulus: [{ sourceId: quote, strength: 93, relevance: 1, ...mark(quote) }] });
    const basis = { rootId: 'joy', direction: 1, scope: 'goal', actuality: 'asserted', meaning: '朋友可能平安使本人更急于核实其安全',
        emotionEvidence: mark(feeling), ...mark(pursuit), intentQuote: '越发想弄清朋友到底是否平安上岸' };
    function urgency(roots, motive) {
        return settle(feeling + pursuit + unrelated, [], roots, { outcome: undefined, emotionMotive: motive }, previous)
            .character.desire.desires[0].urgency;
    }
    assert.equal(urgency([emotion(unrelated)], undefined), 10);
    assert.equal(urgency([emotion(unrelated)], basis), 10);
    assert.equal(urgency([emotion(feeling)], { ...basis, scope: 'action' }), 10);
    const supported = urgency([emotion(feeling)], basis);
    assert.ok(supported > 10);
    assert.equal(urgency([emotion(feeling), emotion(unrelated)], basis), supported);
});

test('同一对象的焦虑不靠类别表提高紧迫，只有本楼愿望动机证据可以联动', () => {
    const feeling = '陈序很担心林澄。', wanting = '他因此更想弄清朋友是否平安。';
    const text = feeling + wanting;
    const before = { desires:[{ ...record, drive:72, urgency:10 }] };
    const ref = (quote, evidenceId) => ({ messageRef:'m', evidenceId, quote,
        passageStart:text.indexOf(quote), passageEnd:text.indexOf(quote) + quote.length });
    const emotion = ref(feeling, 'feeling');
    const event = { ...emotion, rootId:'anxiety', characterId:actor, targetId:player, targetEvidence:emotion,
        sourceId:'关心', sourceValue:64, previousSourceValue:0, operation:'stimulus', phase:'currentObservation' };
    const options = { characterId:actor, currentUserId:player, causalEvidence:true,
        current:[{ messageRef:'m', text, speakerId:actor }], emotionEvents:[event], emotionRoots:{}, deltaMinutes:0 };
    const claim = { id:record.id, goalEvidence:emotion };
    const urgency = (version, extra = {}) => reduceDesireTurn(before, { ...options,
        desireCausalVersion:version, desires:[{ ...claim, ...extra }] }).state.desires[0].urgency;
    assert.ok(urgency(1) > 10);
    assert.equal(urgency(CURRENT_DESIRE_CAUSAL_VERSION), 10);
    assert.ok(urgency(CURRENT_DESIRE_CAUSAL_VERSION, { emotionMotive: { rootId:'anxiety', direction:1, emotion,
        intent:ref(wanting, 'wanting') } }) > 10);
});

test('直接情绪和欲望后果提到同一个感受，只扣一次；另一独立原因仍可计分', () => {
    const feeling = '陈序见到家人的笔迹，眼眶湿了。';
    const direct = quote => [{ rootId: 'sadness', stimulus: [{ ...mark(quote), sourceId: '判断提取的其他名称', strength: 53, relevance: 1 }] }];
    const other = '陈序想到摔碎的纪念品，鼻子一酸。';
    const covered = settle(feeling, [reaction('sadness', feeling)], direct('眼眶湿了'));
    assert.ok(covered.character.emotion.roots.sadness.value > 0);
    assert.deepEqual(covered.character.pendingEmotionFeedback, []);
    assert.equal(settle(feeling + other, [reaction('sadness', feeling)], direct(other)).character.pendingEmotionFeedback.length, 1);
});

test('行动后没有可证实的后果也能联动实际感受；他人感受、错误原因或无依据的感受不会计入', () => {
    const feeling = '陈序寄出回信后，忍不住期待下一封。';
    const event = { outcome: undefined, response: 'acted', responseEvidence: mark(resultText), actionImpact: 65 };
    const result = settle(feeling, [reaction('hope', feeling, { phase: 'action' })], [], event);
    assert.deepEqual(result.character.pendingEmotionFeedback.map(x => x.rootId), ['hope']);
    const other = '林澄高兴地笑了。';
    assert.deepEqual(settle(other, [reaction('joy', other)]).character.pendingEmotionFeedback, []);
    for (const row of [reaction('joy', '原文中没有这句话'), reaction('joy', feeling, { causeQuote: '另一个目标的结果' })]) {
        const actual = settle(feeling, [row]);
        assert.equal(actual.character.desire.desires[0].motivation.lastOutcomeStatus, 'success');
        assert.deepEqual(actual.character.pendingEmotionFeedback, []);
    }
});

test('同一感受在行动、结果各报一次，下一楼只结算一次，再下一楼没有重复刺激', () => {
    const feeling = '陈序看见好消息，露出了笑容。';
    const event = { response: 'acted', actionImpact: 83, responseEvidence: mark(resultText) };
    const first = settle(feeling, [reaction('joy', feeling, { phase: 'action' }), reaction('joy', feeling)], [], event);
    assert.equal(first.character.pendingEmotionFeedback.length, 1);
    function nextFloor(previous, ref) {
        const frame = prepareTurnFrame(previous, { bootstrapVersion: 1, roles: [role], currentUserId: player,
            currentUserName: '林澄', current: [{ messageRef: ref, text: '光线慢慢暗了下来。', speakerId: actor, speaker: role.name }] }, {});
        return settleTurn(previous, { frame, sections: {} });
    }
    const second = nextFloor(JSON.parse(JSON.stringify(first.state)), 'm2');
    assert.equal(second.characters[actor].emotionEvidenceKeys.length, 1);
    assert.equal(second.characters[actor].emotion.roots.joy.sources.length, 1);
    assert.deepEqual(second.characters[actor].pendingEmotionFeedback, []);
    assert.ok(second.characters[actor].emotion.roots.joy.value > 0);
    const third = nextFloor(second, 'm3');
    assert.deepEqual(third.characters[actor].emotionEvidenceKeys, second.characters[actor].emotionEvidenceKeys);
    assert.equal(third.characters[actor].emotion.roots.joy.value, second.characters[actor].emotion.roots.joy.value);
});
