/**
 * 运行参数及其默认值。来源见四模块实现规范 v2 附录 A 与 §14.1。
 *
 * 铁律：
 * 1. 规范裁定变更时同步本文件及测试。专题的权威源见附录 A.0。
 * 2. 本文件不得从任何其他模块导入。它是叶子，不是中间层。
 * 3. 本文件不得在运行时被写入。所有导出均为冻结值。
 * 4. 读取用 `p(id)`，不得解构 `PARAMS` 后到处传裸对象 —— 那样会绕过"取不存在的 ID 必须抛错"的守卫。
 *
 * 状态（沿用附录 A 图例）：
 *   prototyped     🟢 数值由结构推导或实测反证
 *   decided        🟡 设计定案，尚未经长线数据回归
 *   uncalibrated   🔴 设计值，需真实数据回归后定
 *   pending        表体尚未落地（附录指向正文某表），读取即抛错
 *   repealed       ⚫ 已作废，读取即抛错
 *
 * 量表类型（R-NUM-07）：单极量钳 [0,100]，双极量钳 [-100,100]。
 * 本文件中 band 的符号范围即该字段的量表类型，不要在别处重复标注。
 */

/** 区间参数：闭区间 [lo, hi]，lo <= hi（R-NUM-01） */
const B = (lo, hi) => Object.freeze([lo, hi]);
/** 分档表：按 x 落在哪一段选用对应 band，段上界为 max（含） */
const tier = (...rows) =>
  Object.freeze(rows.map(([max, band]) => Object.freeze({ max, band })));
const EMOTION_HALF_LIVES = Object.freeze([60, 180, 480, 1440, 4320]);

// §8.3：人格维度用两位字符串作码位，13 按净票方向取值，30 已退役。
const PERSONALITY_VOLATILITY = Object.freeze({
    '26': 0.15, '27': 0.15, '28': 0.15, '29': 0.15,
    '01': 0.22, '02': 0.22, '03': 0.22, '04': 0.22, '05': 0.22, '06': 0.22,
    '07': 0.22, '08': 0.22, '09': 0.22, '10': 0.22, '11': 0.22, '12': 0.22,
    '13': Object.freeze({ pos: 0.30, neg: 0.15 }),
    '14': 0.30, '15': 0.30, '16': 0.30, '17': 0.30, '18': 0.30, '19': 0.30,
    '20': 0.30, '21': 0.30, '22': 0.30, '23': 0.30, '24': 0.30, '59': 0.30, '60': 0.30,
    '25': 0.40, '56': 0.40,
    '31': 0.45, '32': 0.45, '33': 0.45, '34': 0.45, '35': 0.45, '36': 0.45,
    '37': 0.45, '38': 0.45, '39': 0.45, '40': 0.45, '41': 0.45,
    '42': 0.60, '43': 0.60,
    '45': 0.65, '46': 0.65, '57': 0.65, '58': 0.65,
    '44': 0.85,
    '47': 0.80, '48': 0.80, '49': 0.80, '54': 0.80, '55': 0.80,
    '50': 0.90, '51': 0.90, '52': 0.90, '53': 0.90,
});

const DEFS = {
    // ── A.1 全局 ──────────────────────────────────────────────
    'P-JUDGE-01': [null, 'repealed', '实际调用次数由授权名单、模式和侦察结果决定（A7）'],
    // 分析侧上限。与注入侧 P-INJ-01 各自独立，不要求大小关系（§11.5.1 规则 2/3）
    'P-JUDGE-02': [3, 'decided', '分析角色上限（每轮参与判定的角色数）'],
    'P-CALL-01': [8192, 'decided', '单次判定输出 token 上限'],
    'P-CALL-02': ['single', 'decided', '判定模式（single 或 two-stage）'],
    'P-CALL-04': [0, 'decided', '判定 API 超时毫秒，0 表示由用户取消'],
    'P-STOR-01': [100, 'decided', '存档热窗口与归档分段间隔上限（楼）'],
    'P-INP-01': [12, 'uncalibrated', '判定语境窗（楼），输入层规范 §七.2'],
    'P-INP-02': [2, 'decided', '酒馆注入深度，输入层规范 §七.1'],

    // ── A.2 时间 ──────────────────────────────────────────────
    // H = 情绪最高档半衰期。H 变了整套阈值跟着变（R-CLK-06）
    'P-SPAN-01': [EMOTION_HALF_LIVES.at(-1), 'decided', 'H：跨度分级基准（分钟），取情绪最高档'],
    // 结构比例，非手感参数。改动会让 4.2 的实测回代全部失效
    'P-SPAN-02': [8, 'prototyped', 'SPAN_SPLIT：continuous 上界 = H / 本值'],

    // ── A.3 情绪 ──────────────────────────────────────────────
    // 档内位置 k = strength/100。随 root.value 递减 —— 越满涨幅越小，这是唯一的负反馈（R-EMO-05）
    // 方向不要按"反向"两个字猜：P-EMO-02 也是递减，两表同向递减、语义相反（Y6 已裁，见 §5.2.3）
    'P-EMO-01': [
        Object.freeze([B(1.4, 1.6), B(1.1, 1.3), B(0.9, 1.1), B(0.7, 0.9), B(0.5, 0.7)]),
        'prototyped',
        'growth 五档（按 root.value 递减）'
    ],
    // 值越高越难被安抚
    'P-EMO-02': [
        Object.freeze([B(1.4, 1.6), B(1.15, 1.35), B(0.9, 1.1), B(0.65, 0.85), B(0.3, 0.5)]),
        'prototyped',
        'repair 五档（与 growth 同向递减、语义相反）'
    ],
    // 五档的半衰期是离散分钟数。需要区间的消费端可用相同端点适配。
    'P-EMO-03': [
        EMOTION_HALF_LIVES,
        'decided',
        '半衰期五档（分钟）'
    ],
    'P-EMO-04': [null, 'repealed', 'PAD 半衰期已迁至 P-VITAL-12'],
    'P-EMO-05': [null, 'repealed', 'PAD 注入阈值已迁至 P-VITAL-13'],
    'P-EMO-06': [1.0, 'decided', 'relevance 缺省（亲历 1.0，旁观 0.5）'],
    // resolved=false 时衰减的 floor，取 at(band, 0.5)
    'P-EMO-07': [B(8, 15), 'uncalibrated', '未解决地板'],
    'P-EMO-08': [B(0.5, 0.7), 'uncalibrated', 'aftershock 连续同源系数'],
    'P-EMO-09': [B(30, 90), 'uncalibrated', 'aftershock 时间窗（分钟），超过视为新事件 → 系数 1'],
    // 必须有，否则大 Δ 的跨档结转会卡死
    'P-EMO-10': [5, 'decided', 'decay 最大迭代次数'],
    // 100 保留给"单源打满"的语义极端（R-EMO-10）
    'P-EMO-11': [99.99, 'decided', 'noisy-OR 上限'],
    'P-EMO-12': [B(0.9, 1.1), 'decided', '恢复倾向对情绪实际半衰期的乘子'],
    'P-EMO-13': [B(0.9, 1.1), 'decided', '易感性与反应幅度合成后的增长乘子'],
    'P-EMO-14': [B(0.9, 1.1), 'decided', '有据重新评价的修复乘子'],
    'P-EMO-15': [B(0.9, 1.1), 'decided', '有据共鸣的刺激乘子'],

    // 实时状态专规 §六，负荷参数沿用其列明的负荷规则
    'P-VITAL-12': [
        tier([20, B(60, 120)], [50, B(120, 240)], [80, B(240, 480)], [100, B(480, 960)]),
        'prototyped',
        'PAD 半衰期四档（分钟），按原始坐标绝对值分档'
    ],
    'P-VITAL-13': [0.2, 'decided', 'PAD 注入阈值，原始坐标除以 100 后比较'],
    'P-LOAD-07': [30, 'decided', '负荷注入阈值（原始量表），非零变化另行放行'],
    'P-LOAD-03': [B(8, 15), 'prototyped', '压力源结束后的压力回落'],
    'P-LOAD-04': [B(40, 60), 'prototyped', '完成睡眠后的压力回落'],
    'P-LOAD-05': [B(3, 5), 'prototyped', '场景结束后的疲劳回落'],
    'P-LOAD-06': [B(70, 100), 'prototyped', '完成睡眠后的疲劳回落'],
    'P-LOAD-10': [true, 'decided', '心理压力与疲劳的计算开关'],

    // ── A.4 欲望 ──────────────────────────────────────────────
    'P-DES-01': [2, 'decided', '平方压缩指数：activation = relevance × (strength/100)^2'],
    // 判在净效应上且只判这一处。无阻力时约对应单根 strength≈50；有阻力时该换算失效
    'P-DES-02': [0.25, 'decided', 'activation 门槛'],
    'P-DES-03': [B(20, 60), 'uncalibrated', 'drive 的 ratio scale 区间'],
    'P-DES-04': [
        tier([20, B(0, 15)], [40, B(15, 35)], [70, B(35, 60)], [100, B(60, 85)]),
        'uncalibrated',
        'baseUrgency 按 drive 分档'
    ],
    'P-DES-05': [0, 'decided', 'readiness 缺省（缺失按 0，不产生冲动）'],
    // > 0。归零等于"欲望不再驱动任何行为"
    'P-DES-06': [B(5, 15), 'uncalibrated', 'urgency 地板'],
    // 方向与情绪相反：越急撑得越久
    'P-DES-07': [
        tier([20, B(30, 60)], [50, B(60, 120)], [80, B(120, 240)], [100, B(240, 480)]),
        'prototyped',
        'urgency 半衰期四档（分钟）'
    ],
    'P-DES-08': [5, 'decided', 'decay 最大迭代次数'],
    // -1 格：resist = max(neg) × at(本区间,0.5)。只影响 activation 派生的量，不影响 drive。
    // 区间必须对称于 0.5；上界须 < 1（≥1 时弱阻力能全额抹掉强推力，activation 系统性塌到 0）
    'P-DES-09': [B(0.3, 0.7), 'uncalibrated', '情绪→欲望负推力系数'],
    // 只按单次 activation 定初值，不设次数/轮次门槛（R-DES-12）
    'P-DES-13': [B(20, 45), 'uncalibrated', '情绪建立欲望时 drive 初值，取 at(band, activation)'],

    // ── A.5 行动链路 ──────────────────────────────────────────
    'P-ACT-01a': [80, 'decided', 'now 阈值：urgency > 此值 → now'],
    'P-ACT-01b': [60, 'decided', 'scene 阈值'],
    'P-ACT-01c': [30, 'decided', 'next 阈值'],
    'P-ACT-02': [80, 'decided', 'impulse 阈值：impulse > 此值 → impulse 档'],
    'P-ACT-03': [10, 'decided', 'inactive 门槛：drive < 此值 → 不注入'],
    'P-ACT-10': [B(8, 18), 'uncalibrated', 'acted 的 urgency 降幅'],
    'P-ACT-11': [B(3, 8), 'uncalibrated', 'restrained 的 urgency 降幅（比 acted 小）'],
    'P-ACT-12': [B(5, 12), 'uncalibrated', 'restrained 的 frustration 升幅（克制必有代价）'],
    'P-ACT-13': [B(5, 12), 'uncalibrated', 'deferred 的 urgency 降幅'],
    'P-ACT-14': [B(2, 5), 'uncalibrated', 'deferred 的 frustration 升幅（比克制轻）'],
    'P-ACT-15': [B(10, 20), 'uncalibrated', '失败时 frustration 升幅'],
    'P-ACT-16': [B(5, 15), 'uncalibrated', '失败时 urgency 升幅（必须 > 0：越挫越急）'],
    'P-ACT-17': [B(3, 8), 'uncalibrated', '未达成时 frustration 升幅'],
    'P-ACT-18': [B(1, 3), 'uncalibrated', '行动的情绪反馈幅度（很小：做了 ≠ 成了）'],
    // 第二段（success/failure），§7.4.2 原文"明显正向/负向"。**不得与 P-ACT-18 共用**：
    // 一个是"做了"、一个是"成了/没成"，量级差一个数量级（R-ACT-07 与 T-ACT-29 锁死）
    'P-ACT-19': [B(6, 12), 'uncalibrated', '后果的情绪反馈幅度'],
    'P-ACT-20': [B(15, 30), 'uncalibrated', '对方回应的 Δvalue 门槛（降到 0 会让 waiting 档消失）'],
    // 只控制注入候选，不动任何数值（R-ACT-16）
    'P-ACT-21': [3, 'uncalibrated', '转 dormant 的连续无证据轮数'],

    // ── A.6 人格 ──────────────────────────────────────────────
    'P-PER-01': [PERSONALITY_VOLATILITY, 'decided', 'volatility 十档，59 个活跃码位'],
    // 档内 k = volatility
    'P-PER-02': [
        Object.freeze({ core: B(1, 2), general: B(2, 3), local: B(2, 4) }),
        'prototyped',
        'step 三档（按 stability），单位与 maxOffset 同量纲'
    ],
    // 相对 baseline 的最大偏离
    'P-PER-03a': [
        Object.freeze({ core: 8, general: 13, local: 16 }),
        'decided',
        'maxOffset 只由稳定档决定'
    ],
    // 档内位置用 1 − volatility（R-NUM-02）。写成 k 会得到"越易变门槛越高"的自相矛盾
    'P-PER-04': [
        Object.freeze({
            core: Object.freeze({ windowDays: B(30, 60), minNet: B(4, 5), minContexts: B(3, 4) }),
            general: Object.freeze({ windowDays: B(7, 21), minNet: B(3, 4), minContexts: B(2, 3) }),
            local: Object.freeze({ windowDays: B(1, 7), minNet: B(2, 3), minContexts: B(1, 2) })
        }),
        'prototyped',
        'windowDays / minNet / minContexts 三档'
    ],
    'P-PER-10': [1.0, 'decided', "baselineSource='card' 权重（卡内明文）"],
    // 唯一保留的产出方式折扣，理由是因果环不是可信度（R-PER-04）
    'P-PER-11': [0.15, 'decided', "baselineSource='story' 权重，不得作为关系速度依据"],
    // 等同 card（R-PER-10）。下游不得读取数值的产出方式
    'P-PER-12': [1.0, 'decided', "baselineSource='unknown' 权重"],
    'P-PER-13': [null, 'repealed', '作废：unknown 的 baseline 由兜底 level 算出，不再锁 50'],
    // baseline = 50 + 8 × level，结果 ∈ [10,90]（R-PER-02）
    'P-PER-14': [8, 'decided', 'level → baseline 步长'],

    // ── A.7 关系 ──────────────────────────────────────────────
    'P-REL-01a': [
        Object.freeze([B(-20, 10), B(10, 35), B(35, 60), B(60, 85), B(85, 100)]),
        'prototyped',
        '双极字段起始区间（5 阶段）：liking / trust / respect'
    ],
    // resentment 不适用（恒 0，R-REL-11）
    'P-REL-01b': [
        Object.freeze([B(0, 20), B(20, 40), B(40, 60), B(60, 80), B(80, 100)]),
        'prototyped',
        '单极字段起始区间（5 阶段）：attachment / tension'
    ],
    // 只改形状，不改天花板
    'P-REL-02': [
        Object.freeze({ light: B(2, 5), meaningful: B(8, 15), major: B(20, 35), decisive: B(45, 60) }),
        'prototyped',
        '步长 b 四档'
    ],
    // 唯一能封顶的量。light/meaningful 上界必须 < 5（T-REL-04）
    'P-REL-03': [
        Object.freeze({ light: B(0.3, 0.8), meaningful: B(1.2, 2.5), major: B(3.5, 6), decisive: B(8, 14) }),
        'prototyped',
        '单次上限 maxDelta 四档'
    ],
    // 上界 ≤ 0.6 是硬约束（需求②）
    'P-REL-04': [
        Object.freeze({ step: B(0.5, 1.0), maxDelta: B(0.3, 0.6) }),
        'prototyped',
        '日常事件走廊'
    ],
    // 区间须对称于 0.25，否则 at 中点漂移让既有断言变红
    'P-REL-05a': [B(0.2, 0.3), 'decided', 'speed 中 baseline 权重，at(…,0.5)=0.25'],
    // 须对称于 0.15
    'P-REL-05b': [B(0.1, 0.2), 'decided', 'speed 中 offset 权重，at(…,0.5)=0.15'],
    // 按间隔分钟，不按次数（R-REL-05）
    'P-REL-06': [
        Object.freeze({ le180m: B(0.25, 0.5), le3d: B(0.5, 0.75), le7d: B(0.75, 1), gt7d: 1 }),
        'prototyped',
        'novelty 四档'
    ],
    // 只在 epoch 用（R-REL-06）。单位为剧情日
    'P-REL-07': [
        Object.freeze([B(1.5, 4.5), B(1.5, 4.5), B(10, 18), B(45, 75), B(140, 220)]),
        'prototyped',
        '回落半衰期五档（剧情日）'
    ],
    'P-REL-08': [5, 'decided', 'decay 最大迭代次数'],
    // 久别后的回落目标，不是 0（R-REL-07）。阶段 0 为负值，不得当单极字段 floor
    // 五段必须无缝铺满 [-20,40]：宽度 15/10/10/15/10 合计 60 = 跨度，每段下界 = 前段上界
    // 阶段 4 曾误写 [20,40]（与阶段 3 重叠 10、总宽 70 > 60），T-REL-09 会拦
    'P-REL-09': [
        Object.freeze([B(-20, -5), B(-5, 5), B(5, 15), B(15, 30), B(30, 40)]),
        'prototyped',
        'separationTarget 五档'
    ],
    // 诊断计数开关：suppressedByCap / suppressedByNovelty / byGrade 必须记录，否则无法调参
    'P-REL-10': [true, 'decided', '诊断计数开关'],
    // at(…,0.5)=1.0。下界 > 0（负 speed = 反向变化），上界 < 2（否则架空 P-REL-03）
    'P-REL-11': [B(0.65, 1.35), 'prototyped', 'speed 钳位区间'],

    // ── A.8 注入 ──────────────────────────────────────────────
    // 超出按关系强度排序
    'P-INJ-01': [3, 'decided', '最多角色数'],
    'P-INJ-02': [4, 'decided', '最多情绪数（按 value 降序）'],
    'P-INJ-03': [3, 'decided', '每主体对当前 user 的最多关系字段（按绝对值降序）'],
    // 强制项可超过常规槽数，另有一个满足资格的背景槽（§11.5）
    'P-INJ-04': [Object.freeze({ value: 2 }), 'decided', '每个角色的常规欲望注入条数默认上限'],
    // 只注"显著偏离基线"的
    'P-INJ-05': [3, 'decided', '最多人格维度'],
    // 超出整节点丢弃，不截断（R-INJ-06）
    'P-INJ-06': [40, 'decided', '<cause> 最大字数'],
    'P-INJ-07': [20, 'decided', '<desire type> 最大字数'],
    'P-INJ-08': [30, 'decided', '<last_action> 最大字数'],
    'P-INJ-09': [1200, 'decided', '所有角色状态的默认字符预算（超出按六层排序键裁剪）'],
    // 情绪侧唯一权威定义，A.3 不重复定义
    'P-INJ-10': [10, 'decided', '情绪注入最小 value（低于此整个 <emotion> 不注入）'],
    'P-INJ-11': [10, 'decided', '欲望注入最小 urgency'],
    'P-INJ-12': [30, 'decided', 'frustration 注入阈值'],
    'P-INJ-13': [null, 'repealed', 'PAD 注入阈值已迁至 P-VITAL-13'],
    // 档 7 是单点 =100（R-INJ-04）
    'P-INJ-14': [Object.freeze([100, 80, 60, 30, 10, 0]), 'decided', '七档边界'],
    'P-INJ-15': [Object.freeze([60, 20, -20, -60]), 'decided', '双极五档边界'],
    // 档 1 是单点 =0（R-INJ-11）
    'P-INJ-16': [Object.freeze([80, 50, 20, 0]), 'decided', '单极五档边界'],
    // 默认关；inject=true 而 enabled=false 属配置非法
    'P-INJ-17': [false, 'decided', '作者玩法注入开关（ledger.inject）'],
    // 超出整段丢弃。独立于 P-INJ-09。<ledger_hint> 字数计入此项
    'P-INJ-18': [200, 'decided', '<author_game> 默认字符预算'],
    'P-INJ-19': [1300, 'decided', '读法层正文默认字符预算，独立于角色树'],
    'P-INJ-20': [true, 'decided', '情绪注入默认开关'],
    'P-INJ-21': [true, 'decided', '欲望注入默认开关'],
    'P-INJ-22': [true, 'decided', '关系注入默认开关'],
    'P-INJ-23': [true, 'decided', '人格注入默认开关'],
    'P-INJ-24': [400, 'decided', '单角色默认字符预算'],
    'P-INJ-26': [true, 'decided', '实时状态注入默认开关'],

    // ── A.9 跨模块 ────────────────────────────────────────────
    'P-X-01': [null, 'repealed', 'T1 跨场景候选取消次数门槛'],
    'P-X-02': [2, 'uncalibrated', '跨场景的最低有效场景数，固定为 2'],
    // 只影响 floor，不加到 value 上
    'P-X-10': [B(3, 8), 'uncalibrated', '关系→情绪基线幅度'],
    // 必须与 P-X-10 分开，共用一个参数会让"调人格"连带改变关系基线。三处地板按 max 合并（R-X-16）
    'P-X-11': [B(3, 8), 'uncalibrated', '人格→情绪基线幅度（E-PER-EMO）'],
    // 只进注入排序，不进任何状态字段
    'P-X-12': [B(0.15, 0.3), 'uncalibrated', '人格→欲望排序权重幅度（rankWeight）'],
    // E3 人格→欲望的族权重（B.16.2）。九个名义值都满足"区间中点 = 名义值"（A4）。
    // **区间不可独立调**：起作用的是每族合计（趋近 0.15 / 权力 0.10 / 回避 0.05 / 黑暗 0.03），
    // 每族合计必须 ≤ [P-X-12].hi，否则人格能单方面压过 urgency（T-X-31）。
    // 跨族不相加 —— 早期"九项总和 === 0.30"是假约束，已作废（见附录 A.9 末段）。
    'P-X-13': [B(0.06, 0.1), 'uncalibrated', 'E3 趋近族 · 41 亲密与归属 权重'],
    'P-X-14': [B(0.03, 0.05), 'uncalibrated', 'E3 趋近族 · 32 刺激与新鲜 权重'],
    'P-X-15': [B(0.02, 0.04), 'uncalibrated', 'E3 趋近族 · 39 仁爱 权重'],
    'P-X-16': [B(0.05, 0.07), 'uncalibrated', 'E3 权力族 · 35 权力与影响 权重（唯一有 v2 原文依据的一维）'],
    // 与 P-X-19 必须分开：同一维对不同族权重不同，共用会让"调安全感"把两族一起推
    'P-X-17': [B(0.01, 0.03), 'uncalibrated', 'E3 权力族 · 36 安全 权重'],
    'P-X-18': [B(0.01, 0.03), 'uncalibrated', 'E3 权力族 · 31 自主 权重'],
    'P-X-19': [B(0.02, 0.04), 'uncalibrated', 'E3 回避族 · 36 安全 权重'],
    'P-X-20': [B(0.01, 0.03), 'uncalibrated', 'E3 回避族 · 38 传统 权重'],
    // 本表最小档：这条边近乎同义，只负责"差不多急时往前挪"，不制造紧迫（B.16.2b）
    'P-X-21': [B(0.02, 0.04), 'uncalibrated', 'E3 黑暗族 · 29 以他人痛苦为乐 权重'],

    // ── A.10 外部账本（作者自定义玩法） ────────────────────────
    // 这六项都不影响四模块任何计算。若改它们后某个数值变了，说明账本被接进计算路径（R-X-10）
    'P-LED-01': [4, 'decided', '最多账本数（超出按作者定义顺序截取，不做价值排序）'],
    'P-LED-02': [60, 'decided', 'behavior 最大字数（超出整节点丢弃）'],
    'P-LED-03': [8, 'decided', '单账本阶段数上限'],
    'P-LED-04': [80, 'decided', 'hint 最大字数（与 behavior 共用 P-INJ-18 的预算）']
};

const ID_PATTERN = /^P-[A-Z]+-[0-9]{2}[a-z]?$/;

const byId = new Map();
for (const [id, [value, status, note]] of Object.entries(DEFS)) {
    if (!ID_PATTERN.test(id)) {
        throw new Error(`参数编号格式非法：${id}`);
    }
    if (status === 'pending' || status === 'repealed') {
        if (value !== null) {
            throw new Error(`${id} 标记为 ${status}，但给了值；作废项与待落地项都不得带值`);
        }
    } else if (value === null || value === undefined) {
        throw new Error(`${id} 缺少值`);
    }
    byId.set(id, Object.freeze({ id, value, status, note }));
}

if (byId.size !== Object.keys(DEFS).length) {
    throw new Error('参数表存在重复编号');
}

// ⚠️ 这里曾经有一条 `assertQuotaOrder`：要求 `P-INJ-01 <= P-JUDGE-02`，加载时不满足即抛错。
// 该约束**已被设计侧否定**（2026-12-05 02:31，§11.5.1 规则 2）：注入侧与分析侧的上限
// **各自独立、不要求大小关系**——分析贵在 LLM 调用，注入贵在字符配额，两种代价互不相干；
// 硬绑成「注入 ≤ 分析」会废掉「只注入不分析（沿用已有状态）」这个合法用法。
// 原话：「这一条就是它与"注入名单 ⊆ 分析名单"的唯一区别——后者是错的」。
//
// 真正要校验的是「inject=true 的角色必须已有状态（至少被判定过一次）」，
// 它要读状态库，**不属于参数层**，属注入层的参与名单校验（P9）。
// 不要把这条改写成任何形式的**数值比较**放回来：那正是被否掉的那条。

/** 全部参数编号，按字典序。用于追溯矩阵与"是否漏实现"的机器核对。 */
export const PARAM_IDS = Object.freeze([...byId.keys()].sort());
export const PARAM_COUNT = PARAM_IDS.length;

/**
 * 按编号取参数**元数据**（不读值、不判状态）。
 *
 * 存在的理由：`def()` 对作废项与待落地项抛错，这是对的 —— 谁读谁就是 bug。
 * 但"枚举全表"是合法需求（追溯矩阵、附录对账、UI 列出已作废项）。
 * 若这类工具也走 `def()`，它们只能写 try/catch 把异常吞掉，结果是**静默跳过**：
 * 对账脚本报"状态不一致 0"，而那两条根本没被比较过。
 *
 * 所以把"读元数据"与"读值"分成两个入口：本函数只管编号是否存在。
 * 读值时仍然必须走 `def()` / `p()` / `band()`，那里才拦作废与待落地。
 */
export function meta(id) {
    const hit = byId.get(id);
    if (!hit) throw new Error(`未定义的参数编号：${id}`);
    return hit;
}

/**
 * 按编号取参数定义。未知编号、作废项、待落地项**一律抛错**，不返回 undefined。
 * 理由：返回 undefined 会把"参数拼错了"变成下游的 NaN，NaN 又会一路飘到钳制里，
 * 最后表现为"数值不动"这种最难查的症状。
 */
export function def(id) {
    const hit = meta(id);
    if (hit.status === 'repealed') {
        throw new Error(`${id} 已作废（${hit.note}）`);
    }
    if (hit.status === 'pending') {
        throw new Error(`${id} 的表体尚未落地（${hit.note}）`);
    }
    return hit;
}

/** 按编号取值。语义同 `def(id).value`。 */
export function p(id) {
    return def(id).value;
}

/** 按编号取区间并断言它是区间。防止把标量当区间传进 at() 得到 NaN。 */
export function band(id) {
    const { value } = def(id);
    if (!Array.isArray(value) || value.length !== 2 || !value.every(Number.isFinite) || value[0] > value[1]) {
        throw new Error(`${id} 不是区间参数（[lo, hi]）`);
    }
    return value;
}

/** 按编号取分档表（[{max, band}]）。 */
export function table(id) {
    const { value } = def(id);
    if (!Array.isArray(value) || value.some((row) => !row || !Array.isArray(row.band))) {
        throw new Error(`${id} 不是分档表（[{max, band}]）`);
    }
    return value;
}

export default Object.freeze({ PARAM_IDS, PARAM_COUNT, meta, def, p, band, table });
