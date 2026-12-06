import test from 'node:test';
import assert from 'node:assert/strict';

import {
    daysInMonth, validTime, absMinutes, fromAbsMinutes,
    parseAnyTimeExpression, confirmsElapsed, resolveElapsedDelta,
    parseTimestamps, spanTierFor, computeTurnDelta, isHypotheticalClause, resolveStoryClock
} from '../../src/domain/time/index.js';

/** 规范 §4.2：H = P-SPAN-01 = 4320 分钟（3 天），split = 8 → H/8 = 540 */
const H = 4320;
const SPLIT = 8;

const day = 1440;
const at = (d, h = 0, m = 0) => d * day + h * 60 + m;

// ── 闸 1：解析（T-CLK-01 ～ 05） ──────────────────────────────────

test('T-CLK-01｜格式 A 解析（R-CLK-11）', () => {
    const { points } = parseTimestamps('<!-- SDC-start | date=2026-03-14 | time=21:35 -->');
    assert.equal(points.length, 1);
    assert.equal(points[0].format, 'A');
    assert.equal(points[0].absMinutes, absMinutes({ year: 2026, month: 3, day: 14, hour: 21, minute: 35 }));
});

test('T-CLK-01b｜格式 A 的真实字段序（含 weekday，规范 §4.1 漏记）（R-CLK-11）', () => {
    // 真实正文是 date / weekday / time 三个字段。规范写的是两字段位置式样例，
    // 按位置解析在真实数据上命中 0 次；按键值对解析则两种写法都必须通过。
    const withWeekday = parseTimestamps('<!-- SDC-start | date=2026-09-14 | weekday=周一 | time=21:47 -->');
    const without = parseTimestamps('<!-- SDC-start | date=2026-09-14 | time=21:47 -->');
    assert.equal(withWeekday.points.length, 1);
    assert.equal(withWeekday.points[0].absMinutes, without.points[0].absMinutes);
});

test('T-CLK-01c｜格式 A 字段顺序无关（不得依赖位置）（R-CLK-11）', () => {
    const reordered = parseTimestamps('<!-- SDC-start | time=21:47 | date=2026-09-14 -->');
    assert.equal(reordered.points.length, 1);
    assert.equal(reordered.points[0].absMinutes, absMinutes({ year: 2026, month: 9, day: 14, hour: 21, minute: 47 }));
});

test('T-CLK-01d｜未知字段不得导致失败，weekday 与 date 矛盾时以 date 为准（R-CLK-11）', () => {
    // 规范对这一条的两个要求合起来测：①将来插件加字段不能让解析失败；
    // ②weekday 只是交叉校验，矛盾时以 date 为准**并告警**，不得拒绝整条戳。
    const unknown = parseTimestamps('<!-- SDC-start | scene=雨夜 | date=2026-09-14 | time=21:47 -->');
    assert.equal(unknown.points.length, 1, '未知字段把整条戳吃掉了');
    assert.equal(unknown.warnings.length, 0);

    // 2026-09-14 是周一，这里故意写周五
    const conflict = parseTimestamps('<!-- SDC-start | date=2026-09-14 | weekday=周五 | time=21:47 -->');
    assert.equal(conflict.points.length, 1, 'weekday 矛盾不得拒掉整条戳');
    assert.equal(
        conflict.points[0].absMinutes,
        absMinutes({ year: 2026, month: 9, day: 14, hour: 21, minute: 47 }),
        '日期必须由 date 决定，不能被 weekday 改写'
    );
    assert.equal(conflict.warnings.length, 1);
    assert.match(conflict.warnings[0], /weekday/u);
});

test('T-CLK-01e｜格式 A 缺 time 字段 → 计入 invalid，不抛错（R-CLK-11）', () => {
    const r = parseTimestamps('<!-- SDC-start | date=2026-09-14 -->');
    assert.equal(r.points.length, 0);
    assert.equal(r.invalid, 1);
});

test('T-CLK-02｜格式 B 解析（R-CLK-01）', () => {
    const { points } = parseTimestamps('时间：2026年3月14日 21:35');
    assert.equal(points.length, 1);
    assert.equal(points[0].format, 'B');
    assert.equal(points[0].absMinutes, absMinutes({ year: 2026, month: 3, day: 14, hour: 21, minute: 35 }));
});

test('T-CLK-02b｜格式 B 支持半角冒号与补零写法（R-CLK-01）', () => {
    const half = parseTimestamps('时间: 2026年03月14日 21:35');
    const pad = parseTimestamps('时间：2026年03月04日 09:05');
    assert.equal(half.points.length, 1);
    assert.equal(pad.points.length, 1);
    assert.equal(pad.points[0].absMinutes, absMinutes({ year: 2026, month: 3, day: 4, hour: 9, minute: 5 }));
});

test('T-CLK-03｜格式 B 无冒号必须拒绝（R-CLK-01）', () => {
    for (const text of ['时间是2026年3月', '时间 2026年3月14日 21:35', '时间：2026年3月']) {
        assert.equal(parseTimestamps(text).points.length, 0, `不应命中：${text}`);
    }
});

test('T-CLK-04｜非法日期全部拒绝（R-CLK-02）', () => {
    const bad = [
        '时间：2026年2月30日 10:00',
        '时间：2025年2月29日 10:00',
        '时间：2026年13月1日 10:00',
        '时间：2026年1月1日 24:00',
        '时间：2026年1月1日 23:60',
        '时间：1899年1月1日 10:00',
        '时间：2201年1月1日 10:00'
    ];
    for (const text of bad) {
        const r = parseTimestamps(text);
        assert.equal(r.points.length, 0, `不应命中：${text}`);
        assert.equal(r.invalid, 1, `应计入 invalid：${text}`);
    }
});

test('T-CLK-04b｜不得靠 Date 进位把 2月30日 静默变成 3月2日（R-CLK-02）', () => {
    const r = parseTimestamps('时间：2026年2月30日 10:00');
    assert.equal(r.points.length, 0);
    const mar2 = absMinutes({ year: 2026, month: 3, day: 2, hour: 10, minute: 0 });
    assert.ok(!r.points.some((pt) => pt.absMinutes === mar2), '不得出现 3 月 2 日');
});

test('T-CLK-05｜闰年判定（R-CLK-02）', () => {
    assert.equal(parseTimestamps('时间：2024年2月29日 10:00').points.length, 1);
    assert.equal(parseTimestamps('时间：2025年2月29日 10:00').points.length, 0);
    assert.equal(parseTimestamps('时间：2000年2月29日 10:00').points.length, 1, '400 年闰');
    assert.equal(parseTimestamps('时间：1900年2月29日 10:00').points.length, 0, '100 年不闰');
    assert.equal(daysInMonth(2024, 2), 29);
    assert.equal(daysInMonth(2100, 2), 28);
});

// ── 闸 2：正文独立证实（T-CLK-07） ────────────────────────────────

test('T-CLK-07｜模型提议不被采信，以正文为准（R-CLK-03）', () => {
    const quote = '就这样过了10分钟，门开了。';
    assert.equal(confirmsElapsed(quote, 10), true);
    assert.equal(confirmsElapsed(quote, 300), false);
    // 不一致时采用正文的 10，而不是 300，也不是平均 155
    assert.deepEqual(resolveElapsedDelta(quote, 300), { minutes: 10, source: 'text', agreed: false });
});

test('T-CLK-07b｜正文未提时间推进 → Δ 一律为 0（R-CLK-03）', () => {
    const r = resolveElapsedDelta('她笑了一下，没有别的。', 300);
    assert.equal(r.minutes, 0, '不得采用模型提议');
    assert.equal(r.source, 'no-evidence');
    assert.equal(confirmsElapsed('她笑了一下。', 300), false);
});

test('T-CLK-07c｜闸 2 容差 0.01 分钟（R-CLK-03）', () => {
    assert.equal(confirmsElapsed('过了10分钟', 10.009), true);
    assert.equal(confirmsElapsed('过了10分钟', 10.02), false);
});

test('T-CLK-07d｜中文数字与量词（R-CLK-03）', () => {
    assert.equal(parseAnyTimeExpression('三个小时后').minutes, 180);
    assert.equal(parseAnyTimeExpression('半个小时').minutes, 30);
    assert.equal(parseAnyTimeExpression('两天').minutes, 2 * day);
    assert.equal(parseAnyTimeExpression('一个星期').minutes, 7 * day);
    assert.equal(parseAnyTimeExpression('十二分钟').minutes, 12);
});

test('T-CLK-07e｜不得把「十分高兴」「3月14日」误读成时长（R-CLK-03 误判防护）', () => {
    assert.equal(parseAnyTimeExpression('她十分高兴'), null, '「十分」不是 10 分钟');
    assert.equal(parseAnyTimeExpression('那是3月14日的事'), null, '「14日」不是 14 天');
});

// ── 闸 3：假设语气（T-CLK-06） ────────────────────────────────────

test('T-CLK-06｜假设语气排除（R-CLK-04）', () => {
    const std = '时间：2026年3月14日 21:35';
    const texts = [
        `如果三天后见面，那我们${std}`,
        `假如她还记得，${std}`,
        `We will meet. ${std}`,
        `She plans to leave. ${std}`,
        `计划下周出发，${std}`
    ];
    for (const text of texts) {
        const r = parseTimestamps(text);
        assert.equal(r.points.length, 0, `假设语气不应计入 Δ：${text}`);
        assert.equal(r.suppressedByHypothetical, 1);
    }
});

test('T-CLK-06b｜闸 3 粒度是分句，不跨句传染（R-CLK-04）', () => {
    // 假设在前句，戳记在后句 → 戳记必须保留。
    // 若按"整段出现过假设词就全丢"实现，这里会误删。
    const r = parseTimestamps('如果能回去就好了。时间：2026年3月14日 21:35。');
    assert.equal(r.points.length, 1);
    const r2 = parseTimestamps('时间：2026年3月14日 21:35。如果能回去就好了。');
    assert.equal(r2.points.length, 1);
});

test('T-CLK-06c｜「还剩」必须落在时间语义上才抑制（真实语料修正）（R-CLK-12）', () => {
    // 真实正文里这两个词几乎总是描述实物数量，若整句连坐会**丢弃真实时间戳**，
    // 导致 Δ 偏小、情绪衰减不足 —— 有证据被当成无证据，违反 A8 的本意。
    const std = '时间：2026年3月14日 21:35';
    const objects = [
        `贝瑞恩扫过桌面上那盒还剩三块的香草千层酥。${std}`,
        `他拿起还剩半瓶橙黄汽水的玻璃樽。${std}`,
        `桌上还剩半盒烟。${std}`
    ];
    for (const text of objects) {
        assert.equal(parseTimestamps(text).points.length, 1, `实物数量不得抑制戳记：${text}`);
    }
    const temporal = [
        `还要等三个小时，${std}`,
        `还剩三小时，${std}`,
        `还剩两天，${std}`
    ];
    for (const text of temporal) {
        assert.equal(parseTimestamps(text).points.length, 0, `时间语义必须抑制：${text}`);
    }
});

test('T-CLK-06d｜纯条件词无条件抑制，不受时间域限定的影响（R-CLK-04、R-CLK-12）', () => {
    assert.equal(isHypotheticalClause('如果三天后见面'), true);
    assert.equal(isHypotheticalClause('假如她还记得'), true);
    assert.equal(isHypotheticalClause('We will meet'), true);
    assert.equal(isHypotheticalClause('她拿起还剩三块的点心'), false);
    assert.equal(isHypotheticalClause('时间：2026年3月14日 21:35'), false);
});

// ── 缺年份跨年（T-CLK-10） ────────────────────────────────────────

test('T-CLK-10｜缺年份同年前推（§4.4）（R-CLK-05、§4.4 缺年份推定）', () => {
    const prev = absMinutes({ year: 2025, month: 12, day: 30, hour: 8, minute: 0 });
    const r = parseTimestamps('时间：1月2日 10:00', { prevAbsMinutes: prev });
    assert.equal(r.points.length, 1);
    assert.equal(r.points[0].year, 2026, '早于上一条 → +1 年');
    assert.equal(r.points[0].absMinutes, absMinutes({ year: 2026, month: 1, day: 2, hour: 10, minute: 0 }));
});

test('T-CLK-10b｜缺年份不跨年时保持同年（§4.4）（R-CLK-05、§4.4 缺年份推定）', () => {
    const prev = absMinutes({ year: 2026, month: 3, day: 1, hour: 8, minute: 0 });
    const r = parseTimestamps('时间：3月14日 10:00', { prevAbsMinutes: prev });
    assert.equal(r.points[0].year, 2026);
});

test('T-CLK-10c｜首轮缺年份且无参照 → 不猜，计入 undated（A8 无证据不变）（R-CLK-10、§4.4 缺年份推定）', () => {
    const r = parseTimestamps('时间：1月2日 10:00');
    assert.equal(r.points.length, 0, '猜一个年份比不给更糟：猜错 Δ 差整年');
    assert.equal(r.undated, 1);
});

// ── Δ 计算（T-CLK-08 / 09 / 11 / 12） ────────────────────────────

test('T-CLK-08｜倒流 → Δ=0 且单独计数（R-CLK-05）', () => {
    const prev = absMinutes({ year: 2026, month: 3, day: 14, hour: 21, minute: 35 });
    const r = computeTurnDelta([{ absMinutes: prev - 1, index: 0, format: 'B' }], prev);
    assert.equal(r.delta, 0);
    assert.equal(r.raw, -1);
    assert.equal(r.reversal, true, '不得静默钳制后忘记它');
    assert.equal(r.tier, 'none');
    assert.equal(r.end, prev, '倒流时保留上一次已经接受的时间');
});

test('T-CLK-09｜轮内多戳取末值（R-CLK-05）', () => {
    const prev = absMinutes({ year: 2026, month: 3, day: 14, hour: 9, minute: 0 });
    const text = '时间：2026年3月14日 10:00 她起身。时间：2026年3月14日 14:00 她离开。';
    const { points } = parseTimestamps(text);
    assert.equal(points.length, 2);
    const r = computeTurnDelta(points, prev);
    assert.equal(r.end, absMinutes({ year: 2026, month: 3, day: 14, hour: 14, minute: 0 }));
    assert.equal(r.delta, 5 * 60, '取末值 14:00，Δ=5h；取首值会得到 1h，系统性偏小');
    assert.equal(r.span, 4 * 60, '轮内跨度必须可用于诊断');
});

test('T-CLK-09b｜轮内多戳矛盾 → 取 max 并计数（§4.4）（R-CLK-05）', () => {
    const t = absMinutes({ year: 2026, month: 3, day: 14, hour: 10, minute: 0 });
    const r = computeTurnDelta([
        { absMinutes: t, index: 0, format: 'B' },
        { absMinutes: t - 60, index: 1, format: 'B' }
    ], t - 120);
    assert.equal(r.end, t, '取 max');
    assert.equal(r.conflicting, true);
});

test('T-CLK-11｜分级边界（R-CLK-06）', () => {
    assert.equal(spanTierFor(0), 'none');
    assert.equal(spanTierFor(H / SPLIT), 'continuous', 'Δ=H/8 含在 continuous');
    assert.equal(spanTierFor(H / SPLIT + 1), 'gap');
    assert.equal(spanTierFor(H), 'gap', 'Δ=H 含在 gap');
    assert.equal(spanTierFor(H + 1), 'epoch');
    assert.equal(spanTierFor(540), 'continuous');
    assert.equal(spanTierFor(541), 'gap');
    assert.equal(spanTierFor(4321), 'epoch');
});

test('T-CLK-11b｜阈值必须由 H 推导，不得写死（R-CLK-06）', () => {
    // 换 H 后阈值必须整体跟着变；写死 540/4320 的实现会在这里露馅
    assert.equal(spanTierFor(100, { H: 800, split: 8 }), 'continuous');
    assert.equal(spanTierFor(200, { H: 800, split: 8 }), 'gap');
    assert.equal(spanTierFor(900, { H: 800, split: 8 }), 'epoch');
});

test('T-CLK-12｜spanTierFor 非法输入（R-CLK-06）', () => {
    for (const d of [NaN, Infinity, -Infinity, null, undefined, '60']) {
        assert.throws(() => spanTierFor(d), /delta/, `delta=${String(d)} 应抛错`);
    }
    for (const h of [0, -1, NaN, Infinity]) {
        assert.throws(() => spanTierFor(60, { H: h }), /H /, `H=${String(h)} 应抛错`);
    }
    // null / undefined 是「未提供」，用 ?? 回落到附录 A 的默认值，不是非法输入
    assert.equal(spanTierFor(H + 1, { H: null }), 'epoch');
    assert.equal(spanTierFor(H + 1, { H: undefined }), 'epoch');
});

test('Δ≤0 → none，且不抛错（R-CLK-06）', () => {
    assert.equal(spanTierFor(-100), 'none');
    assert.equal(spanTierFor(-0.5), 'none');
});

test('T-CLK-12b｜建立锚点，倒流保留锚点，回到原时间时不重复计算（R-CLK-05、R-CLK-06）', () => {
    const clock = text => `时间：2026年3月14日 ${text}`;
    const first = resolveStoryClock(null, clock('10:00'));
    assert.equal(first.kind, 'first');
    assert.equal(first.delta, undefined);
    const reversed = resolveStoryClock(first.end, clock('09:55'));
    assert.equal(reversed.reversal, true);
    assert.equal(reversed.delta, 0);
    assert.equal(reversed.end, first.end);
    const restored = resolveStoryClock(reversed.end, clock('10:00'));
    assert.equal(restored.reversal, false);
    assert.equal(restored.delta, 0);

    const withinTurn = resolveStoryClock(restored.end, [
        clock('10:10'), clock('10:05'), clock('10:15'), clock('10:13')
    ].join('。'));
    assert.equal(withinTurn.delta, 15);
    assert.equal(withinTurn.withinTurnReversals, 2);
    assert.equal(withinTurn.span, 10);
    const undated = resolveStoryClock(withinTurn.end, '她笑了一下。');
    assert.equal(undated.kind, 'undefined');
    assert.equal(undated.end, withinTurn.end);
    const elapsed = resolveStoryClock(undated.end, '过了二十分钟，她放下书。', { proposedMinutes: 300 });
    assert.equal(elapsed.delta, 20);
    assert.equal(elapsed.end, withinTurn.end + 20);
    assert.equal(elapsed.proposalAgreed, false);
});

test('缺年份的同月早时按倒流处理，跨月倒序时保留现有锚点（R-CLK-05）', () => {
    const previous = absMinutes({ year: 2026, month: 3, day: 14, hour: 10, minute: 0 });
    const earlier = resolveStoryClock(previous, '时间：3月14日 09:55');
    assert.equal(earlier.delta, 0);
    assert.equal(earlier.reversal, true);
    assert.equal(earlier.end, previous);
    const unclear = resolveStoryClock(previous, '时间：2月20日 09:55');
    assert.equal(unclear.kind, 'undefined');
    assert.equal(unclear.diagnostics.undated, 1);
    assert.equal(unclear.end, previous);
});

test('仅明确、唯一且已发生的相对推进可移动已有锚点（R-CLK-03、R-CLK-04、R-CLK-05）', () => {
    const previous = 1000;
    for (const text of [
        '书上写着十分钟。',
        '如果过了十分钟，他就去通知大家。',
        '没有过十分钟。',
        '三天后我们再见。',
        '半个小时后她才能离开。',
        '过了十分钟她起身，过了两小时她回来了。'
    ]) {
        const result = resolveStoryClock(previous, text, { proposedMinutes: 10 });
        assert.equal(result.delta, undefined, text);
        assert.equal(result.end, previous, text);
    }
    assert.equal(resolveStoryClock(previous, '十分钟后，她放下了书。').delta, 10);
    assert.equal(resolveStoryClock(null, '过了十分钟。').delta, undefined);
    const dated = resolveStoryClock(previous, '过了十分钟。时间：2026年3月14日 10:00');
    assert.equal(dated.source, 'absolute');
});

test('T-CLK-13｜无时间戳 → UNDEFINED，不得用上轮均 Δ 顶替（R-CLK-10、A3）', () => {
    const r = computeTurnDelta([], 1000);
    assert.equal(r.kind, 'undefined');
    assert.equal(r.delta, undefined, '不得给出任何数值');
});

test('T-CLK-13b｜首轮无参照 → kind=first，不给 Δ（R-CLK-05）', () => {
    const r = computeTurnDelta([{ absMinutes: 500, index: 0 }], null);
    assert.equal(r.kind, 'first');
    assert.equal(r.end, 500);
    assert.equal(r.delta, undefined);
});

// ── 纪元与不变式 ─────────────────────────────────────────────────

test('T-CLK-14｜absMinutes 严格单调且整数（R-CLK-02）', () => {
    let prev = -1;
    for (const m of [1, 2, 3, 4, 6, 7, 8, 9, 11, 12]) {
        const v = absMinutes({ year: 2026, month: m, day: 1, hour: 0, minute: 0 });
        assert.ok(Number.isInteger(v));
        assert.ok(v > prev, `月份 ${m} 必须大于前一个月`);
        prev = v;
    }
    assert.ok(
        absMinutes({ year: 2026, month: 1, day: 1, hour: 0, minute: 0 })
        < absMinutes({ year: 2027, month: 1, day: 1, hour: 0, minute: 0 }),
        '跨年必须单调'
    );
});

test('T-CLK-14b｜闰年 366 天、平年 365 天（R-CLK-02）', () => {
    const a = absMinutes({ year: 2024, month: 1, day: 1, hour: 0, minute: 0 });
    const b = absMinutes({ year: 2025, month: 1, day: 1, hour: 0, minute: 0 });
    const c = absMinutes({ year: 2026, month: 1, day: 1, hour: 0, minute: 0 });
    assert.equal(b - a, 366 * day);
    assert.equal(c - b, 365 * day);
});

test('T-CLK-14c｜fromAbsMinutes 是 absMinutes 的逆（往返一致）（R-CLK-02）', () => {
    for (const t of [
        { year: 1900, month: 1, day: 1, hour: 0, minute: 0 },
        { year: 2024, month: 2, day: 29, hour: 23, minute: 59 },
        { year: 2026, month: 12, day: 31, hour: 12, minute: 34 },
        { year: 2200, month: 6, day: 15, hour: 8, minute: 7 }
    ]) {
        assert.deepEqual(fromAbsMinutes(absMinutes(t)), t, JSON.stringify(t));
    }
});
