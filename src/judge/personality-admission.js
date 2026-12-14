import { PERSONALITY_LABELS } from '../domain/personality-labels.js';

// These are evidence contrasts, never vocabulary filters or weights.
// A time facet has a description only. Do not infer a pole from silence.
const rows = [
    ['01', '主动传达的真实性', '如实说出不利事实', '明知失实仍主动误导', '沉默、礼貌省略', '27,60', '所涉代价与一贯程度'],
    ['02', '自身利益受影响时的同一规则', '吃亏也接受', '为自己改标准', '只约束别人', '28,37', '利益冲突下坚持程度'],
    ['03', '对可得名利优待的态度', '放弃可得优待', '看重并追逐', '得不到或口头标榜', '28,35', '放弃的利益与优先级'],
    ['04', '第一人称或内心独白自评局限和贡献', '承认不足与他人贡献', '自抬身价、贬低他人贡献', '自信、他评或转述', '09,44', '自评偏差与坚持程度'],
    ['05', '人身危险前的畏惧', '易畏惧', '甚少畏惧', '社交风险、只看是否行动', '06,36', '实际威胁程度和畏惧阈值'],
    ['06', '等待不确定结果时的担忧', '易担忧', '通常能安心', '坏结果已确定', '42,57', '未定风险与担忧频度'],
    ['07', '困难时主动寻求情感支持', '主动求安慰', '倾向独自消化、不求安慰', '接受别人主动帮忙', '41,43', '主动求助倾向'],
    ['08', '自己因人事景物而动情', '容易动情', '通常难被触动', '察觉别人情绪、掩饰反应', '56,21', '触动的广度与频度'],
    ['09', '社交情境的自我价值感', '自觉值得尊重', '常自觉低人一等', '独处自评、受欢迎程度', '04,10', '社交自我评价的稳定程度'],
    ['10', '面对陌生人主动出面', '自在敢出面', '常因畏怯退缩', '对熟人热络、工作要求', '11,09', '陌生场合中的自在程度'],
    ['11', '享受与人共处本身', '无事也爱相聚', '通常偏好独处', '为办事而社交、朋友少', '10,43', '无外在目的时的偏好'],
    ['12', '日常精力与热忱', '平日充沛', '平日萎靡', '一时热血或疲劳', '48', '平常水平与持续时间'],
    ['13', '遭冒犯后的真实立场', '主动放下敌意或重给机会', '希望对方付出代价', '扮演宽容、无力反击、记着', '51,16', '主动释怀或追讨意愿'],
    ['14', '评价他人时的宽厚度', '常宽厚体谅', '常苛责别人', '语调轻柔、对事严格', '15,13', '评价苛宽与适用广度'],
    ['15', '双方立场相左时的协商', '愿意让步', '坚持拒绝妥协', '没有分歧、被迫服从', '14,37', '可协商余地'],
    ['16', '受到针对性挑衅时的耐性', '能耐住性子', '易被激怒', '等待、普通不耐烦', '57,48', '挑衅强度与耐受限度'],
    ['17', '安排时间物品流程的有序性', '习惯规划归整', '经常安排混乱', '只想整理、替人做主', '18,27', '组织的细致度与范围'],
    ['18', '承担事务后的持续投入', '坚持完成', '惯于懈怠放弃', '短时用力、客观受阻', '17,19', '跨轮持续投入'],
    ['19', '对成品细节的要求', '主动查错精修', '常敷衍容错', '被迫修改、仅勤奋', '18,17', '主动复查和容错程度'],
    ['20', '冲动与决定间的权衡', '会停下考虑后果', '常不顾后果行动', '原本无冲动、被拦住', '16,57', '冲动下的克制程度'],
    ['21', '对自然艺术之美的感受', '易为美触动', '一贯难有美感共鸣', '仅因人际遭遇动情', '08', '审美触动范围和深度'],
    ['22', '为理解本身探索新知', '主动探究原理', '习惯回避求知', '只为办事查资料', '32,23', '自发探索深度'],
    ['23', '产生新方法或表达', '常独创尝试', '一贯回避独创', '复述他人做法或猎奇', '22,24', '独创程度与适用广度'],
    ['24', '对他人非常规观念的开放度', '认真考虑', '惯于先行排斥', '自己另类、照做', '23,38', '对非常规观念的容纳程度'],
    ['25', '有具体机会时出力助人', '实际承担成本', '有能力却惯常拒绝出力', '口头重视、无法施助', '39,26', '主动承担的成本'],
    ['26', '对自己造成的已知损失的漠视', '明知仍轻视', '在意并着力避免', '不知情的伤害', '25,29', '损失大小与轻视程度'],
    ['27', '为目的左右他人选择的手段', '有意利用或误导', '一贯拒用操纵手段', '保守隐私、只想影响局势', '01,35,60', '目的明确性及依赖手段程度'],
    ['28', '对本人规则豁免的主张', '自认应受优待', '主动拒绝特殊待遇', '想掌控局面、被优待', '02,35', '主张特权的范围'],
    ['29', '对他人痛苦本身的感受', '以此为乐', '一贯厌恶从中取乐', '因自己获益而高兴', '26,56', '满足来源与强度'],
    ['31', '对自主决定权的重视', '为自由舍弃利益', '宁可长期交出决定权', '亲力亲为、单纯不合作', '35,37', '选择自由时的代价'],
    ['32', '对变化和新鲜的追求', '主动求变', '偏好一成不变', '被动变化、探索知识', '22,36', '主动求变的意愿'],
    ['33', '取舍中对愉悦的重视', '优先享受', '常主动让享受靠后', '偶尔休息', '32,34', '愉悦的排序'],
    ['34', '凭自己努力取得成果的价值', '为此付出', '把个人成就看得很淡', '愿望、荣誉称号、求认可', '41,18', '为独立取得成果承担的代价'],
    ['35', '把掌握资源或影响局面当目标', '追求决策权', '主动淡化影响力', '人际支配、操纵技巧、自保手段', '27,31,36', '影响权的优先级'],
    ['36', '取舍中对安稳的重视', '为安稳放弃机会', '常主动让安全让位', '眼前害怕、不得已冒险', '05,32', '安全与机会的取舍'],
    ['37', '出于认同规范约束自己', '主动克制违规', '常把规范置后', '怕罚、要求别人守纪', '02,38', '无人监督时的自律'],
    ['38', '对习俗仪式的重视', '主动维护传承', '倾向放弃旧俗', '机械习惯、被迫遵守', '37,24', '维护传统的优先级'],
    ['39', '身边人的福祉在取舍中的位置', '长期优先照顾其利益', '冲突时一贯轻置其福祉', '偏爱、占有或实际施助本身', '25,40,41', '受益范围与价值排序'],
    ['40', '对广泛人群或自然的关切', '重视整体福祉', '明示长期漠视整体福祉', '只关心亲友', '39,25', '关怀范围与取舍'],
    ['41', '以亲密和被接纳为目标', '为融入归属而取舍', '淡看建立联结', '只想被需要或获得成就', '07,34,43', '归属的优先级'],
    ['42', '看到疏远信号后的担忧', '常担心失去关系', '通常安心有把握', '一般焦虑、已经分离', '06,07', '疏远信号强弱和担忧程度'],
    ['43', '被亲近或被依靠时的感受', '惯于不适退避', '通常自在接纳', '慢热、朋友少、单次拒触', '41,11', '亲近时的不适程度'],
    ['44', '本人对具体任务的能力预期，须标领域', '相信能办到', '怀疑自己能做到', '能力、成绩或他人的信心', '04,09', '具体领域的本人把握'],
    ['45', '他人意图未明时的解释', '倾向预期敌意', '倾向善意解读', '已知恶意', '06,58', '需多少线索便认定敌意'],
    ['46', '不利结果责任未明时的归因', '倾向先怪自己', '倾向排除自身责任', '已知过错而内疚', '45,04', '责任未明时归己程度'],
    ['47', '启动感受所需刺激', '轻微即触发', '强刺激才触发', '反应幅度、外显', '48,50', '触发阈值'],
    ['48', '相当刺激下真实反应幅度', '起伏强烈', '起伏较小', '易触发、演得激烈', '47,50', '可比刺激下的幅度'],
    ['49', '刺激结束后自然平复', '恢复较快', '恢复较慢', '被安慰、新评价或新刺激', '52,51', '自然恢复所需时长'],
    ['50', '已有真实感受时外界可辨程度', '情绪容易被看出', '通常难辨或掩住真情', '固定表情、表演内容或主动透露本身', '60,48', '可辨程度及针对的感受'],
    ['51', '注意力返回旧问题', '习惯反复思量', '通常容易放下不再想', '偶然想起、盼报复', '13,49', '反复程度与跨度'],
    ['52', '新信息下调整事件解释', '主动重新理解', '执意保留旧解释', '改口、被安抚', '49,53', '新信息带来的理解变化'],
    ['53', '局面可改时的主动尝试', '主动改变环境', '习惯被动等待', '无可选择、仅改变看法', '52,20', '主动干预程度'],
    ['54', '从刺激到最初感受', '描述何时开始', '不定正负', '只有达到峰值的时刻', '55,47', '原文时延描述，无分值'],
    ['55', '从感受开始到峰值', '描述何时达到峰值', '不定正负', '只有刺激至启动的时长', '54,48', '原文时长描述，无分值'],
    ['56', '察觉他人感受后的对应体验', '易产生相应情绪', '即使理解也鲜少共鸣', '仅识别或自己动情', '58,08', '他人情感引发的响应'],
    ['57', '代价相近且能等待时容忍未决', '愿保持开放', '急于求定', '被迫等待、受挑衅', '16,06', '允许悬而未决的程度'],
    ['58', '凭可得线索读懂他人感受', '通常读准', '常误解可用线索', '碰巧猜中、仅共鸣', '56,45', '有据判读的稳定性'],
    ['59', '对明确承诺的履行', '能履行且守约', '有能力却惯常失约', '模糊意向、客观无力', '18,01', '承诺成本和履行稳定性'],
    ['60', '对可不说的私人内容主动披露', '自愿告知', '主动保留不愿说', '被追问后承认、博取同情、表情克制', '50,01,27', '主动公开的意愿与范围'],
];

export const ADMISSION_RULES = Object.freeze(Object.fromEntries(rows.map(
    ([code, definition, high, low, exclude, compare, degree]) => [code, Object.freeze({
        definition, high, low, exclude, compare: Object.freeze(compare.split(',')), degree,
    })],
)));

export const usesAdmission = frame => frame.personalityAdmissionVersion === 1
    && frame.personalityEvidenceVersion === 1 && frame.personalityConditionVersion === 1
    && frame.personalityAnchorValueVersion >= 3 && frame.initializePersonality === true;

export function admissionCatalog(allowed) {
    return Object.fromEntries(Object.entries(ADMISSION_RULES).filter(([code])=>!allowed || allowed.has(code))
        .map(([code, rule])=>{
            const {definition,high,low,exclude}=rule;
            const poles = code === '54' || code === '55' ? high+'，只描述' : '高 '+high+'，低 '+low;
            return [code, PERSONALITY_LABELS[code]+' · '+definition+'。'+poles+'。仅凭'+exclude+'不足。'];
        }));
}

// A lead names a possible facet, never a direction, score, replacement or vote.
// Only send the fixed labels for gaps and the original, re-bound material.
export const GAPS = Object.freeze({
    meaning:'辨别相邻解释，分别查正反两端',
    motive:'查目的与手段，不能补造动机',
    pattern:'核实稳定性或独立事件',
    owner:'核实角色、发言人和玩家身份',
    scope:'核定对象、场合、例外与时段',
    unchecked:'本维尚未检查',
    excluded:'原文不能区分或不支持本维',
});

export const LEAD_GUIDE = [
    '每条事实先按不同谓词找可能的维度，再分开判定。一个解释成立不代表其余事实已查完。目录的两端都需直接依据，缺一端不能推另一端。',
    '有独立判据才给 readings。对仍有具体线索、但缺条件的维度，在对应 fact 另写 leads:[{code,gap}]，无需重复引句。gap 用 meaning(含义)、motive(动机)、pattern(常态)、owner(归属)、scope(范围)、unchecked(未核)或 excluded(已排除)。同一事实同维只选一种结果。没有具体关联不列。leads 禁止打分。',
    '逐条核实可见的真正感受、表达手段与本人是否愿意披露，不互推。表演的表象本身不证明人格。若作者另有明示的长期掩饰行为，则以其真实感受及惯常掩饰为独立事实，保留感受原词。取舍中照顾谁、实际付出了什么、本人想得到什么，按明写的各个目标分别核。仅有偏爱或能力不足以推出价值排序。',
    '范围只取管辖本条事实的条件。同一事实多维须逐项给能区分本维的 proofQuote。仅有方向不定程度，重复引文不增强程度。'
].join(' ');

export function leadTask(code,gap,allowed) {
    const rule=ADMISSION_RULES[code];
    if (!Object.hasOwn(ADMISSION_RULES,code) || !Object.hasOwn(GAPS,gap) || gap==='excluded' || !allowed?.includes(code)) return;
    return {
        check:GAPS[gap],compare:rule.compare.filter(c=>allowed.includes(c)),
        degree:rule.degree,
    };
}

// The phase-one backlog is authoritative until the same actor, evidence
// location and facet have an explicit answer, not just checked:"all".
export function mergeLeadReview(target, repair) {
    const key = ({pointer:p,code})=>JSON.stringify([p.materialIndex,p.messageIndex,p.fingerprint,p.offset,p.length,code]);
    const map = new Map();
    for (const phase of [target,repair]) {
        const stage = new Map();
        for (const item of phase.leads??[]) {
            const id=key(item);
            const previous=stage.get(id);
            if (previous && previous.gap!==item.gap) {
                // Two contradictory states in the same pass cannot close a gap.
                stage.set(id,{...previous,gap:'unchecked'});
            } else stage.set(id,item);
        }
        for (const [id,item] of stage) {
            if (map.get(id)?.gap!=='proved') map.set(id,item);
        }
    }
    target.leads=[...map.values()];
    for (const item of target.leads) {
        if (item.gap==='excluded' || item.gap==='proved') continue;
        for (const name of ['conditions',item.pointer.materialIndex===undefined?'story':'card']) {
            target.checks[name]=(target.checks[name]??[]).filter(code=>code!==item.code);
        }
    }
}

export function unresolvedLeadCodes(review) {
    return new Set((review?.leads??[]).filter(r=>r.gap!=='excluded' && r.gap!=='proved').map(r=>r.code));
}

// Diagnostic counts are distinct from accepted anchors and have no scoring path.
export function intakeProgress(section) {
    return (section?.characters??[]).filter(r=>r.factReview?.work).map(r=>{
        const {sources,work,auditWork,leads}=r.factReview;
        return {
            characterId:r.characterId,card:sources.card.state,story:sources.story.state,
            facts:work.length, unassigned:work.filter(f=>!f.admitted.length && f.state==='pending').length,
            reviewedFacts:auditWork?.length??0, pending:[...unresolvedLeadCodes({leads})],
            excluded:[...new Set(leads.filter(l=>l.gap==='excluded').map(l=>l.code))],
            admitted:[...new Set((r.anchors??[]).map(a=>a.code))],
        };
    });
}
