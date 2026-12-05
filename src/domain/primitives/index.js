/**
 * 五种原语 + 钳制 + 区间取值（规范 §3.2–§3.4）
 *
 * 公理 A1 / 规则 R-NUM-03：本文件是**唯一**允许修改状态数值的地方。
 * 其他模块里的 `state.x += ...` 要么最终调用到这里的某个函数，要么是缺陷。
 *
 * 公理 A5：四类数值概念正交，不得互相替代 ——
 *   ① 初始值（边界条件）② 步长 b（一阶导数）③ 单次上限 maxDelta（零阶饱和）④ 频率门槛（采样密度）
 *
 * 本文件全部为纯函数（T-DET-04）：不读时钟、不读随机、不碰 DOM、不写外部状态。
 * 时间一律通过 `minutes` 参数注入（T-DET-02）。
 */

/** 浮点比较容差（R-NUM-08 / T-DET-03）。整数比较不得用本容差。 */
export const EPS = 1e-9;

const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);

function assertFinite(v, name) {
    if (!isFiniteNumber(v)) {
        throw new Error(`${name} 必须为有限数，实际收到 ${typeof v} ${String(v)}`);
    }
    return v;
}

/**
 * 统一钳制（R-NUM-07）。
 * 不得静默吞掉 NaN / Infinity —— 必须抛错。
 * 理由：静默兜底会把上游的解析错误掩盖成"数值正常但不动"，是最难查的一类 bug。
 */
export function clamp(x, lo, hi) {
    if (!Number.isFinite(x)) {
        throw new Error(`非有限数进入钳制：${String(x)}`);
    }
    return Math.min(hi, Math.max(lo, x));
}

/** 钳到 [0,1]。供 at 内部使用；对脏数据的兜底策略见 at。 */
export function clamp01(k) {
    if (!isFiniteNumber(k)) return 0;
    return Math.min(1, Math.max(0, k));
}

/**
 * 区间取值：at(b, k) = b[0] + (b[1] - b[0]) × clamp01(k)（§3.2.2）
 *
 * 脏数据策略：**按 0 处理，不抛错**。规范明写"避免上游脏数据炸全链路"。
 *
 * ⚠ 实现陷阱：JS 中 Number(null) === 0、Number('') === 0、Number('1') === 1。
 * 若直接做隐式转换，'1' 会被当成 k=1 取出上界，制造出一个不存在的有效值。
 * 所以**必须先判 typeof === 'number'，再判 isFinite**。
 * 可判别的用例：at([2,5],'1') 必须等于 2（若写成 Number 隐式转换会得到 5）。
 *
 * 需要"非数字就抛错"的调用方（值来自我们自己的代码而非模型）用 atStrict。
 */
export function at(band, k) {
    assertBand(band);
    const t = isFiniteNumber(k) ? clamp01(k) : 0;
    return band[0] + (band[1] - band[0]) * t;
}

/**
 * at 的严格版本：k 非有限数即抛错。
 * 用于"这个 k 是我们自己算出来的"场景 —— 那里出现 NaN 是 bug，不是脏数据，必须炸出来。
 */
export function atStrict(band, k) {
    assertBand(band);
    return band[0] + (band[1] - band[0]) * clamp01(assertFinite(k, 'k'));
}

function assertBand(band) {
    if (!Array.isArray(band) || band.length !== 2) {
        throw new Error('区间必须是 [lo, hi]');
    }
    const [lo, hi] = band;
    assertFinite(lo, 'band[0]');
    assertFinite(hi, 'band[1]');
    // R-NUM-01：必须满足 lo <= hi；退化区间仅允许在附录 A 显式标注为 FIXED
    if (lo > hi) throw new Error(`区间下界大于上界：[${lo}, ${hi}]`);
}

/** 方向统一化：只认 -1 / 0 / +1，其余按符号归一到三者之一。 */
function normDirection(direction) {
    assertFinite(direction, 'direction');
    if (direction === 0) return 0;
    return direction > 0 ? 1 : -1;
}

/**
 * 原语 1｜pulse — 脉冲叠加（§3.3）
 *
 * delta = stimulus × growth × aftershock，结果钳 [0,100]。
 *
 * **没有 maxDelta**（T-NEG-01 锁 A1）。情绪本就允许一次冲满 —— 强刺激下一瞬间暴怒是合理的。
 * 想让"别太快"要改 P-EMO-01 的 growth 区间，不得给本函数加单次上限（加了会让强刺激失去意义）。
 *
 * 可交换：pulse(pulse(x,a),b) === pulse(pulse(x,b),a)（T-NUM-06）
 */
export function pulse(current, stimulus, growth, aftershock = 1) {
    assertFinite(current, 'current');
    assertFinite(stimulus, 'stimulus');
    assertFinite(growth, 'growth');
    assertFinite(aftershock, 'aftershock');
    const delta = stimulus * growth * aftershock;
    return clamp(current + delta, 0, 100);
}

/**
 * 双边界：max(0, baseline − maxOffset) 与 min(100, baseline + maxOffset) 取交集。
 * 抽出来是为了让调用方能自己判断"是否撞界"——撞界告警属于人格模块的诊断职责，
 * 不该让原语为了报一次警而变成非纯函数。
 */
export function boundsFor(baseline, maxOffset) {
    assertFinite(baseline, 'baseline');
    assertFinite(maxOffset, 'maxOffset');
    return {
        lower: Math.max(0, baseline - maxOffset),
        upper: Math.min(100, baseline + maxOffset)
    };
}

/**
 * 原语 2｜boundedStep — 有界步进（§3.3），用于人格 59 维。
 *
 * 匀速推进，撞界即停。**不可交换**：撞界后不再变化，顺序会影响最终停在哪个界。
 *
 * 双边界陷阱：baseline=90, maxOffset=20 时上界是 100，不是 110（T-NUM-08）。
 *
 * 单位：step 与 maxOffset 同一量纲（百分位），**不得**混入 level。
 *
 * 历史脏数据落在界外时，本函数会把值钳回最近界并返回该值；
 * 需要告警的调用方用 boundsFor() 先自行比较，不要指望原语带副作用。
 */
export function boundedStep(current, baseline, step, maxOffset, direction) {
    assertFinite(current, 'current');
    assertFinite(step, 'step');
    if (step < 0) throw new Error('step 必须非负，方向由 direction 决定');
    const dir = normDirection(direction);
    if (dir === 0) return current;
    const { lower, upper } = boundsFor(baseline, maxOffset);
    const next = current + step * dir;
    return clamp(next, lower, upper);
}

/**
 * 原语 3｜approach — 指数逼近目标（§3.3），用于关系字段、欲望 drive 的收敛。
 *
 * raw   = room × (1 − exp(−b × speed × novelty / 100))
 * delta = min(maxDelta, |raw|)
 *
 * b 与 maxDelta 必须分开（R-NUM-04）：
 *   b 大 → 曲线陡，但只要 room 够大，raw 仍可无限增大；maxDelta 是唯一能封顶的量。
 *   想"一次别涨太多"必须改 maxDelta；只改 b 会得到"变快变慢但仍能一次涨满"（误解 M5）。
 *
 * 单位陷阱：b 的典型量级是 2–60，**已按 /100 进指数**；忘了除会让 exp(−0.6) 与预期差 100 倍。
 *
 * maxDelta 必须是已解析好的数字。传区间会抛错 —— 因为区间怎么取 k 是调用方的语义
 * （是取 strength/100 还是 position），原语无权替它猜，猜错就是静默错。
 *
 * 已越过目标（room <= 0）返回原值，**不得**反向（T-NUM-10）。
 */
export function approach(current, target, b, speed, novelty, maxDelta, direction) {
    assertFinite(current, 'current');
    assertFinite(target, 'target');
    assertFinite(b, 'b');
    assertFinite(speed, 'speed');
    assertFinite(novelty, 'novelty');
    assertFinite(maxDelta, 'maxDelta（须先由区间解析为数字）');
    if (maxDelta < 0) throw new Error('maxDelta 必须非负');
    const dir = normDirection(direction);
    if (dir === 0) return current;

    const room = (target - current) * dir;
    if (room <= 0) return current;

    const raw = room * (1 - Math.exp((-b * speed * novelty) / 100));
    const delta = Math.min(maxDelta, Math.abs(raw));
    return current + dir * delta;
}

/**
 * 分档半衰期取值：找到覆盖 x 的那一档。
 * ladder 必须按 max 升序，最后一档用 Infinity 兜底。
 */
function halfLifeFor(ladder, x) {
    for (const row of ladder) {
        if (x <= row.max) return row.halfLife;
    }
    return ladder[ladder.length - 1].halfLife;
}

/** 当前档的下沿（落到该值即降档）。第一档的下沿是 -Infinity。 */
function lowerEdgeFor(ladder, x) {
    let prev = -Infinity;
    for (const row of ladder) {
        if (x <= row.max) return prev;
        prev = row.max;
    }
    return prev;
}

/** 把 number 或 [{max, halfLife}] 归一成分档表。 */
function normalizeLadder(ladder) {
    const raw = isFiniteNumber(ladder) ? [{ max: Infinity, halfLife: ladder }] : ladder;
    if (!Array.isArray(raw) || raw.length === 0) {
        throw new Error('ladder 必须是正有限数，或非空的 [{max, halfLife}] 数组');
    }
    const out = raw.map((row) => {
        if (!row || typeof row !== 'object') throw new Error('ladder 的每一项必须是 {max, halfLife}');
        assertFinite(row.halfLife, 'halfLife');
        if (row.halfLife <= 0) throw new Error('halfLife 必须为正');
        if (row.max !== Infinity) assertFinite(row.max, 'max');
        return { max: row.max, halfLife: row.halfLife };
    });
    for (let i = 1; i < out.length; i++) {
        if (out[i].max <= out[i - 1].max) throw new Error('ladder 必须按 max 严格升序');
    }
    // 最后一档的 max 允许有限（P-EMO-03 / P-DES-07 / P-EMO-04 的表尾都是 100）。
    // 超出表尾的值沿用最后一档：值域本身已被钳在 100，超出即为上游越界，不该在这里静默换档。
    return out;
}

/**
 * 原语 4｜decay — 分档衰减（含跨档结转）（§3.3 / §5.3.2）
 *
 * 单步：next = floor + (current − floor) × 2^(−minutes / halfLife)
 *
 * **跨档结转**不是"用一个大半衰期算到底"，而是"边衰减边落档"：
 * 90→60 可能用 60 分钟半衰期，60→30 换成 180 分钟，30→10 换成 480 分钟。
 * 这是"最浅情绪 4 轮内消退、最深的撑到第 288 轮"的实现方式，不得简化成单一半衰期。
 *
 * 迭代上限（P-EMO-10 / P-DES-08 / P-REL-08）：Δ=1,051,206 分钟时最多 5 次迭代，无性能风险；
 * 若实现成逐分钟循环会直接卡死（T-NUM-14）。
 *
 * 边界（R-EMO-08）：|current − floor| < EPS 时半衰期视为 ∞ 并停止。
 * 否则浮点每轮产生一个 1e-15 的假变化，让"是否已解决"的判定永远抖动。
 *
 * 不越 floor（T-NUM-12）；不抬升（current < floor 时返回原值，T-NUM-13）。
 * 不钳 [0,100] —— 本原语也服务双极量（PAD、关系字段）。
 */
export function decay(current, floor, ladder, minutes, maxIterations) {
    assertFinite(current, 'current');
    assertFinite(floor, 'floor');
    assertFinite(minutes, 'minutes');
    assertFinite(maxIterations, 'maxIterations');
    if (maxIterations < 1) throw new Error('maxIterations 必须 >= 1');
    const tiers = normalizeLadder(ladder);

    if (minutes <= 0) return current;
    if (current <= floor) return current;
    if (current - floor < EPS) return current;

    let x = current;
    let remaining = minutes;
    let iterations = 0;

    while (iterations < maxIterations && remaining > 0 && x - floor > EPS) {
        const halfLife = halfLifeFor(tiers, x);
        const lowerEdge = lowerEdgeFor(tiers, x);

        // 下沿已在地板以下，说明这一档可以一路衰减到 floor
        if (!Number.isFinite(lowerEdge) || lowerEdge <= floor + EPS) {
            x = floor + (x - floor) * Math.pow(2, -remaining / halfLife);
            remaining = 0;
            break;
        }

        // 衰减到下一档边界所需时间：t = −h × log2((edge − floor) / (x − floor))
        const ratioToEdge = (lowerEdge - floor) / (x - floor);
        const tToEdge = -halfLife * Math.log2(ratioToEdge);

        if (!Number.isFinite(tToEdge) || tToEdge < 0) {
            // 档位与值不自洽（例如 ladder 与 floor 冲突），直接按当前档算完，避免死循环
            x = floor + (x - floor) * Math.pow(2, -remaining / halfLife);
            remaining = 0;
            break;
        }

        if (tToEdge >= remaining) {
            x = floor + (x - floor) * Math.pow(2, -remaining / halfLife);
            remaining = 0;
        } else {
            x = lowerEdge;
            remaining -= tToEdge;
            iterations += 1;
        }
    }

    return x;
}

/**
 * 原语 5｜ratio — 比例变化（§3.3），用于欲望 drive / urgency / frustration。
 *
 * space = 方向正向时 (100 − current)，负向时 current
 * delta = space × (scale/100) × (percent/100)
 *
 * 天然饱和：从 90 涨 10% 只到 91，从 10 涨 10% 到 19（T-NUM-15）。
 *
 * 为什么欲望不用 approach（R-NUM-06）：欲望没有"目标值"，强行给 target=100
 * 会得到"永远朝 100 增长"，等于取消饱和。
 */
export function ratio(current, scale, percent, direction) {
    assertFinite(current, 'current');
    assertFinite(scale, 'scale');
    assertFinite(percent, 'percent');
    assertFinite(direction, 'direction');
    const dir = normDirection(direction);
    if (dir === 0) return current;
    const space = dir > 0 ? 100 - current : current;
    const delta = space * (scale / 100) * (percent / 100);
    return clamp(current + dir * delta, 0, 100);
}

export default Object.freeze({
    EPS,
    clamp,
    clamp01,
    at,
    atStrict,
    boundsFor,
    pulse,
    boundedStep,
    approach,
    decay,
    ratio
});
