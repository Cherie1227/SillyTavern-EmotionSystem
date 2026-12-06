import assert from 'node:assert/strict';
import { assertNear } from '../support/numeric.js';
import test from 'node:test';

import { createDesire, desireId, pairedEmotionEvents } from '../../src/domain/desire/records.js';

const actor = 'actor.png';
const target = 'persona:player';
const approach = { rootCategory: '亲近／融合', polarity: 0, target };
const explicit = { ...approach, type: '多陪她坐一会儿', quote: '他还想坐一会儿。' };
const candidate = { ...approach, rootId: 'joy', quote: '他还想坐一会儿。' };

test('T-DES-07/13｜欲望键仅随角色、槽位、极性或规范化目标改变（R-DES-02、R-DES-14）', () => {
    const id = desireId(actor, explicit);
    assert.match(id, /^desire:[0-9a-f]{64}$/u);
    assert.equal(desireId(actor, { ...explicit, quote: '另一楼的引句', type: '留在这里' }), id);
    assert.equal(desireId(actor, { ...explicit, target: '　ｐｅｒｓｏｎａ：ｐｌａｙｅｒ　' }), id);
    assert.notEqual(desireId('other.png', explicit), id);
    assert.notEqual(desireId(actor, { ...approach, target: 'persona:another' }), id);
    assert.notEqual(desireId(actor, { ...approach, rootCategory: '求证' }), id);

    const give = { ...approach, rootCategory: 'giveTake', polarity: 1 };
    assert.notEqual(desireId(actor, give), desireId(actor, { ...give, polarity: -1 }));
    assert.equal(desireId(actor, { ...give, polarity: 0 }), null);
    assert.equal(desireId(actor, { ...approach, polarity: 1 }), null);
    assert.equal(desireId(actor, { ...approach, rootCategory: '任意标签' }), null);
});

test('显式新记录保留正文锚点及零执着，机会与冲动留在轮次投影中（R-DES-01、R-DES-03、R-DES-06）', () => {
    const desire = createDesire(actor, { ...explicit, impulse: 100, readiness: 1, drive: 100 });
    assert.deepEqual(JSON.parse(JSON.stringify(desire)), {
        id: desireId(actor, explicit),
        type: explicit.type, rootCategory: explicit.rootCategory, polarity: 0, target, anchorQuote: explicit.quote,
        drive: 0, urgency: 10, frustration: 0, urgencyCue: 'steady',
        lifecycle: 'active', silentTurns: 0, ignoredForcedTurns: 0,
        inferred: false, inferredFrom: [], motivation: { response: 'none' },
    });
    assert.equal(createDesire(actor, { ...explicit, target: '' }).target, '');
    assert.equal(createDesire(actor, { ...explicit, type: '' }), null);
});

test('T-DES-12｜推断至少需要正文锚点、已证实的正向候选根和净激活（R-DES-12、R-EMO-13）', () => {
    const proven = { inferredFrom: ['joy', 'fear', 'pride', 'joy'], activation: 0.3025 };
    const desire = createDesire(actor, candidate, proven);
    assert.equal(desire.id, desireId(actor, explicit));
    assert.equal(desire.type, approach.rootCategory);
    assert.equal(desire.inferred, true);
    assert.deepEqual(desire.inferredFrom, ['joy', 'pride']);
    assertNear(desire.drive, 27.5625);
    assert.equal(desire.urgency, 10);
    assertNear(createDesire(actor, candidate, { ...proven, activation: 0.25 }).drive, 26.25);

    assert.equal(createDesire(actor, candidate), null);
    assert.equal(createDesire(actor, { ...candidate, quote: '' }, proven), null);
    assert.equal(createDesire(actor, { ...candidate, target: '' }, proven), null);
    assert.equal(createDesire(actor, { ...candidate, rootId: 'fear' }, proven), null);
    assert.equal(createDesire(actor, candidate, { ...proven, inferredFrom: ['pride'] }), null);
    assert.equal(createDesire(actor, candidate, { ...proven, activation: 0.249 }), null);
    assert.equal(createDesire(actor, { ...candidate, rootCategory: 'giveTake', polarity: -1 }, proven).type, '索取');
});

test('建立推断的候选范围只读取同角色和已确认的同一目标，排除中性根和反馈（R-DES-12、R-EMO-12）', () => {
    const event = {
        phase: 'currentObservation', operation: 'stimulus', characterId: actor,
        rootId: 'joy', targetId: target, evidenceId: 'story', targetEvidence: { evidenceId: 'target' },
    };
    const resistance = { ...event, operation: 'repair', rootId: 'fear' };
    const synthetic = { ...event, phase: 'queuedFeedback', targetEvidence: undefined };
    const events = [
        event, resistance, synthetic,
        { ...event, rootId: 'invalid' },
        { ...event, characterId: 'other.png' },
        { ...event, targetId: 'persona:another' },
        { ...event, targetEvidence: undefined },
        { ...event, evidenceId: undefined },
    ];
    assert.deepEqual(pairedEmotionEvents(approach, actor, events), [event, resistance]);
    assert.deepEqual(pairedEmotionEvents(approach, actor, events, { includeQueued: true }), [event, resistance]);
    assert.deepEqual(pairedEmotionEvents({ ...approach, target: '' }, actor, events), []);
});

test('a delayed effect can reach its originating desire by stable sourceId without manufacturing a native target（R-ACT-18、R-DES-02）', () => {
    const existing = createDesire(actor, explicit);
    const delayed = {
        characterId: actor, phase: 'queuedFeedback', sourceId: existing.id,
        rootId: 'hope', evidenceId: 'original-action',
    };
    const events = [
        delayed, { ...delayed, sourceId: 'another' }, { ...delayed, characterId: 'other.png' },
        { ...delayed, phase: 'currentObservation' },
    ];
    assert.deepEqual(pairedEmotionEvents(existing, actor, events), []);
    assert.deepEqual(pairedEmotionEvents(existing, actor, events, { includeQueued: true }), [delayed]);
    assert.deepEqual(pairedEmotionEvents(approach, actor, events, { includeQueued: true }), []);
});
