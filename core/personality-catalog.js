// Domains retain the v0.4.4 IDs used in stored profiles and in the HEXACO chart.
// Catalogue groups organize all 58 facets. Only the original 24 belong to the six HEXACO averages.
export const PERSONALITY_DOMAINS = Object.freeze({
    H: '诚实－谦逊', E: '情绪性', X: '外向性', A: '宜人性', C: '尽责性', O: '经验开放性', D: '阴暗面',
});
export const PERSONALITY_GROUPS = Object.freeze({
    A: '基础性格', B: '阴暗倾向', C: '长期价值', D: '关系中的惯常倾向',
    E: '对情境和他人感受的判断', F: '情绪反应过程', G: '表达与调节',
});

function facets(group, domain, items) {
    return items.map(([code, id, label, meaning]) => Object.freeze({
        code, id, label, meaning, group, domain, defaultTier: code === '44' ? 'local' : 'general',
    }));
}

export const PERSONALITY_FACETS = Object.freeze([
    ...facets('A', 'H', [
        ['01', 'sincerity', '真诚', '相处时更常坦诚地表明自己的意思。'],
        ['02', 'fairness', '公平行事', '涉及自身利益时，仍倾向公平行事、遵守同样的规则。'],
        ['03', 'greedAvoidance', '淡泊名利', '对财富、排场与地位带来的优待看得较淡。'],
        ['04', 'modesty', '谦逊', '评价自己的才干、功劳或相对地位时，更愿意承认限度、如实看待他人的贡献。判断依据取自本人的自我评价。'],
    ]),
    ...facets('A', 'E', [
        ['05', 'fearfulness', '畏险', '面对人身危险时更容易感到畏惧。'],
        ['06', 'anxiety', '焦虑倾向', '面对压力或不确定后果时更容易担忧。'],
        ['07', 'dependence', '情感依赖', '遇到困难时更希望获得他人的安慰和支持。'],
        ['08', 'sentimentality', '多情善感', '更容易为离别、情感联结或他人的境遇动情。'],
    ]),
    ...facets('A', 'X', [
        ['09', 'socialSelfEsteem', '社交自尊', '在社交情境中对自己的价值、受欢迎程度有更积极的感受。'],
        ['10', 'socialBoldness', '社交胆量', '在陌生人面前主动发言、接触或出面时更自在。'],
        ['11', 'sociability', '乐群', '更喜欢与人相处和参加社交，享受共处本身。'],
        ['12', 'liveliness', '活力', '日常状态更有精神和热忱。'],
    ]),
    ...facets('A', 'A', [
        ['13', 'forgiveness', '宽恕', '受过伤害后，更倾向于逐渐放下对冒犯者的敌意。'],
        ['14', 'gentleness', '温和', '评价他人时更宽厚，较少苛责。'],
        ['15', 'flexibility', '通融', '意见有分歧时，更愿意协商或作出让步。'],
        ['16', 'patience', '耐心', '受到挑衅时更能耐住性子。'],
    ]),
    ...facets('A', 'C', [
        ['17', 'organization', '条理', '平时更习惯把时间、物品和流程安排得有条理。'],
        ['18', 'diligence', '勤勉', '对承担的事务更能持续投入，直到完成。'],
        ['19', 'perfectionism', '求精', '更重视细节、查错和成品质量。'],
        ['20', 'prudence', '审慎', '作决定前更习惯考虑后果，能暂缓冲动。'],
    ]),
    ...facets('A', 'O', [
        ['21', 'aestheticAppreciation', '审美欣赏', '更容易欣赏自然和艺术之美，并从中受到触动。'],
        ['22', 'inquisitiveness', '求知', '对新知识、新经验更感好奇。'],
        ['23', 'creativity', '创造性', '更常探索新做法，尝试独到的表达。'],
        ['24', 'unconventionality', '接纳非常规想法', '更愿意认真考虑少见的观念和生活方式。'],
    ]),
    ...facets('A', null, [
        ['25', 'altruism', '利他倾向', '有施助机会时，更愿意为他人出力或承担代价。'],
        ['56', 'emotionalResonance', '情感共鸣倾向', '察觉对方的感受后，自己的内心更容易出现与之对应的情绪变化。'],
    ]),
    ...facets('B', 'D', [
        ['26', 'callousness', '漠视他人损失', '已经知道自己的选择会使别人受损，仍一贯轻视这项损失。'],
        ['27', 'deceitfulness', '为达目的操纵他人', '为了自己的目的，更愿意有意误导、利用或操纵他人的选择。'],
        ['28', 'entitlement', '特权感', '在同样适用的规则下，更倾向认为自己理应获得优先、额外待遇或豁免。'],
        ['29', 'sadism', '以他人痛苦为乐', '更容易从他人的痛苦本身获得满足。'],
        ['30', 'vindictiveness', '报复倾向', '受到冒犯后，更倾向希望对方为此付出代价。'],
    ]),
    ...facets('C', null, [
        ['31', 'autonomy', '自主', '更看重自己做决定、独立探索的自由。'],
        ['32', 'stimulation', '刺激与新鲜', '更看重变化、挑战和新体验。'],
        ['33', 'hedonism', '享乐', '更看重生活中的愉悦与感官享受。'],
        ['34', 'achievement', '成就', '更看重凭自己的能力取得有意义的成绩。'],
        ['35', 'influence', '权力与影响', '更看重对资源、局面或他人决定的影响力。'],
        ['36', 'security', '安全', '更看重人身、生活或社会秩序的安稳。'],
        ['37', 'conformity', '遵从', '更看重克制会伤害他人或违反共同规范的行为。'],
        ['38', 'tradition', '传统', '更看重传承下来的习俗、信念或仪式。'],
        ['39', 'benevolence', '仁爱', '更看重身边人的福祉。'],
        ['40', 'universalism', '普遍关怀', '更看重广泛人群的福祉、公平共处与自然。'],
        ['41', 'belonging', '亲密与归属', '更看重被接纳、与人亲近和建立归属。'],
    ]),
    ...facets('D', null, [
        ['42', 'attachmentAnxiety', '对失去联结的担忧', '关系出现疏远或不确定时，更容易担心被抛下或不再被需要。'],
        ['43', 'intimacyAvoidance', '亲密回避', '在依靠他人或让别人亲近自己时，更容易感到不自在。'],
    ]),
    ...facets('E', null, [
        ['44', 'domainSelfEfficacy', '领域自我效能', '在指定领域，更相信自己的能力与投入足以应对问题。建档时须写明领域。'],
        ['45', 'hostileAttribution', '模糊意图下的敌意预期', '他人意图尚不明确时，更倾向把行为解释为有意针对自己。'],
        ['46', 'selfBlame', '不利结果下的自我归责', '责任仍未查明时，更习惯把不利结果归因于自己。'],
        ['57', 'toleranceOfUncertainty', '对悬而未决的耐受', '外部代价相近且允许暂缓决定时，更能自在地让多种可能保持开放。'],
        ['58', 'emotionUnderstanding', '情绪理解能力', '依据自己实际能获得的线索，更能准确理解他人的感受及其缘由。'],
    ]),
    ...facets('F', null, [
        ['47', 'emotionalReactivity', '感受易被触发的程度', '更弱的同类相关刺激就能引起内心反应。读数越高，所需刺激越弱。'],
        ['48', 'reactionAmplitude', '典型反应幅度', '同类刺激强度相近时，内心反应通常更强。'],
        ['49', 'recoverySpeed', '恢复速度', '刺激已经结束且没有新评价时，内心反应通常更快平复。'],
        ['54', 'emotionalOnsetLatency', '感受启动时延', '从知情或理解事件到内心首次有感受，间隔通常更长。'],
        ['55', 'timeToPeak', '从启动到峰值的时长', '在同一刺激、同一解释下，从内心已有感受到这一波达到峰值，通常用时更长。'],
    ]),
    ...facets('G', null, [
        ['50', 'emotionalExpression', '情绪外显', '已经有明确内心感受时，更容易让别人从自己的表达或举止中察觉。'],
        ['51', 'rumination', '反复思量', '更习惯把注意力带回仍在意的旧问题，反复加工其意义。'],
        ['52', 'reappraisal', '重新评价', '遇到新信息或新视角时，更习惯重新解释事件的意义。'],
        ['53', 'situationModification', '主动改变处境', '局面尚可改变时，更倾向主动尝试、调整安排或创造条件。'],
    ]),
]);

const byKey = new Map();
for (const facet of PERSONALITY_FACETS) {
    byKey.set(facet.id, facet);
    byKey.set(facet.code, facet);
}

export function getPersonalityFacet(value) {
    if (typeof value !== 'string' && !Number.isInteger(value)) return null;
    const key = String(value).trim();
    return byKey.get(/^\d$/.test(key) ? key.padStart(2, '0') : key) ?? null;
}
