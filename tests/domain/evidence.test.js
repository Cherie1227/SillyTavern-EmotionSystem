import test from 'node:test';
import assert from 'node:assert/strict';

import { evidenceSpanOk, windowPoints } from '../../src/domain/time/evidence.js';

const day = 1440;
const WEEK = 7 * day;

const pts = (...minutes) => minutes.map((m) => ({ minutes: m }));

// ── T-SPAN-01 ～ 12：规范 §4.3.1 的十二个用例 ─────────────────────

test('T-SPAN-01｜正常连续（4 点摊 8 天，win=7天）（R-PER-05、§4.3.1 持续性检验）', () => {
    // IMP-03 裁定：把「正常连续」的语义挂回 T-SPAN-01 本身，用例改为 4 点摊 8 天。
    //   span 8 天 ≥ win 7 天 → 通过；maxGap 4 天 ≤ 7 天 → 无跳跃。
    //   旧写法是 4 点摊 6 天却期望 true，与同节规则 `span < win → 跨度不足` 直接矛盾。
    const r = evidenceSpanOk(pts(0, 2 * day, 4 * day, 8 * day), WEEK);
    assert.equal(r.span, 8 * day);
    assert.equal(r.maxGap, 4 * day);
    assert.equal(r.ok, true);
});

test('T-SPAN-01b｜跨度刚好不足（4 点摊 6 天，win=7天）（R-PER-05、§4.3.1 持续性检验）', () => {
    // 6 天 = 8640 < 7 天 = 10080。与 T-SPAN-01 只差 span 一个量，
    // 两条一起才锁得住"门槛判的是 span 而不是点数"。
    const r = evidenceSpanOk(pts(0, 2 * day, 4 * day, 6 * day), WEEK);
    assert.equal(r.span, 6 * day);
    assert.equal(r.maxGap, 2 * day);
    assert.equal(r.ok, false);
    assert.match(r.reason, /跨度不足/u);
});

test('T-SPAN-02｜观测点不足（1 点）（R-PER-05、§4.3.1 持续性检验）', () => {
    const r = evidenceSpanOk(pts(0), WEEK);
    assert.equal(r.ok, false);
    assert.match(r.reason, /不足/u);
    assert.equal(r.pointCount, 1);
});

test('T-SPAN-02b｜空数组与全脏数据同为"不足"（R-PER-05、§4.3.1 持续性检验）', () => {
    assert.match(evidenceSpanOk([], WEEK).reason, /不足/u);
    assert.match(evidenceSpanOk(pts(null, undefined, NaN, Infinity), WEEK).reason, /不足/u);
    assert.match(evidenceSpanOk('不是数组', WEEK).reason, /不足/u);
});

test('T-SPAN-03｜跨度不足（3 点摊 2 天，win=7天）（R-PER-05、§4.3.1 持续性检验）', () => {
    const r = evidenceSpanOk(pts(0, day, 2 * day), WEEK);
    assert.equal(r.ok, false);
    assert.match(r.reason, /跨度不足/u);
});

test('T-SPAN-04｜730 天 2 点（只有首尾，中间全是空白）（R-PER-05、§4.3.1 持续性检验）', () => {
    // 反向断言见 T-NEG-07：这是"把首尾跨度当持续"的必错点
    const r = evidenceSpanOk(pts(0, 1_051_200), WEEK);
    assert.equal(r.ok, false);
    assert.match(r.reason, /空白/u, '必须因空白被拒，而不是因跨度');
    assert.equal(r.span, 1_051_200, '跨度本身是够的');
});

test('T-SPAN-05｜730 天 3 点（中间空档 525600 > win）（R-PER-05、§4.3.1 持续性检验）', () => {
    const r = evidenceSpanOk(pts(0, 525_600, 1_051_200), WEEK);
    assert.equal(r.ok, false);
    assert.match(r.reason, /空白/u);
    assert.equal(r.maxGap, 525_600);
});

test('T-SPAN-06｜730 天摊密（每天 1 点共 731 点）→ 连续观察应通过（R-PER-05、§4.3.1 持续性检验）', () => {
    const list = Array.from({ length: 731 }, (_, i) => ({ minutes: i * day }));
    const r = evidenceSpanOk(list, WEEK);
    assert.equal(r.ok, true);
    assert.equal(r.maxGap, day);
    assert.equal(r.pointCount, 731);
});

test('T-SPAN-07｜首尾恰等门槛 → 必须通过（语义保留）（R-PER-05、§4.3.1 持续性检验）', () => {
    const r = evidenceSpanOk(pts(0, WEEK), WEEK);
    assert.equal(r.ok, true, 'span == win 且 maxGap == win 都算通过');
    assert.equal(r.span, WEEK);
    assert.equal(r.maxGap, WEEK);
});

test('T-SPAN-08｜空档恰等门槛 → 通过（maxGap == win 不算超过）（R-PER-05、§4.3.1 持续性检验）', () => {
    const r = evidenceSpanOk(pts(0, WEEK, 2 * WEEK), WEEK);
    assert.equal(r.ok, true);
    assert.equal(r.maxGap, WEEK);
});

test('T-SPAN-09｜null 不被当成 0（Number(null)===0 陷阱）（R-PER-05、§4.3.1 持续性检验）', () => {
    const r = evidenceSpanOk([{ minutes: null }, { minutes: 1000 }], WEEK);
    assert.equal(r.pointCount, 1, 'null 必须被过滤，不得造出"第 0 分钟"');
    assert.equal(r.ok, false);
});

test('T-SPAN-09b｜空字符串与布尔同样不得被当成数值（R-PER-05、§4.3.1 持续性检验）', () => {
    const r = evidenceSpanOk([{ minutes: '' }, { minutes: true }, { minutes: 5000 }], WEEK);
    assert.equal(r.pointCount, 1);
});

test('T-SPAN-10｜maxGap 初值不得取 span（0 / 100 / 10000，win=5000）（R-PER-05、§4.3.1 持续性检验）', () => {
    const r = evidenceSpanOk(pts(0, 100, 10_000), 5000);
    assert.equal(r.ok, false, '若 maxGap 初值取 span 会误判通过');
    assert.equal(r.maxGap, 9900);
});

test('T-SPAN-11｜乱序输入与升序结果一致（R-PER-05、§4.3.1 持续性检验）', () => {
    const shuffled = pts(10_000, 0, 5000, 100);
    const sorted = pts(0, 100, 5000, 10_000);
    assert.deepEqual(evidenceSpanOk(shuffled, 5000), evidenceSpanOk(sorted, 5000));
    assert.equal(evidenceSpanOk(shuffled, 5000).ok, true);
});

test('T-SPAN-12｜windowMinutes 非法必须抛错（R-PER-05、§4.3.1 持续性检验）', () => {
    for (const w of [0, -1, NaN, Infinity, undefined, null, 'abc']) {
        assert.throws(() => evidenceSpanOk(pts(0, 100), w), /windowMinutes/u, `w=${String(w)}`);
    }
});

test('T-SPAN-12b｜数字字符串按 Number 规则接受（规范字面为 Number(windowMinutes)）（R-PER-05、§4.3.1 持续性检验）', () => {
    assert.equal(evidenceSpanOk(pts(0, WEEK), String(WEEK)).ok, true);
});

test('T-NEG-07｜不得把首尾跨度当持续（R-PER-05 反向断言）', () => {
    // 用"桶数 ≥ N"或"span 够就算"实现的版本会在这一条上通过，从而暴露错误
    assert.equal(evidenceSpanOk(pts(0, 1_051_200), WEEK).ok, false);
    assert.equal(evidenceSpanOk(pts(0, 525_600, 1_051_200), WEEK).ok, false);
    // 对照：同样 3 个点，密起来就该通过 —— 差别只在 maxGap
    assert.equal(evidenceSpanOk(pts(0, WEEK, 2 * WEEK), WEEK).ok, true);
});

test('T-SPAN-13｜单一时间点重复不得伪装成"持续"（R-PER-05、§4.3.1 持续性检验）', () => {
    const r = evidenceSpanOk(pts(5000, 5000, 5000), WEEK);
    assert.equal(r.span, 0);
    assert.equal(r.ok, false);
});

// ── windowPoints：窗口切分 ───────────────────────────────────────

test('T-SPAN-14｜windowPoints 只取最近窗口内且不晚于现在的点（§4.3.1 证据滑动窗口、R-PER-05）', () => {
    const list = [
        { absMinutes: 0 },
        { absMinutes: 7900 },
        { absMinutes: 8000 },
        { absMinutes: 10_000 },
        { absMinutes: 12_000 }
    ];
    // 窗口 = [10000-2000, 10000] = [8000, 10000]
    const got = windowPoints(list, 10_000, 2000);
    assert.deepEqual(got.map((p) => p.absMinutes), [8000, 10_000]);
    // 窗宽 7 天时下界为负，全部早于 now 的点都进窗 —— 两种窗口必须都给对
    assert.equal(windowPoints(list, 10_000, WEEK).length, 4);
});

test('T-SPAN-14b｜windowPoints 过滤脏数据并校验入参（§4.3.1 证据滑动窗口、R-PER-05）', () => {
    assert.deepEqual(windowPoints([{ absMinutes: null }, { absMinutes: 1000 }, null], 2000, WEEK).length, 1);
    assert.throws(() => windowPoints([], NaN, WEEK), /nowAbsMinutes/u);
    assert.throws(() => windowPoints([], 1000, 0), /windowMinutes/u);
});
