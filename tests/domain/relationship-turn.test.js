import test from 'node:test';
import assert from 'node:assert/strict';
import { reduceRelationshipTurn, replayRelationshipFields } from '../../src/domain/relationship/index.js';

const seed = { characterId: 'a', currentUserId: 'u', targetId: 'u', initialization: {
    stage: 2, position: 1, source: 'card', quote: 'A和U是熟人', evidenceId: 'init',
} };
const turn = (state, turnId, effects = [], extra = {}) => reduceRelationshipTurn(state, { ...seed, turnId, effects, ...extra });
function event(id, grade = 'meaningful', extra = {}) {
    const fact = { factKey: id, evidenceId: 'e-' + id, quote: '原文' + id, matter: '事' + id, messageRef: 'm' + id, sceneId: 's' };
    return { field: 'liking', direction: 1, strength: 50, grade, ...fact, proof: { reaction: fact }, ...extra };
}
function stronger(id, grade, extra = {}) {
    const main = event(id, grade, extra);
    return { ...main, proof: { reaction: main, judgement: main, irreversible: main },
        corroboration: [event(id + '-other', 'light', { sceneId: 'another', direction: main.direction, field: main.field })], ...extra };
}
const approx = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);

test('T-REL-05/T-REL-12 independent meaningful 60→61.85, exact replay, alias/grade/matter change cannot recharge（R-REL-03、R-REL-09、R-X-09）', () => {
    const first = turn(null, '1', [event('one')], { storyMinute: 0 });
    approx(first.fields.liking, 61.85);
    assert.equal(first.state.counters.suppressedByCap, 1);
    const retry = turn(first.state, '1', [event('one')], { storyMinute: 12 });
    assert.deepEqual(retry.state, first.state);
    const duplicates = turn(first.state, '2', [stronger('one', 'major', { matter: '换名字', evidenceId: 'alias' })]);
    assert.deepEqual(duplicates.changes, []);
    assert.equal(duplicates.diagnostics[0].reason, 'duplicate-relationship-fact');
    first.fields.liking = 0;
    approx(replayRelationshipFields(first.state).liking, 61.85);
    assert.deepEqual(replayRelationshipFields(first.state), replayRelationshipFields(JSON.parse(JSON.stringify(first.state))));
});

test('same-field opposite directions consume the same window; time boundary releases only its expired rows（R-REL-03、§9.3.1 滚动预算）', () => {
    const event2 = (id, direction, field = 'liking') => event(id, 'meaningful', { strength: 800 / 13, direction, field });
    const a = turn(null, 'a', [event2('a', 1)], { storyMinute: 0 });
    const b = turn(a.state, 'b', [event2('b', -1)], { storyMinute: 1 });
    const c = turn(b.state, 'c', [event2('c', -1), event2('x', -1, 'trust')], { storyMinute: 179 });
    const d = turn(c.state, 'd', [event2('d', -1)], { storyMinute: 180 });
    approx(a.changes[0].delta, 2);
    approx(b.changes[0].delta, -1);
    approx(c.changes[0].delta, 0);
    approx(c.changes[1].delta, -2);
    approx(d.changes[0].delta, -2);
    assert.equal(c.changes[0].reason, 'window-budget');
    assert.equal(b.changes[0].reason, 'window-budget');
    assert.equal(a.state.entries.length, 1);
});

test('pending undated charges count immediately and age from first anchor or last known clock（R-REL-03、§9.3.1 无时间锚的预算占用）', () => {
    const a = turn(null, 'a', [event('a'), event('b')]);
    const b = turn(a.state, 'b', [event('c')], { storyMinute: 900 });
    const c = turn(b.state, 'c', [event('d')], { storyMinute: 1079 });
    const d = turn(c.state, 'd', [event('e')], { storyMinute: 1080 });
    const e = turn(d.state, 'e', [event('f')]);
    approx(b.changes[0].delta, 0);
    approx(c.changes[0].delta, 0);
    approx(d.changes[0].delta, 1.85);
    approx(e.changes[0].delta, 1.15);
    assert.equal(e.changes[0].minute, 1080);
    assert.equal(b.state.entries[0].minute, null);
});

test('per-field budget holes and legacy checkpoint start conservatively, without binding independent keys（R-REL-09、§9.3.1 历史预算缺失）', () => {
    const a = turn(null, 'a', [event('a'), event('b', 'meaningful', { field: 'trust' })], {
        budgetGaps: [{ field: 'liking', grade: 'meaningful' }],
    });
    assert.equal(a.changes[0].reason, 'incomplete-budget');
    approx(a.changes[1].delta, 1.85);
    const b = turn(a.state, 'b', [event('b2')], { storyMinute: 3500 });
    const c = turn(b.state, 'c', [event('c')], { storyMinute: 3680 });
    approx(b.changes[0].delta, 0);
    approx(c.changes[0].delta, 1.85);
    const legacy = { characterId: 'a', targetId: 'u', stage: 2, position: 1, fields: a.fields };
    const restored = turn(legacy, 'old', [event('old')], { storyMinute: 3500 });
    assert.equal(restored.diagnostics[0].reason, 'incomplete-relationship-history');
    assert.equal(restored.changes[0].reason, 'incomplete-budget');
    assert.deepEqual(restored.fields, a.fields);
});

test('ordinary facts wait for three and retain three sources; explicit light acts on this turn（R-REL-03）', () => {
    const light = (id, shift, direction = 1) => event(id, 'light', { explicitShift: shift, direction, proof: {} });
    const a = turn(null, 'a', [light('a', false)]);
    const b = turn(a.state, 'b', [light('a', false), light('b', false)]);
    const c = turn(b.state, 'c', [light('c', true)]);
    const d = turn(c.state, 'd', [light('d', false), light('e', false)]);
    assert.equal(a.changes[0].grade, 'daily');
    assert.equal(a.changes[0].weakCount, 1);
    assert.equal(b.changes[0].weakCount, 2);
    approx(c.changes[0].delta, 0.55);
    assert.equal(c.changes[0].grade, 'light');
    approx(d.changes[0].delta, 0.45);
    assert.deepEqual(d.changes[0].sourceRefs, ['e-a', 'e-b', 'e-d']);
    assert.equal(d.changes[1].weakCount, 1);
    const reverse = turn(b.state, 'reverse', [light('r', true, -1)]);
    assert.equal(turn(reverse.state, 'e', [light('e', false)]).changes[0].weakCount, 1);
});

test('rephrasing an unchanged attitude across floors supplies only one ordinary fact; independent actions count（R-REL-03、R-X-09）', () => {
    const ordinary = (id, extra = {}) => event(id, 'light', { proof: {}, factKind: 'attitude:liking:1', ...extra });
    const a = turn(null, 'a', [ordinary('a')]);
    const b = turn(a.state, 'b', [ordinary('b')]);
    const c = turn(b.state, 'c', [ordinary('c')]);
    assert.equal(a.changes[0].weakCount, 1);
    assert.deepEqual(b.changes, []);
    assert.deepEqual(c.changes, []);
    const d = turn(c.state, 'd', [ordinary('d', { factKind: 'actor:directed-action' }),
        ordinary('e', { factKind: 'actor:key-entrustment' })]);
    approx(d.changes[1].delta, 0.45);
    const reversed = turn(d.state, 'r', [ordinary('r', { direction: -1, factKind: 'attitude:liking:-1', explicitShift: true })]);
    assert.equal(turn(reversed.state, 'f', [ordinary('f')]).changes[0].weakCount, 1);
});

test('duplicate nominations in different response order settle identically; contradictory fact direction settles neither（R-REL-03、R-X-07、R-X-09）', () => {
    const a = event('a', 'light', { explicitShift: true });
    const b = event('a', 'meaningful');
    assert.deepEqual(turn(null, 't', [a, b]), turn(null, 't', [b, a]));
    assert.equal(turn(null, 't', [a, b]).changes.length, 1);
    const mismatch = turn(null, 't', [a, { ...b, direction: -1 }]);
    assert.deepEqual(mismatch.changes, []);
    assert.equal(mismatch.diagnostics[0].reason, 'conflicting-relationship-direction');
});

test('only tracked subject to frozen player may initialize or write（R-REL-01、R-REL-02）', () => {
    for (const override of [{ currentUserId: '' }, { targetId: 'npc' }, { characterId: 'u' }, { qualified: false }]) {
        assert.equal(turn(null, '1', [event('a')], override).state, null);
    }
    assert.equal(turn(null, '1', [], { initialization: undefined }).state, null);
    const a = turn(null, '1', [event('a', 'meaningful', { targetId: 'npc' })]);
    assert.equal(a.changes.length, 0);
    assert.equal(turn(a.state, '2', [], { characterId: 'npc2' }).fields, null);
    assert.equal(turn(null, '1', [event('a')], { characterId: 'npc2' }).changes.length, 1);
    assert.equal(turn(null, '1', [], { initialization: { ...seed.initialization, targetId: 'npc' } }).state, null);
});

test('restoring a misattributed row, discontinuity, out-of-range value, or malformed budget marker cannot change the pair（R-REL-01、R-REL-09）', () => {
    const a = turn(null, 'a', [event('a')]);
    for (const patch of [{ targetId: 'npc' }, { characterId: 'speaker' }, { before: 20 }, { after: Infinity }, { field: 'stage' }]) {
        const damaged = { ...a.state, entries: [{ ...a.state.entries[0], ...patch }] };
        assert.equal(replayRelationshipFields(damaged), null);
        assert.equal(turn(damaged, 'b', []).state, null);
    }
    assert.equal(turn({ ...a.state, budgetGaps: [null] }, 'b').state, null);
});

test('grade descent requires proven reaction/explicit shift; independent matter and scene/source for major（R-REL-03）', () => {
    const result = (id, effect) => turn(null, id, [effect]).changes[0];
    const m = stronger('a', 'major');
    assert.equal(result('a', m).grade, 'major');
    for (const patch of [{ factKey: m.factKey }, { evidenceId: m.evidenceId }, { matter: m.matter }, { sceneId: 's' }]) {
        assert.equal(result('a', { ...m, corroboration: [{ ...m.corroboration[0], ...patch }] }).grade, 'meaningful');
    }
    const x = result('b', { ...m, proof: {}, explicitShift: true });
    assert.equal(x.grade, 'light');
    assert.equal(result('b', { ...m, proof: {} }).grade, 'daily');
    assert.equal(result('b', { ...m, grade: 'light', explicitShift: true }).grade, 'light');
    assert.equal(result('b', { ...m, grade: 'decisive', proof: { judgement: m } }).grade, 'major');
    assert.equal(result('b', { ...m, grade: 'decisive', proof: { irreversible: m } }).grade, 'decisive');
    const repeated = { ...m.corroboration[0], sceneId: 's', quote: m.quote + '。' };
    assert.equal(result('b', { ...m, grade: 'decisive', corroboration: [repeated] }).grade, 'meaningful');
    const sameAction = { ...m, grade: 'decisive', factKind: 'separation' };
    const paraphrase = { ...m.corroboration[0], sceneId: 's', factKind: 'separation' };
    assert.equal(result('b', { ...sameAction, corroboration: [paraphrase] }).grade, 'meaningful');
    assert.equal(result('b', { ...sameAction, corroboration: [{ ...paraphrase, factKind: 'key-return' }] }).grade, 'decisive');
    assert.equal(result('b', { ...m, proof: { reaction: m.corroboration[0] } }).grade, 'daily');
    assert.equal(result('b', { ...m, proof: { reaction: { ...m, field: 'trust' } } }).grade, 'daily');
    assert.equal(result('b', { ...m, corroboration: [{ ...m.corroboration[0], direction: -1 }] }).grade, 'meaningful');
});

test('major and decisive independent ceilings charge nonzero only, no downgrade when the window is exhausted（R-REL-03）', () => {
    const a = turn(null, 'a', [stronger('a', 'major'), stronger('b', 'major'), stronger('c', 'major')], { storyMinute: 0 });
    approx(a.changes[0].delta + a.changes[1].delta, 8);
    assert.equal(a.changes[2].grade, 'major');
    approx(a.changes[2].delta, 0);
    const b = turn(a.state, 'b', [stronger('d', 'decisive'), stronger('e', 'decisive')], { storyMinute: 1 });
    assert.ok(b.changes[0].delta > 0);
    assert.equal(b.changes[1].grade, 'decisive');
    assert.equal(b.changes[1].reason, 'window-count');
    const c = turn(b.state, 'c', [stronger('f', 'decisive', { matter: b.changes[0].matter })], { storyMinute: 43201 });
    assert.equal(c.changes[0].grade, 'major');
    assert.equal(turn(c.state, 'd', [stronger('g', 'decisive')], { storyMinute: 43201 }).changes[0].grade, 'decisive');
});

test('source order independent of model list order; crossing evidence available only for actual event crossing（R-REL-13、R-X-05）', () => {
    const near = { initialization: { ...seed.initialization, position: 0.97 } };
    const a = event('z', 'meaningful', { messageOrder: 0, position: 8, lineage: ['origin'] });
    const b = event('a', 'meaningful', { messageOrder: 1, position: 0 });
    const forward = turn(null, 't', [a, b], near);
    const reverse = turn(null, 't', [b, a], near);
    assert.deepEqual(forward, reverse);
    const [crossed] = reverse.changes;
    assert.deepEqual([crossed.beforeBand, crossed.afterBand], [2, 3]);
    assert.deepEqual([crossed.characterId, crossed.targetId, crossed.evidenceId, ...crossed.lineage], ['a', 'u', 'e-z', 'origin']);
    const epoch = turn(reverse.state, 'later', [], { spanTier: 'epoch', deltaMinutes: 14400, storyMinute: 15000 });
    assert.ok(epoch.changes.length);
    assert.ok(epoch.changes.every(row => row.kind === 'decay' && !row.evidenceId));
    assert.equal(epoch.state.stage, reverse.state.stage);
    assert.deepEqual(turn(epoch.state, 'later', [], { spanTier: 'epoch', deltaMinutes: 14400 }).changes, []);
});

test('7.5 charged to major, third independently calculated +2 clips to +0.5, inherited child budget isolated（R-REL-03、R-STOR-07）', () => {
    const start = 100 - 2 / -Math.expm1(-0.2) + 7.5;
    const a = turn(null, 'a', [stronger('a', 'major', { direction: -1, strength: 10 }),
        stronger('b', 'major', { direction: -1, strength: 10 })], {
        storyMinute: 0, initialization: { ...seed.initialization, stage: 4, position: (start - 85) / 15 },
    });
    const copy = JSON.parse(JSON.stringify(a.state));
    const child = turn(copy, 'fork', [stronger('c', 'major', { strength: 0 })], { storyMinute: 800 });
    approx(a.changes[0].delta, -3.75);
    approx(a.changes[1].delta, -3.75);
    approx(child.changes[0].singleDelta, 2);
    approx(child.changes[0].delta, 0.5);
    assert.deepEqual(a.state, copy);
    const parent = turn(a.state, 'parent', [stronger('another', 'major', { strength: 0 })], { storyMinute: 10080 });
    approx(parent.changes[0].delta, 2);
});
