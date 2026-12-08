import test from 'node:test';
import assert from 'node:assert/strict';
import { readNativeRelationshipFields, reduceRelationshipTurn, relationshipNeedsInitialization, replayRelationshipFields,
    unobservedRelationshipFields } from '../../src/domain/relationship/index.js';
import { NEUTRAL_RELATIONSHIP_FIELDS, RELATIONSHIP_FIELDS } from '../../src/domain/relationship/values.js';

const seed = { characterId: 'a', currentUserId: 'u', targetId: 'u', initialization: {
    stage: 2, position: 1, source: 'card', quote: 'A和U是熟人', evidenceId: 'init',
} };
const turn = (state, turnId, effects = [], extra = {}) => reduceRelationshipTurn(state, { ...seed, turnId, effects, ...extra });
const baseline = (field, value, quote = '卡中已明确的态度') => ({ field, value, quote, source: 'card', materialIndex: 0, evidenceId: 'card-' + field });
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
    const first = turn(null, '1', [event('one')], { storyMinute: 0, baselines: [baseline('liking', 60)] });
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
    const unresolved = turn(null, '1', [], { initialization: undefined });
    assert.deepEqual(unresolved.fields, NEUTRAL_RELATIONSHIP_FIELDS);
    assert.equal(unresolved.state.stage, null);
    assert.deepEqual(unresolved.changes, []);
    const a = turn(null, '1', [event('a', 'meaningful', { targetId: 'npc' })]);
    assert.equal(a.changes.length, 0);
    assert.equal(turn(a.state, '2', [], { characterId: 'npc2' }).fields, null);
    assert.equal(turn(null, '1', [event('a')], { characterId: 'npc2' }).changes.length, 1);
    assert.equal(turn(null, '1', [], { initialization: { ...seed.initialization, targetId: 'npc' } }).state, null);
});

test('neutral display has no facts, time decay or inferred score; interaction familiarity is distinct from native attitudes', () => {
    const init = { ...seed.initialization, stage: 1, basis: 'interaction' };
    const empty = turn(null, '1', [], { initialization: undefined });
    const observed = turn(empty.state, '2', [], { initialization: init, spanTier: 'epoch', deltaMinutes: 80000 });
    for (const result of [empty, observed, turn(null, '1', [], { initialization: init })]) {
        assert.deepEqual(result.fields, NEUTRAL_RELATIONSHIP_FIELDS);
        assert.deepEqual(unobservedRelationshipFields(result.state), RELATIONSHIP_FIELDS);
        assert.deepEqual(result.changes, []);
        assert.deepEqual(result.state.entries, []);
        assert.equal(relationshipNeedsInitialization(result.state, 'u'), true);
    }
    assert.equal(observed.state.initialization.basis, 'interaction');
    assert.equal(observed.state.stage, 1);
    const late = turn(observed.state, '3', [], { initialization: undefined, spanTier: 'epoch', deltaMinutes: 80000 });
    assert.deepEqual(late.fields, NEUTRAL_RELATIONSHIP_FIELDS);
    const known = turn(late.state, '4');
    assert.equal(relationshipNeedsInitialization(known.state, 'u'), true);
    assert.deepEqual(known.fields, NEUTRAL_RELATIONSHIP_FIELDS);
});

test('late independent field readings preserve established scores, pending weak facts, journal and budgets', () => {
    const one = turn(null, '1', [event('real'), event('weak', 'daily', { field: 'trust' })], { initialization: undefined });
    assert.ok(one.fields.liking > 0);
    assert.equal(one.fields.trust, 0);
    assert.ok(!unobservedRelationshipFields(one.state).includes('liking'));
    assert.ok(unobservedRelationshipFields(one.state).includes('trust'));
    const prior = structuredClone(one.state);
    const calibrated = turn(one.state, '2', [], { spanTier: 'epoch', deltaMinutes: 80000,
        baselines: [baseline('trust', 60), baseline('liking', 35)] });
    assert.deepEqual(calibrated.changes, []);
    assert.deepEqual(calibrated.state.entries.slice(0, -1), prior.entries);
    assert.equal(calibrated.state.entries.at(-1).kind, 'baseline');
    assert.deepEqual(one.state, prior);
    assert.equal(calibrated.fields.liking, one.fields.liking);
    assert.equal(calibrated.fields.trust, 60);
    assert.deepEqual(unobservedRelationshipFields(calibrated.state), ['respect', 'attachment', 'tension', 'resentment']);
    const retry = turn(calibrated.state, '2');
    assert.deepEqual(retry.state, calibrated.state);
    const three = turn(calibrated.state, '3', [event('weak2', 'daily', { field: 'trust' }), event('weak3', 'daily', { field: 'trust' })]);
    assert.equal(three.changes[0].weakCount, 2);
    assert.ok(three.fields.trust > 60);
    assert.deepEqual(replayRelationshipFields(JSON.parse(JSON.stringify(three.state))), three.fields);
});

test('partial same-player legacy scores survive migration including explicit zero; mapped and cross-player scores stay separate', () => {
    const view = { relationship: { targetId: 'u', fields: { liking: 0, respect: -3, trust: 75 } },
        authorRelationship: { state: { targetId: 'u', characterId: 'a' }, mappedFields: ['trust'], fields: { trust: 75 } } };
    assert.deepEqual(readNativeRelationshipFields(view, 'a', 'u'), { ...NEUTRAL_RELATIONSHIP_FIELDS, respect: -3 });
    assert.deepEqual(readNativeRelationshipFields(view, 'a', 'u2'), NEUTRAL_RELATIONSHIP_FIELDS);
    assert.equal(readNativeRelationshipFields(view, 'u', 'u'), null);
    const old = { characterId: 'a', targetId: 'u', fields: { liking: 0, respect: -3 } };
    const stageOnlyView = { relationship: { ...old, stage: 2, position: 0.7 } };
    assert.deepEqual(readNativeRelationshipFields(stageOnlyView, 'a', 'u'), { ...NEUTRAL_RELATIONSHIP_FIELDS, respect: -3 });
    const raw = structuredClone(old);
    const recovered = turn(old, '1', [], { initialization: undefined });
    assert.deepEqual(unobservedRelationshipFields(recovered.state), ['trust', 'attachment', 'tension', 'resentment']);
    const fixed = turn(recovered.state, '2');
    assert.deepEqual(fixed.fields, { ...turn(null, '2').fields, liking: 0, respect: -3 });
    assert.deepEqual(turn(old, '1').fields, fixed.fields);
    assert.deepEqual(readNativeRelationshipFields({ relationshipState: fixed.state }, 'a', 'u'), fixed.fields);
    assert.deepEqual(old, raw);
});

test('each field requires independent evidence, including an established neutral score and unresolved past resentment', () => {
    const first = turn(null, 'start', [], { initialization: undefined, baselines: [
        baseline('trust', -37, 'A长期防备U。'), baseline('resentment', 23, 'A至今仍然记恨U。'),
        baseline('attachment', 0, 'A不依赖U。'),
    ] });
    assert.equal(first.state.stage, null);
    assert.deepEqual(first.fields, { ...NEUTRAL_RELATIONSHIP_FIELDS, trust: -37, resentment: 23 });
    assert.deepEqual(unobservedRelationshipFields(first.state), ['liking', 'respect', 'tension']);
    assert.deepEqual(first.changes, []);
    assert.deepEqual(first.state.counters.byGrade, {});
    assert.deepEqual(first.state.entries.map(row => row.kind), ['baseline', 'baseline', 'baseline']);
    const later = turn(first.state, 'later', [], { initialization: { ...seed.initialization, stage: 4 }, baselines: [
        baseline('attachment', 92), baseline('trust', 63), baseline('respect', 16, 'A很敬佩U。'),
    ] });
    assert.equal(later.state.stage, 4);
    assert.deepEqual(later.fields, { ...first.fields, respect: 16 });
    assert.deepEqual(later.changes, []);
    assert.deepEqual(replayRelationshipFields(structuredClone(later.state)), later.fields);
});

test('one quoted field cannot be counted twice as both an existing attitude and a current event', () => {
    const item = event('attitude', 'daily', { proof: {} });
    const existing = { ...baseline('liking', 18), source: 'current', messageRef: item.messageRef, quote: item.quote, evidenceId: item.evidenceId };
    const stored = turn(null, 'a', [item], { baselines: [existing] });
    assert.deepEqual(stored.changes, []);
    assert.equal(stored.fields.liking, 18);
    assert.equal(stored.state.entries.length, 1);
    const retry = turn(stored.state, 'b', [item]);
    assert.deepEqual(retry.changes, []);
    const actual = turn(null, 'c', [{ ...item, grade: 'light', explicitShift: true }], { baselines: [existing] });
    assert.equal(actual.changes[0].before, 0);
    assert.ok(actual.fields.liking > 0 && actual.fields.liking < 2);
    assert.equal(actual.state.entries[0].kind, 'event');
});

test('old contract, stored checkpoint and retained legacy initial values replay separately from the current contract', () => {
    const archived = turn(null, 'old', [], { relationshipInputVersion: 1 });
    assert.deepEqual(archived.fields, { liking: 60, trust: 60, respect: 60, attachment: 60, tension: 60, resentment: 0 });
    assert.equal(turn(null, 'no-base', [event('old')], { relationshipInputVersion: 1, initialization: undefined }).state, null);
    assert.deepEqual(replayRelationshipFields(JSON.parse(JSON.stringify(archived.state))), archived.fields);
    const loaded = turn(archived.state, 'new', [], { baselines: [baseline('respect', 12)] });
    assert.deepEqual(loaded.fields, archived.fields);
    const replaced = turn(null, 'old', [], { legacyInitialization: seed.initialization,
        initialization: { ...seed.initialization, stage: 3, position: 0.1 } });
    assert.deepEqual(replaced.fields, archived.fields);
    assert.equal(replaced.state.stage, 3);
    assert.deepEqual(turn(null, 'new').fields, NEUTRAL_RELATIONSHIP_FIELDS);
    const prefix = turn(null, 'revised-prefix', [], { initialization: undefined, baselines: [baseline('trust', -12)] });
    const oldChild = turn(prefix.state, 'old-child', [], { relationshipInputVersion: 1 });
    assert.deepEqual(oldChild.fields, { ...archived.fields, trust: -12 });
    assert.deepEqual(replayRelationshipFields(oldChild.state), oldChild.fields);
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
    const near = { baselines: [baseline('liking', 59.25)] };
    const a = event('z', 'meaningful', { messageOrder: 0, position: 8, lineage: ['origin'] });
    const b = event('a', 'meaningful', { messageOrder: 1, position: 0 });
    const forward = turn(null, 't', [a, b], near);
    const reverse = turn(null, 't', [b, a], near);
    assert.deepEqual(forward, reverse);
    const [crossed] = reverse.changes;
    assert.deepEqual([crossed.beforeBand, crossed.afterBand], [2, 3]);
    assert.deepEqual([crossed.characterId, crossed.targetId, crossed.evidenceId, ...crossed.lineage], ['a', 'u', 'e-z', 'origin']);
    const epoch = turn(reverse.state, 'later', [], { relationshipTimingVersion: 0, spanTier: 'epoch', deltaMinutes: 14400, storyMinute: 15000 });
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
        baselines: [baseline('liking', start)],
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
