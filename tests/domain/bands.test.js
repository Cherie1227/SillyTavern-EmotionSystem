import test from 'node:test';
import assert from 'node:assert/strict';
import { assertNear } from '../support/numeric.js';

import {
    sevenTier, bipolarTier, unipolarTier, bandOf,
    padIsInjectable, unipolarMatrix, UNIPOLAR_FIELDS
} from '../../src/domain/bands/index.js';
import { p, meta } from '../../src/domain/params/index.js';

// ── T-INJ-07｜七档边界（E-BAND-01） ──────────────────────────────

test('T-INJ-07｜七档边界（R-INJ-04）', () => {
    const cases = [
        [100, 7], [99.9, 6], [80, 6], [80.1, 6], [60, 5],
        [30, 4], [10, 3], [0.1, 2], [0, 1]
    ];
    for (const [value, tier] of cases) {
        assert.equal(sevenTier(value), tier, `value=${value} 应为档${tier}`);
    }
});

test('T-INJ-07b｜档 7 是单点，不是 ≥80（R-INJ-04）', () => {
    // 把"满值"并进"强烈"会让 must 的语义基础消失：100 表示"必须回应"
    assert.equal(sevenTier(100), 7);
    assert.equal(sevenTier(99.999), 6);
    assert.equal(bandOf('seven', 100).text, '极强');
});

test('T-INJ-07c｜档 1 是单点 0，且不注入（T-INJ-06 的省略前提）（R-INJ-04）', () => {
    const zero = bandOf('seven', 0);
    assert.equal(zero.tier, 1);
    assert.equal(zero.inject, false, '档 1 必须整节点省略，不得输出空串');
    assert.equal(bandOf('seven', 0.1).inject, true);
});

test('T-INJ-07d｜七档全程单调不跳档（0→100 逐档递增）（R-INJ-04、R-INJ-18）', () => {
    let prev = sevenTier(0);
    for (let v = 0; v <= 100; v += 0.5) {
        const t = sevenTier(v);
        assert.ok(t >= prev && t - prev <= 1, `v=${v} 档位跳变：${prev}→${t}`);
        prev = t;
    }
});

test('T-INJ-07e｜越界钳制而非抛错（量表钳 [0,100]）（R-NUM-07、R-INJ-04）', () => {
    assert.equal(sevenTier(150), 7);
    assert.equal(sevenTier(-20), 1);
    assert.equal(bandOf('seven', 150).tier, 7);
});

test('T-INJ-07f｜非有限数必须抛错，不得静默当 0（A8 无证据不变）（R-NUM-07、A8）', () => {
    for (const v of [NaN, Infinity, -Infinity, null, undefined, '80']) {
        assert.throws(() => sevenTier(v), /value/, `value=${String(v)} 应抛错`);
    }
});

// ── T-INJ-08｜双极五档边界（E-BAND-02） ──────────────────────────

test('T-INJ-08｜双极五档边界（R-INJ-11、R-INJ-18）', () => {
    assert.equal(bipolarTier(61), 5);
    assert.equal(bipolarTier(-59), 2);
    assert.equal(bipolarTier(19), 3);
    assert.equal(bipolarTier(-19), 3);
});

test('T-INJ-08b｜双极端点归属按表实现并锁定（(lo, hi] 右闭）（R-INJ-18）', () => {
    // 与七档的 [lo, hi) 相反，是规范自带的差异，不是笔误：
    // 端点归属影响 liking=60 这类恰好落在阶段区间端点的值，统一前必须锁住现状
    assert.equal(bipolarTier(60), 4);
    assert.equal(bipolarTier(20), 3);
    assert.equal(bipolarTier(-20), 2);
    assert.equal(bipolarTier(-60), 1);
});

test('T-INJ-08c｜双极负值两档必须取得到（R-INJ-11 的反面证明）', () => {
    // 若把双极量用单极表刷档，档 1/2 落在负值区永远取不到，实际只剩三档
    assert.equal(bipolarTier(-100), 1);
    assert.equal(bipolarTier(-40), 2);
    assert.equal(bipolarTier(-10), 3);
    assert.equal(bipolarTier(40), 4);
    assert.equal(bipolarTier(100), 5);
    const tiers = new Set();
    for (let v = -100; v <= 100; v += 1) tiers.add(bipolarTier(v));
    assert.equal(tiers.size, 5, '双极必须真的产出五档');
});

// ── T-INJ-15｜单极五档边界（E-BAND-03） ──────────────────────────

test('T-INJ-15｜单极五档边界（P-INJ-16）（R-INJ-11、R-INJ-18）', () => {
    const cases = [
        [81, 5], [80, 4], [50, 3], [50.1, 4],
        [20, 2], [20.1, 3], [0.1, 2], [0, 1]
    ];
    for (const [value, tier] of cases) {
        assert.equal(unipolarTier(value), tier, `value=${value} 应为档${tier}`);
    }
});

test('T-INJ-15b｜档 3 的区间是 (20, 50]，两端归属都得上锁（R-INJ-18）', () => {
    // 只测 35→3 挡不住"档3 做成 (20,50) 两端开"的读法：那样 50 会掉到档 4 去。
    // IMP-06 的裁定正是钉这一点——50 是单极字段的初始默认值，必须落"有依恋/有些紧张/存着心结"。
    assert.equal(unipolarTier(50), 3, '50 必须落档 3');
    assert.equal(unipolarTier(50.1), 4, '50.1 必须落档 4');
    assert.equal(unipolarTier(20), 2, '20 必须落档 2');
    assert.equal(unipolarTier(20.1), 3, '20.1 必须落档 3');
    assert.equal(unipolarTier(35), 3);
    assert.equal(unipolarTier(49.9), 3);
});

test('T-INJ-15c｜五档全部可达，且不产出负档（R-INJ-11）', () => {
    const tiers = new Set();
    for (let v = 0; v <= 100; v += 0.5) tiers.add(unipolarTier(v));
    assert.deepEqual([...tiers].sort(), [1, 2, 3, 4, 5]);
});

test('T-INJ-15d｜单极档 1 不注入，档 2 起注入（R-INJ-11、R-INJ-12）', () => {
    for (const field of UNIPOLAR_FIELDS) {
        assert.equal(bandOf('unipolar', 0, field).inject, false, `${field} 档1 不该注入`);
        assert.equal(bandOf('unipolar', 0.1, field).inject, true, `${field} 档2 应注入`);
    }
});

// ── T-INJ-16｜三字段文案不跨列（R-INJ-12） ───────────────────────

test('T-INJ-16｜三字段文案不跨列（R-INJ-12）', () => {
    const matrix = unipolarMatrix();
    for (const field of UNIPOLAR_FIELDS) {
        const own = new Set(matrix.map((row) => row[field]).filter(Boolean));
        for (const other of UNIPOLAR_FIELDS) {
            if (other === field) continue;
            for (const row of matrix) {
                const text = row[other];
                if (!text) continue;
                assert.ok(!own.has(text), `「${text}」同时出现在 ${field} 与 ${other} 列`);
            }
        }
    }
});

test('T-INJ-16b｜resentment 列不得含「恨/敌意/仇视」（R-REL-10 语义边界）', () => {
    // 它的语义是"记账"，不是"想攻击"。写成"恨"模型会直接演成攻击行为
    const banned = /恨|敌意|仇视/u;
    for (const row of unipolarMatrix()) {
        const text = row.resentment;
        if (!text) continue;
        assert.ok(!banned.test(text), `resentment 档${row.tier} 文案「${text}」含禁用词`);
    }
});

test('T-INJ-16c｜同一列内五档文案互不相同（档位必须可分辨）（R-INJ-12）', () => {
    const matrix = unipolarMatrix();
    for (const field of UNIPOLAR_FIELDS) {
        const texts = matrix.map((row) => row[field]).filter(Boolean);
        assert.equal(new Set(texts).size, texts.length, `${field} 列存在重复文案`);
    }
});

test('T-INJ-16d｜未知单极字段必须抛错（不静默回落到空文案）（R-INJ-12）', () => {
    assert.throws(() => bandOf('unipolar', 60, 'liking'), /未知的单极字段/u,
        'liking 是双极字段，用单极表刷它是 M4 型误解');
    assert.throws(() => bandOf('unipolar', 60), /未知的单极字段/u);
    assert.throws(() => bandOf('nine', 60), /未知的档位类型/u);
});

// ── 全档位输出矩阵（G2 人工巡检对象） ───────────────────────────

test('T-INJ-16e｜矩阵覆盖三字段 × 五档，且档 1 全为不注入（R-INJ-11、R-INJ-12）', () => {
    const matrix = unipolarMatrix();
    assert.equal(matrix.length, 5);
    for (const row of matrix) {
        for (const field of UNIPOLAR_FIELDS) {
            assert.ok(field in row, `矩阵缺 ${field} 列`);
            if (row.tier === 1) assert.equal(row[field], null, `${field} 档1 应为 null`);
            else assert.equal(typeof row[field], 'string');
        }
    }
});

// ── T-INJ-09｜微弱偏移不注入 ────────────────────────────────────

test('T-INJ-09｜原坐标 ±19.9 省略，±20 保留，档位使用原坐标（R-EMO-11）', () => {
    assert.equal(padIsInjectable(20), true);
    assert.equal(padIsInjectable(-20), true);
    assert.equal(padIsInjectable(19.9), false);
    assert.equal(padIsInjectable(-19.9), false);
    assert.equal(padIsInjectable(0), false);
    assert.equal(bipolarTier(20), 3);
    assert.equal(bipolarTier(-20), 2);
});

test('T-INJ-09b｜PAD 门槛只看幅值，与方向无关（R-EMO-11）', () => {
    assert.equal(padIsInjectable(50), padIsInjectable(-50));
    assert.equal(padIsInjectable(0.1), padIsInjectable(-0.1));
});

test('T-INJ-09c｜PAD 使用 P-VITAL-13（R-EMO-11）', () => {
    assertNear(p('P-VITAL-13'), 0.2);
    assert.equal(padIsInjectable(0.3), false, '原始坐标 0.3 换算后未过阈值');
});

test('T-INJ-09d｜PAD 门槛只有一个编号：P-INJ-13 已作废不得复活（RV-12）（R-EMO-11）', () => {
    // 作废项读值即抛错。这条防的是"为了让旧调用还能跑"把 P-INJ-13 又填回值 ——
    // 那会让 PAD 门槛重新变成两处并行定义，改一处不会变红。
    assert.equal(meta('P-INJ-13').status, 'repealed');
    assert.equal(meta('P-INJ-13').value, null, '作废项不得带值');
    assert.throws(() => p('P-INJ-13'), /P-INJ-13 已作废/);
    assert.throws(() => p('P-EMO-05'), /P-EMO-05 已作废/);
});
