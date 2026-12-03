import test from 'node:test';
import assert from 'node:assert/strict';
import { recordAffect, replaceAffectModules } from '../core/affect-history.js';
import { getMotivationView } from '../core/motivation.js';
import { rejudgeObservationModules } from '../core/observation-rejudge.js';
import { applyPersonality, getHabitRecords } from '../core/personality.js';
import { runPersonalityAnalysis } from '../core/personality-workflow.js';
import { createTurnId } from '../core/prompt.js';
import { applyRelationship, getRelationshipView } from '../core/relationship.js';
import { EVIDENCE_CONTRACT, normalizeAppraisal } from '../core/schema.js';
import { createCharacterState, createChatState, clone } from '../core/state.js';
import { appraisalJson } from './appraisal-fixture.js';

const actor = 'lin';
const player = '小平';
const trust = '林澄很信任小平。';
const oldCare = '林澄对小平的牵挂是30。';
const newCare = '林澄对小平的牵挂是50。';
const fact = '两人在同一家作坊工作。';
const stage = '他们目前已经熟悉。';
const authorRule = '未经确认，林澄不能交出原稿。';
const source = {
    playerKey: player, cardKey: 'old',
    profileFields: { description: [trust, oldCare, fact, stage, authorRule].join('\n') },
};
const baseline = (field, value, quote) => ({ field, value, quote, source: 'description' });
const tag = (id, value, quote) => ({ id, value, quote, source: 'description' });
const read = (model, field) => getRelationshipView(model, player).fields.find(row => row.field === field)?.value;

test('同一角色的部分建档保留原文仍有效的基线、事实、阶段和规则', () => {
    const previous = applyRelationship(null, {
        baselines: [baseline('trust', 64, trust), baseline('care', 30, oldCare)],
        facts: [tag('workplace', '同事', fact)], stages: [tag('familiar', '熟悉', stage)],
        stageDefinitions: [{ id: 'familiar', slot: '熟悉阶段', label: '已熟悉', quote: stage, source: 'description' }],
        rules: [{ id: 'original', kind: 'gate', action: '交出原稿', quote: authorRule, source: 'description' }],
    }, { ...source, order: 4 });
    const updatedSource = {
        ...source, cardKey: 'new', order: 8,
        profileFields: { description: source.profileFields.description.replace(oldCare, newCare) },
    };
    const updated = applyRelationship(previous, {
        baselines: [baseline('care', 50, newCare), baseline('trust', 90, '该句没有出现在卡片中。')],
        facts: [], stages: [], stageDefinitions: [], rules: [],
    }, updatedSource);
    assert.equal(read(updated, 'trust'), 64);
    assert.equal(read(updated, 'care'), 50);
    for (const list of ['facts', 'stages', 'stageDefinitions', 'rules']) assert.equal(updated.profiles[0][list].length, 1);
    assert.equal(updated.profiles[0].stageDefinitions[0].effectiveAfter, 4);

    const changed = applyRelationship(updated, { baselines: [baseline('trust', 64, trust)] }, {
        ...updatedSource, cardKey: 'retracted',
        profileFields: { description: updatedSource.profileFields.description
            .replace(trust, `${trust}\n上一句只是旧设定，已经作废。`).replace(authorRule, '') },
    });
    assert.equal(read(changed, 'trust'), 0);
    assert.equal(getRelationshipView(changed, player).fields.find(row => row.field === 'trust').initialDefault, true);
    assert.equal(read(changed, 'care'), 50);
    assert.equal(changed.profiles[0].rules.length, 0);
});

test('作者删除外部绑定后，部分建档不会恢复已解绑的读数', () => {
    const previous = applyRelationship(null, { baselines: [] }, {
        ...source, bindings: [{ key: 'trust-original', field: 'trust', scale: 'signed', value: 64 }],
    });
    assert.equal(previous.profiles[0].baselines[0].owner, 'external');
    const updated = applyRelationship(previous, { baselines: [baseline('care', 30, oldCare)] }, {
        ...source, cardKey: 'unbound', bindings: [],
    });
    assert.equal(updated.profiles[0].baselines.some(row => row.owner === 'external'), false);
    assert.equal(read(updated, 'care'), 30);
});

function personal(facet, quote) {
    return { facet, quote, level: 1, audience: 'user', target: player, scope: 'general', evidenceType: 'personality', source: 'description' };
}

test('私人格漏回保持已验证侧面，限定改变时不再沿用该侧面', () => {
    const frank = '她在小平面前一向坦诚。', fear = '面对危险时她在小平面前很害怕。';
    const context = { ...source, sourceVersions: { description: 'first' }, userAliases: [player],
        profileFields: { description: `${frank}\n${fear}` } };
    const previous = applyPersonality(null, { baselines: [personal('sincerity', frank), personal('fearfulness', fear)] }, context);
    const updated = applyPersonality(previous, { baselines: [{ ...personal('sincerity', frank), level: 0 }] }, context);
    assert.deepEqual(updated.baselines.map(row => [row.facet, row.level]), [['fearfulness', 1], ['sincerity', 0]]);
    const restricted = applyPersonality(updated, { baselines: [personal('fearfulness', fear)] }, { ...context, cardKey: 'changed',
        sourceVersions: { description: 'changed' }, profileFields: { description: `${frank}\n下文仅作为反例。\n${fear}` } });
    assert.deepEqual(restricted.baselines.map(row => row.facet), ['sincerity']);
});

test('人格手动重读可从同一份角色资料补录漏掉的共用人格和习惯', async () => {
    const candid = '林澄一向诚实坦率。';
    const fair = '林澄一向公平地分配共同收益。';
    const routine = '林澄每天开工前都会把桌上的工具按顺序摆好。';
    const entry = { characterName: '林澄', characterKind: 'card',
        profileFields: { description: [candid, fair, routine].join('\n') } };
    const base = (facet, quote, level = 1) => ({ ...personal(facet, quote), level, audience: 'shared', target: '' });
    const habit = { type: 'habit', evidenceType: 'behavior', audience: 'shared', target: '', scope: 'general',
        source: 'description', meaning: '开工前按顺序摆好工具', noteKey: '整理工具', quote: routine,
        habitState: 'established', habitQuote: routine };
    const state = createChatState();
    const calls = [];
    const host = {
        getEntry: () => entry, getPlayer: () => ({ key: player, name: player, aliases: [player] }),
        getState: () => state, chat: () => [], save: async () => {},
        request: async (messages, _schema, operation) => {
            assert.equal(operation.kind, 'personality-baseline');
            const { cardKey, playerOnly } = JSON.parse(messages.at(-1).content);
            calls.push(playerOnly);
            return calls.length === 1
                ? { characterId: actor, cardKey, baselines: [base('sincerity', candid)], notes: [] }
                : { characterId: actor, cardKey, baselines: [base('sincerity', candid, -1), base('fairness', fair)], notes: [habit] };
        },
    };
    const current = () => true;
    await runPersonalityAnalysis(actor, host, current);
    assert.deepEqual(state.characters[actor].personality.baselines.map(row => row.facet), ['sincerity']);
    assert.deepEqual(await runPersonalityAnalysis(actor, host, current), { baseline: false, observed: false });
    assert.deepEqual(calls, [false]);
    assert.deepEqual(await runPersonalityAnalysis(actor, host, current, { refreshBaseline: true }), { baseline: true, observed: false });
    const model = state.characters[actor].personality;
    assert.deepEqual(calls, [false, false]);
    assert.deepEqual(model.baselines.map(row => [row.facet, row.level]), [['sincerity', 1], ['fairness', 1]]);
    assert.deepEqual(getHabitRecords(model, player).map(row => [row.noteKey, row.status]), [['整理工具', 'established']]);
});

test('部分同楼人格和关系重析仅替换对应的已验证观察', async () => {
    const likeQuote = '林澄发现自己看小平时总觉得亲近，对她的喜欢已经成了稳定的态度。';
    const trustQuote = '林澄说自己完全信任小平。';
    const body = likeQuote + trustQuote;
    const chat = [{ name: '林澄', is_user: false, mes: body }];
    const turnId = createTurnId(0, chat[0]);
    const story = { turnId, order: 0, playerKey: player, bodyText: body };
    const effect = (field, value, quote, eventId) => ({ actor, target: player, field, value, quote, eventId,
        kind: 'absolute', current: true, currentQuote: quote, sourceType: 'present', source: 'story', reason: '直接描写了一次新的评价。' });
    const observation = (facet, quote, eventId) => ({ ...personal(facet, quote), eventId, current: true, currentQuote: quote,
        reason: '这是新出现的观察。', kind: 'observe', sourceType: 'present', direction: 1, scene: '作坊', context: '交接' });
    const observations = [observation('sincerity', likeQuote, 'like'), observation('fairness', trustQuote, 'trust')];
    const first = createCharacterState(actor, '林澄');
    first.relationship = applyRelationship(null, { baselines: [baseline('trust', 64, trust)] }, source);
    first.personality = applyPersonality(null, { baselines: [] }, source);
    const state = createChatState();
    state.personalityTimeline = [{ turnId, minutes: 0, playerKey: player, characterIds: [actor], relationshipCharacterIds: [actor] }];
    state.snapshots = [{ turnId, characters: { [actor]: clone(first) } }];
    state.characters[actor] = first;
    first.relationship = applyRelationship(first.relationship, { effects: [
        effect('liking', 54, likeQuote, 'like'), effect('trust', 90, trustQuote, 'trust'),
    ] }, story);
    first.personality = applyPersonality(first.personality, { observations }, { ...story, userAliases: [player] });
    const host = {
        getPlayer: () => ({ key: player, name: player, aliases: [player] }), chat: () => chat, getState: () => state,
        getEntry: () => ({ characterName: '林澄', characterKind: 'card', profileFields: source.profileFields }),
        input: () => ({ targetMessage: { text: body }, contextMessages: [] }),
        save: async () => assert.fail('The staged reanalysis must not save live state.'),
        request: async (_messages, _schema, operation) => operation.kind === 'personality-observation'
            ? { characterId: actor, turnId, observations: [{ ...observations[0], direction: -1 }], notes: [] }
            : { characterId: actor, turnId, effects: [effect('liking', 64, likeQuote, 'like')], facts: [], stages: [] },
    };
    const result = await rejudgeObservationModules(state, { turnId, messageIndex: 0, modules: ['personality', 'relationship'], current: () => true, host });
    const updated = result.characters[actor];
    assert.equal(read(updated.relationship, 'liking'), 64);
    assert.equal(read(updated.relationship, 'trust'), 90);
    assert.deepEqual(updated.personality.observations.map(row => [row.facet, row.direction]), [['sincerity', -1], ['fairness', 1]]);
    assert.equal(read(state.characters[actor].relationship, 'liking'), 54);
});

test('同楼承诺只改判同一段履行证据，保留本楼其他交付和确认', () => {
    const promise = '林澄向小平答应周五发给她两页核对单，并确认小平收到。';
    const acknowledgement = '小平明确知道林澄答应把核对单发给她。';
    const dispatch = '林澄已经把第一页核对单发给小平。';
    const receipt = '小平确认已经收到全部两页核对单。';
    const context = { actorName: '林澄', playerName: player, playerKey: player };
    const pledge = (kind, quote, extra = {}) => ({ kind, quote, currentQuote: quote,
        current: true, sourceType: 'present', speaker: 'narrator', promisor: 'actor', recipient: 'user',
        ...extra });
    const issued = applyRelationship(null, { commitments: [pledge('undertake', promise, {
        eventId: 'promise', commitmentId: 'paper', action: '发给她两页核对单', criterion: '确认小平收到', due: '周五',
    })] }, { ...context, turnId: 'm3-s0-promise', bodyText: promise });
    const [entry] = getRelationshipView(issued, player).commitments;
    const proof = (kind, quote, eventId, sequence) => pledge(kind, quote, {
        commitmentId: entry.id, link: '核对单', result: quote, eventId, sequence,
    });
    const source = { ...context, turnId: 'm4-s0-result', bodyText: `${acknowledgement}${dispatch}${receipt}` };
    const prior = applyRelationship(issued, { commitments: [proof('acknowledge', acknowledgement, 'ack', 0),
        proof('progress', dispatch, 'dispatch', 1), proof('fulfill', receipt, 'receipt', 2)] }, source);
    const [previous] = getRelationshipView(prior, player).commitments;
    assert.equal(previous.status, 'fulfilled');
    assert.equal(previous.acknowledged, true);

    const revised = applyRelationship(prior, { commitments: [proof('progress', receipt, 'new-receipt', 2)] },
        { ...source, replaceObservation: true });
    const [current] = getRelationshipView(revised, player).commitments;
    assert.equal(current.status, 'partial');
    assert.equal(current.acknowledged, true);
    assert.deepEqual(current.events.map(row => [row.kind, row.quote]), [
        ['undertake', promise], ['acknowledge', acknowledgement], ['progress', dispatch], ['progress', receipt],
    ]);
    assert.equal(getRelationshipView(prior, player).commitments[0].status, 'fulfilled');
});

test('同楼关系重析按原文认出分项的连续证据，模型重编号不会吞掉前一笔', () => {
    const first = '林澄说自己已经很信任小平。';
    const second = '林澄对小平说自己现在完全信任她。';
    const third = '看见她找回原件，林澄说自己对小平完全信任。';
    const story = { turnId: 'm12-s0-trust', bodyText: first + second + third, playerKey: player,
        actorName: '林澄', playerName: player, directPair: true };
    const effect = (eventId, sequence, quote, value, reason = '当下信任水平') =>
        ({ field: 'trust', subjectSide: 'actor', kind: 'absolute', value, current: true, currentQuote: quote, quote,
            sourceType: 'present', reason, eventId, sequence });
    const prior = applyRelationship(null, { effects: [effect('event-1', 0, first, 65), effect('event-2', 1, second, 95)] }, story);
    const replace = (state, ...rows) => applyRelationship(state, { effects: rows }, { ...story, replaceObservation: true });
    const project = state => getRelationshipView(state, player);
    const updated = replace(prior, effect('event-1', 0, second, 95, '重新核对后确认这次的评价'));
    assert.deepEqual(project(updated).events.map(row => [row.eventId, row.sequence, row.quote]), [
        ['event-1', 0, first],
        ['event-2', 1, second],
    ]);
    assert.deepEqual(project(updated).changes.map(row => row.eventId), ['event-1', 'event-2']);
    assert.equal(project(updated).events[1].reason, '重新核对后确认这次的评价');

    const extended = replace(updated, effect('event-1', 2, third, 95));
    const added = project(extended).events.find(row => row.quote === third);
    assert.ok(added && added.eventId !== 'event-1' && added.eventId !== 'event-2');
    const retried = replace(extended, effect('different-id', 0, third, 95));
    assert.deepEqual(project(retried).events.map(row => [row.eventId, row.sequence, row.quote]), [
        ['event-1', 0, first],
        ['event-2', 1, second],
        [added.eventId, 2, third],
    ]);
});

test('同楼人格重析保留同字段的独立观察及先后，可按同一原文更正判读', () => {
    const first = '林澄把找到凭据的经过如实说出。';
    const second = '林澄也向办事人承认了另一个疏漏。';
    const story = { turnId: 'm12-s0-personality', bodyText: first + second, playerKey: player };
    const observation = (eventId, quote, direction = 1) => ({
        ...personal('sincerity', quote), audience: 'shared', target: '', eventId, current: true, currentQuote: quote,
        kind: 'observe', direction, diagnostic: true, reason: '当下的选择', sourceType: 'present', scene: '作坊', context: '交接',
    });
    const prior = applyPersonality(null, { observations: [observation('event-1', first), observation('event-2', second)] }, story);
    const replace = (state, row) => applyPersonality(state, { observations: [row] }, { ...story, replaceObservation: true });
    const updated = replace(prior, observation('event-1', second));
    const corrected = replace(updated, observation('event-2', first, -1));
    const project = state => state.observations.map(row => [row.eventId, row.quote, row.direction]);
    assert.deepEqual(project(updated), [['event-1', first, 1], ['event-2', second, 1]]);
    assert.deepEqual(project(corrected), [['event-1', first, -1], ['event-2', second, 1]]);
    assert.deepEqual(project(replace(corrected, observation('unrelated-id', first, -1))), project(corrected));
});

test('同楼情绪重析按事实替换单项并避开同名证据 ID 冲突', () => {
    const afraid = '林澄明确说自己很害怕。', sad = '林澄为旧录音毁损而难过。';
    const story = afraid + sad;
    const mood = (emotionId, evidenceId, evidenceQuote, S) => ({ emotionId, evidenceId, evidenceQuote, S, R: 0,
        rootId: emotionId, cause: evidenceQuote, importantUnresolved: false });
    const evidence = (evidenceId, quote) => ({ evidenceId, type: 'present', anchorQuote: quote, reactionQuote: '', connection: '' });
    const report = (facts, updates) => normalizeAppraisal(JSON.parse(appraisalJson({ contractVersion: EVIDENCE_CONTRACT,
        turnId: 'same-floor', storyTimeAdvanceMinutes: 0, timeQuote: '', sceneQuote: '', sceneTransition: false,
        characters: [{ characterId: actor, characterName: '林澄', eventId: 'experience', facts, emotionUpdates: updates }],
    })), { targetText: story });
    const original = report([evidence('a', afraid), evidence('b', sad)], [mood('fear', 'a', afraid, 50), mood('sadness', 'b', sad, 60)]);
    const state = recordAffect(createChatState(), original, {}, player).state;
    const oldFear = state.characters[actor].emotions.fear.value;
    const oldSadness = state.characters[actor].emotions.sadness.value;
    const partial = report([evidence('b', afraid)], [mood('fear', 'b', afraid, 80)]);
    replaceAffectModules(state, partial, ['emotion']);
    assert.ok(state.characters[actor].emotions.fear.value > oldFear);
    assert.equal(state.characters[actor].emotions.sadness.value, oldSadness);
    assert.deepEqual(state.affectHistory.rows[0].moduleAppraisals.emotion.characters[0].emotionUpdates.map(row => row.evidenceId), ['a', 'b']);
    const after = state.characters[actor].emotions.fear.value;
    replaceAffectModules(state, partial, ['emotion']);
    assert.equal(state.characters[actor].emotions.fear.value, after);
});

test('同楼欲望漏项保留，且情绪和欲望分别选择时不会相互清除', () => {
    const goal = (label, target, strength) => ({ operation: 'create', label, target, rootId: '自由／自主',
        cause: '正文明确希望自主选择', successCriteria: '取得独立决定权', polarity: 'constructive', direction: 'approach', status: 'active',
        eventTypes: ['commitment'], delta: { strength, urgency: 50, frustration: 0 } });
    const motivation = {
        label: '自由安排工作', target: '岗位', emotionId: 'fear', rootId: 'fear-root',
        evidenceId: 'fear-of-pressure', relevance: 1, readiness: 0.7, opportunity: 'available', response: 'none', cause: '害怕失去自主选择。',
    };
    const report = (emotion, goals, links = []) => normalizeAppraisal({ turnId: 'same-floor', storyTimeAdvanceMinutes: 0,
        characters: [{ characterId: actor, characterName: '林澄', eventId: 'one-opportunity',
            emotionUpdates: [{ emotionId: 'fear', rootId: 'fear-root', S: emotion, R: 0, cause: '明确害怕' }],
            desireUpdates: goals, motivationUpdates: links }],
    });
    const original = report(50, [goal('自由安排工作', '岗位', 60), goal('自己决定旅程', '行程', 55)], [motivation]);
    const state = recordAffect(createChatState(), original, {}, player).state;
    const activeUrgency = () => {
        const character = state.characters[actor];
        const active = Object.values(character.desires).find(item => item.label === '自由安排工作');
        return getMotivationView(character, active);
    };
    const prior = activeUrgency();
    assert.ok(prior.urgency > prior.baseUrgency);
    replaceAffectModules(state, report(80, []), ['emotion']);
    const fear = state.characters[actor].emotions.fear.value;
    const revised = activeUrgency();
    assert.equal(revised.baseUrgency, prior.baseUrgency);
    assert.ok(revised.urgency > prior.urgency);
    replaceAffectModules(state, report(10, [goal('自由安排工作', '岗位', 80)]), ['desire']);
    const newGoals = Object.fromEntries(Object.values(state.characters[actor].desires).map(row => [row.label, row.strength]));
    assert.deepEqual(newGoals, { 自由安排工作: 80, 自己决定旅程: 55 });
    assert.equal(state.characters[actor].emotions.fear.value, fear);
    assert.equal(activeUrgency().urgency, revised.urgency);
});
