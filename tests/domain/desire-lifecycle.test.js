import assert from 'node:assert/strict';
import { assertNear } from '../support/numeric.js';
import test from 'node:test';
import { reduceDesireTurn } from '../../src/domain/desire/index.js';
import { createDesire } from '../../src/domain/desire/records.js';
import { urgencyFloor } from '../../src/domain/desire/values.js';
import { p } from '../../src/domain/params/index.js';
import { parseJudgeResponse } from '../../src/judge/response.js';

const characterId = 'actor';
const identity = { rootCategory: '求证', target: 'player', polarity: 0, type: '问清下落' };
const record = {
    ...createDesire(characterId, { ...identity, quote: '他想弄清楚下落。' }),
    drive: 40, urgency: urgencyFloor(), frustration: 6,
};
const message = (messageRef, text = '他出了门。') => [{ messageRef, text, isUser: false, speakerId: characterId }];
const start = desire => ({ state: { desires: [desire] }, consumedKeys: [] });
const run = (prior, current, options = {}) => reduceDesireTurn(prior.state, {
    current, characterId, currentUserId: 'player', consumedKeys: prior.consumedKeys,
    observationComplete: true, ...options,
});
const parse = (current, rows, overrides = {}) => parseJudgeResponse(
    JSON.stringify({ desire: { characters: [{ characterId, desires: rows }] } }),
    {
        roles: [{ characterId, modules: ['desire'], unresolvedDesires: [{ id: record.id, description: record.type }] }],
        current, ...overrides,
    },
);
const accepted = parsed => parsed.sections.desire.characters[0].desires;

test('T-ACT-24 counts distinct, completed observations; high urgency with no story time stays active（R-ACT-16、R-DES-13）', () => {
    let floor = start(record);
    let high = start({ ...record, urgency: 40 });
    const required = p('P-ACT-21');
    for (let index = 0; index < required; index++) {
        const current = message('floor-' + index);
        floor = run(floor, current, { observationComplete: false });
        assert.equal(floor.state.desires[0].silentTurns, index);
        floor = run(floor, current);
        high = run(high, current);
        assert.equal(floor.state.desires[0].silentTurns, index + 1);
        assert.equal(floor.state.desires[0].lifecycle, index + 1 === required ? 'dormant' : 'active');
        assert.deepEqual(run(floor, current, { deltaMinutes: 900 }).state, floor.state);
    }
    assert.equal(high.state.desires[0].lifecycle, 'active');
    assert.equal(high.state.desires[0].urgency, 40);
    const frozen = run(floor, message('later'), { deltaMinutes: 9000 });
    assert.deepEqual(frozen.state, floor.state);
    assert.equal(frozen.projections[0].window, 'inactive');
});

test('T-ACT-25 archived desires keep their evidence and never wake; a dormant desire wakes on a fresh weak cue（R-ACT-16）', () => {
    const sleeping = { ...record, silentTurns: 3, lifecycle: 'dormant' };
    const current = message('decision', '他明确放弃了追查。又听到一点线索。');
    const abandon = { messageRef: 'decision', quote: '他明确放弃了追查。' };
    const rows = accepted(parse(current, [{ id: record.id, abandon }]));
    const archived = run(start(sleeping), current, { desires: rows });
    const [closed] = archived.state.desires;
    assert.equal(closed.lifecycle, 'abandoned');
    assert.equal(closed.drive, 0);
    assert.equal(closed.abandonEvidence.quote, abandon.quote);
    assert.equal(closed.urgency, record.urgency);
    assert.equal(closed.frustration, record.frustration);
    const fresh = message('second', '又听到一点线索。');
    const weak = accepted(parse(fresh, [{
        id: record.id, readiness: 0, readinessEvidence: { messageRef: 'second', quote: '一点线索' },
    }]));
    assert.deepEqual(run(archived, fresh, { desires: weak }).state, archived.state);
    const awake = run(start(sleeping), fresh, { desires: weak, deltaMinutes: 5000 });
    const [active] = awake.state.desires;
    assert.deepEqual([active.lifecycle, active.silentTurns, active.drive, active.urgency, active.frustration],
        ['active', 0, 40, urgencyFloor(), 6]);
    const oldMention = run({ ...start(sleeping), consumedKeys: awake.consumedKeys }, fresh, { desires: weak });
    assert.equal(oldMention.state.desires[0].lifecycle, 'dormant');
});

test('a forged, stale or unregistered abandonment cannot archive a goal（R-ACT-16、R-INJ-09）', () => {
    const current = message('current', '他依旧在寻找线索。');
    const body = { messageRef: 'current', quote: '寻找线索' };
    const raw = [
        { id: record.id, abandon: true },
        { id: record.id, abandon: { messageRef: 'old', quote: body.quote } },
        { id: record.id, abandon: { ...body, quote: '放弃了' } },
        { ...identity, ...body, abandon: body },
        { id: 'foreign', abandon: body },
    ];
    const parsed = parse(current, raw);
    const rows = accepted(parsed);
    assert.ok(rows.every(row => row.abandon === undefined));
    assert.deepEqual(parsed.diagnostics.map(item => item.code),
        ['invalid-evidence', 'invalid-evidence', 'invalid-evidence', 'unregistered-desire-abandonment', 'unregistered-desire']);
    assert.equal(run(start(record), current, { desires: rows }).state.desires[0].lifecycle, 'active');
});

test('T-ACT-23/33 verified ignored counts once with no feedback; a corroborated restraint consumes the action only（R-ACT-15）', () => {
    const current = message('thought', '他只是在心里盘算了一会儿。');
    const ignored = { id: record.id, silenceKind: 'ignored' };
    const forced = { forcedDesires: [{ characterId, id: record.id }] };
    const rejected = [parse(current, [ignored]), parse(current, [ignored], { ...forced, finishReason: 'length' })];
    assert.ok(rejected.every(result => accepted(result)[0].silenceKind === 'none'));
    const rows = accepted(parse(current, [ignored, ignored], forced));
    const result = run(start(record), current, { desires: rows });
    assert.deepEqual([result.state.desires[0].ignoredForcedTurns, result.state.desires[0].drive,
        result.state.desires[0].urgency, result.state.desires[0].frustration], [1, 40, urgencyFloor(), 6]);
    assert.equal(result.state.desires[0].motivation.response, 'none');
    assert.equal(run(result, current, { desires: rows }).state.desires[0].ignoredForcedTurns, 1);
    const expressed = message('action', '话到了嘴边，他又咽了回去。');
    const trace = { messageRef: 'action', quote: expressed[0].text };
    const response = accepted(parse(expressed, [ignored, {
        id: record.id, silenceKind: 'restrained', silenceEvidence: trace, actionImpact: 40,
    }], { ...forced, verifyRestraint: () => true }));
    const next = run(result, expressed, { desires: response });
    assert.equal(next.state.desires[0].ignoredForcedTurns, 1);
    assert.equal(next.state.desires[0].motivation.response, 'restrained');
    assertNear(next.state.desires[0].frustration, 13.8);
});

test('T-DES-09/10 dormant inference cleans up lost roots, unknown roots preserve support, closure retains history（R-DES-10、R-ACT-16）', () => {
    const current = message('later');
    const inferred = { ...record, lifecycle: 'dormant', inferred: true, inferredFrom: ['envy'], drive: 0 };
    assert.deepEqual(run(start(inferred), current).state.desires[0].inferredFrom, ['envy']);
    const removed = run(start(inferred), current, { emotionRoots: {} });
    assert.deepEqual(removed.state.desires, []);
    const closed = { ...inferred, lifecycle: 'abandoned' };
    assert.deepEqual(run(start(closed), current, { emotionRoots: {} }).state.desires, [closed]);
    assert.equal(run(start({ ...record, drive: 0 }), current, { emotionRoots: {} }).state.desires.length, 1);
    const supported = { envy: { rootId: 'envy', value: 40, sources: [{ value: 40, targetId: 'player', resolved: false }] } };
    const queue = [{
        phase: 'queuedFeedback', characterId, targetId: 'player', evidenceId: 'old-event', rootId: 'envy',
        operation: 'stimulus', deltaValue: 40,
    }];
    assert.deepEqual(run(start(inferred), current, { emotionRoots: supported, emotionEvents: queue }).state.desires[0], inferred);
});

test('an exact quote with a known different actor cannot settle the protagonist’s action（R-INJ-09、§7.3 行动归属）', () => {
    const current = message('many', '同伴挑出一支笔递给店员。小舟打开了门。同伴说小舟答应带路。');
    const check = (quote, body = current) => {
        const rows = [{ id: record.id, response: 'acted', actionImpact: 50,
            responseEvidence: { quote, messageRef: 'many' } }];
        return parse(body, rows, {
            roles: [{ characterId, name: '小舟', modules: ['desire'], unresolvedDesires: [{ id: record.id }] }],
            knownTargets: [{ characterId: 'friend', name: '许棠', aliases: ['同伴'] }],
        });
    };
    for (const quote of ['同伴挑出一支笔递给店员', '递给店员']) {
        const result = check(quote);
        assert.equal(accepted(result)[0].response, 'none');
        assert.ok(result.diagnostics.some(x => x.code === 'wrong-desire-action-actor'));
        assert.deepEqual(run(start(record), current, { desires: accepted(result) }).queuedFeedback, []);
    }
    assert.equal(accepted(check('小舟打开了门'))[0].response, 'acted');
    assert.equal(accepted(check('同伴说小舟答应带路'))[0].response, 'acted');
    const report = [{ messageRef: 'many', speakerId: 'player', isUser: true, text: '我看见小舟打开了门。' }];
    assert.equal(accepted(check(report[0].text, report))[0].response, 'acted');
    const firstPerson = message('many', '我拿起钥匙递给同伴。');
    assert.equal(accepted(check(firstPerson[0].text, firstPerson))[0].response, 'acted');
});
