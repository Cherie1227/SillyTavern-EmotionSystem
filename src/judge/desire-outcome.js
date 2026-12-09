import { isExplicitRefusal, refusalIndex } from '../domain/desire/opportunity.js';
import { ownsDecision } from './desire-goal.js';

// Older judge responses supply only a citation. Confirm the refusing party
// independently of whether the attempt itself can be recorded as a failure.
export function refusalFromTarget(evidence, target, context) {
    if (!target) return false;
    const message = context.current.get(evidence.messageRef);
    const at = refusalIndex(evidence.quote);
    if (at < 0) return false;
    const prefix = message.text.slice(0, evidence.passageStart + at).split(/[。！？.!?；;\n]/u).at(-1);
    const suffix = message.text.slice(evidence.passageStart + at).match(/^[^。！？.!?；;\n]*[。！？.!?；;]?/u)[0];
    if (/[?？]|如果|假设|考虑|也许|似乎|尚未|未必|没(?:有)?|并未|从未|假装|\b(?:if|maybe|never|didn't|did not)\b/iu.test(prefix + suffix)) return false;
    return ownsDecision(target, prefix, message, context);
}

// Conditions, plans and waiting can explain what a character wants. Charging an
// outcome for them is a separate claim, including when the model calls it a step.
const boundary = /[，,。！？!?；;\n]|但是|然而|不过|却已经|\bbut\b/iu;
const prospective = /(?:准备(?=点|打|去|进|向|开|查|发|看|问|做|走|动|尝试)|刚要|正要|打算|正想|本想|想要|计划要|还在考虑|如果|假如|万一|(?<!主)要是|担心会|可能会)|\b(?:about to|prepar(?:ing|ed) to|plan(?:s|ned)? to|intends? to|might|if)\b/iu;
const pending = /(?:还|仍|尚|暂)?(?:没有|没|未|在等|等着)(?:收到|等到|给出|得到|看到|听到)?(?:.{0,4})(?:回[音应复答信]|消息|反馈|结果)|waiting (?:for|on) (?:a |the )?(?:reply|result)|no (?:response|reply) yet/iu;
const availability = [
    { state: /离线|下线|掉线|不在线|在线状态|(?:头像|名字|ID).{0,8}(?:灰(?:色)?|暗下)|\boffline\b/iu, topic: /(?:在线|离线|下线)(?:状态)?$|\b(?:online|offline)$/iu },
    { state: /缺席|不在场|还没到场|尚未到场|不在家|\babsent\b|not (?:at home|present)/iu, topic: /(?:在场|到场|缺席|在家|出席|at home|present)$/iu },
    { state: /已打烊|已关门|尚未开门|还没开门|门(?:还|仍)?锁着|\b(?:locked|closed)\b/iu, topic: /(?:开门|关门|打烊|营业|上锁|locked|open|closed)$/iu },
];
const checkState = /查(?:看|明|清)?|确认|弄清|了解|看(?:看)?|知道|核实|打听|check|find out|verify/iu;
// Look for the observed consequence in a mixed citation ("offline, but the
// profile did load"). The state alone, or a possible future consequence, is insufficient.
const effect = {
    failure: /失败|未能|没(?:有)?能|未果|被拒|拒绝|遭拒|驳回|未通过|报错|未成功|无法|不可(?:用|查看|访问)|无权|权限不足|扑了个空|碰了壁|落了空|\b(?:failed|denied|refused|rejected|could(?:n't| not)|unable|error)\b/iu,
    success: /成功|看(?:见|到|清)了?|查到|查出|得知|读到|显示出|打开了|办妥|已完成|拿到|收到了|如愿|发出(?:了)?|\b(?:succeeded|loaded|obtained|learned|received|completed)\b/iu,
    partial: /一部分|部分(?:完成|成功)|只(?:能|看到了|查到|得到|拿到)|一半|\b(?:partly|partially|only)\b/iu,
    unknown: /无法(?:确定|断定)|结果不明|未能确定|\binconclusive\b/iu,
};

function citationClauses(evidence, message) {
    // Restore a clipped “准备”“如果” before a quoted action, without promoting
    // uncited text after the quote into proof.
    const before = message.text.slice(0, evidence.passageStart).split(boundary).at(-1);
    return (before + evidence.quote).split(boundary).map(part => part.trim()).filter(Boolean);
}

function sharesGoalDetail(goal, fact) {
    const words = goal.toLowerCase().match(/[a-z]{3,}|[\p{Script=Han}]+/gu) ?? [];
    const neutral = /^(?:对方|他的|她的|自己|个人|查看|确认|是否|打算|想要|希望|目标|the|her|his|their|check)$/u;
    return words.some(word => {
        const parts = /^[a-z]/u.test(word) ? [word] : Array.from(word.slice(1), (_, i) => word.slice(i, i + 2));
        return parts.some(part => !neutral.test(part) && fact.toLowerCase().includes(part));
    });
}

function hypotheticalResult(evidence, message) {
    const before = message.text.slice(0, evidence.passageStart).split(/[。！？!?；;\n]/u).at(-1);
    const statement = (before + evidence.quote).split(/但是|然而|实际上|事实上|\bbut\b/iu).at(-1);
    return /(?:如果|假如|万一|(?<!主)要是|\bif\b)[^。！？!?；;\n]*[。！？!?；;]?\s*$/iu.test(statement);
}

export function onlyProposedAction(evidence, message) {
    const clauses = citationClauses(evidence, message);
    return clauses.length > 0 && clauses.every(clause => prospective.test(clause));
}

function reportFollowsAttempt(clause, index) {
    const lead = clause.slice(0, index).replace(/^[\s“「"']+|[\s“「"']+$/gu, '');
    return /^(?:(?:但|却|仍|只|还是|最终|结果)?(?:系统|窗口|屏幕|页面)?(?:显示|提示|返回)?(?:已|仍|却|只|仅)?)$/u.test(lead);
}

export function outcomeEvidenceIssue(outcome, message, goalName, { requireResult, attempt, previousAction } = {}) {
    if (hypotheticalResult(outcome, message)) return 'unobserved-desire-outcome';
    const clauses = citationClauses(outcome, message);
    const last = clauses.at(-1) ?? '';
    const waiting = clauses.some(clause => pending.test(clause));
    const condition = availability.find(group => clauses.some(clause => group.state.test(clause)));
    const proposed = prospective.test(last);
    // A separately named rejected request must belong to this goal even when
    // the model crops out the scene and cites only the other transaction.
    const namedFailure = outcome.status === 'failure' && clauses.some(clause =>
        /(?:申请|请求|预约|订单|交易|报名|提议|方案|计划|操作).{0,6}(?:驳回|失败|拒绝|取消|未通过)/u.test(clause));
    if (requireResult && outcome.status !== 'success') {
        const quote = outcome.quote;
        const match = effect[outcome.status].exec(outcome.status === 'failure' ? quote.replace(effect.unknown, '') : quote);
        const explicit = match || (outcome.status === 'failure' && isExplicitRefusal(quote));
        // A result can be described in the card's own words. A verified action
        // and a separate consequence sharing its concrete subject can establish it.
        const namesGoal = sharesGoalDetail(goalName, quote);
        const afterAttempt = attempt && attempt.messageRef === outcome.messageRef && attempt.passageEnd <= outcome.passageStart;
        const previousClause = message.text.slice(0, outcome.passageStart).split(/[。！？!?；;\n]/u).at(-1);
        const reply = match && reportFollowsAttempt(quote, match.index)
            && /^[\s了。.!！“”「」"'…]*$/u.test(quote.slice(match.index + match[0].length))
            && (afterAttempt || previousAction || sharesGoalDetail(goalName, previousClause));
        if (!waiting && !(namesGoal && (explicit || afterAttempt || outcome.status === 'unknown')) && !reply) {
            return 'unobserved-desire-outcome';
        }
    }
    if (!waiting && !condition && !proposed && !namedFailure) return null;
    // Checking WHETHER someone is online can succeed by seeing them offline.
    // Checking their record or wanting them to come online is a different goal.
    if (!proposed && !waiting && outcome.status === 'success' && condition?.topic.test(goalName) && checkState.test(goalName)) return null;
    const consequence = clauses.some((clause, index) => {
        if (prospective.test(clause) || pending.test(clause)) return false;
        const proof = effect[outcome.status].exec(clause);
        if (!proof || !outcome.quote.includes(proof[0])) return false;
        if (outcome.status === 'success' && effect.failure.test(clause)) return false;
        // Seeing the condition ("看到了离线标记") is still just seeing the condition.
        if (condition?.state.test(clause) && outcome.status === 'success' && /^(?:看见|看到|看清|得知)/u.test(proof[0])) {
            return false;
        }
        if (!goalName || (!condition && !waiting && !namedFailure) || sharesGoalDetail(goalName, clause)) return true;
        // A terse system result can belong to the immediately preceding attempt.
        // A named second transaction (e.g. a ticket application) cannot borrow it.
        return reportFollowsAttempt(clause, proof.index) && sharesGoalDetail(goalName, clauses[index - 1] ?? '');
    });
    if (consequence) return null;
    return waiting ? 'desire-outcome-still-pending' : 'unobserved-desire-outcome';
}
