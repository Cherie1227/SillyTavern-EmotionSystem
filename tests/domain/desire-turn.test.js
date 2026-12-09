import test from 'node:test';
import assert from 'node:assert/strict';
import { assertNear } from '../support/numeric.js';
import { reduceDesireTurn } from '../../src/domain/desire/index.js';
import { createDesire } from '../../src/domain/desire/records.js';
import { calculateJudgementPreview } from '../../src/domain/judgement-preview.js';
import { parseJudgeResponse } from '../../src/judge/response.js';

const characterId = 'actor.png';
const currentUserId = 'persona:player.png';
const goal = '问同伴什么时候回来';
const question = '他发消息问对方什么时候到家。';
const playerReply = '我已经到家了。';
const ongoingGoal = '他花了很久整理线索，还是想把事情弄清楚。';
const identity = { type: goal, rootCategory: '求证', target: currentUserId, polarity: 0 };
const current = [{ messageRef: 'm-actor', speakerId: characterId, isUser: false, text: question }];
const evidence = (quote, messageRef = 'm-actor') => ({ quote, messageRef });
const wrap = fields => ({ characters: [{ characterId, ...fields }] });
const roles = [{ characterId, name: '角色甲', modules: ['desire', 'emotion', 'relationship'] }];
const existing = () => ({
    ...createDesire(characterId, { ...identity, quote: '他一直想知道什么时候能见面。' }),
    drive: 60, urgency: 50, frustration: 6,
});

function accepted(payload, current, desire) {
    return parseJudgeResponse(JSON.stringify(payload), {
        roles, current, currentUserId,
        existingDesires: desire ? [{ ...desire, characterId }] : [],
    }).sections;
}

test('different evidence grades within the same guidance range alter urgency, preserve drive and queue minor hope（R-ACT-07、R-ACT-13）', () => {
    const desire = existing();
    const hope = '他盼着能赶上这次见面。';
    const messages = [{ ...current[0], text: question + hope }];
    const run = actionImpact => {
        const section = accepted({ desire: wrap({ desires: [{
            id: desire.id, response: 'acted', actionImpact, responseEvidence: evidence(question),
            reactions: [{ phase: 'action', operation: 'stimulus', rootId: 'hope', strength: 22,
                goalMeaning: '有了见面的机会', causeQuote: '发消息问对方什么时候到家', ...evidence(hope) }],
        }] }) }, messages, desire);
        return reduceDesireTurn({ desires: [desire] }, {
            characterId, currentUserId, current: messages, ...section.desire.characters[0],
        });
    };
    const first = run(12);
    const second = run(22);
    assert.equal(first.state.desires.length, 1);
    assertNear(first.state.desires[0].urgency, 40.8);
    assert.equal(second.state.desires.length, 1);
    const [acted] = second.state.desires;
    assert.equal(acted.drive, 60);
    assertNear(acted.urgency, 39.8);
    assertNear(acted.frustration, 6);
    assert.deepEqual(second.projections.map(item => [item.window, item.impulse]), [['waiting', 0]]);
    assert.equal(second.queuedFeedback[0].rootId, 'hope');
    assertNear(second.queuedFeedback[0].strength, 1.44);
    assert.equal(second.queuedFeedback[0].quote, hope);
    assert.equal(second.queuedFeedback[0].targetId, undefined);
    assert.equal(second.state.relationship, undefined);
    const varied = run(23);
    assert.equal(varied.state.desires.length, 1);
    assertNear(varied.state.desires[0].urgency, 39.7);
});

test('evidenced satisfaction updates drive once while an independent new intention can strengthen it（R-DES-03、R-ACT-12、R-ACT-14）', () => {
    const desire = existing();
    const messages = [
        { messageRef: 'm-user', speakerId: currentUserId, isUser: true, text: playerReply },
        { messageRef: 'm-actor', speakerId: characterId, isUser: false, text: ongoingGoal },
    ];
    const reply = evidence(playerReply, 'm-user');
    const settle = (fields, preState = desire, consumedKeys) => {
        const section = accepted({ desire: wrap({ desires: [{ id: desire.id, ...fields }] }) }, messages, desire);
        return reduceDesireTurn({ desires: [preState] }, {
            characterId, currentUserId, current: messages, consumedKeys, ...section.desire.characters[0],
        });
    };
    const success = { outcome: { status: 'success', strength: 40, ...reply } };
    const result = settle({ ...success, driveDelta: { direction: -1, strength: 40, ...reply } });
    const [updated] = result.state.desires;
    assertNear(updated.drive, 51.36);
    assert.deepEqual([updated.urgency, updated.frustration], [10, 0]);
    assertNear(settle(success, updated, result.consumedKeys).state.desires[0].drive, 51.36);

    const supported = settle({ driveDelta: { direction: 1, strength: 40, ...evidence(ongoingGoal) } });
    assertNear(supported.state.desires[0].drive, 65.76);
    assert.equal(settle({}, desire).state.desires[0].drive, desire.drive);
});

test('a manual preview calculates the numeric desire and leaves unrelated readings at their initial values（R-X-20、R-ACT-13）', () => {
    const observations = accepted({ desire: wrap({ desires: [{
        ...identity, ...evidence(question), response: 'acted', actionImpact: 22, responseEvidence: evidence(question),
    }] }) }, current);
    const { calculation } = calculateJudgementPreview({
        frame: { roles, currentUserId, current }, timing: {}, sections: observations,
    });
    const [character] = calculation.characters;
    assert.equal(calculation.baseline, 'initial');
    assert.ok(Object.values(character.emotion.roots).every(root => root.value === 0 && root.sources.length === 0));
    assert.equal(character.desire.desires[0].type, goal);
    assert.equal(character.desire.desires[0].drive, 0);
    assert.equal(character.desire.desires[0].urgency, 10);
    assert.equal(character.desire.desires[0].motivation.response, 'acted');
    assert.deepEqual(character.pendingEmotionFeedback, []);
    assert.deepEqual(Object.values(character.relationship.fields), [0, 0, 0, 0, 0, 0]);
    assert.deepEqual(character.relationship.changes, []);
});

test('only a current, positive and target-matched root can prove an inferred desire（R-DES-12、R-EMO-12）', () => {
    const candidate = { ...identity, rootId: 'envy', quote: '他看着对方离开，忍不住胡思乱想。' };
    const root = targetId => ({ rootId: 'envy', value: 65, sources: [{ targetId, value: 65, resolved: false }] });
    const event = {
        rootId: 'envy', operation: 'stimulus', characterId, deltaValue: 65, evidenceId: 'current-evidence',
        targetId: currentUserId, targetEvidence: { evidenceId: 'target-evidence' },
    };
    const reduce = (phase, targetId) => reduceDesireTurn(undefined, {
        characterId, currentUserId, inferredCandidates: [candidate], emotionRoots: { envy: root(targetId) },
        emotionEvents: [{ ...event, phase, targetId }],
    });
    const acceptedState = reduce('currentObservation', currentUserId).state;
    assert.equal(acceptedState.desires.length, 1);
    assert.equal(acceptedState.desires[0].inferred, true);
    assertNear(acceptedState.desires[0].drive, 30.5625);
    assert.equal(reduce('currentObservation', 'npc.png').state.desires.length, 0);
    assert.equal(reduce('queuedFeedback', currentUserId).state.desires.length, 0);
});
