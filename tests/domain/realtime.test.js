import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertNear } from '../support/numeric.js';
import { p } from '../../src/domain/params/index.js';
import { deriveRealtimeReadings, reduceRealtimeTurn } from '../../src/domain/realtime/index.js';
import { isMotionReading, isPadReading, motionReadingLabel, padReadingLabel } from '../../src/domain/realtime/scales.js';
import { parseJudgeResponse } from '../../src/judge/response.js';

const neutral = { pad: { p: 0, a: 0, d: 0 }, motion: 0, load: { stress: 0, fatigue: 0 } };
const loadObservation = (amount, cause = '剧情中明确的负荷变化') => ({ amount, cause });

test('T-VITAL-09｜旧判定的 PAD 五档与运动七档使用原锚点，旧文字保持可读（实时状态专规 §5.2、九档修订的旧档兼容）', () => {
    for (const [label, anchor] of [['很高', 80], ['偏高', 40], ['中等', 0], ['偏低', -40], ['很低', -80]]) {
        const result = reduceRealtimeTurn(null, { observation: { pad: { p: label, a: label, d: label } } });
        assert.deepEqual(result.pad, { p: anchor, a: anchor, d: anchor });
        assert.equal(padReadingLabel('p', label), label);
    }
    for (const [label, anchor] of [
        ['无', 0], ['微弱', 5], ['背景', 20], ['中等', 45], ['明确', 70], ['强烈', 90], ['极强', 100],
    ]) {
        assert.equal(reduceRealtimeTurn(null, { observation: { motion: label } }).motion, anchor);
        assert.equal(motionReadingLabel(label), label);
    }
});

test('PAD 和运动接受区间内每个整数，未经观测的轴独立保留（实时状态九档修订、§5.3 各轴独立覆盖与衰减）', () => {
    for (let value = -100; value <= 100; value++) {
        const prior = { ...neutral, pad: { p: 10.75, a: -21.25, d: 5.5 }, motion: 26 };
        const current = { pad: { p: value }, ...(value >= 0 && { motion: value }) };
        const result = reduceRealtimeTurn(prior, { observation: current });
        assert.equal(isPadReading(value), true);
        assert.equal(isMotionReading(value), value >= 0);
        assert.deepEqual(result.pad, { p: value, a: -21.25, d: 5.5 });
        assert.equal(result.motion, value >= 0 ? value : 26);
    }
    for (const invalid of [-101, 101, 4.2, '16', null, true, Infinity, NaN]) {
        assert.equal(isPadReading(invalid), false);
        assert.equal(isMotionReading(invalid), false);
        assert.deepEqual(reduceRealtimeTurn(null, { observation: { pad: { p: invalid }, motion: invalid } }), neutral);
    }
});

test('九档边界含两端；PAD 的方向按轴解释，运动按身体活动量解释（实时状态九档修订，PAD 与运动分档边界）', () => {
    const axes = [['p', '不悦', '愉悦'], ['a', '低唤醒', '高唤醒'], ['d', '掌控感低', '掌控感高']];
    for (const [axis, negative, positive] of axes) {
        for (const value of [-4, 0, 4]) assert.equal(padReadingLabel(axis, value), '接近中性');
        for (const [low, high, label] of [[5, 19, '轻微'], [20, 44, '明显'], [45, 74, '强烈'], [75, 100, '极强']]) {
            for (const value of [low, high]) {
                assert.equal(padReadingLabel(axis, -value), `${negative}（${label}）`);
                assert.equal(padReadingLabel(axis, value), `${positive}（${label}）`);
            }
        }
    }
    assert.equal(padReadingLabel('p', -19.25), '不悦（轻微）');
    for (const [low, high, label] of [
        [0, 0, '静止'], [1, 9, '细微动作'], [10, 19, '原地轻活动'], [20, 29, '轻量走动'],
        [30, 49, '持续步行'], [50, 69, '较费力活动'], [70, 84, '慢跑强度'],
        [85, 94, '高强度活动'], [95, 100, '接近极限'],
    ]) {
        assert.equal(motionReadingLabel(low), label);
        assert.equal(motionReadingLabel(high), label);
    }
});

test('T-VITAL-07/08｜观察维覆盖，缺失维按故事时间衰减一次并保留符号（R-SEQ-01、实时状态专规 §5.3）', () => {
    const prior = Object.freeze({ ...neutral, pad: Object.freeze({ p: -40, a: 40, d: -40 }) });
    const result = reduceRealtimeTurn(prior, {
        observation: { pad: { p: 83, d: '高' } },
        deltaMinutes: 90,
    });
    assert.equal(result.pad.p, 83);
    assertNear(result.pad.a, 40 * 2 ** -0.5);
    assertNear(result.pad.d, -40 * 2 ** -0.5);
    assert.deepEqual(prior.pad, { p: -40, a: 40, d: -40 });
});

test('§4.3｜时间跨段时缺失维归零并保留有证据的档位，运动缺省保持（R-CLK-10、实时状态专规 §5.3）', () => {
    const prior = { ...neutral, pad: { p: 80, a: -40, d: -80 }, motion: 90 };
    const result = reduceRealtimeTurn(prior, {
        observation: { pad: { a: 36 } }, deltaMinutes: p('P-SPAN-01') + 1,
    });
    assert.deepEqual(result.pad, { p: 0, a: 36, d: 0 });
    assert.equal(result.motion, 90);
    assert.equal(reduceRealtimeTurn(result, { observation: { motion: 0 } }).motion, 0);
});

test('T-VITAL-11｜空观察使用静息初值，旧存量只在有效时间下推进（R-CLK-10、实时状态专规 §5.3）', () => {
    assert.deepEqual(reduceRealtimeTurn(null, { observation: { characterId: 'actor' }, deltaMinutes: 180 }), neutral);
    assert.deepEqual(reduceRealtimeTurn(null, { observation: { motion: '疾跑', pad: { p: 101 } } }), neutral);
    const prior = { ...neutral, pad: { p: 40, a: -40, d: 0 } };
    assert.deepEqual(reduceRealtimeTurn(prior, { deltaMinutes: null }), prior);
    const aged = reduceRealtimeTurn(prior, { deltaMinutes: 180 }).pad;
    assertNear(aged.p, 20);
    assertNear(aged.a, -20);
    assert.equal(aged.d, 0);
});

test('T-VITAL-10｜D3 校验逐字证据后才给实时状态，错误引句不会覆盖 PAD（R-INJ-09、实时状态专规 §5.4）', () => {
    const prior = { ...neutral, pad: { p: 40, a: 0, d: 0 } };
    const current = [{ messageRef: 'm130', text: '林澄一路奔跑。' }];
    const content = JSON.stringify({ state: { characters: [{
        characterId: 'actor',
        pad: {
            p: { value: -81, messageRef: 'm130', quote: '他坐直了身。' },
            a: { value: 38, messageRef: 'm130', quote: '他的心脏狂跳。' },
        },
        motion: 87, motionEvidence: { messageRef: 'm130', quote: '一路奔跑' },
    }] } });
    const parsed = parseJudgeResponse(content, {
        current, roles: [{ characterId: 'actor', modules: ['state'] }],
    });
    assert.equal(parsed.ok, true);
    const [observation] = parsed.sections.state.characters;
    assert.equal(observation.pad, undefined);
    const next = reduceRealtimeTurn(prior, { observation, deltaMinutes: 180 });
    assertNear(next.pad.p, 20);
    assert.deepEqual([next.pad.a, next.pad.d], [0, 0]);
    assert.equal(next.motion, 87);
});

test('压力和疲劳按合法 delta 累积，截断小数和越界输入，互不抄值（实时状态专规 §3.2、§5.4 负荷增量）', () => {
    const prior = { ...neutral, load: { stress: 28, fatigue: 7 } };
    const next = reduceRealtimeTurn(prior, {
        observation: { stressDelta: loadObservation(4.99), fatigueDelta: loadObservation(-110) },
    });
    assert.deepEqual(next.load, { stress: 32, fatigue: 0 });
    assert.deepEqual(reduceRealtimeTurn(prior, {
        observation: { stressDelta: loadObservation(100), fatigueDelta: loadObservation(100, ' ') },
    }).load, { stress: 100, fatigue: 7 });
    assert.deepEqual(reduceRealtimeTurn(null, {
        observation: { fatigueDelta: loadObservation(4, '很'.repeat(21)) },
    }), neutral);
});

test('可核实的回落作用于轮前存量，之后才写本轮新负荷（R-SEQ-01、实时状态专规 §3.2）', () => {
    const prior = { ...neutral, load: { stress: 2, fatigue: 52 } };
    const next = reduceRealtimeTurn(prior, {
        deltaMinutes: 420,
        recovery: { stress: 12, fatigue: 13 },
        observation: { stressDelta: loadObservation(20), fatigueDelta: loadObservation(9) },
    });
    assert.deepEqual(next.load, { stress: 20, fatigue: 48 });
    assert.deepEqual(reduceRealtimeTurn(prior, { deltaMinutes: 420 }).load, prior.load);
});

test('关闭负荷计算只冻结压力和疲劳，运动与 PAD 继续写入（实时状态专规 §7.5 负荷开关）', () => {
    const prior = { ...neutral, load: { stress: 28, fatigue: 31 } };
    const next = reduceRealtimeTurn(prior, {
        loadEnabled: false,
        recovery: { stress: 12, fatigue: 22 },
        observation: { motion: 22, pad: { a: '使不上劲', d: -83 }, fatigueDelta: loadObservation(20) },
    });
    assert.deepEqual(next, { pad: { p: 0, a: 0, d: -83 }, motion: 22, load: prior.load });
    assert.deepEqual(reduceRealtimeTurn(null, {
        loadEnabled: false, observation: { stressDelta: loadObservation(20) },
    }), neutral);
});

test('T-VITAL-05｜七个心率驱动因子校准锚点（实时状态专规 §4.3、§4.4）', () => {
    const cases = [
        [0, 0, 0, 68, 76],
        [-60, 0, 0, 48, 62],
        [70, 0, 0, 95, 108],
        [0, 45, 0, 85, 95],
        [0, 90, 0, 140, 165],
        [100, 90, 0, 170, 180],
        [20, 70, 80, 120, 140],
    ];
    for (const [arousal, motion, stress, low, high] of cases) {
        const state = { ...neutral, pad: { ...neutral.pad, a: arousal }, motion, load: { stress, fatigue: 0 } };
        const { heartRate } = deriveRealtimeReadings(state, { heartRateAlpha: 0.35 });
        const target = Math.max(42, Math.min(180, Object.values(heartRate.breakdown).reduce((sum, value) => sum + value, 0)));
        assert.ok(target >= low && target <= high, `a=${arousal}, motion=${motion}, stress=${stress}: ${target}`);
    }
});

test('运动对推算心率的增量沿七个旧校准点插值；呼吸沿用连续运动值（实时状态专规 §4.3.1、§4.4）', () => {
    const points = [[0, 0], [5, 5], [20, 12.5], [45, 21.5], [70, 40], [90, 70], [100, 95]];
    for (const [motion, delta] of [...points, [7, 6], [29, 15.74], [30, 16.1], [79, 53.5], [80, 55], [99, 92.5]]) {
        const readings = deriveRealtimeReadings({ ...neutral, motion }, {
            heartRateAlpha: 0.35, breathCoefficients: { base: 11, arousal: 0.06, motion: 0.16 },
        });
        assert.ok(Math.abs(readings.heartRate.breakdown.motion - delta) < 1e-9);
        assert.ok(Math.abs(readings.heartRate.bpm - (72 + 0.35 * delta)) < 1e-9);
        assertNear(readings.breath, 17 + 0.16 * motion);
    }
});

test('面色与指尖温度由本角色当前 PAD 对应的明显档位导出（实时状态专规 §3.4、§7.2）', () => {
    for (const [p, a, d, complexion, fingertips] of [
        [0, 0, 0, '如常', '如常'],
        [40, 19, -40, '如常', '如常'],
        [40, 19, 40, '如常', '如常'],
        [20, 20, -20, '泛红', '发凉'],
        [-20, 20, -19, '苍白', '如常'],
        [-19, 20, -20, '如常', '发凉'],
        [20, 20, 20, '泛红', '温热'],
        [19, 20, 20, '如常', '如常'],
        [20, 20, 19, '泛红', '如常'],
        [-20, 20, -20, '苍白', '发凉'],
        [-20, 20, 20, '苍白', '如常'],
    ]) {
        const reading = deriveRealtimeReadings({ ...neutral, pad: { p, a, d } });
        assert.deepEqual([reading.complexion, reading.fingertips], [complexion, fingertips]);
    }
});

test('T-VITAL-12｜心率依赖会话前值，生理读数与落盘结构分离（实时状态专规 §3.4、§4.2）', () => {
    const state = reduceRealtimeTurn(null, {
        observation: { motion: 90, stressDelta: loadObservation(20), fatigueDelta: loadObservation(31) },
    });
    assert.deepEqual(deriveRealtimeReadings(state), { energy: 69, motion: '高强度活动', complexion: '如常', fingertips: '如常' });
    const readings = deriveRealtimeReadings(state, {
        previousHeartRate: 82, heartRateAlpha: 0.35, breathCoefficients: { base: 11, arousal: 0.06, motion: 0.16 },
    });
    assertNear(readings.heartRate.bpm, 82 + (145 - 82) * 0.35);
    const { baseline, arousal, motion, load } = readings.heartRate.breakdown;
    assert.equal(baseline, 72);
    assertNear(arousal, 0);
    assertNear(motion, 70);
    assertNear(load, 3);
    assertNear(readings.breath, 31.4);
    assert.deepEqual(JSON.parse(JSON.stringify(state)), {
        pad: { p: 0, a: 0, d: 0 }, motion: 90, load: { stress: 20, fatigue: 31 },
    });
});

test('T-VITAL-13｜明确停止前保留运动，停止后依公式回落（实时状态专规 §4.2、明确停止后按公式回落裁定）', () => {
    const running = reduceRealtimeTurn(neutral, { observation: { motion: 90 } });
    const options = { heartRateAlpha: 0.45, breathCoefficients: { base: 11, arousal: 0.06, motion: 0.16 } };
    const steady = deriveRealtimeReadings(reduceRealtimeTurn(running), { ...options, previousHeartRate: 142 });
    assertNear(steady.heartRate.bpm, 142);
    assert.equal(steady.motion, '高强度活动');

    const parsed = parseJudgeResponse(JSON.stringify({
        state: { characters: [{
            characterId: 'actor', motion: 0, motionEvidence: { messageRef: 'stop', quote: '停下来坐下歇息' },
        }] },
    }), {
        current: [{ messageRef: 'stop', text: '她跑到出口，终于停下来坐下歇息。' }],
        roles: [{ characterId: 'actor', modules: ['state'] }],
    });
    const [observation] = parsed.sections.state.characters;
    let state = reduceRealtimeTurn(running, { observation });
    let previousHeartRate = 142;
    for (let step = 1; step <= 6; step++) {
        const readings = deriveRealtimeReadings(state, { ...options, previousHeartRate });
        const expected = 72 + (142 - 72) * (1 - options.heartRateAlpha) ** step;
        assert.ok(Math.abs(readings.heartRate.bpm - expected) < 1e-9);
        assert.ok(readings.heartRate.bpm < previousHeartRate);
        assertNear(readings.breath, 17);
        assert.equal(readings.motion, '静止');
        previousHeartRate = readings.heartRate.bpm;
        state = reduceRealtimeTurn(state);
    }
});
