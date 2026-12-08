import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareTurnFrame, settleTurn } from '../../src/domain/turn.js';
import { parseJudgeResponse } from '../../src/judge/response.js';
import { mergeJudgedTurn } from '../../src/platform/turn-runtime.js';

const actor = 'xu', user = 'lin';
const role = { characterId: actor, name: '许秋', modules: ['relationship'] };
const values = { liking: 70, trust: 72, respect: 64, attachment: 68, tension: 45, resentment: 35 };
const relation = state => state.characters[actor].relationship;
function input(previous, day, text, extra = {}) {
    const ref = 'm' + day;
    const stamp = '2026-08-' + String(day).padStart(2, '0');
    const timing = { absoluteText: '<!-- SDC-start | date=' + stamp + ' | time=12:00 -->', elapsedText: text };
    const frame = prepareTurnFrame(previous, { bootstrapVersion: 1, currentUserId: user, currentUserName: '林澄', roles: [role],
        current: [{ isUser: false, speaker: role.name, speakerId: actor, messageRef: ref, turnId: ref, text }], ...extra }, timing);
    return { frame, timing };
}
function initial(cast = [role]) {
    const quote = '许秋和林澄相识多年，是彼此的熟人。';
    const frame = input(undefined, 1, quote, { roles: cast });
    const sections = { relationship: { characters: cast.map(({ characterId }) => ({ characterId, targetId: user,
        initialization: { stage: 2, position: 0.5, source: 'card', quote, evidenceId: 'initial-stage-' + characterId },
        baselines: Object.entries(values).map(([field, value]) => ({ field, value, source: 'card', materialIndex: 0,
            evidenceId: 'initial-' + characterId + '-' + field, quote: '该角色卡中已核对的' + field + '基线' })),
    })) } };
    const state = settleTurn(undefined, { ...frame, sections });
    assert.deepEqual(relation(state).fields, values);
    return state;
}
function archivedWeek() {
    const cast = [role, { ...role, characterId: 'song', name: '宋知' }].map(item => ({ ...item, modules: ['emotion', 'relationship'] }));
    const before = initial(cast);
    const prepared = input(before, 8, '一周后。', { roles: cast });
    const old = { ...prepared, frame: { ...prepared.frame }, evaluatedRoles: cast,
        sections: { relationship: { characters: cast.map(({ characterId }) => ({ characterId, targetId: user, effects: [] })) } } };
    delete old.frame.relationshipTimingVersion;
    const legacy = settleTurn(before, old);
    assert.ok(Math.abs(relation(legacy).fields.liking - 52.42640687119285) < 1e-9);
    function rejudge(priorInput, module, sections, failedSections = []) {
        const selected = [{ ...role, modules: [module] }];
        const fresh = { ...prepared, frame: { ...prepared.frame, roles: selected }, sections, evaluatedRoles: selected, failedSections };
        const merged = mergeJudgedTurn(priorInput, fresh);
        return { merged, state: settleTurn(before, JSON.parse(JSON.stringify(merged))) };
    }
    return { old, legacy, rejudge };
}

test('只重判情绪，旧楼已保存的两人六维分数和变更记录保持一致', () => {
    const { old, legacy, rejudge } = archivedWeek();
    const { state } = rejudge(old, 'emotion', { emotion: { characters: [{ characterId: actor, roots: [] }] } });
    for (const id of [actor, 'song']) assert.deepEqual(state.characters[id].relationship, legacy.characters[id].relationship);
});

test('指定一人的关系重判成功后只升级该角色；失败或随后重判其他模块均保留对应版本', () => {
    const { old, legacy, rejudge } = archivedWeek();
    const response = { relationship: { characters: [{ characterId: actor, targetId: user, effects: [] }] } };
    const failed = rejudge(old, 'relationship', response, ['relationship']);
    for (const id of [actor, 'song']) assert.deepEqual(failed.state.characters[id].relationship, legacy.characters[id].relationship);
    const { merged, state } = rejudge(old, 'relationship', response);
    assert.deepEqual(merged.frame.relationshipTimingOverrides, { [actor]: 1 });
    assert.deepEqual(relation(state).fields, values);
    assert.deepEqual(state.characters.song.relationship, legacy.characters.song.relationship);
    const again = rejudge(merged, 'emotion', { emotion: { characters: [] } }).state;
    for (const id of [actor, 'song']) assert.deepEqual(again.characters[id].relationship, state.characters[id].relationship);
});

function settle(previous, day, text, observation, extra) {
    const prepared = input(previous, day, text, extra);
    const effects = observation ? [{ grade: 'light', strength: 70, matter: '两人的相处', messageRef: 'm' + day, ...observation }] : [];
    const raw = { relationship: { characters: [{ characterId: actor, targetId: user, effects }] } };
    const parsed = parseJudgeResponse(JSON.stringify(raw), prepared.frame);
    return { state: settleTurn(previous, { ...prepared, sections: parsed.sections }), diagnostics: parsed.diagnostics };
}

test('one quiet week, seven routine days, or an off-scene week preserve all six established attitudes', () => {
    const before = initial();
    const once = settle(before, 8, '一周后。').state;
    const routine = settle(before, 8, '过去一周，两人每天照常一起上班。').state;
    const absent = settle(before, 8, '这一周的故事只写了镇上的其他居民。', undefined, { roles: [] }).state;
    let daily = before;
    for (let day = 2; day <= 8; day++) daily = settle(daily, day, '两人像往常一样打招呼。').state;
    assert.equal(once.clock.tier, 'epoch');
    assert.equal(daily.clock.tier, 'gap');
    for (const state of [once, routine, daily, absent]) {
        assert.deepEqual(relation(state).fields, values);
        assert.deepEqual(relation(state).changes, []);
        assert.deepEqual(state.characters[actor].relationshipState.entries, before.characters[actor].relationshipState.entries);
    }
    const unaffirmed = settle(before, 8, '一周后。', { field: 'liking', direction: -1, quote: '一周后。' });
    assert.deepEqual(relation(unaffirmed.state).fields, values);
    assert.ok(unaffirmed.diagnostics.some(d => d.code === 'unverified-relationship-attribution'));
    const quote = '许秋和林澄已经分隔两地。';
    const separated = input(before, 8, quote, { roles: [{ ...role, modules: ['relationship', 'emotion'] }] });
    const parsed = parseJudgeResponse(JSON.stringify({ emotion: { characters: [{ characterId: actor,
        separation: { targetId: user, quote, messageRef: 'm8' } }] } }), separated.frame);
    assert.ok(parsed.sections.emotion.characters[0].separation);
    const apart = settleTurn(before, { ...separated, sections: parsed.sections });
    assert.deepEqual(relation(apart).fields, values);
    assert.deepEqual(relation(apart).changes, []);
    const legacy = settle(before, 8, '一周后。', undefined, { relationshipTimingVersion: 0 }).state;
    assert.equal(relation(legacy).changes.filter(change => change.kind === 'decay').length, 6);
    assert.ok(Math.abs(relation(legacy).fields.liking - 52.42640687119285) < 1e-9);
});

test('after a time jump, evidenced separation, betrayal, continuing conflict and reconciliation move only their own dimension', () => {
    const before = initial();
    let quiet = before;
    for (let day = 2; day <= 7; day++) quiet = settle(quiet, day, '又过了一天。').state;
    for (const [context, quote, field, direction] of [
        ['两人分开居住后，已经一个月没见。', '许秋更依恋林澄。', 'attachment', 1],
        ['许秋发现林澄泄露了亲手交付的秘密。', '许秋不再信任林澄。', 'trust', -1],
        ['两人这一周争执不断。', '许秋对林澄少了一分好感。', 'liking', -1],
        ['林澄履行了承诺，也亲自向许秋道歉。', '许秋更信任林澄。', 'trust', 1],
    ]) {
        const observation = { field, direction, quote };
        const direct = settle(before, 8, context + quote, observation);
        const split = settle(quiet, 8, context + quote, observation);
        assert.deepEqual(direct.diagnostics, []);
        assert.deepEqual(split.diagnostics, []);
        assert.deepEqual(relation(direct.state).fields, relation(split.state).fields);
        const [changed] = relation(direct.state).changes;
        assert.equal(relation(direct.state).changes.length, 1);
        assert.equal(changed.kind, 'event');
        assert.equal(changed.primary.quote, quote);
        assert.equal(Math.sign(changed.delta), direction);
        assert.deepEqual(relation(direct.state).fields, { ...values, [field]: values[field] + changed.delta });
    }
});
