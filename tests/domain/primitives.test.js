import test from 'node:test';
import assert from 'node:assert/strict';

import {
    EPS, clamp, clamp01, at, atStrict, boundsFor,
    pulse, boundedStep, approach, decay, ratio
} from '../../src/domain/primitives/index.js';

const near = (actual, expected, msg = '') =>
    assert.ok(Math.abs(actual - expected) < EPS, `${msg} 期望 ${expected}，实际 ${actual}`);

/** 情绪半衰期五档（P-EMO-03）：值域上界 → 半衰期（分钟） */
const EMO_LADDER = [
    { max: 10, halfLife: 60 },
    { max: 30, halfLife: 180 },
    { max: 60, halfLife: 480 },
    { max: 85, halfLife: 1440 },
    { max: 100, halfLife: 4320 }
];

// ── at ────────────────────────────────────────────────────────────

test('T-NUM-01｜at 边界可达（R-NUM-01）', () => {
    assert.equal(at([2, 5], 0), 2);
    assert.equal(at([2, 5], 1), 5);
    near(at([2, 5], 0.5), 3.5, '线性');
});

test('T-NUM-02｜at 越界钳制（R-NUM-01、R-NUM-07）', () => {
    assert.equal(at([2, 5], -1), 2);
    assert.equal(at([2, 5], 2), 5);
    // ±Infinity 属非有限数，规范 §3.2.2 明定按 0 处理，故两者都取下界
    assert.equal(at([2, 5], -Infinity), 2);
    assert.equal(at([2, 5], Infinity), 2, '非有限一律按 0，不是按符号取端');
});

test('T-NUM-03｜at 脏数据按 0 处理，不得炸链路（§3.2.2）（R-NUM-01）', () => {
    assert.equal(at([2, 5], NaN), 2);
    assert.equal(at([2, 5], null), 2);
    assert.equal(at([2, 5], undefined), 2);
});

test('T-NUM-04｜at 不得依赖 Number 隐式转换（Number("")===0 陷阱）（R-NUM-01）', () => {
    // '' 与 'abc' 两种写法都得到 2，无法区分实现是否做了类型过滤。
    // 可判别的是 '1'：隐式转换会得到 Number('1')===1 → 取上界 5；
    // 先判 typeof 则按脏数据处理 → 取 0 → 下界 2。
    assert.equal(at([2, 5], ''), 2);
    assert.equal(at([2, 5], '1'), 2, '若得到 5，说明用了 Number 隐式转换');
    assert.equal(at([2, 5], true), 2, '布尔同样不得被当成 1');
    // 需要炸出来的场合用 atStrict
    assert.throws(() => atStrict([2, 5], '1'), /k 必须为有限数/);
    assert.throws(() => atStrict([2, 5], null), /k 必须为有限数/);
});

test('at 拒绝非法区间（R-NUM-01）', () => {
    assert.throws(() => at([5, 2], 0.5), /下界大于上界/);
    assert.throws(() => at([2], 0.5), /必须是 \[lo, hi\]/);
    assert.throws(() => at([2, NaN], 0.5), /band\[1\] 必须为有限数/);
});

// ── clamp ─────────────────────────────────────────────────────────

test('T-NUM-05｜clamp 不吞 NaN，必须抛错（R-NUM-07）', () => {
    assert.throws(() => clamp(NaN, 0, 100), /非有限数进入钳制/);
    assert.throws(() => clamp(Infinity, 0, 100), /非有限数进入钳制/);
    assert.throws(() => clamp(-Infinity, 0, 100), /非有限数进入钳制/);
    assert.equal(clamp(150, 0, 100), 100);
    assert.equal(clamp(-5, 0, 100), 0);
    assert.equal(clamp(42, 0, 100), 42);
});

test('clamp01 对脏数据兜底为 0（与 clamp 的抛错策略不同，用于 k）（R-NUM-07）', () => {
    assert.equal(clamp01(NaN), 0);
    assert.equal(clamp01(null), 0);
    assert.equal(clamp01(1.5), 1);
    assert.equal(clamp01(-0.5), 0);
});

// ── pulse ─────────────────────────────────────────────────────────

test('T-NUM-06｜pulse 可交换（§3.3）（R-NUM-03、§3.3 pulse 独立刺激）', () => {
    const a = pulse(pulse(10, 8, 1.2, 1), 5, 0.9, 1);
    const b = pulse(pulse(10, 5, 0.9, 1), 8, 1.2, 1);
    near(a, b, '两次 pulse 顺序无关');
});

test('T-NUM-07｜pulse 饱和在 100（§3.3）（R-NUM-03、§3.3 pulse 饱和）', () => {
    assert.equal(pulse(95, 100, 1.6, 1), 100);
    assert.equal(pulse(100, 50, 1.5, 1), 100, 'current 已满时无变化');
    assert.equal(pulse(40, 0, 1.5, 1), 40, 'stimulus=0 时无变化');
});

test('T-NEG-01｜pulse 无单次上限，强刺激可一次冲满（锁公理 A1）（R-NUM-03、A1）', () => {
    // 若给 pulse 加了 maxDelta，下面这条会从 100 变成一个被截断的值
    assert.equal(pulse(0, 100, 1.6, 1), 100, 'grow=1.6 × stimulus=100 必须一次打满');
    assert.equal(pulse(0, 100, 1.0, 1), 100);
    // 单调性：刺激越强结果越大，直到饱和
    let prev = -1;
    for (const s of [0, 10, 20, 30, 40, 50, 60]) {
        const v = pulse(0, s, 1.0, 1);
        assert.ok(v >= prev, '对 stimulus 必须单调不减');
        prev = v;
    }
});

test('pulse 的 growth 与 aftershock 参与乘算（R-NUM-03、R-EMO-05、R-EMO-06）', () => {
    near(pulse(0, 50, 1.0, 0.5), 25, 'aftershock=0.5 折半');
    near(pulse(0, 50, 1.4, 1), 70, 'growth=1.4');
    assert.throws(() => pulse(0, NaN, 1, 1), /stimulus 必须为有限数/);
});

// ── boundedStep ───────────────────────────────────────────────────

test('T-NUM-08｜boundedStep 双边界取交集，上界是 100 不是 110（§3.3）（R-NUM-03、§3.3 boundedStep 双界）', () => {
    // baseline=90, maxOffset=20 → [70, 110] ∩ [0,100] = [70, 100]
    const { lower, upper } = boundsFor(90, 20);
    assert.equal(lower, 70);
    assert.equal(upper, 100, '必须与 [0,100] 取交集');
    assert.equal(boundedStep(89, 90, 5, 20, 1), 94);
    assert.equal(boundedStep(99, 90, 5, 20, 1), 100, '撞 100 即停');
});

test('T-NUM-09｜boundedStep 撞界即停（不可交换）（R-NUM-03、§3.3 boundedStep 触界）', () => {
    // 已在 upper 时再 +1 不变
    assert.equal(boundedStep(100, 90, 1, 20, 1), 100);
    // 已在 lower 时再 -1 不变
    assert.equal(boundedStep(70, 90, 1, 20, -1), 70);
    // 不可交换：先撞上界再往下，与先往下再撞上界，结果不同
    const upThenDown = boundedStep(boundedStep(95, 50, 10, 50, 1), 50, 10, 50, -1);
    const downThenUp = boundedStep(boundedStep(95, 50, 10, 50, -1), 50, 10, 50, 1);
    assert.notEqual(upThenDown, downThenUp, '撞界后不可逆，故顺序影响终值');
});

test('boundedStep 边界行为（R-NUM-03、R-NUM-07）', () => {
    assert.equal(boundedStep(50, 50, 5, 10, 0), 50, 'direction=0 时不变');
    assert.equal(boundedStep(50, 50, 0, 10, 1), 50, 'step=0 时不变');
    // 历史脏数据已在界外 → 钳回最近界（§3.3 边界）：[40,60] 内，20 被钳到 40
    assert.equal(boundedStep(20, 50, 5, 10, 1), 40, '越界值必须钳回最近界，不是按 step 推进');
    assert.throws(() => boundedStep(50, 50, -1, 10, 1), /step 必须非负/);
});

// ── approach ──────────────────────────────────────────────────────

test('T-NUM-10｜approach 不反向（room <= 0 返回原值）（R-NUM-04）', () => {
    assert.equal(approach(50, 40, 30, 1, 1, 5, 1), 50, '已越过目标，不得往回拉');
    assert.equal(approach(50, 50, 30, 1, 1, 5, 1), 50, '已在目标上');
    // 负方向且目标在上方 → room = (60−40)×(−1) < 0 → 不同反向上拉
    assert.equal(approach(40, 60, 30, 1, 1, 5, -1), 40, '负方向下同样不反向');
    // 负方向且目标在下方 → 正常向下逼近
    assert.ok(approach(60, 40, 30, 1, 1, 5, -1) < 60, '目标在下方时应下降');
});

test('T-NUM-11｜approach 的上限由 maxDelta 决定，与 b 无关（R-NUM-04 / 误解 M5）', () => {
    const current = 20;
    const target = 100;
    const room = target - current;

    // ① b 变化不破上限：b 从 8 到 200，room 不变，maxDelta=1.2 始终封顶
    for (const b of [8, 16, 200]) {
        const delta = approach(current, target, b, 1, 1, 1.2, 1) - current;
        near(delta, 1.2, `b=${b} 时必须正好撞在 maxDelta 上`);
        assert.ok(delta < room, '不得一次涨满，这正是误解 M5');
    }

    // ② 放开上限后才能看到 b 改变形状：b 越大越接近目标
    const shape = (b) => approach(current, target, b, 1, 1, 999, 1) - current;
    assert.ok(shape(16) > shape(8), 'b 大时形状更陡');
    assert.ok(shape(200) > shape(16));
});

test('approach 形状与单位（R-NUM-04）', () => {
    // b 已按 /100 进指数：b=100, speed=1, novelty=1 → 1 − e^(−1) ≈ 0.632
    near(approach(0, 100, 100, 1, 1, 999, 1), 100 * (1 - Math.exp(-1)), 'b 必须除以 100');
    // 离目标越远改得越多（注意：返回的是新值，比较的是增量）
    const farDelta = approach(0, 100, 20, 1, 1, 999, 1) - 0;
    const nearDelta = approach(90, 100, 20, 1, 1, 999, 1) - 90;
    assert.ok(farDelta > nearDelta, '越远改得越多');
    // speed / novelty 单调
    assert.ok(
        approach(0, 100, 20, 1, 1, 999, 1) > approach(0, 100, 20, 0.5, 1, 999, 1),
        'speed 单调递增'
    );
    assert.ok(
        approach(0, 100, 20, 1, 1, 999, 1) > approach(0, 100, 20, 1, 0.5, 999, 1),
        'novelty 单调递增'
    );
    assert.throws(() => approach(0, 100, 20, 1, 1, [1.2, 2.5], 1), /maxDelta/);
});

// ── decay ─────────────────────────────────────────────────────────

test('T-NUM-12｜decay 不越 floor（R-NUM-05）', () => {
    assert.equal(decay(10, 10, EMO_LADDER, 10000, 5), 10, 'current 已等于 floor');
    const v = decay(12, 8, EMO_LADDER, 100000, 5);
    assert.ok(v >= 8 - EPS, '不得低于 floor');
});

test('T-NUM-13｜decay 不抬升（current < floor 返回原值）（R-NUM-05）', () => {
    assert.equal(decay(5, 10, EMO_LADDER, 1000, 5), 5, '衰减不得把值抬到 floor');
});

test('T-NUM-14｜decay 大幅值不逐分钟循环（迭代次数受 maxIterations 约束）（R-NUM-05、§3.3 decay 的分段上限）', () => {
    const HOURS_730_DAYS = 1_051_206; // 贝瑞恩实测 max
    const started = process.hrtime.bigint();
    const v = decay(100, 0, EMO_LADDER, HOURS_730_DAYS, 5);
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    assert.ok(ms < 50, `730 天必须瞬时完成，实际 ${ms.toFixed(2)}ms（逐分钟循环会卡死）`);
    near(v, 0, '极长时间后趋近 floor');

    // 五档表最多 4 次跨档，故 maxIterations=5 与 100 的结果必须一致 —— 证明迭代有界且收敛
    const bounded = decay(90, 0, EMO_LADDER, HOURS_730_DAYS, 5);
    const moreAllowed = decay(90, 0, EMO_LADDER, HOURS_730_DAYS, 100);
    near(bounded, moreAllowed, '达到上限即停，不得因允许更多迭代而变化');

    // maxIterations 确实生效：只给 1 次时衰减不足，结果更大
    const oneIter = decay(90, 0, EMO_LADDER, HOURS_730_DAYS, 1);
    assert.ok(oneIter > bounded, 'maxIterations=1 时跨档结转未完成，残留值应更大');
});

test('decay 跨档结转：强情绪掉得快、弱情绪掉得慢（§5.3.2）（R-NUM-05、§5.3.2 跨档结转）', () => {
    const ladder = [
        { max: 10, halfLife: 60 },
        { max: 30, halfLife: 180 },
        { max: 30.0001, halfLife: 480 },
        { max: 85, halfLife: 1440 },
        { max: 100, halfLife: 4320 }
    ];
    // 同样的时间，强值先掉进低档再按长半衰期走，因此不会一路按 60 分钟掉光
    const fromStrong = decay(90, 0, ladder, 600, 5);
    const naiveStrong = 90 * Math.pow(2, -600 / 4320);
    assert.ok(fromStrong < naiveStrong, '强情绪前段用短半衰期，故比单一半衰期更快下降');

    // 同一档内可交换：decay(decay(x,Δ1),Δ2) === decay(x,Δ1+Δ2)（§3.3）
    const x = 8; // 落在档 1（max=10, halfLife=60）
    const twoStep = decay(decay(x, 0, EMO_LADDER, 25, 5), 0, EMO_LADDER, 25, 5);
    const oneStep = decay(x, 0, EMO_LADDER, 50, 5);
    near(twoStep, oneStep, '同档内可交换');
});

test('decay 参数校验（R-NUM-05、§3.3 decay 参数域）', () => {
    assert.throws(() => decay(50, 0, EMO_LADDER, 10, 0), /maxIterations 必须 >= 1/);
    assert.throws(() => decay(50, 0, EMO_LADDER, NaN, 5), /minutes 必须为有限数/);
    assert.throws(() => decay(50, 0, [
        { max: 10, halfLife: 60 }, { max: 10, halfLife: 60 }, { max: Infinity, halfLife: 60 }
    ], 10, 5), /严格升序/);
    // 单一半衰期也能表达
    near(decay(80, 0, 60, 60, 5), 40, '退化为单档时等价于一次指数衰减');
});

// ── ratio ─────────────────────────────────────────────────────────

test('T-NUM-15｜ratio 高值难涨、低值易涨（§3.3）（R-NUM-06）', () => {
    // current=90，+10%（scale=100）：space=10 → +1 → 91
    near(ratio(90, 100, 10, 1), 91, '高值只涨 1');
    // current=10，+10%：space=90 → +9 → 19
    near(ratio(10, 100, 10, 1), 19, '低值涨 9');
    // 下行对称
    near(ratio(90, 100, 10, -1), 81, '下行用 current 作为 space');
});

test('T-NUM-16｜ratio 边界（current=100 同向不变）（R-NUM-06）', () => {
    assert.equal(ratio(100, 100, 10, 1), 100);
    assert.equal(ratio(0, 100, 10, -1), 0);
    assert.equal(ratio(50, 100, 10, 0), 50, 'direction=0 时不变');
});

test('ratio 对 scale 与 percent 单调（R-NUM-06）', () => {
    const base = ratio(50, 20, 10, 1);
    assert.ok(ratio(50, 60, 10, 1) > base, 'scale 越大变化越大');
    assert.ok(ratio(50, 20, 50, 1) > base, 'percent 越大变化越大');
});

// ── 原语的纯度（T-DET-04） ────────────────────────────────────────

test('T-DET-04｜原语是纯函数：同输入同输出、不读外部状态（R-TST-04、R-NUM-03）', () => {
    const calls = [
        () => at([2, 5], 0.3),
        () => pulse(20, 30, 1.2, 0.8),
        () => boundedStep(50, 50, 2, 10, 1),
        () => approach(20, 80, 30, 1, 1, 2.5, 1),
        () => decay(70, 0, EMO_LADDER, 600, 5),
        () => ratio(40, 30, 20, 1)
    ];
    for (const fn of calls) {
        const first = fn();
        const second = fn();
        assert.equal(first, second, '同输入必须同输出');
    }
});
