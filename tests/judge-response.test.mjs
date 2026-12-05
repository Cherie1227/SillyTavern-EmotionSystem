import test from 'node:test';
import assert from 'node:assert/strict';
import { JUDGE_MODULES, parseJudgeResponse } from '../src/judge/response.js';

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

test('unrequested output cannot authorize itself or clear prior data', () => {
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

test('only provider length can retain intact prefix sections', () => {
    const body = '{"emotion":{"characters":[]},"state":{"characters":[{"reason":"} \\" [ ]"}]},"personality":{"characters":[';
    const roles = [{ ...actor, modules: ['emotion', 'state', 'personality'] }];
    const stopped = parseJudgeResponse(body, { ...options, roles, finishReason: 'stop' });
    assert.equal(stopped.ok, false);
    assert.deepEqual(stopped.sections, {});
    const truncated = parseJudgeResponse(body, { ...options, roles, finishReason: 'length' });
    assert.equal(truncated.ok, true);
    assert.equal(truncated.truncated, true);
    assert.deepEqual(truncated.sections, { emotion: { characters: [] }, state: { characters: [] } });
    assert.deepEqual(truncated.failedSections, ['personality']);
    assert.equal(parseJudgeResponse('{}', { ...options, finishReason: 'content_filter' }).ok, false);
});

test('root members beyond malformed JSON and duplicate sections are ineligible', () => {
    const roles = [{ ...actor, modules: ['emotion', 'state', 'personality'] }];
    const body = '{"emotion":{"characters":[]},"state":{"characters":bad},"personality":{"characters":[]}';
    const truncated = parseJudgeResponse(body, { ...options, roles, finishReason: 'length' });
    assert.deepEqual(truncated.sections, { emotion: { characters: [] } });
    assert.deepEqual(truncated.failedSections, ['state', 'personality']);
    const duplicate = parseJudgeResponse('{"emotion":[],"emotion":{"characters":[]},"state":null}', { ...options, roles });
    assert.deepEqual(duplicate.sections, { personality: { characters: [] } });
    assert.deepEqual(duplicate.failedSections, ['emotion', 'state']);
});

test('permitted wrappers are stripped and recorded without finding JSON in arbitrary prose', () => {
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

test('only evidence with the exact current message reference survives', () => {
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

test('emotion target is stripped with missing, unknown or cross-message attribution', () => {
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

test('one bad state field does not retract evidenced siblings', () => {
    const result = resolve({ state: entry({
        characterId: 'actor',
        pad: { p: '偏高', a: 80, ...observation('许秋一路奔跑') },
        motion: '强烈',
        motionEvidence: observation('我替你解释。'),
        stressDelta: { amount: '12', cause: '跑动', ...observation('许秋一路奔跑') },
        fatigueDelta: { amount: 8.5, cause: '跑动', ...observation('累得坐下') },
    }) });
    const [state] = result.sections.state.characters;
    assert.equal(state.pad.p, '偏高');
    assert.equal(state.pad.a, undefined);
    assert.equal(state.motion, undefined);
    assert.equal(state.stressDelta, undefined);
    assert.equal(state.fatigueDelta.amount, 8.5);
});

test('desire ownership, response evidence and user reply signal are independent', () => {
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

test('only actor-to-user effects and verified same-object candidate references survive', () => {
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

test('D5 retains the value inside each action impact range only with accepted action evidence', () => {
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

test('external ledger requires the exact registered character, key, and complete value', () => {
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

test('stage ledger accepts exactly one registered field and the visible stage', () => {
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

test('unsupported personality code or unverified source cannot add a non-user vote', () => {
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
