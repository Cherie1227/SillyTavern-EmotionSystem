import assert from 'node:assert/strict';
import test from 'node:test';
import { recordAffect, replaceAffectModules } from '../core/affect-history.js';
import { EVIDENCE_CONTRACT, normalizeAppraisal } from '../core/schema.js';
import { createChatState, ensureChatState } from '../core/state.js';
import { applyAppraisal, restoreLatestSnapshot } from '../core/update.js';
import { appraisalJson } from './appraisal-fixture.js';

function settle(state, turnId, characters, minutes = 0) {
    return applyAppraisal(state, normalizeAppraisal({ turnId, storyTimeAdvanceMinutes: minutes, characters }));
}

function event(eventId, updates = {}) {
    return { characterId: 'actor', characterName: '演员', eventId, ...updates };
}

function persistent(rootId, S, R = 0) {
    return { emotionId: 'anxiety', rootId, S, R, cause: rootId, importantUnresolved: false };
}

test('不同起因分开衰减与缓解，未知起因不会扣除已有贡献', () => {
    const first = settle(createChatState(), '1', [event('news', {
        emotionUpdates: [persistent('场地', 50), persistent('排练', 50)],
    })]).state;
    const emotion = first.characters.actor.emotions.anxiety;
    assert.deepEqual(emotion.roots.map((root) => root.value), [30, 30]);
    assert.equal(emotion.value, 51);
    const second = settle(first, '2', [event('clear', {
        emotionUpdates: [persistent('场地', 0, 100), persistent('天气', 0, 100)],
    })]).state;
    assert.deepEqual(second.characters.actor.emotions.anxiety.roots.map((root) => root.rootId), ['排练']);
    assert.equal(second.characters.actor.emotions.anxiety.value, 30);
});

test('已解决的起因单独归零，缺少根 ID 时不能误消除另一个起因', () => {
    let state = createChatState();
    for (const [id, strength] of [['1', 100], ['2', 75]]) {
        state = settle(state, id, [event(id, { emotionUpdates: [persistent('A', strength), persistent('B', strength)] })]).state;
    }
    const resolve = (id) => ({ emotionId: 'anxiety', rootId: id, Q: 100, importantUnresolved: false, note: '危机解除' });
    state = settle(state, '3', [event('3', { releaseUpdates: [resolve('')] })]).state;
    assert.deepEqual(state.characters.actor.emotions.anxiety.roots.map((root) => root.value), [100, 100]);
    state = settle(state, '4', [event('4', { releaseUpdates: [resolve('A'), resolve('')] })]).state;
    assert.equal(state.characters.actor.emotions.anxiety.value, 100);
    assert.deepEqual(state.characters.actor.emotions.anxiety.roots.map((root) => root.rootId), ['B']);
});

test('新楼可再次唤起即时反应，旧事件的长线影响不会重算；时间经过一次可衰减未列入本轮的人物', () => {
    const reaction = { emotionId: 'anxiety', rootId: '排练', cause: '响起开场铃', value: 50 };
    const initial = settle(createChatState(), '1', [event('old', {
        emotionUpdates: [persistent('排练', 50)], immediateEmotionUpdates: [reaction],
    })]).state;
    const next = settle(initial, '2', [event('old', {
        emotionUpdates: [persistent('排练', 50)], immediateEmotionUpdates: [{ ...reaction, value: 70 }],
    })]).state;
    assert.equal(next.characters.actor.emotions.anxiety.value, 30);
    assert.equal(next.characters.actor.immediateEmotions[0].value, 70);
    const after = settle(next, '3', [], 30).state;
    assert.equal(after.characters.actor.immediateEmotions[0].value, 35);
    assert.ok(after.characters.actor.emotions.anxiety.value < 30);
    assert.deepEqual(settle(after, '3', [], 30).state, after);
    assert.deepEqual(restoreLatestSnapshot(after).state.characters, next.characters);
    const empty = settle(after, '4', []);
    assert.equal(restoreLatestSnapshot(empty.state).restoredTurnId, '4');
});

test('旧存档和旧快照升为单一贡献，沿用根 ID 保持数值曲线', () => {
    const oldCharacters = { actor: {
        characterId: 'actor', characterName: '演员', emotions: {
            anxiety: { value: 25, rootId: '排练', cause: '尚未合排' },
            desire: { value: 100, pendingRelease: true, rootId: '旧目标' },
        },
    } };
    const old = ensureChatState({ characters: oldCharacters, snapshots: [{ turnId: 'legacy', characters: oldCharacters }] });
    const restored = restoreLatestSnapshot(old).state.characters.actor;
    assert.equal(restored.emotions.anxiety.roots[0].rootId, '排练');
    assert.equal(restored.emotions.desire.pendingRelease, false);
    assert.equal(restored.emotions.desire.value, 100);
    const next = settle(old, 'new', [event('new', { emotionUpdates: [persistent('排练', 10)] })]).state;
    assert.equal(next.characters.actor.emotions.anxiety.value, 33);
    assert.equal(next.characters.actor.emotions.anxiety.roots.length, 1);
    assert.deepEqual(next.characters.actor, ensureChatState(next).characters.actor);
});

const firstProof = '演员看见纸页起火，害怕起来，当即决定把手稿锁进柜子。';
const secondProof = '演员发现陌生人翻动原稿，再次害怕，决定加强对手稿的保护。';

function groundedReport(floor, evidenceId, quote, stimulus = 15, { reaction = '', connection = '', backgroundTexts = [] } = {}) {
    const evidence = { evidenceId, evidenceQuote: reaction || quote };
    const body = {
        contractVersion: EVIDENCE_CONTRACT, turnId: `m${floor}-s0-evidence`,
        timeQuote: '', sceneQuote: '', storyTimeAdvanceMinutes: 0, sceneTransition: false,
        characters: [event(`event-${floor}`, {
            facts: [{ evidenceId, type: 'present', anchorQuote: quote, reactionQuote: reaction, connection }],
            stateEvidenceId: evidenceId, stateEvidenceQuote: evidence.evidenceQuote, padDelta: { P: -.15, A: 0, D: 0 },
            emotionUpdates: [{ ...evidence, emotionId: 'fear', rootId: '手稿', S: stimulus, R: 0,
                cause: quote, importantUnresolved: false }],
            desireUpdates: [{ ...evidence, operation: 'create', desireId: '', eventTypes: ['commitment'],
                label: '保护手稿', target: '手稿', rootId: '安全／生存', successCriteria: '将手稿锁进柜子',
                observedOutcome: '', cause: quote, polarity: 'constructive', horizon: 'current', direction: 'approach',
                status: 'active', domains: ['work'], urgencyCue: 'unchanged', deltaMode: 'relative',
                delta: { strength: 25, urgency: 0, frustration: 0 } }],
        })],
    };
    return normalizeAppraisal(JSON.parse(appraisalJson(body)), { targetText: quote + reaction, backgroundTexts });
}

const affectReadings = state => {
    const { pad, emotions, desires } = state.characters.actor;
    return [pad.P, emotions.fear.value, Object.values(desires)[0].strength];
};

test('情绪和欲望跨楼按已核对的事实结算，模型重复局部 ID 不会丢掉新楼', () => {
    const settleGrounded = (state, floor, id, quote) => recordAffect(state, groundedReport(floor, id, quote), {}, 'player');
    const first = settleGrounded(createChatState(), 1, 'f1', firstProof).state;
    const second = settleGrounded(first, 2, 'f1', secondProof).state;
    assert.deepEqual(affectReadings(first), [-.15, 9, 25]);
    assert.deepEqual(affectReadings(second), [-.30, 18, 43.75]);
    assert.equal(settleGrounded(second, 2, 'f2', secondProof).applied, false);

    const repeated = settleGrounded(second, 3, 'renamed', firstProof).state;
    assert.deepEqual(affectReadings(repeated), affectReadings(second));
    assert.equal(repeated.eventLog.length, 2);

    replaceAffectModules(second, groundedReport(2, 'renamed', secondProof, 30), ['emotion']);
    assert.deepEqual(affectReadings(second), [-.30, 27, 43.75]);
    const receipt = second.eventLog.at(-1);
    assert.equal(receipt.facts.length, 1);
    assert.equal(receipt.facts[0].evidenceId, receipt.changes[0].evidenceId);
    assert.equal(receipt.facts[0].evidenceId, receipt.desireChanges[0].evidenceId);
});

test('旧存档用原结算引文辨别重复证据，允许同名 ID 对应新的独立事实', () => {
    const first = recordAffect(createChatState(), groundedReport(1, 'f1', firstProof), {}, 'player').state;
    delete first.affectHistory;
    first.characters.actor.processedFactIds = ['f1', 'legacy/custom-receipt'];
    first.eventLog[0].facts[0].evidenceId = 'f1';

    const repeated = recordAffect(first, groundedReport(2, 'renamed', firstProof), {}, 'player').state;
    assert.deepEqual(affectReadings(repeated), [-.15, 9, 25]);
    const next = recordAffect(repeated, groundedReport(3, 'f1', secondProof), {}, 'player').state;
    assert.deepEqual(affectReadings(next), [-.30, 18, 43.75]);
    assert.deepEqual(next.characters.actor.processedFactIds.slice(0, 2), ['f1', 'legacy/custom-receipt']);
});

test('同一反应可以随新的实证锚点再次发生，改写旧证据的解释不会再结算', () => {
    const reaction = '演员心口一紧，又想把手稿锁起来。';
    const firstAnchor = '窗台的玻璃突然碎了。';
    const secondAnchor = '陌生人刚把手伸进抽屉。';
    const before = recordAffect(createChatState(), groundedReport(1, 'f1', firstAnchor, 15,
        { reaction, connection: '玻璃碎裂使她担心手稿。' }), {}, 'player').state;
    const backgroundTexts = [firstAnchor + reaction];
    const later = groundedReport(2, 'f1', secondAnchor, 15, { reaction, backgroundTexts });
    assert.equal(later.characters[0].facts[0].reactionQuote, reaction);
    const after = recordAffect(before, later, {}, 'player').state;
    assert.deepEqual(affectReadings(after), [-.30, 18, 43.75]);

    const paraphrased = { reaction, connection: '她闻声后认定手稿可能受到影响。' };
    assert.deepEqual(groundedReport(3, 'different-id', firstAnchor, 15,
        { ...paraphrased, backgroundTexts }).characters, []);
    const noHistory = groundedReport(3, 'different-id', firstAnchor, 15, paraphrased);
    assert.equal(noHistory.characters.length, 1);
    assert.deepEqual(affectReadings(recordAffect(after, noHistory, {}, 'player').state), affectReadings(after));
});
