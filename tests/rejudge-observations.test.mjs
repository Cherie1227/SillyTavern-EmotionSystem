import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareTurnFrame, settleTurn } from '../src/domain/turn.js';
import { parseJudgeResponse } from '../src/judge/response.js';
import { runJudgement } from '../src/judge/run.js';
import { mergeJudgedTurn } from '../src/platform/turn-runtime.js';

const actor = 'xu', user = 'lin';
const roles = [{ characterId: actor, name: '许秋', modules: ['emotion', 'desire'] }];
const text = '许秋担心林澄赶不上末班车，想陪她一起回家。他看了眼车站旁闪烁的时刻表。';
const row = fields => ({ characterId: actor, ...fields });
const section = (...characters) => ({ characters });
const stimulus = (ref, quote, rootId = 'anxiety') => ({
    rootId, stimulus: [{ sourceId: quote, messageRef: ref, quote, strength: 32 }],
});
const goal = (ref, quote, rootCategory, type) => ({
    messageRef: ref, quote, rootCategory, type, polarity: 0, target: user,
});
const clock = { elapsedText: '', absoluteText: '' };
const frameFor = (previous, ref) => prepareTurnFrame(previous, {
    roles, currentUserId: user, currentUserName: '林澄',
    current: [{ speakerId: actor, isUser: false, messageRef: ref, text }],
}, clock);
async function inputFor(frame, payload, replacing) {
    const result = await runJudgement(frame, {
        trigger: 'manual', replacing, isCurrent: () => true,
        call: async () => ({ content: JSON.stringify(payload), finishReason: 'stop' }),
    });
    return { frame, timing: clock, sections: result.parsed.sections, failedSections: result.parsed.failedSections,
        evaluatedRoles: result.evaluatedRoles ?? [] };
}

test('同楼重判不会用无效证据清除情绪和欲望；有效空观察只撤销该楼的事件', async () => {
    const priorFrame = frameFor(undefined, 'prior');
    const prefix = settleTurn(undefined, await inputFor(priorFrame, {
        emotion: section(row({ roots: [stimulus('prior', '许秋担心林澄赶不上末班车')] })),
        desire: section(row({ desires: [goal('prior', '想陪她一起回家', '保护', '陪她回家')] })),
    }, false));
    const frame = frameFor(prefix, 'current');
    const accepted = await inputFor(frame, {
        emotion: section(row({ roots: [stimulus('current', '看了眼车站旁闪烁的时刻表', 'hope')] })),
        desire: section(row({ desires: [goal('current', '看了眼车站旁闪烁的时刻表', '求证', '确认时间')] })),
    }, false);
    const stored = settleTurn(prefix, accepted).characters[actor];
    assert.ok(stored.emotion.roots.hope.value > 0);
    assert.equal(stored.desire.desires.length, 2);
    const previousGoal = prefix.characters[actor].desire.desires[0];
    const missing = { messageRef: 'prior', quote: '当前楼没有这条原句' };
    const rejected = await inputFor(frame, {
        emotion: section(row({ roots: [stimulus('prior', missing.quote)] }), row({ roots: [] })),
        desire: section(row({ desires: [{ id: previousGoal.id, response: 'acted', responseEvidence: missing }] })),
    }, true);
    assert.deepEqual(rejected.failedSections, ['emotion', 'desire']);
    const preserved = settleTurn(prefix, mergeJudgedTurn(accepted, rejected)).characters[actor];
    assert.deepEqual(preserved.emotion, stored.emotion);
    assert.deepEqual(preserved.desire, stored.desire);

    const empty = await inputFor(frame, { emotion: section(), desire: section(row({ desires: [] })) }, true);
    const cleared = settleTurn(prefix, mergeJudgedTurn(accepted, empty)).characters[actor];
    assert.ok(cleared.emotion.roots.anxiety.value > 0);
    assert.equal(cleared.emotion.roots.hope?.value ?? 0, 0);
    assert.deepEqual(cleared.desire.desires.map(d => d.id), [previousGoal.id]);
    assert.deepEqual(cleared.desire, settleTurn(prefix, empty).characters[actor].desire);
});

test('逐角色判断重判是否有效，拒绝的重复角色行不会遮掉同角色的可用证据', () => {
    const other = 'second';
    const frame = { ...frameFor(undefined, 'current'), replacing: true,
        roles: [...roles, { characterId: other, modules: ['emotion', 'desire'] }] };
    const invalid = stimulus('old', '旧楼的引句');
    const valid = stimulus('current', '看了眼车站旁闪烁的时刻表', 'hope');
    const rejected = goal('old', '旧楼的引句', '保护', '陪她回家');
    const accepted = goal('current', '想陪她一起回家', '保护', '陪她回家');
    const result = parseJudgeResponse(JSON.stringify({
        emotion: section(row({ roots: [invalid] }), { characterId: other, roots: [valid] }),
        desire: section(row({ desires: [rejected] }), row({ desires: [accepted] }),
            { characterId: other, desires: [rejected] }),
    }), frame);
    assert.deepEqual(result.failedSections, []);
    assert.deepEqual(result.failedCharacterSections, [
        { characterId: actor, section: 'emotion' }, { characterId: other, section: 'desire' },
    ]);
    assert.deepEqual(result.sections.emotion.characters.flatMap(c => c.roots.map(r => r.rootId)), ['hope']);
    assert.deepEqual(result.sections.desire.characters.flatMap(c => c.desires.map(d => d.type)), ['陪她回家']);
});

function appointmentFixture() {
    const goal = '把钥匙还给林澄';
    const ref = (messageRef, quote) => ({ messageRef, quote });
    function floor(before, turn, hhmm, quote, observations, cast = roles) {
        const timing = { absoluteText: '<!-- SDC-start | date=2026-12-01 | time=' + hhmm + ' -->', elapsedText: quote };
        const frame = prepareTurnFrame(before, { bootstrapVersion: 1, currentUserId: user, currentUserName: '林澄',
            roles: cast, current: [{ messageRef: turn, turnId: turn, text: quote, isUser: false, speaker: '许秋', speakerId: actor }] }, timing);
        if (!cast.some(role => role.modules.includes('desire'))) return { frame, timing, sections: {}, evaluatedRoles: cast };
        const parsed = parseJudgeResponse(JSON.stringify({ desire: section(row({ desires: observations })) }), frame);
        assert.deepEqual(parsed.diagnostics, []);
        return { frame, timing, sections: parsed.sections, evaluatedRoles: cast };
    }
    const aim = '许秋想把钥匙还给林澄。';
    const opening = floor(undefined, 'start', '12:00', aim, [{ rootCategory: 'giveTake', polarity: 1, target: user, type: goal,
        objective: { name: goal, criterionQuote: goal }, ...ref('start', aim) }]);
    assert.equal(opening.frame.desireTimingVersion, 1);
    const started = settleTurn(undefined, opening);
    const desire = state => state.desire.desires[0];
    const first = desire(started.characters[actor]);
    Object.assign(first, { drive: 90, urgency: 100 });
    const said = '许秋说：“下午五点再把钥匙还给你。”';
    const promise = floor(started, 'appointment', '12:00', said, [{ id: first.id, goalMatch: { goal, ...ref('appointment', said) },
        response: 'deferred', actionImpact: 50, responseEvidence: ref('appointment', said) }]);
    const prefix = settleTurn(started, promise);
    return { goal, ref, floor, prefix, desire };
}

test('冻结楼按原规则重放，部分重判只更新成功选中的角色欲望，离场角色仍走原规则', () => {
    const other = 'second', absent = 'absent';
    const { floor, prefix, desire } = appointmentFixture();
    const cast = [actor, other].map(characterId => ({ characterId, modules: ['desire'] }));
    // Identical pre-states isolate the per-actor calculation on the same quiet floor.
    prefix.characters[other] = structuredClone(prefix.characters[actor]);
    prefix.characters[absent] = structuredClone(prefix.characters[actor]);
    const fresh = floor(prefix, 'quiet', '16:00', '许秋低头继续看书。', [], cast);
    const old = structuredClone(fresh);
    delete old.frame.desireTimingVersion;
    delete old.evaluatedRoles; // Older records inferred this from the frozen role list.
    const legacy = settleTurn(prefix, old);
    const current = settleTurn(prefix, fresh);
    assert.ok(desire(current.characters[actor]).urgency > desire(legacy.characters[actor]).urgency);
    const actedAt = desire(prefix.characters[actor]).motivation.lastAction;
    const expected = actedAt.timing.startUrgency + (actedAt.timing.targetUrgency - actedAt.timing.startUrgency) * (4 / 5) ** 2;
    assert.equal(desire(current.characters[actor]).urgency, expected);
    assert.deepEqual(settleTurn(prefix, JSON.parse(JSON.stringify(old))), legacy);

    const mixed = mergeJudgedTurn(old, { ...fresh, evaluatedRoles: [cast[0], { characterId: other, modules: [] }] });
    const replay = settleTurn(prefix, JSON.parse(JSON.stringify(mixed)));
    assert.equal(mixed.frame.desireTimingVersion, 0);
    assert.deepEqual(mixed.frame.desireTimingOverrides, { [actor]: 1 });
    assert.deepEqual(replay.characters[actor].desire, current.characters[actor].desire);
    for (const id of [other, absent]) assert.deepEqual(replay.characters[id].desire, legacy.characters[id].desire);
    const unselected = mergeJudgedTurn(mixed, { ...fresh, sections: {}, evaluatedRoles: [] });
    assert.deepEqual(settleTurn(prefix, unselected).characters[actor].desire, replay.characters[actor].desire);
    const rejected = mergeJudgedTurn(old, { ...fresh, failedSections: ['desire'] });
    assert.deepEqual(settleTurn(prefix, rejected).characters[actor].desire, legacy.characters[actor].desire);
});

test('关闭欲望或移出角色期间冻结预约，重开只释放一次，当前已交还或另约时间优先', () => {
    const { goal, ref, floor, prefix, desire } = appointmentFixture();
    const record = state => desire(state.characters[actor]);
    const quiet = '许秋低头继续看书。';
    const go = (before, id, time, cast) => settleTurn(before, floor(before, id, time, quiet, [], cast));
    for (const cast of [[], [{ characterId: actor, modules: ['state'] }]]) {
        const early = go(prefix, 'early', '16:00', cast);
        const late = go(early, 'late', '17:30', cast);
        for (const state of [early, late]) {
            assert.equal(record(state).urgency, record(prefix).urgency);
            assert.deepEqual(record(state).motivation, record(prefix).motivation);
            assert.equal(state.characters[actor].desireProjections[0].window, 'waiting');
        }
        const reopened = go(late, 'back', '17:31');
        assert.equal(record(reopened).motivation.response, 'none');
        assert.equal(record(reopened).urgency, 100);
        const clockKeys = reopened.characters[actor].desireKeys.filter(key => JSON.parse(key).at(-1) === 'reply');
        assert.equal(clockKeys.length, 1);
        const again = go(reopened, 'later', '17:32');
        assert.deepEqual(again.characters[actor].desireKeys.filter(key => JSON.parse(key).at(-1) === 'reply'), clockKeys);

        const said = '许秋改约说：“下午六点再把钥匙还给你。”';
        const identity = { id: record(late).id, goalMatch: { goal, ...ref('rescheduled', said) } };
        const rescheduling = floor(late, 'rescheduled', '17:31', said, [{ ...identity,
            response: 'deferred', actionImpact: 50, responseEvidence: ref('rescheduled', said) }]);
        const rescheduled = settleTurn(late, rescheduling);
        assert.equal(record(rescheduled).motivation.response, 'deferred');
        assert.equal(record(rescheduled).motivation.lastAction.dueMinute - rescheduled.storyMinute, 29);
        assert.equal(rescheduled.characters[actor].desireProjections[0].window, 'waiting');
        const noEarlierGrowth = structuredClone(late);
        record(noEarlierGrowth).motivation.lastAction.timing.targetUrgency = record(late).urgency;
        assert.equal(record(rescheduled).urgency, record(settleTurn(noEarlierGrowth, rescheduling)).urgency);

        const refusal = '林澄拒绝接下许秋递来的钥匙。';
        const no = ref('refused', refusal);
        const rejection = floor(late, 'refused', '17:31', refusal, [{ id: identity.id,
            goalMatch: { goal, ...no }, outcome: { status: 'failure', strength: 50, ...no } }]);
        const refused = settleTurn(late, rejection);
        assert.equal(record(refused).motivation.decisionRefused, true);
        assert.equal(refused.characters[actor].desireProjections[0].window, 'waiting');
        assert.equal(record(refused).urgency, record(settleTurn(noEarlierGrowth, rejection)).urgency);

        const finished = '许秋已经把钥匙交还给林澄了。';
        const fact = ref('done', finished);
        const completed = settleTurn(late, floor(late, 'done', '17:31', finished, [{ id: identity.id,
            goalMatch: { goal, ...fact }, response: 'acted', actionImpact: 50, responseEvidence: fact,
            outcome: { status: 'success', scope: 'goal', strength: 50, criterionQuote: goal, ...fact } }]));
        assert.equal(record(completed).lifecycle, 'fulfilled');
        assert.equal(completed.characters[actor].desireProjections[0].window, 'inactive');
    }
    const oldFloor = (before, id, time, cast) => {
        const input = floor(before, id, time, quiet, [], cast);
        delete input.frame.desireTimingVersion;
        return settleTurn(before, input);
    };
    const oldPaused = oldFloor(prefix, 'old-away', '17:30', []);
    const oldReopened = oldFloor(oldPaused, 'old-back', '17:31', roles);
    assert.equal(record(oldReopened).motivation.response, 'deferred');
    assert.ok(!oldReopened.characters[actor].desireKeys.some(key => JSON.parse(key).at(-1) === 'reply'));
});

test('恢复绝对起点的当楼不倒追旧预约，当前原文里的新约定可以建立新计时', () => {
    const { prefix, floor, goal, desire, ref } = appointmentFixture();
    const old = desire(prefix.characters[actor]);
    const opening = [{ characterId: actor, desire: [{ desire: old }] }];
    const quiet = floor(prefix, 'first', '17:30', '许秋低头继续看书。', []);
    const restored = settleTurn(undefined, { ...quiet, opening });
    assert.equal(desire(restored.characters[actor]).urgency, old.urgency);
    assert.equal(desire(restored.characters[actor]).motivation.response, 'deferred');
    assert.equal(restored.characters[actor].desireProjections[0].window, 'waiting');

    const said = '许秋改约说：“下午六点再把钥匙还给你。”';
    const mark = ref('first', said);
    const changed = floor(prefix, 'first', '17:30', said, [{ id: old.id, goalMatch: { goal, ...mark },
        response: 'deferred', actionImpact: 50, responseEvidence: mark }]);
    const settled = settleTurn(undefined, { ...changed, opening });
    const action = desire(settled.characters[actor]).motivation.lastAction;
    assert.equal(action.quote, said);
    assert.equal(action.timing.startMinute, settled.storyMinute);
    assert.equal(action.dueMinute - settled.storyMinute, 30);
});

test('替换关系时，正确的玩家对象配上无效效果仍属失败；明确的空效果可生效', () => {
    const options = { ...frameFor(undefined, 'current'), roles: [{ characterId: actor, modules: ['relationship'] }] };
    const empty = { characterId: actor, targetId: user, effects: [] };
    const unusable = { ...empty, effects: [{ field: 'liking', direction: 1, strength: 40,
        matter: '接受帮助', quote: '当前楼没有这条原句', messageRef: 'current' }] };
    const decode = (characters, replacing) => parseJudgeResponse(JSON.stringify({ relationship: section(...characters) }),
        { ...options, replacing });
    assert.deepEqual(decode([unusable, empty], true).failedSections, ['relationship']);
    assert.deepEqual(decode([empty], true).sections.relationship.characters, [empty]);
    assert.equal(decode([unusable], false).ok, true);
});
