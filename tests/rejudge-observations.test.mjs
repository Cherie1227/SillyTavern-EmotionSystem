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
