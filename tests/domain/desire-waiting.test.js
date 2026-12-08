import test from 'node:test';
import assert from 'node:assert/strict';
import { reduceDesireTurn } from '../../src/domain/desire/index.js';
import { createDesire } from '../../src/domain/desire/records.js';
import { baseUrgencyFor } from '../../src/domain/desire/values.js';

const actor = 'speaker', player = 'player';
const goal = '把钥匙还给对方';
const record = createDesire(actor, { type: goal, goalOrigin: 'story', goalCriterion: { quote: goal },
    quote: goal, rootCategory: '亲近／融合', polarity: 0, target: player });
const seed = (options = {}) => ({ state: { desires: [{ ...record, drive: 90, urgency: 100, ...options }] } });
const current = prior => prior.state.desires[0];
const windowOf = prior => prior.projections[0].window;
function settle(prior, ref, text, { observations = [], version = 1, user = false, ...frame } = {}) {
    return reduceDesireTurn(prior.state, { characterId: actor, currentUserId: player, observationComplete: true,
        desireTimingVersion: version, current: [{ messageRef: ref, text, speakerId: user ? player : actor, isUser: user }],
        consumedKeys: prior.consumedKeys, desires: observations.map(row => ({ id: record.id, ...row })), ...frame });
}
const evidence = (messageRef, quote) => ({ evidenceId: JSON.stringify([messageRef, quote]), messageRef, quote });
const action = (response, messageRef, quote) => ({ response, responseStrength: 50, responseEvidence: evidence(messageRef, quote) });
const clock = (previousMinute, storyMinute) => ({ previousMinute, storyMinute, deltaMinutes: storyMinute - previousMinute });
const appointed = (prior = seed()) => {
    const quote = '下午五点再见面。';
    return settle(prior, 'book', quote, { observations: [action('deferred', 'book', quote)], ...clock(719, 720) });
};

test('a failed attempt preserves the actual decision; verified new opportunity releases it once', () => {
    const fact = '他把钥匙递了过去。', blocked = '柜门卡住，交还失败。';
    const observations = [action('acted', 'attempt', fact),
        { outcome: { status: 'failure', strength: 90, ...evidence('attempt', blocked) } }];
    const result = settle(seed(), 'attempt', fact + blocked, { observations });
    const desire = current(result);
    assert.deepEqual([desire.urgency, desire.motivation.response, desire.motivation.lastOutcomeStatus, windowOf(result)],
        [100, 'acted', 'failure', 'waiting']);
    assert.equal(windowOf(settle(result, 'quiet', '窗外仍在下雨。')), 'waiting');
    const priorRules = settle(seed(), 'attempt', fact + blocked, { observations, version: 0 });
    assert.deepEqual([current(priorRules).motivation.response, windowOf(priorRules)], ['unmet', 'forced']);
    assert.equal(windowOf(settle(priorRules, 'later', '雨还没停。')), 'waiting');
    const reply = '柜门已经打开，现在可以进来了。';
    const reopen = { observations: [{ replySignal: { kind: 'opportunityChange', before: 'blocked', after: 'available',
        ...evidence('reply', reply) } }], user: true };
    const opened = settle(result, 'reply', reply, reopen);
    assert.deepEqual([windowOf(opened), current(opened).motivation.response], ['forced', 'none']);
    assert.deepEqual(settle(opened, 'reply', reply, reopen).state, opened.state);
    const late = '先前的尝试证实只完成了一部分。';
    const later = settle(opened, 'outcome', late, { observations: [{
        outcome: { status: 'partial', strength: 35, ...evidence('outcome', late) },
    }] });
    assert.equal(current(later).motivation.response, 'none');
});

test('own expectation is consumed once while waiting; fresh emotion with the correct owner and target can raise urgency', () => {
    const acted = '他发送了归还钥匙的预约。', step = '服务台已收到预约。';
    const result = settle(seed(), 'act', acted + step, { observations: [action('acted', 'act', acted), {
        outcome: { status: 'success', scope: 'step', strength: 50, ...evidence('act', step) },
    }] });
    assert.equal(current(result).urgency, 10);
    const own = result.queuedFeedback.find(item => item.rootId === 'hope');
    assert.ok(own);
    const ownEvent = { ...own, phase: 'queuedFeedback' };
    const emotionRoots = { hope: { rootId: 'hope', value: 50, sources: [{ sourceId: record.id, value: 50 }] } };
    const make = emotionEvents => settle(result, 'next', '他站在窗前。', { emotionEvents, emotionRoots });
    const quiet = make([ownEvent]);
    assert.equal(current(quiet).urgency, 10);
    assert.ok(quiet.consumedKeys.includes(JSON.stringify([record.id, 'urgency', own.evidenceId])));
    assert.deepEqual(quiet.queuedFeedback, []);
    assert.deepEqual(settle(quiet, 'next', '他站在窗前。', { emotionEvents: [ownEvent], emotionRoots }).state, quiet.state);
    const external = { phase: 'currentObservation', rootId: 'hope', targetId: player, characterId: actor,
        evidenceId: 'a separate invitation', targetEvidence: { evidenceId: 'names the player' } };
    const changed = make([ownEvent, external]);
    assert.ok(current(changed).urgency > 10);
    assert.equal(windowOf(changed), 'waiting');
    assert.equal(current(make([ownEvent, { ...external, characterId: 'other' }])).urgency, 10);
    assert.equal(current(make([ownEvent, { ...external, targetId: 'other' }])).urgency, 10);
});

test('a timed wait uses narrative time, never message count, and opens a low-urgency goal at the appointment', () => {
    const start = appointed(seed({ urgency: 12 }));
    const timing = current(start).motivation.lastAction.timing;
    assert.deepEqual(timing, { startMinute: 720, dueMinute: 1020, startUrgency: 10, targetUrgency: baseUrgencyFor(90) });
    let last = start;
    for (let i = 0; i < 5; i++) last = settle(last, 'same-' + i, '他看着窗外。', clock(720, 720));
    assert.deepEqual([current(last).urgency, current(last).lifecycle, windowOf(last)], [10, 'active', 'waiting']);
    const direct = settle(last, 'half', '钟声响起。', clock(720, 870));
    const split = settle(settle(last, 'quarter', '外面还有行人。', clock(720, 795)), 'half', '钟声响起。', clock(795, 870));
    assert.equal(current(direct).urgency, current(split).urgency);
    assert.equal(current(direct).urgency, 10 + (baseUrgencyFor(90) - 10) / 4);
    const unclear = settle(direct, 'unclear', '他又看向了门口。');
    assert.equal(current(unclear).urgency, current(direct).urgency);
    const due = settle(unclear, 'due', '到了约定的时间。', clock(870, 1020));
    assert.deepEqual([current(due).motivation.response, current(due).urgency], ['none', baseUrgencyFor(90)]);
    assert.deepEqual(settle(due, 'due', '到了约定的时间。', clock(870, 1020)).state, due.state);
});

test('legacy appointments start at their first observed minute and superseded appointments do not reopen', () => {
    const booked = current(appointed());
    const old = structuredClone(booked);
    delete old.motivation.lastAction.timing;
    const prior = seed({ ...old, urgency: 14, silentTurns: 4, lifecycle: 'dormant' });
    const migrated = settle(prior, 'firstTime', '下午两点。', clock(780, 840));
    assert.deepEqual([current(migrated).urgency, current(migrated).motivation.lastAction.timing.startMinute], [14, 840]);
    const later = '改约到下午六点再见面。';
    const revised = settle(migrated, 'rebook', later, { ...clock(840, 900), observations: [action('deferred', 'rebook', later)] });
    const before = settle(revised, 'oldDue', '旧约定的钟点到了。', clock(900, 1020));
    assert.equal(windowOf(before), 'waiting');
    assert.equal(current(before).motivation.lastAction.dueMinute, 1080);
    const after = settle(before, 'newDue', '他看表。', clock(1020, 1080));
    assert.equal(current(after).motivation.response, 'none');
    const refused = '对方明确拒绝接下钥匙。';
    const closed = settle(revised, 'refusal', refused, { ...clock(900, 950), observations: [{
        outcome: { status: 'failure', strength: 70, ...evidence('refusal', refused) },
    }] });
    assert.equal(current(closed).motivation.decisionRefused, true);
    assert.equal(windowOf(settle(closed, 'late', '之前的钟点过去了。', clock(950, 1080))), 'waiting');
});

test('a later intermediate success uses its actual urgency and the surviving appointment, including when the story clock is unknown', () => {
    const observed = '服务台确认已经替他留好交还的位置。';
    const observations = [{ outcome: { status: 'success', scope: 'step', strength: 50, ...evidence('confirmation', observed) } }];
    const before = appointed();
    const intermediate = settle(before, 'confirmation', observed, { observations, ...clock(720, 840) });
    const confirmed = current(intermediate);
    assert.equal(confirmed.motivation.lastOutcomeScope, 'step');
    assert.equal(confirmed.urgency, 10);
    assert.deepEqual(confirmed.motivation.lastAction.timing,
        { startMinute: 840, dueMinute: 1020, startUrgency: 10, targetUrgency: baseUrgencyFor(confirmed.drive) });
    const later = settle(intermediate, 'closer', '还有一个半小时。', clock(840, 930));
    assert.equal(current(later).urgency, 10 + (baseUrgencyFor(confirmed.drive) - 10) / 4);
    const unknown = settle(before, 'confirmation', observed, { observations });
    assert.equal(current(unknown).motivation.lastAction.timing, undefined);
    assert.equal(current(unknown).motivation.lastAction.dueMinute, 1020);
    const firstTime = settle(unknown, 'clock', '他抬眼看表。', clock(840, 930));
    assert.equal(current(firstTime).urgency, 10);
    assert.equal(current(firstTime).motivation.lastAction.timing.startMinute, 930);
});

test('a suspended clock preserves the wait; an overdue opportunity is consumed once and cannot override current evidence', () => {
    const before = appointed(seed({ urgency: 12 }));
    const paused = settle(before, 'absent', '此时已经过了约定时间。', { ...clock(720, 1050), deadlineClockEnabled: false });
    assert.deepEqual([current(paused).urgency, windowOf(paused)], [10, 'waiting']);
    const resumed = settle(paused, 'back', '他回来时又看了看钟。', clock(1050, 1060));
    const after = settle(resumed, 'after', '天色渐暗。', clock(1060, 1070));
    assert.equal(current(resumed).motivation.response, 'none');
    assert.equal(current(after).motivation.response, 'none');
    const replyKeys = result => result.consumedKeys.filter(key => JSON.parse(key).at(-1) === 'reply');
    assert.equal(replyKeys(resumed).length, 1);
    assert.deepEqual(replyKeys(after), replyKeys(resumed));
    const no = '她不愿意接受钥匙，明确拒绝了。';
    const declined = settle(paused, 'back', no, { ...clock(1050, 1060), observations: [{
        outcome: { status: 'failure', strength: 22, ...evidence('back', no) },
    }] });
    assert.equal(windowOf(declined), 'waiting');
    assert.equal(replyKeys(declined).length, 0);
    assert.ok(current(declined).urgency < baseUrgencyFor(90));
    const newTime = '晚上八点再把钥匙送过去。';
    const rescheduled = settle(paused, 'back', newTime, { ...clock(1050, 1060), observations: [action('deferred', 'back', newTime)] });
    assert.equal(current(rescheduled).motivation.lastAction.dueMinute, 1200);
    assert.equal(replyKeys(rescheduled).length, 0);
    assert.equal(current(rescheduled).urgency, 10);
    const newAction = settle(paused, 'rebuild', newTime, { ...clock(1050, 1060), deadlineClockEnabled: false,
        observations: [action('deferred', 'rebuild', newTime)] });
    assert.equal(current(newAction).motivation.lastAction.timing.startMinute, 1060);
    const done = '他已把钥匙还给对方。';
    const closed = settle(paused, 'back', done, { ...clock(1050, 1060), observations: [{
        outcome: { status: 'success', strength: 50, scope: 'goal', criterionQuote: goal, ...evidence('back', done) },
    }] });
    assert.equal(current(closed).lifecycle, 'fulfilled');
    assert.equal(replyKeys(closed).length, 0);
});
