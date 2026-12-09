import assert from 'node:assert/strict';
import test from 'node:test';
import { reduceEmotionAndRealtime } from '../../src/domain/emotion-and-realtime.js';
import { buildJudgeTurn } from '../../src/platform/judge-turn.js';
import { runJudgement } from '../../src/judge/run.js';

const characterId = 'char-one';
const participants = [{ characterId, modules: ['emotion', 'state'] }];
const chatRole = {
    characterId,
    characterName: '林澄',
    modules: { emotion: { analyze: true }, state: { analyze: true } },
};
const closeEnough = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test('运动单独报 0 时写入静止状态，有前值时结束运动；没有观察才沿用前值（实时状态专规 §5.3，R-SEQ-01）', () => {
    const run = (previous, row) => reduceEmotionAndRealtime(previous, {
        participants, timing: {},
        sections: { state: { characters: row ? [{ characterId, ...row }] : [] } },
    });
    const moving = run(undefined, { motion: 83 });
    assert.equal(run(moving).characters[characterId].realtime.motion, 83);
    assert.equal(run(moving, { motion: 0 }).characters[characterId].realtime.motion, 0);
    assert.equal(run(undefined, { motion: 0 }).characters[characterId].realtime.motion, 0);
});

test('正常 D3 判定入口只将本轮真实引句传给情绪和实时状态试算（R-EMO-04、R-INJ-09）', async () => {
    const turn = buildJudgeTurn({
        chat: [
            { name: '林澄', mes: '她昨天在门口冷笑过。' },
            {
                name: '林澄',
                mes: '<!-- SDC-start | date=2026-12-05 | time=08:00 -->\n'
                    + '林澄听见对方质疑她的工作，皱起了眉。她扶住桌沿，缓缓吸了一口气。'
            },
        ],
        roles: [chatRole],
    });
    assert.equal(turn.ok, true);
    assert.doesNotMatch(turn.frame.current[0].text, /SDC-start/u);
    assert.match(turn.timing.absoluteText, /date=2026-12-05/u);
    const result = await runJudgement(turn.frame, {
        trigger: 'manual',
        isCurrent: () => true,
        call: async request => {
            const [current] = JSON.parse(request.at(-1).content).current;
            const messageRef = current.messageRef;
            return { content: JSON.stringify({
                emotion: { characters: [{ characterId, roots: [{
                    rootId: 'anger',
                    stimulus: [{ sourceId: '当前质疑', strength: 10, messageRef, quote: '皱起了眉' },
                        { sourceId: '历史', strength: 95, messageRef, quote: '她昨天在门口冷笑过' }],
                }] }] },
                state: { characters: [{ characterId, pad: { a: { value: 17, messageRef, quote: '皱起了眉' } } }] },
            }), finishReason: 'stop' };
        },
    });
    assert.equal(result.status, 'accepted');
    assert.equal(result.calls, 1);
    const settled = reduceEmotionAndRealtime(undefined, {
        participants: turn.frame.roles, sections: result.parsed.sections, timing: turn.timing,
    });
    const stored = settled.characters[characterId];
    assert.equal(settled.clock.source, 'absolute');
    assert.equal(settled.clock.kind, 'first');
    assert.deepEqual(stored.emotion.roots.anger.sources.map(source => source.sourceId), ['当前质疑']);
    closeEnough(stored.emotion.roots.anger.value, 14.2);
    assert.equal(stored.realtime.pad.a, 17);
});

test('先按剧情时间结算存量，再用本轮有证据的 PAD 数值覆盖单个维度（R-SEQ-01、实时状态专规 §5.3）', () => {
    const first = reduceEmotionAndRealtime(undefined, {
        participants,
        timing: { absoluteText: '时间：2026年12月5日 08:00', elapsedText: '' },
        sections: {
            emotion: { characters: [{ characterId, roots: [{
                rootId: 'anger', stimulus: [{ sourceId: '一', strength: 25, quote: '皱眉', evidenceId: 'event-a' }],
            }] }] },
            state: { characters: [{ characterId, pad: { p: -13, a: 36, evidenceByAxis: {
                p: { messageRef: 'first', quote: '她显得不快', evidenceId: 'event-b-p' },
                a: { messageRef: 'first', quote: '猛然抬头', evidenceId: 'event-b-a' },
            } } }] },
        },
    });
    const snapshot = structuredClone(first);
    const input = {
        participants,
        timing: { absoluteText: '时间：2026年12月5日 09:00', elapsedText: '' },
        sections: { state: { characters: [{ characterId, pad: {
            p: 78, evidenceByAxis: { p: { messageRef: 'next', quote: '眉开眼笑', evidenceId: 'event-c' } },
        } }] } },
    };
    const next = reduceEmotionAndRealtime(first, input);
    assert.equal(next.clock.delta, 60);
    const original = first.characters[characterId];
    const after = next.characters[characterId];
    assert.ok(after.emotion.roots.anger.value < original.emotion.roots.anger.value);
    assert.ok(after.realtime.pad.a > 0 && after.realtime.pad.a < original.realtime.pad.a);
    assert.equal(after.realtime.pad.p, 78);
    assert.deepEqual(first, snapshot);
    assert.deepEqual(reduceEmotionAndRealtime(first, input), next);
});

test('无合法时间点沿用时钟高水位，未观察的启用模块保留初值，拒绝未授权角色（R-CLK-10、R-X-19）', () => {
    const first = reduceEmotionAndRealtime(undefined, {
        participants,
        timing: { absoluteText: '时间：2026年12月5日 08:00', elapsedText: '' },
        sections: { state: { characters: [{ characterId, pad: { a: 51,
            evidenceByAxis: { a: { messageRef: 'first', quote: '握紧桌角', evidenceId: 'first-a' } },
        } }] } },
    });
    const result = reduceEmotionAndRealtime(first, {
        participants,
        timing: { absoluteText: '角色说他们以后再见。', elapsedText: '角色说他们以后再见。' },
        sections: { state: { characters: [{ characterId: 'not-selected', motion: 88 }] } },
    });
    assert.equal(result.clock.end, first.clock.end);
    assert.equal(result.clock.source, 'none');
    assert.deepEqual(result.characters, first.characters);
    assert.equal(Object.keys(result.characters[characterId].emotion.roots).length, 17);
    assert.ok(Object.values(result.characters[characterId].emotion.roots).every(root => root.value === 0 && root.sources.length === 0));
    assert.equal(result.characters['not-selected'], undefined);
});
