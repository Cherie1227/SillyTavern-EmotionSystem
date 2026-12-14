import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDashboardSnapshot, buildDashboardRoleStore, dashboardWorldbooks, readDashboardTimeline } from '../src/panel/dashboard-snapshot.js';
import { reduceRelationshipTurn } from '../src/domain/relationship/index.js';
import { NEUTRAL_RELATIONSHIP_FIELDS } from '../src/domain/relationship/values.js';

const people = [{ key: 'actor', name: '贝瑞恩', kind: 'char' }, { key: '__user__', kind: 'user' }];
const read = (view, currentUserId = 'player') => buildDashboardSnapshot({ people, view, currentUserId });

test('本轮变化只比较同分支、同玩家的前后判定，首值空、真实零和正负变化各自保留', () => {
    const state = (joy, stress, liking, targetId = 'player') => ({
        currentUserId: targetId, characters: { actor: {
            emotion: { roots: { joy: { value: joy, sources: [] } } },
            realtime: { load: { stress, fatigue: 0 } },
            relationship: { targetId, fields: { ...NEUTRAL_RELATIONSHIP_FIELDS, liking } },
        } },
    });
    const current = state(43.7, 0, 23);
    const deltas = prior => read({ state: current, beforeState: current, activeHeadBeforeState: prior })
        .state.characters.actor.turnChanges;
    assert.deepEqual(deltas(undefined), { emotion: {}, relationship: {}, load: {} });
    assert.deepEqual(deltas(state(1, 2, 3, 'other')), deltas(undefined));
    const same = deltas(state(43.7, 0, 23));
    assert.equal(same.emotion.joy, 0);
    assert.equal(same.emotion.anger, undefined);
    assert.equal(same.load.stress, 0);
    assert.equal(same.relationship.liking, 0);
    const changed = deltas(state(43.3, 12, 19));
    assert.equal(changed.emotion.joy, 0.4);
    assert.equal(changed.load.stress, -12);
    assert.equal(changed.relationship.liking, 4);
    const partial = state(43.3, 12, 19);
    partial.characters.actor.relationship.fields = { liking: 19 };
    assert.equal(deltas(partial).relationship.liking, 4);
    assert.equal(deltas(partial).relationship.trust, undefined);
});

test('role management reads the same roster without projecting character states', () => {
    const view = { roster: { roleIds: ['actor'] }, init: { mode: 'quick', roleIds: ['actor'] } };
    const expected = read(view).roleStore;
    Object.defineProperty(view, 'state', { get() { throw new Error('unused domain state accessed'); } });
    assert.deepEqual(buildDashboardRoleStore({ people, view, currentUserId: 'player' }), expected);
});

test('worldbook groups preserve host ordering, empty books and disabled entries', () => {
    const result = dashboardWorldbooks({
        books: ['B', 'A', '空', '未加载'], loadedBooks: ['B', 'A', '空'], failedBooks: ['未加载'],
        entries: [{ book: 'A', entryId: '["A",4]', matchedKeyword: '姜', canImport: true },
            { book: 'B', entryId: '["B",3]' }, { book: '未加载', entryId: 'ignore' }, { book: 'B', entryId: 'old-id' }],
    });
    assert.deepEqual(result.books.map(book => [book.name, book.entries.map(entry => entry.uid)]),
        [['B', [3, 'old-id']], ['A', [4]], ['空', []]]);
    assert.equal(result.books[0].entries[0].disabled, true);
    assert.equal(result.books[1].entries[0].disabled, false);
    assert.deepEqual(result.failedBooks, ['未加载']);
    assert.equal(result.totalBooks, 4);
});

test('timeline preserves Unicode counts, local date text, history ordering and the latest active record', async () => {
    const sentAt = '2026-12-08T04:00:00.000Z';
    const latest = { turnId: 'latest', position: 2, sentAt, summary: { characters: [{ characterId: 'actor' }] },
        current: [{ text: ' 鱼🐟 ' }, { text: '选中✨' }, {}, { text: ' ' }] };
    const view = {
        activeReadings: async () => [latest],
        historicalReadings: async () => [
            { turnId: 'invalid', position: 4, sentAt: 'invalid', status: 'failed' },
            { turnId: 'old', position: 0, status: 'noncurrent' },
        ],
    };
    const timeline = await readDashboardTimeline(view, people);
    assert.deepEqual(timeline.records.map(row => row.status), ['failed', 'accepted', 'noncurrent']);
    assert.equal(timeline.latest.id, 'latest');
    assert.equal(timeline.latest.chars, 8);
    assert.equal(timeline.latest.excerpt, '选中✨');
    assert.equal(timeline.latest.role, '贝瑞恩');
    assert.equal(timeline.latest.time, new Date(sentAt).toLocaleString('zh-CN', { hour12: false }));
    assert.equal(timeline.records[0].time, new Date(NaN).toLocaleString('zh-CN', { hour12: false }));
    assert.equal(timeline.records[2].time, '存档未记录时间');
    const judgedAt = Date.parse('2026-12-09T08:30:00Z');
    view.activeReadings = async () => [{ ...latest, judgedAt }];
    const rerun = await readDashboardTimeline(view, people);
    assert.equal(rerun.latest.id, latest.turnId);
    assert.equal(rerun.latest.time, new Date(judgedAt).toLocaleString('zh-CN', { hour12: false }));
});

test('a saved baseline citation belongs to its own field, even after a turn with no relationship observation', () => {
    const stage = { stage: 4, position: 0.8, quote: '两人关系亲密', evidenceId: 'card-stage', source: 'card' };
    const entry = { field: 'trust', value: 37, quote: '他一向信任她', source: 'card', materialIndex: 0, evidenceId: 'card-trust' };
    const result = reduceRelationshipTurn(null, { currentUserId: 'player', characterId: 'actor', targetId: 'player',
        turnId: 'first', initialization: stage, baselines: [entry], effects: [], relationshipInputVersion: 2 });
    const view = { state: { currentUserId: 'player', characters: { actor: {
        relationshipState: result.state,
    } } }, activeHeadInput: { frame: { currentUserId: 'player', relationshipInputVersion: 2 },
        sections: { relationship: { characters: [{ characterId: 'actor', targetId: 'player', initialization: stage, effects: [] }] } } } };
    const original = structuredClone(view);
    const row = read(view).sections.relationship.characters[0];
    assert.equal(row.initialization, undefined);
    assert.deepEqual(row.effects.map(item => [item.field, item.quote]), [['trust', entry.quote]]);
    assert.deepEqual(view, original);
    delete view.activeHeadInput;
    assert.equal(read(view).sections.relationship.characters[0].effects[0].quote, entry.quote);
    assert.equal(read(view, 'other').sections, undefined);
});

test('disabled modules on the roster have no synthesized fresh readings', () => {
    const row = read({ roster: { moduleSwitches: { actor: { relation: false, emotion: false } } } }).calculation.characters[0];
    assert.equal(row.relationship, undefined);
    assert.equal(row.emotion, undefined);
    assert.equal(Object.keys(row.personality.facets).length, 59);
});

test('worldbook role module choices are respected without rebuilding judgement materials', () => {
    const importedRoles = [{ characterId: 'guest', modules: { emotion: { analyze: false } } }];
    const setup = { people: [{ key: 'guest', name: '访客', kind: 'npc' }], importedRoles };
    assert.equal(buildDashboardSnapshot(setup).calculation.characters[0].emotion, undefined);
    const view = { roster: { moduleSwitches: { guest: { emotion: true } } } };
    assert.equal(Object.keys(buildDashboardSnapshot({ ...setup, view }).calculation.characters[0].emotion.roots).length, 17);
});

test('first dashboard snapshot uses domain defaults without recording a turn or a relationship stage', () => {
    const snapshot = read(undefined);
    assert.equal(snapshot.roles.length, 1);
    const row = snapshot.calculation.characters[0];
    assert.deepEqual(row.relationship.fields, NEUTRAL_RELATIONSHIP_FIELDS);
    assert.deepEqual(row.relationship.unobservedFields, Object.keys(NEUTRAL_RELATIONSHIP_FIELDS));
    assert.equal(row.relationship.stage, undefined);
    assert.equal(Object.keys(row.emotion.roots).length, 17);
    assert.equal(Object.keys(row.personality.facets).length, 59);
    assert.deepEqual(row.desire.desires, []);
    assert.equal(snapshot.sections, undefined);
    assert.equal(read(undefined, null).state.characters.actor.relationship, undefined);
});

test('same player retains a proven negative or zero, switching player drops the original stage, ledger, references and readings', () => {
    const status = { characterId: 'actor', author: { stageName: '拉扯' } };
    const view = { state: { currentUserId: 'player', characters: { actor: { relationship: {
        targetId: 'player', fields: { trust: -22, attachment: 0 }, changes: [],
    } } } }, activeHeadInput: { frame: { currentUserId: 'player', ledgerEntries: [{ key: '攻略值' }] },
        sections: { relationship: { characters: [] } }, relationshipStatuses: [status] } };
    const original = structuredClone(view);
    const first = read(view);
    assert.equal(first.state.characters.actor.relationship.fields.trust, -22);
    assert.equal(first.state.characters.actor.relationship.fields.attachment, 0);
    assert.deepEqual(first.state.characters.actor.relationship.unobservedFields, ['liking', 'respect', 'tension', 'resentment']);
    assert.deepEqual(first.relationshipStatuses, [status]);
    const next = read(view, 'another-player');
    assert.deepEqual(next.state.characters.actor.relationship.fields, NEUTRAL_RELATIONSHIP_FIELDS);
    assert.equal(next.relationshipStatuses, undefined);
    assert.equal(next.frame, undefined);
    assert.equal(next.sections, undefined);
    assert.deepEqual(view, original);
});

test('saved relationship presentation fills a missing row only for the same actor and player', () => {
    const author = { characterId: 'actor', targetId: 'player', stageName: '应约',
        readings: [{ key: '关系进展', stageName: '应约', quote: '关系进展：应约', evidenceId: 'e' }] };
    const presentation = { characterId: 'actor', targetId: 'player', authorDefinesStage: true, authorEnabled: true, author };
    const state = { currentUserId: 'player', characters: { actor: { relationshipPresentation: presentation } } };
    const frame = { currentUserId: 'player' };
    const view = { state, activeHeadInput: { frame, relationshipStatuses: [] } };
    assert.deepEqual(read(view).relationshipStatuses, [presentation]);
    const newest = { characterId: 'actor', authorEnabled: true, authorDefinesStage: true };
    assert.deepEqual(read({ state, activeHeadInput: { frame, relationshipStatuses: [newest] } }).relationshipStatuses, [newest]);
    const other = read(view, 'other');
    assert.equal(other.relationshipStatuses, undefined);
    assert.equal(other.state.characters.actor.relationshipPresentation, undefined);
    for (const bad of [{ ...presentation, characterId: 'other' },
        { ...presentation, author: { ...author, targetId: 'other' } },
        { ...presentation, assessment: { characterId: 'actor', targetId: 'other', states: [] } }]) {
        const saved = { ...state, characters: { actor: { relationshipPresentation: bad } } };
        assert.deepEqual(read({ state:saved, activeHeadInput: { frame, relationshipStatuses: [] } }).relationshipStatuses, []);
    }
});

test('旧快照没有逐项标记时，从同一对人物的原生记录恢复未测，首次实测不显示从零增长', () => {
    function pair(value, version) {
        const baselines = value === null ? [] : [{ field:'liking', value, quote:'卡片中的独立评价', source:'card',materialIndex:0,evidenceId:'author' }];
        const input = { currentUserId:'player', characterId:'actor', targetId:'player', turnId:'start',
            baselines, effects:[], relationshipInputVersion:2 };
        const result = reduceRelationshipTurn(null, input);
        const relationship = { targetId:'player', fields:result.fields, ...(version && {relationshipInputVersion:version}) };
        return { currentUserId:'player', characters:{ actor:{ relationshipState:result.state, relationship } } };
    }
    for (const version of [undefined, 2]) {
        const before = pair(null, version), state = pair(21, version);
        const original = structuredClone(before);
        const display = read({state:before}).state.characters.actor;
        assert.ok(display.relationship.unobservedFields?.includes('liking'));
        const delta = prior => read({state, activeHeadBeforeState:prior}).state.characters.actor.turnChanges.relationship;
        assert.equal(delta(before).liking,undefined);
        assert.equal(delta(pair(0,version)).liking,21);
        assert.equal(delta(pair(21,version)).liking,0);
        assert.deepEqual(before, original);
    }
});
