import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDashboardSnapshot } from '../src/panel/dashboard-snapshot.js';
import { reduceRelationshipTurn } from '../src/domain/relationship/index.js';
import { NEUTRAL_RELATIONSHIP_FIELDS } from '../src/domain/relationship/values.js';

const people = [{ key: 'actor', name: '贝瑞恩', kind: 'char' }, { key: '__user__', kind: 'user' }];
const read = (view, currentUserId = 'player') => buildDashboardSnapshot({ people, view, currentUserId });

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

test('first dashboard snapshot uses domain defaults without recording a turn or a relationship stage', () => {
    const snapshot = read(undefined);
    assert.equal(snapshot.roles.length, 1);
    const row = snapshot.calculation.characters[0];
    assert.deepEqual(row.relationship.fields, NEUTRAL_RELATIONSHIP_FIELDS);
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
    assert.deepEqual(first.relationshipStatuses, [status]);
    const next = read(view, 'another-player');
    assert.deepEqual(next.state.characters.actor.relationship.fields, NEUTRAL_RELATIONSHIP_FIELDS);
    assert.equal(next.relationshipStatuses, undefined);
    assert.equal(next.frame, undefined);
    assert.equal(next.sections, undefined);
    assert.deepEqual(view, original);
});
