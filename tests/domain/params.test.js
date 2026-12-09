import test from 'node:test';
import assert from 'node:assert/strict';
import { assertNear } from '../support/numeric.js';

import PARAM_EXPORTS, { PARAM_IDS, PARAM_COUNT, meta, def, p, band, table } from '../../src/domain/params/index.js';

/**
 * v2 附录 A.1–A.10 的参数编号及本阶段接入的专题参数。
 */
const EXPECTED_IDS = [
    'P-ACT-01a', 'P-ACT-01b', 'P-ACT-01c', 'P-ACT-02', 'P-ACT-03',
    'P-ACT-10', 'P-ACT-11', 'P-ACT-12', 'P-ACT-13', 'P-ACT-14',
    'P-ACT-15', 'P-ACT-16', 'P-ACT-17', 'P-ACT-18', 'P-ACT-19', 'P-ACT-20', 'P-ACT-21',
    'P-CALL-01', 'P-CALL-02', 'P-CALL-04',
    'P-DES-01', 'P-DES-02', 'P-DES-03', 'P-DES-04', 'P-DES-05',
    'P-DES-06', 'P-DES-07', 'P-DES-08', 'P-DES-09', 'P-DES-13',
    'P-EMO-01', 'P-EMO-02', 'P-EMO-03', 'P-EMO-04', 'P-EMO-05', 'P-EMO-06',
    'P-EMO-07', 'P-EMO-08', 'P-EMO-09', 'P-EMO-10', 'P-EMO-11',
    'P-EMO-12', 'P-EMO-13', 'P-EMO-14', 'P-EMO-15',
    'P-INJ-01', 'P-INJ-02', 'P-INJ-03', 'P-INJ-04', 'P-INJ-05', 'P-INJ-06',
    'P-INJ-07', 'P-INJ-08', 'P-INJ-09', 'P-INJ-10', 'P-INJ-11', 'P-INJ-12',
    'P-INJ-13', 'P-INJ-14', 'P-INJ-15', 'P-INJ-16', 'P-INJ-17', 'P-INJ-18',
    'P-INJ-19', 'P-INJ-20', 'P-INJ-21', 'P-INJ-22', 'P-INJ-23', 'P-INJ-24', 'P-INJ-26',
    'P-INP-01', 'P-INP-02',
    'P-JUDGE-01', 'P-JUDGE-02',
    'P-LED-01', 'P-LED-02', 'P-LED-03', 'P-LED-04',
    'P-LOAD-03', 'P-LOAD-04', 'P-LOAD-05', 'P-LOAD-06', 'P-LOAD-07', 'P-LOAD-10',
    'P-PER-01', 'P-PER-02', 'P-PER-03a', 'P-PER-04',
    'P-PER-10', 'P-PER-11', 'P-PER-12', 'P-PER-13', 'P-PER-14',
    'P-REL-01a', 'P-REL-01b', 'P-REL-02', 'P-REL-03', 'P-REL-04',
    'P-REL-05a', 'P-REL-05b', 'P-REL-06', 'P-REL-07', 'P-REL-08',
    'P-REL-09', 'P-REL-10', 'P-REL-11',
    'P-SPAN-01', 'P-SPAN-02', 'P-STOR-01', 'P-VITAL-12', 'P-VITAL-13',
    'P-X-01', 'P-X-02', 'P-X-10', 'P-X-11', 'P-X-12',
    'P-X-13', 'P-X-14', 'P-X-15', 'P-X-16', 'P-X-17',
    'P-X-18', 'P-X-19', 'P-X-20', 'P-X-21'
].sort();

test('参数表覆盖 v2 附录 A 与已接入的专题参数（附录 A 参数登记、R-NUM-01）', () => {
    assert.equal(PARAM_COUNT, EXPECTED_IDS.length);
    assert.deepEqual(PARAM_IDS, EXPECTED_IDS);
});

test('取未定义的编号必须抛错，不得返回 undefined（R-NUM-01 的守卫）', () => {
    assert.throws(() => p('P-NOPE-01'), /未定义的参数编号/);
    // 编号格式对但不存在，同样要抛
    assert.throws(() => p('P-EMO-99'), /未定义的参数编号/);
});

test('已作废的人格兜底参数保留元数据，读取值时报错（R-PER-10、附录 A 已作废参数）', () => {
    // P-PER-13 已作废：unknown 的 baseline 改由兜底 level 算出
    assert.throws(() => p('P-PER-13'), /已作废/);
    assert.equal(meta('P-PER-13').status, 'repealed');
    assert.equal(meta('P-PER-13').value, null);
});

test('band() 拒绝非区间参数，防止把标量当区间送进 at()（R-NUM-01、§3.2 区间参数类型）', () => {
    assert.throws(() => band('P-SPAN-01'), /不是区间参数/);
    assert.throws(() => band('P-EMO-01'), /不是区间参数/);
    assert.deepEqual(band('P-EMO-07'), [8, 15]);
    assert.deepEqual(band('P-X-12'), [0.15, 0.3]);
});

test('table() 只接受分档表（附录 A 分档表参数形状）', () => {
    assert.throws(() => table('P-EMO-07'), /不是分档表/);
    const pad = table('P-VITAL-12');
    assert.equal(pad.length, 4);
    assert.deepEqual(pad[0], { max: 20, band: [60, 120] });
    assert.deepEqual(pad[3], { max: 100, band: [480, 960] });
});

test('区间对称性硬约束：at(band, 0.5) 必须落在设计点上（R-NUM-01、附录 A 区间中点约束）', () => {
    // 附录 A 明写「区间须对称于 0.25」，否则 at 中点漂移会让既有断言变红
    // 浮点比较一律用容差（R-TST-03 / T-DET-03），不得用 ===
    const EPS = 1e-9;
    const mid = (b) => b[0] + (b[1] - b[0]) * 0.5;
    const near = (actual, expected, msg) =>
        assert.ok(Math.abs(actual - expected) < EPS, `${msg}（实际 ${actual}）`);
    near(mid(band('P-REL-05a')), 0.25, 'P-REL-05a 必须对称于 0.25');
    near(mid(band('P-REL-05b')), 0.15, 'P-REL-05b 必须对称于 0.15');
    near(mid(band('P-DES-09')), 0.5, 'P-DES-09 必须对称于 0.5（T-DES-17 依赖）');
    near(mid(band('P-REL-11')), 1.0, 'P-REL-11 必须对称于 1.0');
    // P-REL-11 上下界的两条硬约束：下界 > 0，上界 < 2
    const [speedLo, speedHi] = band('P-REL-11');
    assert.ok(speedLo > 0, '负 speed 等于反向变化');
    assert.ok(speedHi < 2, '上界 ≥ 2 会架空 P-REL-03 的单次上限');
    // P-DES-09 上界必须 < 1：≥1 时较弱阻力就能全额抹掉较强推力
    assert.ok(band('P-DES-09')[1] < 1, 'P-DES-09 上界 ≥ 1 会让 activation 系统性塌到 0');
});

test('E3 九项族权重：中点 = 名义值，且每族合计 ≤ P-X-12.hi（T-X-31 ①②）（R-X-18、附录 B.16 权重总和上限）', () => {
    const EPS = 1e-9;
    const mid = (b) => b[0] + (b[1] - b[0]) * 0.5;
    const near = (actual, expected, msg) =>
        assert.ok(Math.abs(actual - expected) < EPS, `${msg}（实际 ${actual}）`);

    // 名义值取自附录 A.9 的"说明"列。中点必须等于它，否则 at(band, 0.5) 拿到的不是设计值（A4）
    const NOMINAL = {
        'P-X-13': 0.08, 'P-X-14': 0.04, 'P-X-15': 0.03,
        'P-X-16': 0.06, 'P-X-17': 0.02, 'P-X-18': 0.02,
        'P-X-19': 0.03, 'P-X-20': 0.02, 'P-X-21': 0.03
    };
    for (const [id, want] of Object.entries(NOMINAL)) {
        near(mid(band(id)), want, `${id} 的中点必须等于名义值 ${want}`);
    }

    // 起作用的是**每族合计**，不是九项总和（跨族不相加，附录 A.9 末段已作废"总和 === 0.30"）
    const FAMILY = {
        趋近族: ['P-X-13', 'P-X-14', 'P-X-15'],
        权力族: ['P-X-16', 'P-X-17', 'P-X-18'],
        回避族: ['P-X-19', 'P-X-20'],
        黑暗族: ['P-X-21']
    };
    const EXPECTED_SUM = { 趋近族: 0.15, 权力族: 0.10, 回避族: 0.05, 黑暗族: 0.03 };
    const cap = band('P-X-12')[1];
    for (const [fam, ids] of Object.entries(FAMILY)) {
        const sum = ids.reduce((acc, id) => acc + mid(band(id)), 0);
        near(sum, EXPECTED_SUM[fam], `${fam} 合计`);
        // 超过 P-X-12.hi 时，人格能单方面压过 urgency（urgency=20 挤掉 urgency=90）
        assert.ok(sum <= cap + EPS, `${fam} 合计 ${sum} 超过 P-X-12.hi=${cap}`);
    }
    // 对抗族是结构空集，无参数；五族只有四族有权重（B.16.4）
    assert.equal(Object.keys(FAMILY).length, 4);
});

test('PAD 半衰期与注入门槛归实时状态，历史编号已退役（R-EMO-11、实时状态专规 §六）', () => {
    for (const id of ['P-EMO-04', 'P-EMO-05', 'P-INJ-13']) {
        assert.equal(meta(id).status, 'repealed');
        assert.throws(() => p(id), /已作废/);
    }
    assertNear(p('P-VITAL-13'), 0.2);
    assert.equal(p('P-LOAD-07'), 30);
    assert.equal(p('P-LOAD-10'), true);
});

test('参数对象冻结，运行期不可被改写（附录 A 是唯一数据源）（附录 A 参数唯一来源）', () => {
    const entry = def('P-SPAN-01');
    assert.ok(Object.isFrozen(entry));
    assert.throws(() => { entry.value = 9999; }, TypeError);
    assert.equal(p('P-SPAN-01'), 4320);
});

test('H 与情绪最高档半衰期必须相等（A.11 联动警告）（R-CLK-06、附录 A.11）', () => {
    const h = p('P-SPAN-01');
    const halfLives = p('P-EMO-03');
    assert.deepEqual(halfLives, [60, 180, 480, 1440, 4320]);
    assert.equal(halfLives.at(-1), h, 'P-EMO-03 档 5 必须等于 P-SPAN-01');
});

test('跨度分级阈值由 H 推导，不得写死（R-CLK-06）', () => {
    // H/8 = 540 分钟（9 小时）= continuous 上界；H = gap 上界
    assert.equal(p('P-SPAN-01') / p('P-SPAN-02'), 540);
});

test('P-PER-04 档内位置用 1 − volatility，区间从宽到严排列（R-NUM-02）', () => {
    const { core, general, local } = p('P-PER-04');
    // local 最易变 → 门槛最宽松；core 最稳定 → 门槛最严
    assert.ok(local.windowDays[1] < core.windowDays[0], 'local 的 windowDays 上界应远小于 core 的下界');
    assert.ok(local.minNet[1] < core.minNet[0], 'local 的 minNet 上界应小于 core 的下界');
    assert.ok(local.minContexts[1] < core.minContexts[0], 'local 的 minContexts 上界应小于 core 的下界');
    // 三档本身都不能退化
    for (const [name, t] of Object.entries({ core, general, local })) {
        for (const [key, b] of Object.entries(t)) {
            assert.ok(b[0] <= b[1], `${name}.${key} 违反 lo <= hi`);
        }
    }
});

test('author_game 六项默认不进计算路径（R-X-10 的静态判据）', () => {
    // 默认关
    assert.equal(p('P-INJ-17'), false);
    // behavior 与 hint 共用 P-INJ-18 的 200 字预算，不是两份额度（A.11）
    const budget = p('P-INJ-18');
    const perLedger = p('P-LED-02') + p('P-LED-04');
    // 4 个账本各写满 behavior+hint 会要 560 字，远超 200 —— 所以作者必须裁剪，
    // 这也正是 P-LED-01 不宜再提到 5 以上的依据
    assert.ok(p('P-LED-01') * perLedger > budget, '账本数 × 每账本字数应超出总预算，故上限不可再提高');
    // 单份额度已超过「总量的四分之一」，意味着任何账本写满都会挤掉其余账本
    assert.ok(perLedger > budget / p('P-LED-01'), 'behavior+hint 应大于单账本均分额度');
});

test('meta 与 def 的分工：元数据全表可读，读值必须拦作废与待落地（R-NUM-01 的实现侧不变量）', () => {
    // 1. 元数据入口对每个已登记编号都成立 —— 枚举全表不该需要 try/catch
    for (const id of PARAM_IDS) {
        const m = meta(id);
        assert.equal(m.id, id);
        assert.ok(typeof m.status === 'string' && m.status.length > 0, `${id} 缺状态`);
    }
    // 2. 读值入口必须抛错，且错误里点名编号 —— 否则上游只会看到 undefined/NaN
    const blocked = PARAM_IDS.filter((id) => meta(id).status === 'pending' || meta(id).status === 'repealed');
    assert.ok(blocked.length > 0, '本表当前应至少有一个作废/待落地项；若全部落地，请删掉这条断言而不是让它空过');
    for (const id of blocked) {
        assert.throws(() => def(id), new RegExp(id), `${id} 的 def() 应抛错并点名编号`);
        assert.throws(() => p(id), new RegExp(id), `${id} 的 p() 应抛错`);
    }
    // 3. 两个入口对未知编号都抛错
    assert.throws(() => meta('P-NONE-99'), /未定义的参数编号/);
    assert.throws(() => def('P-NONE-99'), /未定义的参数编号/);
    // 4. 不给值的项不得带值（构造期已拦，这里锁住"作废项不残留旧数值"）
    for (const id of blocked) assert.equal(meta(id).value, null, `${id} 被标 ${meta(id).status} 却仍带值`);
});

// ── RV-13 / RV-11｜两条真数值错的回归锁 ────────────────────────────
// 这两条的教训是：错误值可以一直躺着，因为**没有任何测试断言过方向与拓扑**。
// 下面两条先锁住数据本身（P3 落地后再由 T-EMO-07/08、T-REL-09 从行为侧再锁一遍）。

test('P-EMO-01 五档必须随 root.value 递减（R-EMO-05 / T-EMO-07 的数据前提，RV-13）', () => {
    const bands = p('P-EMO-01');
    const at = ([lo, hi], k) => lo + (hi - lo) * k;
    // 逐位置严格递减：任一档在**任何** k 下都不得高于前一档，
    // 只比中点会放过"中点对但端点交叉"的写法
    for (const k of [0, 0.5, 1]) {
        for (let i = 1; i < bands.length; i++) {
            assert.ok(
                at(bands[i], k) < at(bands[i - 1], k),
                `k=${k}：档 ${i + 1}(${at(bands[i], k)}) 不得 ≥ 档 ${i}(${at(bands[i - 1], k)})；`
                + '递增会让根越满涨得越猛（正反馈），T-EMO-07 必红'
            );
        }
    }
    assert.equal(bands.length, 5, '§5.2.1 的分界是五段，五档必须一一对应（R-EMO-17）');
});

test('P-EMO-02 五档也必须递减（R-EMO-07 / T-EMO-08：与 growth 同向、语义相反）', () => {
    const bands = p('P-EMO-02');
    const at = ([lo, hi], k) => lo + (hi - lo) * k;
    for (const k of [0, 0.5, 1]) {
        for (let i = 1; i < bands.length; i++) {
            assert.ok(at(bands[i], k) < at(bands[i - 1], k), `k=${k}：档 ${i + 1} 不得 ≥ 档 ${i}`);
        }
    }
});

test('P-REL-09 五段必须无缝铺满 [-20,40]（T-REL-09 / RV-11）（R-REL-07）', () => {
    const bands = p('P-REL-09');
    const EPS = 1e-9;
    assert.equal(bands.length, 5);
    assert.equal(bands[0][0], -20, '下界');
    assert.equal(bands.at(-1)[1], 40, '上界');
    let widthSum = 0;
    for (const [lo, hi] of bands) widthSum += hi - lo;
    assert.ok(
        Math.abs(widthSum - 60) < EPS,
        `五段宽度合计 ${widthSum} 必须等于跨度 60；超出说明相邻段重叠（阶段 4 曾写 [20,40] → 70）`
    );
    for (let i = 1; i < bands.length; i++) {
        assert.ok(
            Math.abs(bands[i][0] - bands[i - 1][1]) < EPS,
            `段 ${i} 下界 ${bands[i][0]} 必须等于段 ${i - 1} 上界 ${bands[i - 1][1]}`
        );
    }
});

test('P-JUDGE-02 是整数计数，不是区间参数（A4 注意条）（R-X-19、附录 A 判定角色配额）', () => {
    const v = p('P-JUDGE-02');
    assert.equal(typeof v, 'number');
    assert.ok(Number.isInteger(v), '分析角色上限是计数，不得写成 [lo,hi] 区间');
    assert.equal(v, 3);
    assert.throws(() => band('P-JUDGE-02'), /不是区间参数/);
});

test('v2 判定模式决定次数，退役的历史次数参数不可读取（A7）（R-X-06、A7）', () => {
    assert.equal(meta('P-JUDGE-01').status, 'repealed');
    assert.throws(() => p('P-JUDGE-01'), /已作废/);
    assert.equal(p('P-CALL-01'), 8192);
    assert.equal(p('P-CALL-02'), 'single');
    assert.equal(p('P-CALL-04'), 0);
});

test('跨场景至少需要两个场景，退役的次数门槛不可读取（T-X-03）（R-X-04）', () => {
    assert.equal(p('P-X-02'), 2);
    assert.throws(() => band('P-X-02'), /不是区间参数/);
    assert.equal(meta('P-X-01').status, 'repealed');
    assert.throws(() => p('P-X-01'), /已作废/);
});

test('人格可变性覆盖 59 个活跃码位，最大偏移按稳定档固定（§8.3）（R-PER-01、附录 A 人格参数）', () => {
    const volatility = p('P-PER-01');
    const activeCodes = Array.from({ length: 60 }, (_, index) => String(index + 1).padStart(2, '0'))
        .filter(code => code !== '30');
    assert.deepEqual(Object.keys(volatility).sort(), activeCodes);
    assert.deepEqual(volatility['13'], { pos: 0.30, neg: 0.15 });
    assert.ok(Object.isFrozen(volatility['13']));
    const groups = [
        [0.15, ['26', '27', '28', '29']],
        [0.22, activeCodes.slice(0, 12)],
        [0.30, [...activeCodes.slice(13, 24), '59', '60']],
        [0.40, ['25', '56']],
        [0.45, activeCodes.filter(code => code >= '31' && code <= '41')],
        [0.60, ['42', '43']],
        [0.65, ['45', '46', '57', '58']],
        [0.85, ['44']],
        [0.80, ['47', '48', '49', '54', '55']],
        [0.90, ['50', '51', '52', '53']],
    ];
    for (const [k, codes] of groups) {
        for (const code of codes) assert.equal(volatility[code], k, `码位 ${code} 的可变性`);
    }
    assert.deepEqual(p('P-PER-03a'), { core: 8, general: 13, local: 16 });
});

test('P-INJ-01 与 P-JUDGE-02 各自独立，不得要求大小关系（R-X-19，2026-12-05 裁定）', () => {
    // 曾经这里是 assertQuotaOrder(注入 ≤ 分析)，且加载不满足即抛错 —— **那条已被否掉**：
    // 分析贵在 LLM 调用，注入贵在字符配额，两种代价互不相干；硬绑成 inject ≤ analyze
    // 会废掉"只注入不分析（沿用已有状态）"这个合法用法。
    // 本条只锁两件事：① 两个数彼此独立存在；② 谁也不得再引入数值比较。
    // 真正的约束（inject=true 的角色必须已有状态）在注入层，要读状态库，属 P9。
    assert.equal(typeof p('P-INJ-01'), 'number', '注入侧上限是个独立旋钮');
    assert.equal(typeof p('P-JUDGE-02'), 'number', '分析侧上限是另一个独立旋钮');
    // 若将来有人把数值比较写回参数层，这里会因为导出恢复而出红 —— 故意断言它不存在
    assert.equal(
        PARAM_EXPORTS.assertQuotaOrder,
        undefined,
        '不得在参数层恢复"注入上限 ≤ 分析上限"这类数值比较（§11.5.1 规则 2 已否）'
    );
});
