import test from 'node:test';
import assert from 'node:assert/strict';
import { assertNear } from './support/numeric.js';
import { JUDGE_MODULES, parseJudgeResponse } from '../src/judge/response.js';
import { EMOTION_LABELS } from '../src/domain/emotion/roots.js';

const actor = { characterId: 'actor', displayName: '许秋', modules: JUDGE_MODULES };
const messages = [
    { messageRef: 'u', speaker: '林澄', speakerId: 'user', isUser: true, text: '我替你解释。' },
    {
        messageRef: 'a', speaker: '许秋', speakerId: 'actor', isUser: false,
        text: '许秋对林澄多了一分好感。许秋喜欢同事陈新。林澄尊重许秋。许秋一路奔跑，累得坐下。第三者走了。\n许秋的攻略值：72.5',
    },
];
const options = { roles: [actor], current: messages, currentUserId: 'user', currentUserName: '林澄' };
const entry = (character, ...others) => ({ characters: [character, ...others] });
const observation = (quote, messageRef = 'a') => ({ quote, messageRef });
const resolve = (payload, extra) => parseJudgeResponse(JSON.stringify(payload), { ...options, ...extra });

test('情绪和欲望统一接受十七个正式中文名称，派生限制和原文校验照常生效', () => {
    function judge(rootId, fact = observation('第三者走了。')) {
        return resolve({
            emotion: entry({ characterId: 'actor', roots: [{ rootId, stimulus: [{ sourceId: '离场', strength: 38, ...fact }] }] }),
            desire: entry({ characterId: 'actor', inferredCandidates: [
                { rootCategory: '求证', target: 'user', polarity: 0, rootId, ...fact },
            ] }),
        });
    }
    for (const [id, label] of Object.entries(EMOTION_LABELS)) assert.deepEqual(judge(label), judge(id));
    const envy = judge('嫉妒').sections;
    assert.equal(envy.emotion.characters[0].roots[0].rootId, 'envy');
    assert.equal(envy.desire.characters[0].inferredCandidates[0].rootId, 'envy');
    assert.ok(judge('宽慰').diagnostics.some(item => item.code === 'independent-relief'));
    assert.ok(judge('难受').diagnostics.some(item => item.code === 'invalid-emotion-root'));
    assert.equal(judge('嫉妒', observation('不存在的引句')).sections.emotion.characters[0]?.roots?.length ?? 0, 0);
});

test('只有其他模块的观察不可当作本区空观察，显式空数组和有效兄弟区保留（R-CALL-04）', () => {
    for (const [section, foreign] of [['emotion', 'desires'], ['personality', 'roots'], ['desire', 'observations'],
        ['relationship', 'roots'], ['state', 'effects']]) {
        const roles = [{ ...actor, modules: [section] }];
        const mixed = resolve({ [section]: entry({ characterId: actor.characterId, targetId: 'user', [foreign]: [{}] }) }, { roles });
        assert.deepEqual(mixed.failedSections, [section]);
        assert.deepEqual(mixed.diagnostics.find(row => row.code === 'misplaced-character-payload'),
            { section, code: 'misplaced-character-payload', characterId: actor.characterId, index: 0, fields: [foreign] });
        assert.equal(mixed.ok, false);
        const empty = resolve({ [section]: { characters: [] } }, { roles });
        assert.equal(empty.ok, true);
        assert.deepEqual(empty.failedSections, []);
        const absent = resolve({ [section]: entry({ [foreign]: [] }) }, { roles });
        assert.deepEqual(absent.failedSections, [section]);
        assert.deepEqual(absent.diagnostics[0], { section, code: 'missing-character-id', index: 0, fields: ['characterId'] });
    }
    const evidence = observation('许秋一路奔跑');
    const mixed = resolve({
        emotion: entry({ characterId: 'actor', desires: [{}] }),
        state: entry({ characterId: 'actor', roots: [{}], motion: 0, motionEvidence: evidence }),
    }, { roles: [{ ...actor, modules: ['emotion', 'state'] }] });
    assert.deepEqual(mixed.failedSections, ['emotion']);
    assert.equal(mixed.sections.state.characters[0].motion, 0);
});

test('unrequested output cannot authorize itself or clear prior data（R-ROLE-03）', () => {
    const result = resolve({
        state: entry({ characterId: 'actor' }, { characterId: 'unknown' }),
        emotion: entry({ characterId: 'actor' }),
        rationale: 'private rationale',
        external: { ledgerReadings: [] },
    }, { roles: [{ ...actor, modules: ['state', 'personality'] }] });
    assert.deepEqual(result.sections, {
        state: entry({ characterId: 'actor' }),
        personality: { characters: [] },
    });
    assert.deepEqual(result.failedSections, []);
    assert.deepEqual(result.diagnostics.map(item => item.code), [
        'unauthorized-section', 'unauthorized-section', 'unauthorized-character',
    ]);
});

test('only provider length can retain intact prefix sections（R-CALL-04）', () => {
    const body = '{"emotion":{"characters":[]},"state":{"characters":[{"characterId":"actor","reason":"} \\" [ ]"}]},"personality":{"characters":[';
    const roles = [{ ...actor, modules: ['emotion', 'state', 'personality'] }];
    const stopped = parseJudgeResponse(body, { ...options, roles, finishReason: 'stop' });
    assert.equal(stopped.ok, false);
    assert.deepEqual(stopped.sections, {});
    const truncated = parseJudgeResponse(body, { ...options, roles, finishReason: 'length' });
    assert.equal(truncated.ok, true);
    assert.equal(truncated.truncated, true);
    assert.deepEqual(truncated.sections, { emotion: { characters: [] }, state: entry({ characterId: 'actor' }) });
    assert.deepEqual(truncated.failedSections, ['personality']);
    assert.equal(parseJudgeResponse('{}', { ...options, finishReason: 'content_filter' }).ok, false);
});

test('root members beyond malformed JSON and duplicate sections are ineligible（R-CALL-04）', () => {
    const roles = [{ ...actor, modules: ['emotion', 'state', 'personality'] }];
    const body = '{"emotion":{"characters":[]},"state":{"characters":bad},"personality":{"characters":[]}';
    const truncated = parseJudgeResponse(body, { ...options, roles, finishReason: 'length' });
    assert.deepEqual(truncated.sections, { emotion: { characters: [] } });
    assert.deepEqual(truncated.failedSections, ['state', 'personality']);
    const duplicate = parseJudgeResponse('{"emotion":[],"emotion":{"characters":[]},"state":null}', { ...options, roles });
    assert.deepEqual(duplicate.sections, { personality: { characters: [] } });
    assert.deepEqual(duplicate.failedSections, ['emotion', 'state']);
});

test('permitted wrappers are stripped and recorded without finding JSON in arbitrary prose（R-CALL-08）', () => {
    const json = '{"state":{"characters":[]}}';
    const fence = String.fromCharCode(96).repeat(3);
    const stateOnly = { roles: [{ ...actor, modules: ['state'] }] };
    const result = parseJudgeResponse('以下是结果：' + fence + 'json' + json + fence, stateOnly);
    assert.equal(result.ok, true);
    assert.deepEqual(result.diagnostics, [{ code: 'response-format-violation' }]);
    assert.equal(parseJudgeResponse('arbitrary ' + json, stateOnly).ok, false);
    const length = parseJudgeResponse(fence + 'json\n{"state":{"characters":[]}', { ...stateOnly, finishReason: 'length' });
    assert.deepEqual(length.sections, { state: { characters: [] } });
});

test('only evidence with the exact current message reference survives（R-CALL-06）', () => {
    const valid = { ...observation('我替你解释。', 'u'), sourceId: '澄清', strength: 110.8, evidenceId: 'spoof' };
    const current = { ...observation('许秋对林澄多了一分好感。'), sourceId: '维护', strength: 40, relevance: -1 };
    const response = { emotion: entry({ characterId: 'actor', roots: [
        { rootId: 'joy', stimulus: [valid, current, { ...valid, messageRef: 'a' }, { ...valid, strength: '75' }] },
        { rootId: 'surprise', stimulus: [valid] },
        { rootId: 'relief', stimulus: [valid] },
    ] }) };
    const result = resolve(response);
    const [root] = result.sections.emotion.characters[0].roots;
    assert.equal(result.sections.emotion.characters[0].roots.length, 1);
    assert.deepEqual(root.stimulus.map(item => [item.messageRef, item.strength, item.relevance]), [['u', 100, 1], ['a', 40, 0]]);
    assert.notEqual(root.stimulus[0].evidenceId, 'spoof');
    assert.equal(root.stimulus[0].evidenceId, resolve(response).sections.emotion.characters[0].roots[0].stimulus[0].evidenceId);
    const ambiguous = resolve(response, { current: [...messages, { ...messages[0] }] });
    assert.equal(ambiguous.sections.emotion.characters[0].roots[0].stimulus.length, 1);
});

test('emotion target is stripped with missing, unknown or cross-message attribution（R-X-04）', () => {
    const quote = '许秋对林澄多了一分好感。';
    const basic = { ...observation(quote), sourceId: '维护', strength: 60 };
    const result = resolve({ emotion: entry({ characterId: 'actor', roots: [{
        rootId: 'joy', stimulus: [
            { ...basic, targetId: 'user', targetEvidence: observation(quote) },
            { ...basic, targetId: '林澄', targetEvidence: observation(quote) },
            { ...basic, targetId: 'user', targetEvidence: observation('我替你解释。', 'u') },
        ],
    }] }) });
    const stimuli = result.sections.emotion.characters[0].roots[0].stimulus;
    assert.deepEqual(stimuli.map(item => item.targetId), ['user', undefined, undefined]);
});

test('one bad state field does not retract evidenced siblings（R-CALL-06）', () => {
    const result = resolve({ state: entry({
        characterId: 'actor',
        pad: {
            p: { value: 37, ...observation('许秋一路奔跑') },
            a: { value: 101, ...observation('许秋一路奔跑') },
        },
        motion: 89,
        motionEvidence: observation('我替你解释。'),
        stressDelta: { amount: '12', cause: '跑动', ...observation('许秋一路奔跑') },
        fatigueDelta: { amount: 8.5, cause: '跑动', ...observation('累得坐下') },
    }) });
    const [state] = result.sections.state.characters;
    assert.equal(state.pad.p, 37);
    assert.equal(state.pad.a, undefined);
    assert.equal(state.motion, undefined);
    assert.equal(state.stressDelta, undefined);
    assertNear(state.fatigueDelta.amount, 8.5);
});

test('PAD readings retain exact evidence per axis and motion accepts evidenced rest（v2 §5.5 实时状态，自包含用例 R-TST-05）', () => {
    const current = [{ messageRef: 'a', speakerId: 'actor', text: '许秋仍有些不快。他觉得局面尽在掌控。他停下来坐着休息。' }];
    const result = resolve({ state: entry({
        characterId: 'actor',
        pad: {
            p: { value: -12, ...observation('许秋仍有些不快。') },
            a: { value: 0, ...observation('杜撰的镇静原句。') },
            d: { value: 83, ...observation('他觉得局面尽在掌控。') },
        },
        motion: 0, motionEvidence: observation('他停下来坐着休息。'),
    }) }, { current });
    const [state] = result.sections.state.characters;
    assert.equal(state.pad.p, -12);
    assert.equal(state.pad.d, 83);
    assert.equal(state.pad.a, undefined);
    assert.deepEqual(Object.keys(state.pad.evidenceByAxis), ['p', 'd']);
    assert.equal(state.pad.evidenceByAxis.p.quote, '许秋仍有些不快。');
    assert.equal(state.pad.evidenceByAxis.d.quote, '他觉得局面尽在掌控。');
    assert.notEqual(state.pad.evidenceByAxis.p.evidenceId, state.pad.evidenceByAxis.d.evidenceId);
    assert.equal(state.motion, 0);
    assert.equal(state.motionEvidence.quote, '他停下来坐着休息。');
});

test('新判定只写入有本轴数值与原句的 PAD，旧式共享原句不能补齐缺项（R-TST-05）', () => {
    const shared = observation('许秋没什么特别的感觉。');
    const current = [{ messageRef: 'a', speakerId: 'actor', text: shared.quote + '他松开了握把。' }];
    const d = { value: -21, ...observation('他松开了握把。') };
    const read = pad => resolve({ state: entry({ characterId: 'actor', pad }) }, { current }).sections.state.characters[0].pad;
    for (const invalid of [0, '中等', { value: '中等', ...shared }, { value: 0 },
        { value: 0, messageRef: 'old', quote: shared.quote }, { value: 0, messageRef: 'a' }]) {
        const pad = read({ p: invalid, a: { value: 0, ...shared }, d, ...shared });
        assert.deepEqual([pad.p, pad.a, pad.d], [undefined, 0, -21]);
        assert.deepEqual(Object.keys(pad.evidenceByAxis), ['a', 'd']);
        assert.equal(pad.evidenceByAxis.a.quote, shared.quote);
        assert.equal(pad.evidenceByAxis.d.quote, d.quote);
        assert.equal(pad.quote, undefined);
    }
});

test('同档的两份新判定分别保留模型给出的 PAD 和运动整数（R-TST-05）', () => {
    const pleasure = observation('许秋对这个成绩很满意。');
    const activity = observation('他奋力冲向终点。');
    const current = [{ messageRef: 'a', speakerId: 'actor', text: pleasure.quote + activity.quote }];
    for (const [p, motion] of [[26, 86], [39, 92]]) {
        const { sections, diagnostics } = resolve({ state: entry({
            characterId: 'actor', pad: { p: { value: p, ...pleasure } }, motion, motionEvidence: activity,
        }) }, { current, roles: [{ ...actor, modules: ['state'] }] });
        assert.deepEqual(diagnostics, []);
        assert.equal(sections.state.characters[0].pad.p, p);
        assert.equal(sections.state.characters[0].motion, motion);
    }
});

test('out-of-range, fractional, null or string readings are dropped without inventing a value（v2 §5.5 实时状态，自包含用例 R-TST-05）', () => {
    const source = observation('许秋一路奔跑');
    for (const [invalidPad, invalidMotion] of [
        [-101, -1], [101, 101], [1.2, 1.2], ['0', '0'], ['偏高', '强烈'], [null, null],
    ]) {
        const result = resolve({ state: entry({
            characterId: 'actor', pad: { p: { value: invalidPad, ...source }, a: { value: 80, ...source } },
            motion: invalidMotion, motionEvidence: source,
        }) });
        const [state] = result.sections.state.characters;
        assert.equal(state.pad.p, undefined);
        assert.equal(state.pad.a, 80);
        assert.equal(state.motion, undefined);
        assert.deepEqual(result.diagnostics.map(entry => entry.code), ['invalid-pad-dimension', 'invalid-motion']);
    }
});

test('desire ownership, response evidence and user reply signal are independent（R-ACT-10）', () => {
    const source = observation('许秋一路奔跑');
    const payload = { desire: entry({
        characterId: 'actor',
        desires: [
            { id: 'foreign', driveDelta: { direction: 1, strength: 100, ...source } },
            { id: 'registered', response: 'acted', responseEvidence: source, silenceKind: 'ignored', readiness: 0.8,
                outcome: { status: 'failure', strength: 77.8, ...source },
                replySignal: { kind: 'rootDelta', rootId: 'joy', deltaValue: 90, ...observation('我替你解释。', 'u') } },
            { id: 'another', replySignal: { kind: 'newRoot', rootId: 'hope', ...source }, silenceKind: 'ignored' },
            { type: '争取认可', rootCategory: '被认可', target: '同事', polarity: 0, ...source },
        ],
    }) };
    const result = resolve(payload, {
        existingDesires: [
            { id: 'foreign', characterId: 'other' },
            { id: 'registered', characterId: 'actor', rootCategory: '被认可' },
            { id: 'another', characterId: 'actor', rootCategory: '情欲' },
        ],
        forcedDesires: [{ id: 'registered', characterId: 'actor' }, { id: 'another', characterId: 'actor' }],
    });
    const desires = result.sections.desire.characters[0].desires;
    assert.deepEqual(desires.map(item => item.id), ['registered', 'another', undefined]);
    assert.equal(desires[0].silenceKind, 'none');
    assert.equal(desires[0].readiness, 0);
    assert.equal(desires[0].outcome.strength, 77);
    assert.equal(desires[0].replySignal.kind, 'rootDelta');
    assert.equal(desires[0].replySignal.deltaValue, undefined);
    assert.equal(desires[1].replySignal, undefined);
    assert.equal(desires[1].silenceKind, 'ignored');
    assert.equal(desires[2].type, '争取认可');
});

test('only actor-to-user effects and verified same-object candidate references survive（R-REL-01）', () => {
    const effect = { field: 'liking', direction: 1, strength: 70, matter: '维护' };
    const result = resolve({ relationship: entry({
        characterId: 'actor', targetId: 'user', effects: [
            { ...effect, ...observation('许秋对林澄多了一分好感。') },
            { ...effect, ...observation('许秋喜欢同事陈新。'), targetId: 'other' },
            { ...effect, ...observation('许秋喜欢同事陈新。') },
            { ...effect, field: 'respect', ...observation('林澄尊重许秋。') },
            { ...effect, candidateRef: 'received', evidenceRefs: ['included'] },
            { ...effect, candidateRef: 'received', evidenceRefs: ['fabricated'] },
            { ...effect, candidateRef: 'other-target', evidenceRefs: ['included'] },
            { ...effect, candidateRef: 'received', evidenceRefs: ['included'], ...observation('未发生') },
        ],
    }, { characterId: 'actor', targetId: 'other', effects: [] }) }, {
        relationshipCandidates: [
            { candidateId: 'received', characterId: 'actor', targetId: 'user', evidenceRefs: ['included'] },
            { candidateRef: 'other-target', characterId: 'actor', targetId: 'other', evidenceRefs: ['included'] },
        ],
    });
    const [row] = result.sections.relationship.characters;
    assert.equal(row.targetId, 'user');
    assert.deepEqual(row.effects.map(item => item.candidateRef), [undefined, 'received']);
    assert.deepEqual(row.effects[1].evidenceRefs, ['included']);
});

test('D5 retains the value inside each action impact range only with accepted action evidence（R-ACT-07）', () => {
    const source = observation('许秋一路奔跑');
    const outcome = { status: 'failure', strength: 77, ...source };
    const rows = [12, 22, 51, 85, undefined, 'high', 22].map((actionImpact, index) => ({
        id: `known-${index}`, response: 'acted', actionImpact, outcome,
        responseEvidence: index < 6 ? source : observation('尚未出现在这一楼'),
    }));
    const { sections, diagnostics } = resolve({ desire: entry({ characterId: 'actor', desires: rows }) }, {
        existingDesires: rows.map(({ id }) => ({ id, characterId: 'actor', rootCategory: '求证' })),
    });
    const observed = sections.desire.characters[0].desires;
    assert.deepEqual(observed.map(row => row.responseStrength), [12, 22, 51, 85, undefined, undefined, undefined]);
    assert.deepEqual(observed.map(row => row.response), ['acted', 'acted', 'acted', 'acted', 'acted', 'acted', 'none']);
    assert.ok(observed.every(row => row.outcome.strength === 77));
    assert.deepEqual(diagnostics.map(item => item.code), [
        'missing-action-impact', 'invalid-action-impact', 'invalid-evidence',
    ]);
});

test('external ledger requires the exact registered character, key, and complete value（R-X-12）', () => {
    const base = {
        characterId: 'actor', key: '攻略值', rawText: '72.5',
        ...observation('许秋的攻略值：72.5'),
    };
    const payload = { external: { ledgerReadings: [
        base, { ...base, rawText: '72' }, { ...base, key: '其他值' },
        { ...base, rawText: '72.5', quote: '攻略值：72.5' }, { ...base, characterId: 'other' },
    ] } };
    const ledgerEntries = [{ characterId: 'actor', key: '攻略值' }];
    const result = resolve(payload, { ledgerEntries });
    assert.equal(result.sections.external.ledgerReadings.length, 1);
    assert.equal(result.sections.external.ledgerReadings[0].rawText, '72.5');
    assert.equal(resolve(payload, { ledgerEntries: [{ ...ledgerEntries[0], enabled: false }] }).sections.external, undefined);
    const twoReadings = [...messages.slice(0, 1), { ...messages[1], text: messages[1].text + '\n攻略值：81' }];
    assert.equal(resolve(payload, { ledgerEntries, current: twoReadings }).sections.external.ledgerReadings.length, 0);
});

test('stage ledger accepts exactly one registered field and the visible stage（R-X-12）', () => {
    const base = { characterId: 'actor', key: '阶段', ...observation('许秋的阶段：熟悉') };
    const payload = { external: { ledgerReadings: [
        { ...base, stageName: '熟悉' },
        { ...base, stageName: '初识' },
        { ...base, stageName: '熟悉', rawText: '72' },
    ] } };
    const ledgerEntries = [{ characterId: 'actor', key: '阶段', kind: 'stage', stages: [{ name: '熟悉' }] }];
    const current = [{ ...messages[1], text: '许秋的阶段：熟悉' }];
    const result = resolve(payload, { current, ledgerEntries });
    assert.deepEqual(result.sections.external.ledgerReadings.map(item => item.stageName), ['熟悉']);
});

test('author ledger preserves a verified percentage with or without punctuation（R-X-12）', () => {
    const ledgerEntries = [{ characterId: 'actor', key: '攻略值' }, { characterId: 'actor', key: '紧张' }];
    const read = (quote, rawText, { text = quote, key = '攻略值', verifyLedgerAttribution } = {}) => {
        const current = [{ ...messages[1], text }];
        const result = resolve({ external: { ledgerReadings: [
            { characterId: 'actor', key, rawText, ...observation(quote) },
        ] } }, { current, ledgerEntries, verifyLedgerAttribution });
        return result.sections.external.ledgerReadings.map(item => item.rawText);
    };
    assert.deepEqual(read('许秋的攻略值 27%', '27%'), ['27%']);
    assert.deepEqual(read('许秋的攻略值27％', '27％'), ['27％']);
    assert.deepEqual(read('许秋的攻略值：+2.5 %', '+2.5 %'), ['+2.5 %']);
    assert.deepEqual(read('许秋的攻略值：100', '100', { text: '许秋收好相机。 许秋的攻略值：100' }), ['100']);
    assert.deepEqual(read('回家后许秋的攻略值升至27%，她放下了相机。', '27%'), ['27%']);
    assert.deepEqual(read('许秋的攻略值 27%', '27%', { text: '林澄的攻略值 19%，许秋的攻略值 27%。' }), ['27%']);
    assert.deepEqual(read('许秋的攻略值 27', '27', { text: '许秋的攻略值 270。' }), []);
    assert.deepEqual(read('许秋的攻略值：27', '27', { text: '如果许秋的攻略值：27，就进入下一阶段。' }), []);
    assert.deepEqual(read('许秋的攻略值 27%', '27'), []);
    assert.deepEqual(read('攻略值 27%', '27%'), []);
    assert.deepEqual(read('攻略值 27%', '27%', { verifyLedgerAttribution: () => true }), ['27%']);
    assert.deepEqual(read('许秋的紧张 27%', '27%'), []);
    assert.deepEqual(read('陈新的攻略值 27%', '27%'), []);
    assert.deepEqual(read('许秋的攻略值 27%', '27%', { text: '许秋的攻略值 27%\n攻略值：31%' }), []);
    assert.deepEqual(read('许秋的攻略值 27%', '27%', { text: '许秋的攻略值 27% 仅为示例' }), []);
});

test('明确的玩家指令可直接设作者绝对值，变化量和模型自报的覆盖权不生效（R-X-12、R-X-14）', () => {
    const ledgerEntries = [{ characterId: 'actor', key: '攻略值' }];
    function read(text, quote, rawText, isUser = true) {
        const current = [{ messageRef: 'm', speakerId: isUser ? 'user' : 'actor', isUser, text }];
        return resolve({ external: { ledgerReadings: [{ characterId: 'actor', key: '攻略值', rawText, quote,
            messageRef: 'm', directOverride: true }] } }, { current, ledgerEntries });
    }
    const line = '我明确指定：许秋的攻略值=100。';
    assert.equal(read(line, '许秋的攻略值=100', '100').sections.external.ledgerReadings[0].directOverride, true);
    assert.equal(read(line, '许秋的攻略值=100', '100', false).sections.external.ledgerReadings[0].directOverride, undefined);
    assert.equal(read('请把许秋的攻略值设定为-5。', '许秋的攻略值设定为-5', '-5').sections.external.ledgerReadings[0].directOverride, true);
    assert.equal(read('攻略值=47', '攻略值=47', '47').sections.external.ledgerReadings[0].directOverride, undefined);
    assert.equal(read('许秋的攻略值=-5。', '许秋的攻略值=-5', '-5').sections.external.ledgerReadings[0].rawText, '-5');
    const delta = read('许秋的攻略值+5。', '许秋的攻略值+5', '+5');
    assert.deepEqual(delta.sections.external.ledgerReadings, []);
    assert.ok(delta.diagnostics.some(d => d.code === 'ledger-delta-needs-value'));
});

test('unsupported personality code or unverified source cannot add a non-user vote（R-PER-01）', () => {
    const base = { code: '22', direction: 1, contextId: '在场', sourceType: 'present', ...observation('许秋一路奔跑') };
    const payload = { personality: entry({
        characterId: 'actor', observations: [{ ...base, sourceTag: 'nonUser' }, { ...base, code: '30' }],
    }) };
    const [unverified] = resolve(payload).sections.personality.characters[0].observations;
    assert.equal(unverified.sourceTag, undefined);
    const [verified] = resolve(payload, { verifyPersonalitySource: () => 'nonUser' })
        .sections.personality.characters[0].observations;
    assert.equal(verified.sourceTag, 'nonUser');
});
