import { p } from '../params/index.js';

/**
 * 档位映射层（规范 §11.4 / B.6b，公理 A6「注入不含数值」前的最后一步）
 *
 * 输入一个数，输出一个词。纯函数，不读状态、不碰 IO。
 * 这一层存在的理由：模型能理解「极依恋」，不能从 `87.3` 里读出同样的东西；
 * 而同一个人在 `<desire>` 里看到 `87.3` 与在 `<relationship>` 里看到「极依恋」会得到互相矛盾的信息。
 *
 * ══ 三套档位是**并列**关系，不是「通用 + 特例」（R-INJ-11）══
 *
 *   七档  E-BAND-01  100/80/60/30/10/0     所有 0–100 的量
 *   双极  E-BAND-02  60/20/-20/-60         PAD、liking/trust/respect
 *   单极  E-BAND-03  80/50/20/0            attachment/tension/resentment
 *
 * 混用的后果不是"差一点"，是档位数量直接塌掉：
 * 单极量套双极表，档 1/2 落在负值区永远取不到，实际只剩三档。
 */

export const BAND_SEVEN = 'E-BAND-01';
export const BAND_BIPOLAR = 'E-BAND-02';
export const BAND_UNIPOLAR = 'E-BAND-03';

/** 七档文字（§11.4 表）。档 1 是"无"，不注入。 */
const SEVEN_TEXT = Object.freeze({
    7: '极强', 6: '强烈', 5: '明确', 4: '中等', 3: '背景', 2: '微弱', 1: '无'
});

/** 双极五档文字（§11.4 表）。 */
const BIPOLAR_TEXT = Object.freeze({
    5: '很高', 4: '偏高', 3: '中等', 2: '偏低', 1: '很低'
});

/**
 * 单极五档文字（B.6b）。**三列互不通用**（R-INJ-12）：
 * 「有依恋」出现在 `tension` 列会让模型跨字段串味，所以这里按字段分列存放，
 * 不做任何"公共前缀 + 后缀"的合并 —— 合并后改一个词就会同时改三处语义。
 */
const UNIPOLAR_TEXT = Object.freeze({
    attachment: Object.freeze({ 5: '极依恋', 4: '很依恋', 3: '有依恋', 2: '略有依恋', 1: null }),
    tension: Object.freeze({ 5: '一触即发', 4: '很紧张', 3: '有些紧张', 2: '略有别扭', 1: null }),
    // ⚠ 本列**不得**出现「恨 / 敌意 / 仇视」（R-INJ-10 的语义边界、T-INJ-16）：
    // 它表达的是"这笔账还记着"，不是"想伤害对方"。写成"恨"会让模型直接演成攻击行为。
    resentment: Object.freeze({ 5: '刻骨难忘', 4: '积怨已深', 3: '存着心结', 2: '略有芥蒂', 1: null })
});

export const UNIPOLAR_FIELDS = Object.freeze(Object.keys(UNIPOLAR_TEXT));

const assertFinite = (v, name) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
        throw new Error(`${name} 必须为有限数，收到 ${String(v)}`);
    }
};

/**
 * 七档映射（E-BAND-01，T-INJ-07）
 *
 * **左闭右开 `[lo, hi)`**，档 7 / 档 1 各为单点（`R-INJ-04`、`R-INJ-18`）。
 * `80→档6`、`60→档5`、`30→档4`、`10→档3`，与 §11.4 与 B.5 两份副本逐值一致。
 * （`IMP-05` 之前规范把括号写成 `(80,100)`/`(60,80]`，会让上表四个端点各掉一档；
 * 现已改表，本函数的边界即表的字面，不再有"实现与文档不一致"的余量。）
 *
 * ⚠ 档 2 的规范写法是 `[0, 10)`，与档 1 的 `= 0` 在 `0` 上重叠。这里按
 * 「档 1 是单点、优先级最高」实现，故档 2 实际区间为 `(0, 10)`。
 * 规范两份副本都还没把这个重叠写开（见 `IMP-13` 之后的复查报告），
 * 若将来把档 2 改成 `(0, 10)`，本函数返回值不变。
 */
export function sevenTier(value) {
    assertFinite(value, 'value');
    const v = Math.min(100, Math.max(0, value));
    if (v === 100) return 7;   // 单点：满值是"必然行动"，必须与"强烈"分开
    if (v >= 80) return 6;     // [80, 100)
    if (v >= 60) return 5;     // [60, 80)
    if (v >= 30) return 4;     // [30, 60)
    if (v >= 10) return 3;     // [10, 30)
    if (v > 0) return 2;       // (0, 10)
    return 1;                  // 单点：= 0，不注入
}

/**
 * 双极五档映射（E-BAND-02，T-INJ-08）
 *
 * 这里按规范表的 `(lo, hi]` 实现（右闭），与七档的 `[lo, hi)` 相反。
 * **两套开闭方向相反是裁定过的结论，不是笔误**（`IMP-07` → `R-INJ-18`）：
 * 三套档位各自独立，不要求统一。统一反而会与其中一套自己的表格冲突。
 * 改任何一套之前先读 §11.4 该表括号的原文，**不要按"应该一致"去顺手改另一套**。
 */
export function bipolarTier(value) {
    assertFinite(value, 'value');
    const v = Math.min(100, Math.max(-100, value));
    if (v > 60) return 5;
    if (v > 20) return 4;
    if (v > -20) return 3;
    if (v > -60) return 2;
    return 1;
}

/**
 * 单极五档映射（E-BAND-03，T-INJ-15）
 *
 * 档 1 是**单点** `= 0`：「没有」与「微弱」必须分开，否则"不注入"的语义丢失。
 *
 * **五档全部是 `(lo, hi]`**，档 1 为单点 `= 0`（`B.6b`）。
 *
 * 历史：旧实现曾把档 4 做成 `[50, 80]`（`v >= 50`），使 `50→档4`。当时的
 * `T-INJ-15` 断言 `50→档4`、`80→档4`、`20→档2` 三者同时成立，唯一解是
 * `档4 = [50,80]`、`档3 = (20,50)`（两端开）。**`IMP-06` 裁定回归表格字面**：
 * `50→档3`，依据是 `B.6b` 表里档 4 写作 `(50, 80]`、档 3 写作 `(20, 50]`，
 * 五档开闭因此完全一致，不再有"唯一一套两端开"的例外。
 *
 * ⚠ 别再给这条裁定编数值论据：`50` **不是**任何关系字段的"中性起点"或
 * "初始默认值"。三个双极字段（`liking`/`trust`/`respect`）的中性是 `0`；
 * 三个单极字段的初值按 `R-REL-02` 由「阶段 + 组内位置」取区间（阶段 0 =
 * `[0, 20]`），`resentment` 则恒为 `0`（`R-REL-11`）。规范里曾出现过这套
 * 说法，已被 `IMP-13` 撤回；此处若复用会让"为什么 50 归档 3"变成一条查无实据的理由。
 */
export function unipolarTier(value) {
    assertFinite(value, 'value');
    const v = Math.min(100, Math.max(0, value));
    if (v > 80) return 5;
    if (v > 50) return 4;   // (50, 80]
    if (v > 20) return 3;   // (20, 50]
    if (v > 0) return 2;
    return 1;
}

/**
 * 统一入口：把数值映射成 `{ tier, text, inject }`。
 *
 * `inject=false` 表示该档位**不产出任何注入内容**（档 1 的"无"与单极的 =0）。
 * 调用方必须据此**整节点省略**，而不是输出空字符串或 `attr=""`（T-INJ-06）。
 *
 * @param kind 'seven' | 'bipolar' | 'unipolar'
 * @param value 数值
 * @param field kind='unipolar' 时必填，取值见 UNIPOLAR_FIELDS
 */
export function bandOf(kind, value, field) {
    if (kind === 'seven') {
        const tier = sevenTier(value);
        return { kind, tier, text: SEVEN_TEXT[tier], inject: tier > 1 };
    }
    if (kind === 'bipolar') {
        const tier = bipolarTier(value);
        return { kind, tier, text: BIPOLAR_TEXT[tier], inject: true };
    }
    if (kind === 'unipolar') {
        if (!UNIPOLAR_FIELDS.includes(field)) {
            throw new Error(`未知的单极字段：${String(field)}（必须是 ${UNIPOLAR_FIELDS.join('/')}）`);
        }
        const tier = unipolarTier(value);
        const text = UNIPOLAR_TEXT[field][tier];
        return { kind, tier, text, inject: text !== null };
    }
    throw new Error(`未知的档位类型：${String(kind)}`);
}

/** R-EMO-11。按原始 PAD 坐标 [-100,100] 除以 100 比较，档位仍读原坐标。 */
export function padIsInjectable(dimensionValue) {
    assertFinite(dimensionValue, 'dimensionValue');
    return Math.abs(dimensionValue) / 100 >= p('P-VITAL-13');
}

/** 三套边界参数的原样读取，供测试与文档生成核对（不在本层做任何解释）。 */
export const rawBoundaries = Object.freeze({
    seven: () => p('P-INJ-14'),
    bipolar: () => p('P-INJ-15'),
    unipolar: () => p('P-INJ-16')
});

/**
 * 全档位输出矩阵（三字段 × 五档），供 G2 的人工巡检。
 * 之所以做成函数而不是常量：文字表是活的，巡检必须看**当前**生效的那份。
 */
export function unipolarMatrix() {
    const rows = [];
    for (const tier of [5, 4, 3, 2, 1]) {
        const row = { tier };
        for (const field of UNIPOLAR_FIELDS) row[field] = UNIPOLAR_TEXT[field][tier];
        rows.push(row);
    }
    return rows;
}

export default Object.freeze({
    BAND_SEVEN, BAND_BIPOLAR, BAND_UNIPOLAR, UNIPOLAR_FIELDS,
    sevenTier, bipolarTier, unipolarTier, bandOf,
    padIsInjectable, rawBoundaries, unipolarMatrix
});
