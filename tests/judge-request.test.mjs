import assert from 'node:assert/strict';
import test from 'node:test';
import { buildJudgeRequest, defaultJudgeSystemMessages } from '../src/judge/request.js';
import { runJudgement } from '../src/judge/run.js';

const fixture = () => ({
    roles: [
        {
            characterId: 'actor-1', name: '简舟', aliases: ['小舟'], modules: ['emotion', 'relationship'],
            materials: ['只引用已确认的角色资料。'], currentState: { anger: 93 },
            unresolvedDesires: [{ id: 'd-1', description: '想获得队友认可。', drive: 72 }],
        },
        { characterId: 'actor-2', name: '温斐', aliases: [], modules: ['emotion', 'state'] },
    ],
    currentUserId: 'player-1',
    currentUserName: '林澄',
    context: [{ messageIndex: 3, speaker: '温斐', isUser: false, text: '上周已经来过这个地方。', messageRef: 'history-source', channel: 'old' }],
    current: [
        { messageRef: 'm-user', speaker: '林澄', speakerId: 'player-1', isUser: true, text: '你说那封信已经交回去了？' },
        { messageRef: 'm-reply', speaker: '简舟', speakerId: 'actor-1', isUser: false, text: '简舟终于笑了，他把封存完好的信件轻轻放在了桌面上。' },
    ],
});

const detail = (value = {}, finishReason = 'stop') => ({ content: JSON.stringify(value), finishReason });
const scout = (...candidates) => detail({ candidates });
const section = (messages, index) => JSON.parse(messages[index].content);

test('建档只复核一次原本有提名但引据不合的关系字段，保留其余结果', async () => {
    const f = fixture();
    Object.assign(f, { allowRelationshipBaselineRepair: true, allowRelationshipInitialization: true,
        relationshipInitIds: ['actor-1'], relationshipBaselineFields: { 'actor-1': ['liking', 'respect'] } });
    const like = '简舟一向喜欢林澄。', respect = '简舟一向敬重林澄。';
    f.roles[0].materials = [like + respect];
    const item = (field, value, quote) => ({ source: 'card', materialIndex: 0, field, value, quote });
    const nominations = baselines => detail({ relationship: { characters: [{ characterId: 'actor-1', targetId: 'player-1', baselines }] } });
    const first = nominations([item('liking', 62, '错误的原句'), item('respect', 46, respect)]);
    const call = async (messages, { stage }) => {
        if (stage === 'detail') return first;
        assert.equal(stage, 'baseline-repair');
        assert.deepEqual(JSON.parse(messages.at(-3).content).relationshipBaselineFields, { 'actor-1': ['liking'] });
        assert.ok(messages.every(message => !message.content.includes('错误的原句')));
        return nominations([item('liking', 35, like), item('respect', 90, respect)]);
    };
    const scores = run => Object.fromEntries(run.parsed.sections.relationship.characters[0].baselines.map(b => [b.field, b.value]));
    const repaired = await runJudgement(f, { call, mode: 'single' });
    assert.equal(repaired.calls, 2);
    assert.deepEqual(scores(repaired), { respect: 46, liking: 35 });
    const failed = await runJudgement(f, { mode: 'single', call: (_, { stage }) => {
        if (stage === 'detail') return first;
        throw Object.assign(new Error(), { kind: 'network' });
    } });
    assert.equal(failed.calls, 2);
    assert.deepEqual(scores(failed), { respect: 46 });
    const ordinary = await runJudgement({ ...f, allowRelationshipBaselineRepair: false }, { call, mode: 'single' });
    assert.equal(ordinary.calls, 1);
    assert.deepEqual(scores(ordinary), { respect: 46 });
    const empty = await runJudgement(f, { mode: 'single', call: () => nominations([]) });
    assert.equal(empty.calls, 1);
});

test('建档复核只补回被拒的通用熟悉度，其他字段原样保留', async () => {
    const f = fixture();
    Object.assign(f, { allowRelationshipBaselineRepair:true, allowRelationshipInitialization:true,
        relationshipInitIds:['actor-1'], relationshipStageInitIds:['actor-1'] });
    const quote = '简舟和林澄已经相识多年。';
    const like = '简舟一向喜欢林澄。';
    f.roles[0].materials = [quote + like];
    const init = { source:'card', materialIndex:0, stage:2, position:0.6 };
    const nominations = (initialization, value) => detail({ relationship:{ characters:[{
        characterId:'actor-1', targetId:'player-1', initialization, effects:[],
        baselines:[{ source:'card', materialIndex:0, field:'liking', value, quote:like }],
    }] } });
    const run = await runJudgement(f, { mode:'single', call: async (messages, { stage }) => {
        if (stage === 'detail') return nominations({ ...init, quote:'不在资料中的描述' }, 37);
        assert.equal(stage, 'baseline-repair');
        assert.deepEqual(JSON.parse(messages.at(-3).content).relationshipStageInitIds, ['actor-1']);
        return nominations({ ...init, quote }, 82);
    } });
    assert.equal(run.status, 'accepted');
    assert.equal(run.calls, 2);
    const [row] = run.parsed.sections.relationship.characters;
    assert.equal(row.initialization?.stage, 2);
    assert.deepEqual(row.baselines.map(item => item.value), [37]);
});

test('短开场仅在明确许可时用卡建档；空侦察不能跳过已授权事项', async () => {
    const f = fixture();
    Object.assign(f, { cardOnlyInitialization: true, allowRelationshipInitialization: true, relationshipInitIds: ['actor-1'],
        initializePersonality: true, personalityInitIds: ['actor-1'] });
    f.current[1].text = '你好。';
    f.roles[0].modules.push('personality');
    const quote = '简舟一直很喜欢林澄。';
    f.roles[0].materials = [quote];
    const call = async (messages, { stage }) => {
        assert.deepEqual(JSON.parse(messages.at(-1).content).current, []);
        assert.deepEqual(JSON.parse(messages.at(-2).content).context, []);
        if (stage === 'scout') return scout();
        assert.deepEqual(JSON.parse(messages.at(-3).content).focus, [{ characterId: 'actor-1', modules: ['relationship', 'personality'] }]);
        return detail({
            relationship: { characters: [{ characterId: 'actor-1', targetId: 'player-1', baselines: [
                { source: 'card', materialIndex: 0, quote, field: 'liking', value: 46 },
                { source: 'current', messageRef: 'm-reply', quote: '你好。', field: 'trust', value: 77 }],
                effects: [{ field: 'liking', direction: 1, strength: 20, matter: '会面', messageRef: 'm-reply', quote: '你好。' }] }] },
            personality: { characters: [{ characterId: 'actor-1', observations: [{ code: '18', direction: 1, quote: '你好。', messageRef: 'm-reply' }] }] },
            state: { characters: [] }, external: { ledgerReadings: [] },
        });
    };
    const run = await runJudgement(f, { call, mode: 'two-stage' });
    assert.equal(run.status, 'accepted');
    const rel = run.parsed.sections.relationship.characters[0];
    assert.deepEqual(rel.baselines.map(b => b.field), ['liking']);
    assert.deepEqual(rel.effects, []);
    assert.deepEqual(run.parsed.sections.personality.characters.flatMap(r => r.observations), []);
    assert.equal(run.parsed.sections.state, undefined);
    assert.equal(run.parsed.sections.external, undefined);
    assert.equal((await runJudgement({ ...f, cardOnlyInitialization: 'true' }, { call })).reason, 'ineligible-body');
});

test('T-CALL-01/02 固定前三段，角色材料和语境不能提供证据标识或插件状态（R-CALL-01）', () => {
    const first = fixture();
    const next = fixture();
    next.roles.reverse();
    next.current[0].text = '没有，我没有拆掉那封信。';
    const single = buildJudgeRequest(first);
    const scouting = buildJudgeRequest(next, { stage: 'scout' });
    const focused = buildJudgeRequest(next, { focus: [{ characterId: 'actor-1', modules: ['relationship'] }] });

    assert.equal(single.length, 6);
    assert.deepEqual(single.slice(0, 3).map(message => message.role), ['system', 'system', 'system']);
    assert.deepEqual(single.slice(0, 3), scouting.slice(0, 3));
    assert.deepEqual(single.slice(0, 3), focused.slice(0, 3));
    assert.equal(section(scouting, 3).stage, 'scout');
    assert.deepEqual(section(scouting, 3).roles, section(focused, 3).roles);
    assert.deepEqual(scouting.slice(4), focused.slice(4));
    const roster = section(single, 3);
    assert.deepEqual(roster.currentUser, { id: 'player-1', name: '林澄' });
    assert.deepEqual(roster.roles[0], {
        characterId: 'actor-1', name: '简舟', aliases: ['小舟'], modules: ['emotion', 'relationship'],
        materials: ['只引用已确认的角色资料。'], unresolvedDesires: [{ id: 'd-1', description: '想获得队友认可。' }],
    });
    assert.deepEqual(section(single, 4), {
        contextOnly: true, context: [{ seq: 3, speaker: '温斐', text: '上周已经来过这个地方。' }],
    });
    assert.deepEqual(section(single, 5), { current: first.current });
    assert.equal(single.some(message => /external|history-source/.test(message.content)), false);
});

test('判定输入提示词留空维持默认请求，填写时前置独立系统消息（R-CALL-01）', () => {
    const frame = fixture();
    const prefix = ' 使用项目术语。\n保持原有输出格式。 ';
    for (const stage of ['scout', 'detail']) {
        const standard = buildJudgeRequest(frame, { stage });
        assert.deepEqual(defaultJudgeSystemMessages(), standard.slice(0, 3));
        assert.deepEqual(buildJudgeRequest(frame, { stage, promptPrefix: '' }), standard);
        assert.deepEqual(buildJudgeRequest(frame, { stage, promptPrefix: '  \n\t' }), standard);
        const customized = buildJudgeRequest(frame, { stage, promptPrefix: prefix });
        assert.deepEqual(customized[0], { role: 'system', content: prefix });
        assert.deepEqual(customized.slice(1), standard);
    }
});

test('只向模型提供获准角色已登记的账本键，并且不泄露账本值（R-X-12）', () => {
    const frame = fixture();
    frame.ledgerEntries = [
        { characterId: 'actor-1', key: '任务等级', value: 71 },
        { characterId: 'actor-1', key: '暂停项', enabled: false },
        { characterId: 'unlisted', key: '访客账本' },
    ];
    const detailMessages = buildJudgeRequest(frame);
    const scoutMessages = buildJudgeRequest(frame, { stage: 'scout' });
    assert.deepEqual(section(detailMessages, 3).authorLedger.entries, [{ characterId: 'actor-1', key: '任务等级' }]);
    assert.match(section(detailMessages, 3).authorLedger.output, /\bexternal\b/);
    assert.ok(scoutMessages.every(message => !message.content.includes('external')));
    assert.ok(buildJudgeRequest(frame, { focus: [{ characterId: 'actor-2', modules: ['emotion'] }] })
        .every(message => !message.content.includes('external')));
});

test('A27 只提供对应角色和同一玩家的已核验封套（R-X-04）', () => {
    const frame = fixture();
    frame.relationshipCandidates = [
        { candidateId: 'candidate-ok', characterId: 'actor-1', targetId: 'player-1', rootId: 'anger',
            evidenceRefs: [{ evidenceId: 'accepted-quote', quote: '他对林澄生气。', messageRef: 'archived-ref' }] },
        { candidateId: 'other-person', characterId: 'actor-1', targetId: 'actor-2', evidenceRefs: ['a'] },
        { candidateId: 'other-role', characterId: 'actor-2', targetId: 'player-1', evidenceRefs: ['b'] },
    ];
    assert.deepEqual(section(buildJudgeRequest(frame), 3).relationshipCandidates, [
        { candidateRef: 'candidate-ok', characterId: 'actor-1', targetId: 'player-1', rootId: 'anger',
            evidenceRefs: [{ evidenceId: 'accepted-quote', quote: '他对林澄生气。' }] },
    ]);
});

test('T-INT-09 空名单、短正文、当前证据重复和非最新手动请求均零调用（R-X-03）', async () => {
    const call = () => assert.fail('ineligible frame should not charge a model request');
    const empty = { ...fixture(), roles: [] };
    const short = fixture();
    short.current[1].text = '短句';
    const duplicate = fixture();
    duplicate.current[1].messageRef = duplicate.current[0].messageRef;
    for (const [frame, reason] of [[empty, 'empty-roster'], [short, 'ineligible-body'], [duplicate, 'invalid-current']]) {
        assert.deepEqual(await runJudgement(frame, { call }), { status: 'skipped', calls: 0, diagnostics: [], reason });
    }
    assert.deepEqual(await runJudgement(fixture(), { call, trigger: 'manual' }), { status: 'stale', calls: 0, diagnostics: [] });
});

test('T-INT-09 单次与合法手动都只发一个细判，手动跳过已配置的侦察（R-X-20）', async () => {
    for (const options of [{}, { trigger: 'manual', mode: 'two-stage', isCurrent: () => true }]) {
        const result = await runJudgement(fixture(), {
            ...options,
            call(messages, { stage, maxTokens, timeoutMs }) {
                assert.equal(stage, 'detail');
                assert.equal(maxTokens, 8192);
                assert.equal(timeoutMs, 0);
                assert.equal(section(messages, 3).roles.length, 2);
                return detail();
            },
        });
        assert.equal(result.status, 'accepted');
        assert.equal(result.calls, 1);
    }
});

test('T-CALL-11 两阶段合法归零时没有第二次请求（R-X-03）', async () => {
    const result = await runJudgement(fixture(), {
        mode: 'two-stage',
        call(messages, { stage, maxTokens }) {
            assert.equal(stage, 'scout');
            assert.equal(maxTokens, 200);
            assert.equal(section(messages, 3).roles.length, 2);
            return scout();
        },
    });
    assert.deepEqual(result, { status: 'no-change', calls: 1, diagnostics: [] });
});

test('T-CALL-11/12 侦察只可缩小范围，两阶段读取相同的冻结正文和名册（R-X-03）', async () => {
    const frame = fixture();
    const captured = [];
    const result = await runJudgement(frame, {
        mode: 'two-stage', timeoutMs: 1700, maxTokens: 4096,
        call(messages, { stage, timeoutMs, maxTokens }) {
            captured.push(messages);
            assert.equal(timeoutMs, 1700);
            assert.ok(Object.isFrozen(messages) && messages.every(Object.isFrozen));
            if (stage === 'scout') {
                assert.equal(maxTokens, 200);
                frame.roles[0].modules.push('state');
                frame.current[1].text = '对话在请求进行中被外部修改。';
                frame.context[0].text = '语境被改变。';
                return scout(
                    { characterId: 'actor-1', modules: ['emotion', 'state'] },
                    { characterId: 'invented', modules: ['emotion'] },
                    { characterId: 'actor-2', modules: ['state'], strength: 72 },
                    { characterId: 'actor-1', modules: ['emotion'] },
                );
            }
            assert.equal(maxTokens, 4096);
            assert.deepEqual(section(messages, 3).focus, [{ characterId: 'actor-1', modules: ['emotion'] }]);
            return detail({ state: { characters: [] } });
        },
    });
    assert.equal(result.status, 'accepted');
    assert.equal(result.calls, 2);
    assert.deepEqual(captured[0].slice(0, 3), captured[1].slice(0, 3));
    assert.deepEqual(section(captured[0], 3).roles, section(captured[1], 3).roles);
    assert.deepEqual(captured[0].slice(4), captured[1].slice(4));
    assert.equal(section(captured[1], 5).current[1].text, fixture().current[1].text);
    assert.deepEqual(result.parsed.sections, { emotion: { characters: [] } });
    const codes = result.diagnostics.map(diagnostic => diagnostic.code);
    assert.ok(codes.includes('invalid-scout-candidate'));
    assert.ok(codes.includes('unauthorized-scout-role'));
    assert.ok(codes.includes('unauthorized-scout-module'));
    assert.ok(codes.includes('unauthorized-section'));
});

test('无法确定的侦察不等于归零，正常结束的已知围栏可恢复且有诊断（R-CALL-08）', async () => {
    for (const response of [
        { content: '{"candidates":[]', finishReason: 'length' },
        { content: '{"candidates": [', finishReason: 'stop' },
        { content: '{"candidates":[],"candidates":[]}', finishReason: 'stop' },
        scout({ characterId: 'invented', modules: ['emotion'] }),
        detail({ candidates: [], state: 1 }),
    ]) {
        const result = await runJudgement(fixture(), { mode: 'two-stage', call: () => response });
        assert.equal(result.status, 'failed');
        assert.equal(result.calls, 1);
    }
    const result = await runJudgement(fixture(), {
        mode: 'two-stage', call: () => ({ content: '以下是结果：\n```json\n{"candidates":[]}\n```', finishReason: 'stop' }),
    });
    assert.equal(result.status, 'no-change');
    assert.ok(result.diagnostics.some(item => item.code === 'format-violation' && item.stage === 'scout'));
});

test('T-CALL-07 取消传给底层网络，解析期间取消也不返回已解析结果（R-CALL-05）', async () => {
    const controller = new AbortController();
    let aborted = false;
    const request = runJudgement(fixture(), {
        mode: 'two-stage', signal: controller.signal,
        call: (_messages, { signal }) => new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => {
                aborted = true;
                reject(new DOMException('Cancelled', 'AbortError'));
            }, { once: true });
        }),
    });
    controller.abort();
    assert.deepEqual(await request, { status: 'cancelled', calls: 1, diagnostics: [] });
    assert.equal(aborted, true);

    const duringDecode = new AbortController();
    const cancelled = await runJudgement(fixture(), {
        signal: duringDecode.signal, call: () => detail(),
        decode() {
            duringDecode.abort();
            return { ok: true, sections: { emotion: { characters: [] } } };
        },
    });
    assert.deepEqual(cancelled, { status: 'cancelled', calls: 1, diagnostics: [] });
});

test('T-INT-10 过期侦察结果不会触发细判，过期细判结果也不会交给解码器（R-X-09）', async () => {
    for (const mode of ['single', 'two-stage']) {
        let latest = true;
        const result = await runJudgement(fixture(), {
            mode, isCurrent: () => latest,
            call() {
                latest = false;
                return scout({ characterId: 'actor-1', modules: ['emotion'] });
            },
            decode: () => assert.fail('stale response may not be decoded'),
        });
        assert.deepEqual(result, { status: 'stale', calls: 1, diagnostics: [] });
    }
});

test('网络超时仅可重试一次，结构错误不会偷偷追加请求（R-CALL-05）', async () => {
    let firstRequest;
    const result = await runJudgement(fixture(), {
        mode: 'two-stage',
        call(messages, { stage }) {
            if (!firstRequest) {
                firstRequest = messages;
                throw { kind: 'network' };
            }
            if (stage === 'scout') {
                assert.equal(messages, firstRequest);
                return scout({ characterId: 'actor-1', modules: ['emotion'] });
            }
            throw { kind: 'client-timeout' };
        },
    });
    assert.deepEqual(result, {
        status: 'failed', calls: 3, diagnostics: [{ code: 'network-retry', stage: 'scout', kind: 'network' }],
        reason: 'client-timeout', stage: 'detail',
    });
    const malformed = await runJudgement(fixture(), { call: () => ({ content: '不是 JSON', finishReason: 'stop' }) });
    assert.equal(malformed.status, 'failed');
    assert.equal(malformed.calls, 1);
    const ambiguous = await runJudgement(fixture(), {
        call() { throw { kind: 'network', detail: { replaySafe: false } }; },
    });
    assert.equal(ambiguous.status, 'failed');
    assert.equal(ambiguous.calls, 1);
});
