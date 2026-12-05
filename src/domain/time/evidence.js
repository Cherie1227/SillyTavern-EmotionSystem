/**
 * 判「持续存在」的唯一函数（规范 §4.3.1）。
 *
 * 语义：要在 `windowMinutes` 这个窗口里确认某属性**一直存在**，
 * 不能只看"有没有观测"，还要看"观测之间有没有断档"。
 * 3 个观测点摊在 730 天里，跨度够、点也够，但中间 700 多天没人看 —— 那不叫持续。
 *
 * 规范原文明确点名**三个必错点**，实现里逐条注释：
 *
 *   ┌ 用「占用桶数 ≥ N」判定      → 3 点摊 730 天也能凑够桶数，误判通过。必须用 maxGap
 *   ├ maxGap 初值取 span         → 单段空档永远比不过首尾跨度，永远通过。初值必须是 0
 *   └ 不过滤 null               → Number(null) === 0，凭空造出"第 0 分钟"观测点
 *
 * @param points  [{minutes:number}]，允许乱序，允许混入脏数据
 * @param windowMinutes 门槛窗口（分钟）
 * @returns {{ok:boolean, reason?:string, pointCount:number, span:number, maxGap:number}}
 */
export function evidenceSpanOk(points, windowMinutes) {
    const win = Number(windowMinutes);
    if (!Number.isFinite(win) || win <= 0) {
        throw new Error('windowMinutes 必须为正有限数');
    }

    const source = Array.isArray(points) ? points : [];

    // 必错点 3：先判 typeof === 'number'，再判 isFinite。
    // 顺序不能反也不能省：Number(null) === 0、Number('') === 0、Number('1') === 1，
    // 只写 isFinite(v) 会把 null / '' 当成合法观测点。
    const list = source
        .map((pt) => (pt === null || pt === undefined ? undefined : pt.minutes))
        .filter((v) => typeof v === 'number' && Number.isFinite(v))
        .sort((a, b) => a - b);

    if (list.length < 2) {
        return { ok: false, reason: '观测点不足 2 个', pointCount: list.length, span: 0, maxGap: 0 };
    }

    const span = list[list.length - 1] - list[0];

    // 必错点 2：初值取 0，不是 span。取 span 会让单段空档恒 ≤ 初值，判定永远通过。
    let maxGap = 0;
    for (let i = 1; i < list.length; i++) {
        const gap = list[i] - list[i - 1];
        if (gap > maxGap) maxGap = gap;
    }

    if (span < win) {
        return { ok: false, reason: '跨度不足', pointCount: list.length, span, maxGap };
    }
    // 必错点 1：用 maxGap 而不是桶数。且是 > 而非 >=：maxGap == win 仍算通过。
    if (maxGap > win) {
        return {
            ok: false,
            reason: '存在超过门槛的空白，属时间跳跃',
            pointCount: list.length, span, maxGap
        };
    }
    return { ok: true, pointCount: list.length, span, maxGap };
}

/**
 * 从时间点集合里切出"落在最近 windowMinutes 内"的窗口（供 evidenceSpanOk 使用）。
 *
 * 为什么单独拆出来：`evidenceSpanOk` 只判窗口内的连续性，切窗口是另一件事。
 * 混在一起会让"窗口怎么定"这个决策散落在每个调用点。
 */
export function windowPoints(points, nowAbsMinutes, windowMinutes) {
    const win = Number(windowMinutes);
    if (!Number.isFinite(win) || win <= 0) {
        throw new Error('windowMinutes 必须为正有限数');
    }
    if (typeof nowAbsMinutes !== 'number' || !Number.isFinite(nowAbsMinutes)) {
        throw new Error('nowAbsMinutes 必须为有限数');
    }
    const source = Array.isArray(points) ? points : [];
    return source.filter(
        (pt) => typeof pt?.absMinutes === 'number'
            && Number.isFinite(pt.absMinutes)
            && pt.absMinutes <= nowAbsMinutes
            && pt.absMinutes >= nowAbsMinutes - win
    );
}

export default Object.freeze({ evidenceSpanOk, windowPoints });
