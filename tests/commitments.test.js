import assert from 'node:assert/strict';
import test from 'node:test';
import { buildInjectionPlan } from '../core/injection.js';
import { applyRelationship, getRelationshipView, remapRelationship } from '../core/relationship.js';
import { readRelationshipResponse, relationshipRequest } from '../core/relationship-analysis.js';
import { createCharacterState, createChatState } from '../core/state.js';

const player = { key: 'qinghe', name: '青禾', aliases: ['青禾'] };
const actor = { characterId: 'lizhou', characterName: '黎舟', player };
const beginning = '黎舟向青禾答应周五发给她两页核对单，并确认青禾收到。';

function pledge(quote, overrides = {}) {
    return { kind: 'undertake', commitmentId: 'local-promise', promisor: 'actor', recipient: 'user', speaker: 'narrator',
        action: '发给她两页核对单', condition: '', due: '周五', place: '', criterion: '确认青禾收到',
        result: '', acknowledgment: '', link: '', eventId: 'commitment-evidence', sequence: 0, current: true,
        sourceType: 'present', quote, currentQuote: quote, reason: '', ...overrides };
}

function observe(previous, floor, body, rows, options = {}) {
    const turnId = `m${floor}-s0-test`;
    const targetMessage = { name: '黎舟', text: body };
    const payload = { ...actor, turnId, targetMessage, profileFields: {}, directPair: options.directPair };
    const report = readRelationshipResponse({ characterId: actor.characterId, turnId, effects: [], facts: [], stages: [], commitments: rows }, payload, false);
    return applyRelationship(previous, report, { actorName: actor.characterName, playerKey: player.key, playerName: player.name,
        playerAliases: player.aliases, messageName: targetMessage.name, bodyText: body, order: floor, turnId, ...options });
}

function view(state, options) {
    return getRelationshipView(state, player.key, options).commitments;
}

test('a one-way promise retains its terms without manufacturing reciprocity or receipt', () => {
    const received = `${beginning}青禾回答：“好，谢谢。”`;
    const state = observe(null, 4, received, [pledge(beginning), pledge(beginning, { promisor: 'user', recipient: 'actor' })]);
    const [entry] = view(state);
    assert.equal(view(state).length, 1);
    assert.equal(entry.promisor, 'actor');
    assert.equal(entry.recipient, 'user');
    assert.equal(entry.due, '周五');
    assert.equal(entry.criterion, '确认青禾收到');
    assert.equal(entry.acknowledged, false);
    assert.equal(entry.status, 'pending');
    assert.equal(entry.events[0].quote, beginning);
    assert.deepEqual(getRelationshipView(state, 'another-persona').commitments, []);
});

test('a genuine mutual undertaking produces both directed obligations', () => {
    const quote = '黎舟和青禾都答应周五赴约。';
    const same = { action: '赴约', criterion: '', due: '周五' };
    const state = observe(null, 5, quote, [pledge(quote, same), pledge(quote, { ...same, promisor: 'user', recipient: 'actor' })]);
    assert.deepEqual(new Set(view(state).map(row => `${row.promisor}:${row.recipient}`)), new Set(['actor:user', 'user:actor']));
    assert.equal(new Set(view(state).map(row => row.id)).size, 2);
});

test('direct attributed first-person promises need a known addressee', () => {
    const quote = '“我答应周五把核对单发给你。”';
    const row = pledge(quote, { speaker: 'actor', action: '把核对单发给你', criterion: '' });
    assert.equal(view(observe(null, 3, quote, [row], { directPair: true })).length, 1);
    assert.equal(view(observe(null, 3, quote, [row])).length, 0);
    assert.equal(view(observe(null, 3, `沈渡说：${quote}`, [row], { directPair: true })).length, 0);
    const report = '“我知道你答应周五把核对单发给我。”';
    assert.equal(view(observe(null, 3, report, [pledge(report, { speaker: 'actor', action: '把核对单发给我' })], { directPair: true })).length, 0);
});

test('first-person promises belong to the local speaker before the chat host', () => {
    const quote = '“我答应周五把核对单发给你。”';
    const action = '把核对单发给你';
    const direct = pledge(quote, { speaker: 'actor', action, criterion: '' });
    for (const body of [quote, `黎舟：${quote}`, `黎舟低声说，${quote}`, `黎舟对青禾说：${quote}`]) {
        assert.equal(view(observe(null, 3, body, [direct], { directPair: true })).length, 1, body);
    }
    const owned = `青禾对黎舟说：${quote}`;
    const reverse = pledge(owned, { speaker: 'user', promisor: 'user', recipient: 'actor', action, criterion: '' });
    assert.equal(view(observe(null, 3, owned, [reverse], { directPair: true }))[0]?.promisor, 'user');
    for (const body of [`沈渡在纸上写着：${quote}`, `沈渡：${quote}`, `黎舟转述了沈渡的原话：${quote}`,
        `黎舟对沈渡说：${quote}`, `黎舟对青禾念出了沈渡信上的原话：${quote}`, `黎舟说：${quote}沈渡：${quote}`]) {
        assert.equal(view(observe(null, 3, body, [direct], { directPair: true })).length, 0, body);
    }
    const narrated = `黎舟对青禾念出了沈渡信上的原话：${quote}`;
    assert.equal(view(observe(null, 3, narrated, [pledge(narrated, { action, criterion: '' })], { directPair: true })).length, 0);
    const self = '“我答应自己每周整理档案。”';
    assert.equal(view(observe(null, 3, `黎舟对青禾说：${self}`,
        [pledge(self, { speaker: 'actor', action: '每周整理档案', criterion: '' })], { directPair: true })).length, 0);
});

test('the same floor can establish and advance one obligation with both source events intact', () => {
    const progress = '黎舟已把第一页核对单发给青禾。';
    const advance = pledge(progress, { kind: 'progress', action: '', criterion: '', due: '', result: progress,
        link: '核对单', sequence: 1, eventId: 'dispatch' });
    const [record] = view(observe(null, 4, `${beginning}${progress}`, [advance, pledge(beginning)]));
    assert.equal(record.status, 'partial');
    assert.deepEqual(record.events.map(event => event.quote), [beginning, progress]);
});

test('delivery progress requires evidence of receipt to close a receipt obligation', () => {
    const issued = observe(null, 4, beginning, [pledge(beginning)]);
    const [entry] = view(issued);
    const progress = '黎舟已把第一页核对单发给青禾。';
    const update = { kind: 'fulfill', commitmentId: entry.id, link: '核对单', eventId: 'progress' };
    const pending = observe(issued, 5, progress, [pledge(progress, { ...update, result: progress })]);
    assert.equal(view(pending)[0].status, 'partial');
    const other = '青禾未收到核对单。';
    const twicePending = observe(pending, 6, other, [pledge(other, { ...update, result: '收到核对单', eventId: 'wrong-negation' })]);
    assert.equal(view(twicePending)[0].events.length, 2);
    const complete = '青禾当面确认已经收到全部两页核对单。';
    const completed = observe(twicePending, 7, complete, [pledge(complete, { ...update, result: complete, eventId: 'receipt' })]);
    assert.equal(view(completed)[0].status, 'fulfilled');
    assert.equal(view(completed)[0].events.at(-1).quote, complete);
    assert.equal(view(completed, { beforeTurnId: 'm7-s0-test' })[0].status, 'partial');
    const withoutReceipt = remapRelationship(completed, id => id.startsWith('m7-') ? '' : id);
    assert.equal(view(withoutReceipt)[0].status, 'partial');
    assert.equal(getRelationshipView(completed, player.key).fields.every(row => row.value === 0 && row.initialDefault), true);
});

test('unsupported dates, offers and ungrounded obligation references leave prior state intact', () => {
    const offer = '黎舟问青禾：“要不要周五一起赴约？”';
    assert.deepEqual(view(observe(null, 1, offer, [pledge(offer, { action: '赴约', criterion: '' })])), []);
    const noDue = '黎舟向青禾答应把核对单发给她。';
    const issued = observe(null, 2, noDue, [pledge(noDue, { action: '把核对单发给她', criterion: '' })]);
    const [entry] = view(issued);
    assert.equal(entry.due, '');
    const fake = '黎舟已把合同发给青禾。';
    const retained = observe(issued, 3, fake, [pledge(fake, { kind: 'fulfill', commitmentId: entry.id, result: fake, link: '合同' })]);
    assert.equal(view(retained)[0].status, 'pending');
    assert.equal(view(retained)[0].events.length, 1);
    const unrelated = '黎舟还没发核对单，但已经把合同发给青禾。';
    const result = '已经把合同发给青禾';
    const stale = observe(retained, 4, unrelated, [pledge(unrelated, { kind: 'fulfill', commitmentId: entry.id, result, link: '核对单' })]);
    assert.equal(view(stale)[0].status, 'pending');
    assert.equal(relationshipRequest(actor, false).schema.value.properties.commitments.type, 'array');
});

test('XML only includes grounded pending obligations on a matching current player request', () => {
    const saved = observe(null, 4, beginning, [pledge(beginning, { trigger: '核对单', actionCue: '发给' })]);
    const state = createChatState();
    const speaker = createCharacterState(actor.characterId, actor.characterName);
    speaker.relationship = saved;
    state.characters[speaker.characterId] = speaker;
    const raw = { playerKey: player.key, playerName: player.name, playerAliases: player.aliases, playerPresent: true };
    const plan = (text, opts = {}, context = {}) => buildInjectionPlan(state, { ...raw, ...opts,
        habitContext: { isUser: true, directCharacterId: speaker.characterId, text, ...context } });
    const request = '现在周五了，黎舟请把核对单发给我。';
    const current = plan(request);
    assert.match(current.text, /<承诺 对象="青禾" 期限="周五">发给她两页核对单<\/承诺>/);
    assert.equal(current.includedCharacters[0].includedCommitments.length, 1);
    for (const text of ['黎舟，现在看看核对单。', '周五黎舟和我谈到核对单。', '黎舟，现在请把核对单发给我。',
        '现在周五了，沈渡请把核对单发给我。', '现在周五了，黎舟请不要把核对单发给我。',
        '现在周五了，我请黎舟把核对单发给小满。', '现在周五了，黎舟不需要把核对单发给我。',
        '现在周五了，黎舟请把核对单发给我的同事。', '现在周五了，黎舟请为我把核对单发给小满。']) {
        assert.doesNotMatch(plan(text).text, /<承诺/);
    }
    assert.doesNotMatch(plan(request, { injectHabits: false }).text, /<承诺/);
    assert.doesNotMatch(plan(request, { playerKey: 'another-player' }).text, /<承诺/);
    assert.doesNotMatch(plan(request, {}, { isUser: false }).text, /<承诺/);
    const done = '青禾已经收到全部两页核对单。';
    speaker.relationship = observe(saved, 5, done, [pledge(done, { kind: 'fulfill', commitmentId: view(saved)[0].id,
        result: done, link: '核对单', eventId: 'received' })]);
    assert.doesNotMatch(plan(request).text, /<承诺/);
});
