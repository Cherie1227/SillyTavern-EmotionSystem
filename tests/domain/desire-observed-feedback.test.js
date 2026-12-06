import assert from 'node:assert/strict';
import test from 'node:test';
import { applyDesireFeedback } from '../../src/domain/desire/feedback.js';
import { observedDesireFeedback } from '../../src/domain/desire/observed-feedback.js';
import { reduceEmotionTurn } from '../../src/domain/emotion/index.js';
import { parseJudgeResponse } from '../../src/judge/response.js';
import { buildJudgeTurn } from '../../src/platform/judge-turn.js';

const actorId = 'actor';
const currentUserId = 'user';

function desire(overrides = {}) {
    return {
        id: 'desire-1', target: currentUserId, lifecycle: 'active',
        drive: 50, urgency: 80, frustration: 20, urgencyCue: 'steady',
        motivation: { response: 'acted', lastActionEvidence: 'previous-action' },
        ...overrides,
    };
}

function evidence(messageRef, quote, evidenceId = quote) {
    return { messageRef, quote, evidenceId };
}

function observed(record, overrides = {}) {
    return { id: 'desire-1', ...record, ...overrides };
}

function action(quote, messageRef = 'z') {
    return observed({ response: 'acted', responseStrength: 0, responseEvidence: evidence(messageRef, quote) });
}

function outcome(status, quote, messageRef = 'z') {
    return observed({ outcome: { status, strength: 50, ...evidence(messageRef, quote) } });
}

function message(messageRef, text, isUser = false, speakerId = isUser ? currentUserId : actorId) {
    return { messageRef, text, isUser, speakerId };
}

const current = [
    message('z', '回信被退回。他拿出了信。最后他收到回复。'),
    message('a', '林澄说：「我不替你解释。」'),
];

test('§7.5 · sort by current message position and exact quote offset, with action before same-quote outcome（R-ACT-12、§7.5 事件结算顺序）', () => {
    const rows = [
        outcome('success', '最后他收到回复。'),
        outcome('partial', '他拿出了信。'),
        outcome('unknown', '林澄说：「我不替你解释。」', 'a'),
        action('他拿出了信。'),
        outcome('failure', '回信被退回。'),
    ].map(Object.freeze);
    const result = observedDesireFeedback(desire(), Object.freeze(rows), { current });
    assert.deepEqual(result.map(event => [event.kind, event.outcome?.status ?? event.response]), [
        ['outcome', 'failure'], ['action', 'acted'], ['outcome', 'partial'],
        ['outcome', 'success'], ['outcome', 'unknown'],
    ]);
    assert.equal(result[1].strength, 0);
    assert.deepEqual(result[1], { kind: 'action', response: 'acted', strength: 0, ...evidence('z', '他拿出了信。') });
});

test('§7.5 · only current unambiguous evidence and genuinely present feedback enter settlement（R-INJ-09、R-ACT-12）', () => {
    const restraint = {
        response: 'none', silenceKind: 'restrained', responseStrength: 22,
        silenceEvidence: evidence('z', '他松开了拳头。'),
    };
    const rows = [
        observed(restraint),
        observed({ response: 'none', silenceKind: 'ignored' }),
        observed(action('他又说。'), { id: 'foreign' }),
        action('他拿出了信。', 'older'),
        action('他握住信。'),
        action('嗯。'),
        observed({ response: 'acted', responseEvidence: evidence('z', '他松开了拳头。') }),
        { ...action('他又说。'), silenceKind: 'restrained', silenceEvidence: restraint.silenceEvidence },
        { id: 'desire-1', outcome: { status: 'unknown', strength: 50 } },
    ];
    const result = observedDesireFeedback(desire(), rows, {
        current: [message('z', '他松开了拳头。他又说。嗯。嗯。')],
    });
    assert.deepEqual(result.map(({ response, strength }) => [response, strength]), [['restrained', 22], ['acted', 0]]);
    assert.ok(result.every(event => event.kind === 'action'));
    assert.deepEqual(observedDesireFeedback(desire(), [action('他拿出了信。')], {
        current: [current[0], current[0]],
    }), []);
});

test('§7.5 · a reply needs an earlier action and is ordered using the same exact occurrence rules（R-ACT-10、R-ACT-11）', () => {
    const userQuote = '林澄允许他进门。';
    const user = message('u', '他在门口敲门。林澄允许他进门。', true);
    const reply = observed({
        replySignal: { kind: 'opportunityChange', before: 'blocked', after: 'available', ...evidence('u', userQuote) },
    });
    const prior = desire({ motivation: { response: 'none' } });
    const settings = { current: [user], characterId: actorId, currentUserId };
    assert.deepEqual(observedDesireFeedback(prior, [reply], settings), []);
    assert.deepEqual(observedDesireFeedback(prior, [reply, action(userQuote, 'u')], settings).map(e => e.kind), ['action']);
    assert.deepEqual(observedDesireFeedback(prior, [reply, action('他在门口敲门。', 'u')], settings).map(e => e.kind), [
        'action', 'reply',
    ]);
    assert.deepEqual(observedDesireFeedback(desire(), [reply], settings).map(e => e.kind), ['reply']);
    assert.deepEqual(observedDesireFeedback(desire({ target: 'open-door' }), [reply], settings).map(e => e.kind), ['reply']);
    assert.deepEqual(observedDesireFeedback(desire({ target: 'open-door' }), [{ ...reply, id: 'another-goal' }], settings), []);
    for (const invalidUser of [
        { ...user, isUser: false }, { ...user, speakerId: 'other' }, { ...user, speakerId: undefined },
    ]) {
        assert.deepEqual(observedDesireFeedback(desire(), [reply], { ...settings, current: [invalidUser] }), []);
    }
});

test('§7.5.1 · only exact same-user accepted D4 events prove new roots or root deltas（R-ACT-10、R-ACT-11）', () => {
    const userQuote = '林澄说：「我不替你解释。」';
    const user = message('u', userQuote, true);
    const settings = { current: [user], characterId: actorId, currentUserId };
    const citation = evidence('u', userQuote);
    const replyObservation = observed({
        replySignal: { kind: 'newRoot', rootId: 'anger', ...citation },
    });
    const accepted = {
        rootId: 'anger', targetId: currentUserId, characterId: actorId, phase: 'currentObservation',
        previousRootValue: 0, rootValue: 52, deltaValue: 52, ...citation,
    };
    for (const wrong of [
        { targetId: 'other' }, { characterId: 'other' }, { rootId: 'fear' },
        { phase: 'queuedFeedback' }, { evidenceId: 'another-event' }, { messageRef: 'old' }, { quote: '短引句' },
        { previousRootValue: 10 }, { rootValue: 0 }, { rootValue: NaN },
    ]) {
        assert.deepEqual(observedDesireFeedback(desire(), [replyObservation], {
            ...settings, emotionEvents: [{ ...accepted, ...wrong }],
        }), []);
    }
    assert.deepEqual(observedDesireFeedback(desire(), [replyObservation], {
        ...settings, emotionEvents: [accepted, accepted],
    }), []);
    const verified = observedDesireFeedback(desire(), [replyObservation], { ...settings, emotionEvents: [accepted] });
    assert.deepEqual(verified, [{ kind: 'reply', signal: { kind: 'newRoot', rootId: 'anger', ...citation } }]);
    assert.equal(applyDesireFeedback(desire(), verified).desire.motivation.response, 'none');

    const delta = observed({ replySignal: { kind: 'rootDelta', rootId: 'anger', deltaValue: 100, ...citation } });
    const evaluated = observedDesireFeedback(desire(), [delta], {
        ...settings, emotionEvents: [{ ...accepted, previousRootValue: 50, deltaValue: 2 }],
    });
    assert.equal(evaluated[0].signal.deltaValue, 2);
    assert.equal(applyDesireFeedback(desire(), evaluated).desire.motivation.response, 'acted');
});

test('§11.6 · a player reply can reactivate an actor’s desire to gain an NPC’s recognition（R-ACT-10、§11.6 欲望目标独立于回应者）', () => {
    const quote = '你交付的结果不对。';
    const current = [message('u', quote, true)];
    const citation = evidence('u', quote);
    const desireForColleague = desire({ target: 'colleague' });
    const reply = observed({ replySignal: { kind: 'rootDelta', rootId: 'anger', ...citation } });
    const d4 = {
        characterId: actorId, phase: 'currentObservation', rootId: 'anger',
        previousRootValue: 10, rootValue: 45, deltaValue: 35, ...citation,
    };
    for (const targetId of [undefined, 'colleague', currentUserId]) {
        const events = observedDesireFeedback(desireForColleague, [reply], {
            current, currentUserId, characterId: actorId, emotionEvents: [{ ...d4, targetId }],
        });
        const { desire: next } = applyDesireFeedback(desireForColleague, events);
        assert.equal(next.motivation.response, 'none');
        assert.equal(next.frustration, desireForColleague.frustration);
    }
    const unrelated = observedDesireFeedback(desireForColleague, [reply], {
        current, currentUserId, characterId: actorId, emotionEvents: [{ ...d4, targetId: 'another' }],
    });
    assert.deepEqual(unrelated, []);
});

test('D3 → D4 → D5 · parser evidence and local emotion settlement can verify a real player signal（R-ACT-10、R-ACT-13）', () => {
    const userQuote = '林澄说：「我不替你解释。」';
    const user = message('u', userQuote, true);
    const quote = { messageRef: 'u', quote: userQuote };
    const input = {
        emotion: { characters: [{ characterId: actorId, roots: [{
            rootId: 'anger',
            stimulus: [{ sourceId: '拒绝解释', strength: 80, targetId: currentUserId, targetEvidence: quote, ...quote }],
        }] }] },
        desire: { characters: [{ characterId: actorId, desires: [
            observed({ replySignal: { kind: 'newRoot', rootId: 'anger', ...quote } }),
            observed({ replySignal: { kind: 'opportunityChange', before: 'blocked', after: 'available', ...quote } }),
        ] }] },
    };
    const settings = {
        current: [user], currentUserId, currentUserName: '林澄',
        roles: [{ characterId: actorId, modules: ['emotion', 'desire'] }],
        existingDesires: [{ id: 'desire-1', characterId: actorId, rootCategory: '被认可' }],
    };
    const parsed = parseJudgeResponse(JSON.stringify(input), settings);
    assert.ok(parsed.ok);
    assert.ok(parsed.diagnostics.some(({ code }) => code === 'unverified-opportunity-change'));
    const [row] = parsed.sections.desire.characters;
    const reduced = reduceEmotionTurn(undefined, {
        characterId: actorId, observations: parsed.sections.emotion.characters[0].roots,
    });
    assert.equal(reduced.events[0].targetId, currentUserId);
    const feedback = observedDesireFeedback(desire(), row.desires, {
        ...settings, characterId: actorId, emotionEvents: reduced.events,
    });
    assert.equal(feedback.length, 1);
    assert.equal(feedback[0].signal.kind, 'newRoot');
    assert.equal(applyDesireFeedback(desire(), feedback).desire.motivation.response, 'none');
});

test('D3 resolves unique names in both kinds of new desire against the full roster and preserves freeform targets（R-DES-02、§11.6 目标身份匹配）', () => {
    const playerId = 'persona:lin.png';
    const actionQuote = '许秋想听取小桐的建议，另外也得整理手边的道具。';
    const permitted = { desire: { analyze: true }, emotion: { analyze: true } };
    const speaker = { characterId: actorId, characterName: '许秋', modules: permitted };
    const colleague = {
        characterId: 'tong.png', characterName: '顾桐',
        aliases: ['小桐', '阿青', '行者', playerId], modules: permitted,
    };
    const neighbor = { characterId: 'qing.png', characterName: '方晴', aliases: ['阿青'], modules: permitted };
    const { frame } = buildJudgeTurn({
        currentUserId: playerId, currentUserName: '林澄',
        roles: [speaker, colleague, neighbor],
        selectedIds: new Set([actorId]),
        chat: [
            { name: '行者', is_user: true, mes: '今天要不要一起去？' },
            { name: '许秋', original_avatar: actorId, mes: actionQuote },
        ],
    });
    assert.deepEqual(frame.roles.map(role => role.characterId), [actorId]);
    const quote = { messageRef: frame.current.at(-1).messageRef, quote: actionQuote };
    const targets = ['顾桐', '小桐', '阿青', '行者', '林澄', playerId, 'qing.png', '  收好道具  '];
    const rows = targets.map(target => ({ rootCategory: '被认可', polarity: 0, target, ...quote }));
    const payload = {
        desire: { characters: [{ characterId: actorId,
            inferredCandidates: rows.map(row => ({ ...row, rootId: 'joy' })),
            desires: [...rows.map(row => ({ ...row, type: '继续争取认可' })), { id: 'existing-key' }],
        }] },
        emotion: { characters: [{ characterId: actorId, roots: [{ rootId: 'joy', stimulus: [
            { ...quote, strength: 70, sourceId: '交谈', targetId: 'tong.png', targetEvidence: quote },
        ] }] }] },
    };
    const { sections, diagnostics } = parseJudgeResponse(JSON.stringify(payload), {
        ...frame, existingDesires: [{ id: 'existing-key', characterId: actorId, rootCategory: '被认可' }],
    });
    const [desires] = sections.desire.characters;
    const resolved = ['tong.png', 'tong.png', playerId, playerId, 'qing.png', '  收好道具  '];
    assert.deepEqual(desires.inferredCandidates.map(row => row.target), resolved);
    assert.deepEqual(desires.desires.slice(0, -1).map(row => row.target), resolved);
    assert.equal(desires.desires.at(-1).id, 'existing-key');
    assert.equal(desires.desires.at(-1).target, undefined);
    assert.equal(sections.emotion.characters[0].roots[0].stimulus[0].targetId, 'tong.png');
    assert.equal(diagnostics.filter(row => row.code === 'ambiguous-desire-target').length, 4);
});
