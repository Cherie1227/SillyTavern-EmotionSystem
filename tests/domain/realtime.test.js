import { test } from 'node:test';
import assert from 'node:assert/strict';
import { p } from '../../src/domain/params/index.js';
import { deriveRealtimeReadings, reduceRealtimeTurn } from '../../src/domain/realtime/index.js';
import { parseJudgeResponse } from '../../src/judge/response.js';

const neutral = { pad: { p: 0, a: 0, d: 0 }, motion: 0, load: { stress: 0, fatigue: 0 } };
const loadObservation = (amount, cause = '剧情中明确的负荷变化') => ({ amount, cause });

test('T-VITAL-09｜PAD 五档与运动七档使用各自确定的数值锚点', () => {
    for (const [label, anchor] of [['很高', 80], ['偏高', 40], ['中等', 0], ['偏低', -40], ['很低', -80]]) {
        const result = reduceRealtimeTurn(null, { observation: { pad: { p: label, a: label, d: label } } });
        assert.deepEqual(result.pad, { p: anchor, a: anchor, d: anchor });
    }
    for (const [label, anchor] of [
        ['无', 0], ['微弱', 5], ['背景', 20], ['中等', 45], ['明确', 70], ['强烈', 90], ['极强', 100],
    ]) {
        assert.equal(reduceRealtimeTurn(null, { observation: { motion: label } }).motion, anchor);
    }
});

test('T-VITAL-07/08｜观察维覆盖，缺失维按故事时间衰减一次并保留符号', () => {
    const prior = Object.freeze({ ...neutral, pad: Object.freeze({ p: -40, a: 40, d: -40 }) });
    const result = reduceRealtimeTurn(prior, {
        observation: { pad: { p: '很高', d: '高' } },
        deltaMinutes: 90,
    });
    assert.deepEqual(result.pad, { p: 80, a: 40 * 2 ** -0.5, d: -40 * 2 ** -0.5 });
    assert.deepEqual(prior.pad, { p: -40, a: 40, d: -40 });
});

test('§4.3｜时间跨段时缺失维归零并保留有证据的档位，运动缺省保持', () => {
    const prior = { ...neutral, pad: { p: 80, a: -40, d: -80 }, motion: 90 };
    const result = reduceRealtimeTurn(prior, {
        observation: { pad: { a: '偏高' } }, deltaMinutes: p('P-SPAN-01') + 1,
    });
    assert.deepEqual(result.pad, { p: 0, a: 40, d: 0 });
    assert.equal(result.motion, 90);
    assert.equal(reduceRealtimeTurn(result, { observation: { motion: '无' } }).motion, 0);
});

test('T-VITAL-11｜空观察不会初始化；旧存量只在有效时间下推进', () => {
    assert.equal(reduceRealtimeTurn(null, { observation: { characterId: 'actor' }, deltaMinutes: 180 }), null);
    assert.equal(reduceRealtimeTurn(null, { observation: { motion: '疾跑', pad: { p: 80 } } }), null);
    const prior = { ...neutral, pad: { p: 40, a: -40, d: 0 } };
    assert.deepEqual(reduceRealtimeTurn(prior, { deltaMinutes: null }), prior);
    assert.deepEqual(reduceRealtimeTurn(prior, { deltaMinutes: 180 }).pad, { p: 20, a: -20, d: 0 });
});

test('T-VITAL-10｜D3 校验逐字证据后才给实时状态，错误引句不会覆盖 PAD', () => {
    const prior = { ...neutral, pad: { p: 40, a: 0, d: 0 } };
    const current = [{ messageRef: 'm130', text: '林澄一路奔跑。' }];
    const content = JSON.stringify({ state: { characters: [{
        characterId: 'actor',
        pad: { p: '很低', a: '偏高', messageRef: 'm130', quote: '他坐直了身。' },
        motion: '强烈', motionEvidence: { messageRef: 'm130', quote: '一路奔跑' },
    }] } });
    const parsed = parseJudgeResponse(content, {
        current, roles: [{ characterId: 'actor', modules: ['state'] }],
    });
    assert.equal(parsed.ok, true);
    const [observation] = parsed.sections.state.characters;
    assert.equal(observation.pad, undefined);
    const next = reduceRealtimeTurn(prior, { observation, deltaMinutes: 180 });
    assert.deepEqual(next.pad, { p: 20, a: 0, d: 0 });
    assert.equal(next.motion, 90);
});

test('压力和疲劳按合法 delta 累积，截断小数和越界输入，互不抄值', () => {
    const prior = { ...neutral, load: { stress: 28, fatigue: 7 } };
    const next = reduceRealtimeTurn(prior, {
        observation: { stressDelta: loadObservation(4.99), fatigueDelta: loadObservation(-110) },
    });
    assert.deepEqual(next.load, { stress: 32, fatigue: 0 });
    assert.deepEqual(reduceRealtimeTurn(prior, {
        observation: { stressDelta: loadObservation(100), fatigueDelta: loadObservation(100, ' ') },
    }).load, { stress: 100, fatigue: 7 });
    assert.equal(reduceRealtimeTurn(null, {
        observation: { fatigueDelta: loadObservation(4, '很'.repeat(21)) },
    }), null);
});

test('可核实的回落作用于轮前存量，之后才写本轮新负荷', () => {
    const prior = { ...neutral, load: { stress: 2, fatigue: 52 } };
    const next = reduceRealtimeTurn(prior, {
        deltaMinutes: 420,
        recovery: { stress: 12, fatigue: 13 },
        observation: { stressDelta: loadObservation(20), fatigueDelta: loadObservation(9) },
    });
    assert.deepEqual(next.load, { stress: 20, fatigue: 48 });
    assert.deepEqual(reduceRealtimeTurn(prior, { deltaMinutes: 420 }).load, prior.load);
});

test('关闭负荷计算只冻结压力和疲劳，运动与 PAD 继续写入', () => {
    const prior = { ...neutral, load: { stress: 28, fatigue: 31 } };
    const next = reduceRealtimeTurn(prior, {
        loadEnabled: false,
        recovery: { stress: 12, fatigue: 22 },
        observation: { motion: '背景', pad: { a: '使不上劲', d: '很低' }, fatigueDelta: loadObservation(20) },
    });
    assert.deepEqual(next, { pad: { p: 0, a: 0, d: -80 }, motion: 20, load: prior.load });
    assert.equal(reduceRealtimeTurn(null, {
        loadEnabled: false, observation: { stressDelta: loadObservation(20) },
    }), null);
});

test('T-VITAL-05｜七个心率驱动因子校准锚点', () => {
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

test('T-VITAL-12｜心率依赖会话前值，生理读数与落盘结构分离', () => {
    const state = reduceRealtimeTurn(null, {
        observation: { motion: '强烈', stressDelta: loadObservation(20), fatigueDelta: loadObservation(31) },
    });
    assert.deepEqual(deriveRealtimeReadings(state), { energy: 69, motion: '强烈' });
    const readings = deriveRealtimeReadings(state, {
        previousHeartRate: 82, heartRateAlpha: 0.35, breathCoefficients: { base: 11, arousal: 0.06, motion: 0.16 },
    });
    assert.deepEqual(readings.heartRate, {
        bpm: 82 + (145 - 82) * 0.35, breakdown: { baseline: 72, arousal: 0, motion: 70, load: 3 },
    });
    assert.equal(readings.breath, 31.4);
    assert.deepEqual(JSON.parse(JSON.stringify(state)), {
        pad: { p: 0, a: 0, d: 0 }, motion: 90, load: { stress: 20, fatigue: 31 },
    });
});

test('T-VITAL-13｜明确停止前保留运动，停止后依公式回落', () => {
    const running = reduceRealtimeTurn(neutral, { observation: { motion: '强烈' } });
    const options = { heartRateAlpha: 0.45, breathCoefficients: { base: 11, arousal: 0.06, motion: 0.16 } };
    const steady = deriveRealtimeReadings(reduceRealtimeTurn(running), { ...options, previousHeartRate: 142 });
    assert.equal(steady.heartRate.bpm, 142);
    assert.equal(steady.motion, '强烈');

    const parsed = parseJudgeResponse(JSON.stringify({
        state: { characters: [{
            characterId: 'actor', motion: '无', motionEvidence: { messageRef: 'stop', quote: '停下来坐下歇息' },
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
        assert.equal(readings.breath, 17);
        assert.equal(readings.motion, '无');
        previousHeartRate = readings.heartRate.bpm;
        state = reduceRealtimeTurn(state);
    }
});
