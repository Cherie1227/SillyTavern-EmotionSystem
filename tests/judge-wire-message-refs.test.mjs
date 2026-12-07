import assert from 'node:assert/strict';
import test from 'node:test';
import { runJudgement } from '../src/judge/run.js';
import { createWireMessageRefs } from '../src/judge/wire-message-refs.js';
import { readJudgeJson } from '../src/judge/response-json.js';
import { reviewHistory } from '../src/platform/history-review.js';

const actor = 'actor', player = 'player';
const ref = number => JSON.stringify(['local:' + number, '0', 'l0-v1', 'a'.repeat(60) + String(number).padStart(4,'0')]);
const now = '许秋把信放在桌上，握紧了手里的剪刀。原文中的 @2@ 就是这样写的。';
const old = '许秋一直很喜欢林澄。';
function frame() {
    return { currentUserId: player, currentUserName: '林澄', roles: [{ characterId: actor, name: '许秋', modules: ['emotion', 'relationship'] }],
        bootstrapHistory: [{ messageIndex: 3, messageRef: ref(3), speakerId: actor, text: old }],
        current: [{ messageIndex: 4, messageRef: '@1@', speakerId: player, isUser: true, text: '你想说什么？' },
            { messageIndex: 5, messageRef: ref(5), speakerId: actor, text: now }],
        allowRelationshipInitialization: true, allowRelationshipBaselineRepair: true, relationshipInitIds: [actor],
        relationshipBaselineFields: { [actor]: ['liking'] } };
}
const content = result => ({ content: JSON.stringify(result), finishReason: 'stop' });
const read = (messages, index) => JSON.parse(messages.at(index).content);
const sources = (parsed) => parsed.sections.emotion.characters[0].roots[0]?.stimulus ?? [];
const emotion = refs => ({ characters: [{ characterId: actor, roots: [{ rootId: 'anger', stimulus: refs.map(
    ([messageRef, quote], index) => ({ messageRef, quote, sourceId: 's' + index, strength: 32, relevance: 1 })) }] }] });

test('两阶段、网络重试和关系补证使用稳定短号，存档依据仍为原长号和原引文', async () => {
    const f = frame(), stages = [];
    let currentAlias;
    const result = await runJudgement(f, { mode: 'two-stage', promptPrefix: '保留前缀 @3@', call(messages, { stage }) {
        stages.push(stage);
        const evidence = read(messages, -1).current;
        assert.equal(evidence[0].messageRef, '@1@');
        const wireRef = evidence[1].messageRef;
        assert.equal(evidence[1].text, now);
        assert.match(wireRef, /^@[1-9]\d*@$/u);
        assert.ok(!['@1@','@2@','@3@'].includes(wireRef));
        currentAlias ??= wireRef;
        assert.equal(wireRef, currentAlias);
        if (stage === 'scout') return content({ candidates: [{ characterId: actor, modules: ['emotion','relationship'] }] });
        if (stages.length === 2) throw Object.assign(new Error('retry'), { kind: 'network' });
        const historicalRef = read(messages, -2).bootstrapHistory[0].messageRef;
        assert.notEqual(wireRef, historicalRef);
        const baseline = { field: 'liking', value: 34, source: 'history', messageRef: historicalRef, quote: stage === 'detail' ? '另一句' : old };
        const relationship = { characters: [{ characterId: actor, targetId: player, baselines: [baseline] }] };
        // One wrong but genuine floor and one made-up label must not switch
        // source just because their quote can be found elsewhere.
        return content({ relationship, ...(stage === 'detail' && { emotion: emotion([[wireRef,now],[historicalRef, old],
            ['@98765@',now],['@1@',now]]) }) });
    } });
    assert.deepEqual(stages, ['scout','detail','detail','baseline-repair']);
    assert.equal(result.status, 'accepted');
    assert.deepEqual(sources(result.parsed).map(({messageRef,quote}) => [messageRef,quote]), [[ref(5),now]]);
    const baseline = result.parsed.sections.relationship.characters[0].baselines[0];
    assert.deepEqual([baseline.messageRef, baseline.quote, baseline.messageIndex], [ref(3),old,3]);
    assert.equal(f.current[1].messageRef, ref(5));
    assert.equal(f.bootstrapHistory[0].messageRef, ref(3));
});

test('仅转换 messageRef 值，旧记录、重复分区、截断和不曾发送的历史保持严格校验', () => {
    const f = frame(), rows = [...f.current, ...f.bootstrapHistory];
    const encode = createWireMessageRefs(rows, f);
    const wire = encode([{ role: 'user', content: JSON.stringify({ current: f.current }) }]);
    const alias = read(wire.messages, -1).current[1].messageRef;
    const quoted = JSON.stringify({ messageRef: alias, quote: alias, sourceId: alias, originRef: alias });
    const duplicate = readJudgeJson('{"one":' + quoted + ',"one":' + quoted + '}', false, wire.resolveRef);
    assert.deepEqual([...duplicate.duplicateKeys], ['one']);
    assert.deepEqual(duplicate.members.get('one'), { messageRef: ref(5), quote: alias, sourceId: alias, originRef: alias });
    const cut = readJudgeJson('{"one":' + quoted + ',"next":[', true, wire.resolveRef);
    assert.equal(cut.complete, false);
    assert.equal(cut.members.get('one').messageRef, ref(5));
    assert.equal(wire.resolveRef(ref(5)), ref(5));
    assert.equal(wire.resolveRef(ref(3)), null);
    assert.equal(wire.resolveRef(ref(5) + 'x'), null);
    assert.equal(wire.resolveRef('@2@'), null);
});

test('历史回读短号只在请求里出现，跨批摘录和可恢复范围使用原始出处', async () => {
    const texts = ['早晨登记了来信。','晚间通知门已打开。','次日已经不必等候。'];
    const rows = texts.map((sentence, i) => ({ messageRef: ref(i + 1), messageIndex: i,
        speakerId: actor, text: sentence + '远'.repeat(15960) }));
    const cache = new Map(), seen = new Map();
    const selected = await reviewHistory(rows, { roles: [], player, scope: ['x'], config: { model: 'fixture' },
        isCurrent: () => true, storage: { setItem: (key, value) => cache.set(key,value) },
        call: async (_cfg, messages) => {
            const { sources } = read(messages, -1);
            return content({ quotes: sources.map(row => {
                const quote = texts.find(s => row.text.includes(s));
                assert.match(row.messageRef, /^@[1-9]\d*@$/u);
                if (seen.has(quote)) assert.equal(row.messageRef, seen.get(quote));
                seen.set(quote,row.messageRef);
                return { messageRef: row.messageRef, quote };
            }) });
        } });
    assert.deepEqual(selected.map(row => row.messageRef), rows.map(row => row.messageRef));
    const [checkpoint] = [...cache.values()].map(JSON.parse);
    assert.deepEqual(checkpoint.ranges.map(([stable]) => stable), rows.map(row => row.messageRef));
});
