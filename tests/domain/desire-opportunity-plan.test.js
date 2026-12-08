import test from 'node:test';
import assert from 'node:assert/strict';
import { reduceDesireTurn } from '../../src/domain/desire/index.js';
import { createDesire } from '../../src/domain/desire/records.js';
import { normalizeOpportunityPlan } from '../../src/domain/desire/opportunity-plan.js';

const actor = 'actor', player = 'player';
const original = createDesire(actor, { type: '归还手稿', quote: '他想归还手稿。', target: player, rootCategory: 'giveTake', polarity: 1 });
const seed = { state: { desires: [{ ...original, drive: 90, urgency: 100 }] } };
const when = { kind: 'time', quote: '下午五点' };
const fact = { kind: 'fact', quote: '持有人签收' };
const second = { kind: 'fact', quote: '馆员到场' };
const m = s => s.state.desires[0].motivation;
const e = (ref, quote) => ({ evidenceId: JSON.stringify([ref, quote]), messageRef: ref, quote });
function run(s, ref, text, now, rows = [], version = 1) {
    return reduceDesireTurn(s.state, { characterId: actor, currentUserId: player, desireTimingVersion: version,
        current: [{ messageRef: ref, text, speakerId: actor }], storyMinute: now, previousMinute: now === null ? null : now - 1,
        observationComplete: true, desires: rows.map(row => ({ id: original.id, ...row })), consumedKeys: s.consumedKeys });
}
function book(mode, conditions, version = 1) {
    const relation = mode === 'all' ? '全部满足' : mode === 'any' ? '任一满足' : '满足';
    const quote = '他说：“约好等' + conditions.map(c => c.quote).join('、') + '，' + relation + '再归还手稿。”';
    return run(seed, 'plan', quote, 780, [{ response: 'deferred', responseStrength: 50, responseEvidence: e('plan', quote),
        opportunityPlan: mode === null ? null : { mode, conditions } }], version);
}
function update(s, c, status = 'met', ref = 'observed', quote = '持有人签收完毕。', now = 960) {
    return run(s, ref, quote, now, [{ conditionUpdates: [{ ...e(ref, quote), actionRef: m(s).lastActionEvidence,
        conditionQuote: c.quote, status }] }]);
}
const releases = s => s.consumedKeys.filter(k => JSON.parse(k)[2] === 'reply').length;

test('all named requirements apply in either order; an elapsed deadline preserves the wait while a required fact is absent', () => {
    const plan = book('all', [when, fact]);
    const early = update(plan, fact);
    assert.equal(m(early).response, 'deferred');
    assert.equal(m(early).lastAction.plan.conditions[1].status, 'met');
    const due = run(early, 'five', '钟响了。', 1020);
    assert.equal(m(due).response, 'none');
    assert.equal(releases(due), 1);
    const still = run(plan, 'five', '持有人仍未签名。', 1020);
    assert.equal(m(still).response, 'deferred');
    assert.equal(still.projections[0].window, 'waiting');
    assert.equal(m(still).lastAction.plan.conditions[0].status, 'met');
    const late = update(still, fact, 'met', 'signed', '持有人后来签收了。', 1030);
    assert.equal(m(late).response, 'none');
    assert.equal(releases(run(late, 'late', '又过了一会儿。', 1040)), 1);
});

test('any and single use their own satisfied facts without imposing an additional clock', () => {
    const any = book('any', [when, fact]);
    assert.equal(m(update(any, fact)).response, 'none');
    assert.equal(m(run(any, 'five', '钟响了。', 1020)).response, 'none');
    const onlyFact = book('single', [fact]), onlyWhen = book('single', [when]);
    assert.equal(m(run(onlyFact, 'clock', '整点。', 1020)).response, 'deferred');
    assert.equal(m(update(onlyFact, fact)).response, 'none');
    assert.equal(m(run(onlyWhen, 'five', '钟响了。', 1020)).response, 'none');
    const nextDay = book('single', [{ kind: 'time', quote: '明天' }]);
    assert.equal(m(run(nextDay, 'late', '夜深了。', 1439)).response, 'deferred');
    assert.equal(m(run(nextDay, 'morning', '第二天早晨。', 1840)).response, 'none');
});

test('two conditions can cite the same current sentence; a previously satisfied condition can be revoked before release', () => {
    const plan = book('all', [fact, second]);
    const signed = update(plan, fact);
    const revoked = update(signed, fact, 'blocked', 'revoked', '持有人撤回签收。');
    const arrived = update(revoked, second, 'met', 'arrival', '馆员已经到场。');
    assert.equal(m(arrived).response, 'deferred');
    assert.equal(m(arrived).lastAction.plan.conditions[0].evidence.quote, '持有人撤回签收。');
    const text = '持有人签收完毕，馆员也到了。';
    const rows = [{ conditionUpdates: [fact, second].map(c => ({ ...e('both', text), actionRef: m(plan).lastActionEvidence,
        conditionQuote: c.quote, status: 'met' })) }];
    const done = run(plan, 'both', text, 950, rows);
    assert.equal(m(done).response, 'none');
    assert.equal(releases(done), 1);
    assert.equal(m(plan).lastAction.plan.conditions[0].status, 'pending');
    assert.deepEqual(run(done, 'both', text, 950, rows).state, done.state);
});

test('wrong action, wrong fact, apparent legacy opening, and an unverified time cannot complete the plan', () => {
    const plan = book('all', [when, fact]);
    const quote = '他说可以继续。', evidence = e('fake', quote);
    const changes = [{ actionRef: 'other', conditionQuote: fact.quote }, { actionRef: m(plan).lastActionEvidence,
        conditionQuote: '属于其他文档' }, { actionRef: m(plan).lastActionEvidence, conditionQuote: when.quote }];
    const forged = run(plan, 'fake', quote, null, [{ conditionUpdates: changes.map(c => ({ ...evidence, ...c, status: 'met' })),
        replySignal: { kind: 'opportunityChange', before: 'blocked', after: 'available', ...evidence } }]);
    assert.deepEqual(m(forged).lastAction.plan, m(plan).lastAction.plan);
    assert.equal(m(forged).response, 'deferred');
    assert.equal(m(run(book(null, [when, fact]), 'late', '时间到了。', 1100)).response, 'deferred');
    const falseMode = normalizeOpportunityPlan({ mode: 'all', conditions: [fact, fact] }, fact.quote);
    assert.equal(falseMode, null);
    assert.equal(normalizeOpportunityPlan({ mode: 'all', conditions: [fact, second] }, fact.quote), null);
});

test('cancelled plans and replaced actions isolate old facts; taking a real decision remains possible', () => {
    const plan = book('all', [when, fact]);
    const previousRef = m(plan).lastActionEvidence;
    const cancel = '这次递交安排撤销了。', cancelRef = e('cancel', cancel);
    const cancelled = run(plan, 'cancel', cancel, 1020, [{ cancelOpportunity: { actionRef: previousRef, ...cancelRef } }]);
    assert.equal(m(cancelled).lastAction.cancelled.quote, cancel);
    assert.equal(releases(update(cancelled, fact)), 0);
    const quote = '他改约要等馆员到场才递交。';
    const revised = run(cancelled, 'again', quote, 1080, [{ response: 'deferred', responseStrength: 35, responseEvidence: e('again', quote),
        opportunityPlan: { mode: 'single', conditions: [second] } }]);
    assert.notEqual(m(revised).lastActionEvidence, previousRef);
    assert.equal(m(revised).lastAction.cancelled, undefined);
    const actual = '他已亲手递交手稿。';
    const acted = run(revised, 'actual', actual, 1090, [{ response: 'acted', responseStrength: 55, responseEvidence: e('actual', actual) }]);
    assert.equal(m(acted).response, 'acted');
    assert.equal(m(acted).lastAction.plan, undefined);
    assert.equal(m(update(revised, second, 'met', 'arrived', '馆员到了。', 1090)).response, 'none');
});
