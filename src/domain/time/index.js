import { p } from '../params/index.js';

/**
 * 时间子系统：三道闸 + 跨度分级 + Δ 计算（规范第四章）
 *
 * 为什么这一章要排在最前面：情绪、欲望、关系的回落、人格的门槛，**全部**依赖时间。
 * 时间错了，四模块都错。
 *
 * 公理 A3：时间必须是分级剧情分钟，**不得**用「轮」当单位。
 * 所以本文件里没有任何函数接受 turn / round 这类参数。
 */

/** 单极：月份天数。闰年判定必须自己算，不得用 Date（会静默进位，R-CLK-02）。 */
const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export function daysInMonth(year, month) {
    if (month === 2) {
        const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
        return leap ? 29 : 28;
    }
    return DAYS[month - 1];
}

/**
 * 日期合法性严格校验（R-CLK-02）。
 * 必须拒绝：2 月 30 日、平年 2 月 29 日、13 月、24:00、25:60。
 * 年份范围 [1900, 2200]：防 OCR 错误成 20026。
 *
 * 返回 false 表示不合法 —— 不抛错，因为正文里可能只是叙述句碰巧像时间，那不是异常，是常态。
 */
export function validTime({ year, month, day, hour, minute }) {
    if (![year, month, day, hour, minute].every((v) => Number.isInteger(v))) return false;
    if (year < 1900 || year > 2200) return false;
    if (month < 1 || month > 12) return false;
    if (day < 1 || day > daysInMonth(year, month)) return false;
    if (hour < 0 || hour > 23) return false;
    if (minute < 0 || minute > 59) return false;
    return true;
}

/**
 * 转绝对分钟数。**只保证单调**，纪元可选（规范允许）。
 * 这里以 1900-01-01 00:00 为 0，纯整数运算，不经 Date，因此不可能进位。
 */
export function absMinutes({ year, month, day, hour, minute }) {
    if (!validTime({ year, month, day, hour, minute })) return null;
    let days = 0;
    for (let y = 1900; y < year; y++) days += daysInMonth(y, 2) === 29 ? 366 : 365;
    for (let m = 1; m < month; m++) days += daysInMonth(year, m);
    days += day - 1;
    return days * 1440 + hour * 60 + minute;
}

/**
 * absMinutes 的逆运算，供「缺年份」回推参考年与诊断用。
 * 同样纯整数，不经 Date。超出 [1900, 2200] 返回 null。
 */
export function fromAbsMinutes(abs) {
    if (!Number.isInteger(abs) || abs < 0) return null;
    let rest = abs;
    let year = 1900;
    for (;;) {
        const len = daysInMonth(year, 2) === 29 ? 366 : 365;
        if (rest < len * 1440) break;
        rest -= len * 1440;
        year += 1;
        if (year > 2200) return null;
    }
    let day = Math.floor(rest / 1440);
    rest -= day * 1440;
    let month = 1;
    while (day >= daysInMonth(year, month)) {
        day -= daysInMonth(year, month);
        month += 1;
    }
    return {
        year, month, day: day + 1,
        hour: Math.floor(rest / 60), minute: rest % 60
    };
}

/**
 * 闸 3｜排除假设语气（R-CLK-04）
 *
 * 「三天后我们再见」是约定，不是已发生。算进 Δ 会让情绪凭空衰减三天。
 * 判定粒度是**分句**，因为一个假设词可能在前半句、时间表达在后半句。
 *
 * ⚠ **与规范 §4.1 词表有一处偏离，实现按真实语料修正**：
 * 「还要等 / 还剩」在规范里被列为纯假设词，但在真实正文里它们绝大多数描述的是**实物数量**：
 *   「还剩三块香草千层酥」「还剩半瓶橙黄汽水」「桌上还剩半盒烟」
 * 这类句子里的时间戳与"假设"毫无关系，却被整句连坐，导致**真实时间戳被静默丢弃**、
 * Δ 偏小、情绪衰减不足 —— 即 A8「无证据则不变」被反向违反（有证据被当成无证据）。
 * 已在两份真实记录上实测：贝瑞恩那份 269 个戳里有 2 个是这样被误杀的。
 *
 * 该偏离已由 `IMP-04` 追认为正式条款 `R-CLK-12`：词后 6 字内出现时间单位才算假设语气。
 *
 * 因此这两个词**必须带时间单位**才触发：「还剩三小时」抑制，「还剩三块」不抑制。
 * 其余词（如果/假如/将在/计划…）是纯条件或纯将来标记，无条件抑制。
 */
const HYPOTHETICAL = /如果|假如|若是|要是|计划|预计|将在|到时候|过几天再说|约好.{0,10}(?:后|点)/u;

/**
 * 「还要等 / 还剩」只有落在时间语义上才算假设：词后 6 字内必须出现时间单位。
 *
 * 单位表**严格照 `R-CLK-12` 列出的七个**：分钟 / 小时 / 天 / 周 / 月 / 年 / 钟头。
 * 刻意**不收**「日」与「星期」：
 *   - 「日」是日期的高频用法（「3 月 14 日」），把它当时间域会让「还剩三日」这类句子
 *     里的真实时间点被连带抑制——而"多抑制"正是 R-CLK-12 要修的那个方向。
 *   - 「星期」规范未列，多收只会朝同一个方向偏。规范是封闭枚举，实现不自行扩容。
 * 6 字窗口取自实测（两词与时间单位的共现距离未超过 4 字，留 2 字余量）。
 */
const HYPOTHETICAL_QUANT = /(?:还要等|还剩)[^。！？!?；;\n\r]{0,6}?(?:分钟|小时|钟头|天|周|月|年)/u;

const HYPOTHETICAL_EN = /\b(?:will|would|plans? to|in the future|someday|intends? to)\b/iu;

/** 分句是否为假设/将来语气。三个模式均无 /g，故 test() 不会因 lastIndex 复用得错。 */
export function isHypotheticalClause(clause) {
    if (typeof clause !== 'string') return false;
    return HYPOTHETICAL.test(clause)
        || HYPOTHETICAL_QUANT.test(clause)
        || HYPOTHETICAL_EN.test(clause);
}

/** 按句读切分。时间表达的语义范围止于句末，不跨句。 */
export function splitClauses(text) {
    return text.split(/[。！？!?；;\n\r]/u);
}

/**
 * 闸 1｜格式 A：<!-- SDC-start | date=2026-09-14 | weekday=周一 | time=21:47 -->
 *
 * 按 §4.1 的键值对格式解析。额外字段和字段重排不改变日期与时间。
 */
const RE_A = /<!--\s*SDC-start\s*\|([\s\S]*?)-->/gu;

/**
 * 闸 1｜格式 B：时间：2026年09月14日 21:47 星期一
 *
 * **冒号是强制的**（R-CLK-01）：正文里会出现「时间是2026年3月」这类叙述句，
 * 若允许无冒号会误判为戳记。
 */
const RE_B = /时间[：:]\s*(\d{4})年(\d{1,2})月(\d{1,2})日\s*(\d{1,2})[:：](\d{2})/gu;

/**
 * 闸 1｜格式 B 缺年份：时间：3月14日 21:47
 *
 * 跨年叙事里常见（§4.4「缺年份」）。年份由上下文回推，因此这里只取月日时分。
 * 同样强制冒号，且**要求日**（「3月」单独出现不足以成为戳记）。
 */
const RE_C = /时间[：:]\s*(\d{1,2})月(\d{1,2})日\s*(\d{1,2})[:：](\d{2})/gu;

/**
 * 闸 2 用：正文里的**时长**表达（不是时间点）。
 *
 * 「过了十分钟」「三个小时后」「半小时后」——闸 2 要判的是"正文自己说了推进多少"，
 * 与时间戳是两件事：时间戳给的是绝对时刻，这里给的是相对跨度。
 *
 * 数字支持阿拉伯数字与中文数字；单位支持 分钟 / 小时 / 天 / 周（含 小时=60、天=1440）。
 */
const CN_DIGIT = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
/**
 * 单位表刻意**不含**裸「分」与裸「日」：
 *   「十分高兴」会被读成 10 分钟；「3月14日」的「14日」会被读成 14 天。
 * 这两个误判在正文里出现频率极高，宁可漏判（→ Δ 取 0，安全）也不要错判。
 */
const UNIT_MINUTES = { 分钟: 1, 小时: 60, 钟头: 60, 天: 1440, 周: 10080, 星期: 10080 };

/** 中文数字 → 数值。只处理 0–99（时长不会超过百小时）。无法解析返回 null。 */
export function cnToNumber(raw) {
    if (!raw) return null;
    if (/^\d+(?:\.\d+)?$/u.test(raw)) return Number(raw);
    if (raw === '半') return 0.5;
    if (/^[零一二两三四五六七八九]$/u.test(raw)) return CN_DIGIT[raw];
    const m = raw.match(/^([一二两三四五六七八九])?十([一二三四五六七八九])?$/u);
    if (m) return (m[1] ? CN_DIGIT[m[1]] : 1) * 10 + (m[2] ? CN_DIGIT[m[2]] : 0);
    return null;
}

/**
 * 抽出正文中**第一处**时长表达，折算成分钟。
 * 无表达 → null（闸 2 据此判定"正文未提及时间推进"）。
 */
function* timeExpressions(text) {
    const re = /(半|\d+(?:\.\d+)?|[零一二两三四五六七八九十]+)\s*个?\s*(分钟|小时|钟头|天|周|星期)/gu;
    for (const m of text.matchAll(re)) {
        const n = cnToNumber(m[1]);
        if (n === null) continue;
        const unit = UNIT_MINUTES[m[2]];
        if (!unit) continue;
        const minutes = n * unit;
        if (!Number.isFinite(minutes) || minutes < 0) continue;
        yield { minutes, raw: m[0], index: m.index };
    }
}

export function parseAnyTimeExpression(quote) {
    if (typeof quote !== 'string') return null;
    return timeExpressions(quote).next().value ?? null;
}

// The observer supplies the narrative meaning; the original interval supplies
// the units and quantity. Never read the model's own estimate as elapsed time.
export function elapsedObservation(row, message) {
    if (!row || !message || message.isUser || row.messageRef !== message.messageRef
        || typeof row.quote !== 'string' || !row.quote.trim() || typeof row.durationQuote !== 'string'
        || !row.durationQuote.trim() || !row.quote.includes(row.durationQuote)) return;
    const start = message.text.indexOf(row.quote);
    if (start < 0 || message.text.indexOf(row.quote, start + 1) !== -1) return;
    const startClause = message.text.slice(0, start).split(/[。！？!?；;\r\n]/u).at(-1);
    const endClause = /[。！？!?；;\r\n]$/u.test(row.quote) ? '' : message.text.slice(start + row.quote.length).split(/[。！？!?；;\r\n]/u)[0];
    const clause = startClause + row.quote + endClause;
    if (row.actual !== true || isHypotheticalClause(clause)
        || /(?:之?后再|之后要|以后要|后将|后会|以后见)/u.test(clause)
        || /(?:回想起|回忆起|设想|曾经|当年)/u.test(clause)) return;
    if (typeof row.transitionQuote !== 'string' || !row.transitionQuote.trim()
        || !row.quote.includes(row.transitionQuote) || row.transitionQuote.trim() === row.durationQuote.trim()) return;
    const duration = row.durationQuote.trim();
    const parts = [...timeExpressions(duration)];
    if (!parts.length || duration.replace(/\s|零/gu, '') !== parts.map(part => part.raw).join('').replace(/\s|零/gu, '')) return;
    const minutes = parts.reduce((sum, part) => sum + part.minutes, 0);
    if (!Number.isSafeInteger(Math.ceil(minutes))) return;
    return { messageRef: row.messageRef, quote: row.quote, durationQuote: duration, transitionQuote: row.transitionQuote, minutes };
}

/**
 * 闸 2｜正文独立证实（R-CLK-03）
 *
 * 模型可以**提议**推进量，但必须被正文独立证实。容差 0.01 分钟（严格相等）。
 * **不得**"模型说的算"，也**不得**取两者平均。
 */
export function confirmsElapsed(quote, proposedMinutes) {
    const hit = parseAnyTimeExpression(quote);
    if (!hit) return false;
    if (typeof proposedMinutes !== 'number' || !Number.isFinite(proposedMinutes)) return false;
    return Math.abs(hit.minutes - proposedMinutes) < 0.01;
}

/**
 * 闸 2 的落地形态：**正文永远优先**。
 *
 * confirmsElapsed 只回答"模型与正文是否一致"，用来记日志；
 * 真正决定 Δ 的永远是正文：正文说了就按正文，正文没说就是 0。
 * 把这两件事拆开，是因为"不一致"不等于"用哪个"——规范明确不一致时以正文为准。
 *
 * @returns {{minutes:number, source:'text'|'no-evidence', agreed:boolean|null}}
 */
export function resolveElapsedDelta(quote, proposedMinutes) {
    const candidates = [];
    for (const sentence of splitClauses(typeof quote === 'string' ? quote : '')) {
        if (isHypotheticalClause(sentence)) continue;
        const expressions = [...timeExpressions(sentence)];
        for (let index = 0; index < expressions.length; index++) {
            const first = expressions[index];
            const before = sentence.slice(0, first.index);
            const startsElapsed = /(?:^\s*|[，、,]\s*)(?:(?:随后|又|这时|转眼|就这样)\s*)?(?:已经\s*)?(?:过了|过去了|经过了?)\s*$/u.test(before);
            const startsClause = /(?:^|[，、,])\s*(?:又\s*)?$/u.test(before);
            if (!startsElapsed && !startsClause) continue;
            let minutes = first.minutes;
            let end = first.index + first.raw.length;
            while (index + 1 < expressions.length && /^\s*(?:零\s*)?$/u.test(sentence.slice(end, expressions[index + 1].index))) {
                const next = expressions[++index];
                end = next.index + next.raw.length;
                minutes += next.minutes;
            }
            const after = sentence.slice(end).trimStart();
            if (/^(?:前|以后要|之后要|后(?:再|将|会|要)|没到|尚未)/u.test(after)) continue;
            const narrative = after.match(/^(?:之后|过后|后)\s*[，,]?\s*(.+)/u)?.[1];
            const completed = narrative && /了|已经|完毕/u.test(narrative)
                && !/才能|就能|会再|再见|尚未|不能|还得|就要/u.test(narrative);
            const sceneHeading = startsClause && /^(?:之后|过后|后)\s*$/u.test(after);
            if ((startsElapsed || completed || sceneHeading) && Number.isFinite(minutes)) candidates.push(minutes);
        }
    }
    if (candidates.length !== 1) return { minutes: 0, source: 'no-evidence', agreed: null };
    const [minutes] = candidates;
    const hasProposal = typeof proposedMinutes === 'number' && Number.isFinite(proposedMinutes);
    return {
        minutes,
        source: 'text',
        agreed: hasProposal ? Math.abs(minutes - proposedMinutes) < 0.01 : null
    };
}

/**
 * 格式 A 的注释体解析（`R-CLK-11`）。
 *
 * **只认字段名、不认位置**：真实语料是 `date` / `weekday` / `time` 三字段，
 * 早期样例只写两字段，将来插件还会加字段。位置式解析在真实语料上命中 0 次。
 * 未知字段一律忽略并按需告警，**不得**因此拒掉整条戳。
 *
 * `weekday` 只作交叉校验：日期已由 `date` 唯一确定，二者矛盾时以 `date` 为准。
 */
const WEEKDAY_NAMES = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
/** 1900-01-01 是周一，故 `days % 7` 直接对应 WEEKDAY_NAMES 的下标。 */
function weekdayOf(absDay) {
    return WEEKDAY_NAMES[((absDay % 7) + 7) % 7];
}

function parseSdc(body, warnings) {
    const fields = Object.create(null);
    for (const part of body.split('|')) {
        const m = part.match(/^\s*([A-Za-z_]+)\s*=\s*(.*?)\s*$/u);
        if (m) fields[m[1].toLowerCase()] = m[2];
    }
    const dm = (fields.date || '').match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/u);
    const tm = (fields.time || '').match(/^(\d{1,2}):(\d{2})$/u);
    if (!dm || !tm) return null;
    const time = {
        year: +dm[1], month: +dm[2], day: +dm[3],
        hour: +tm[1], minute: +tm[2]
    };
    if (fields.weekday) {
        const abs = absMinutes(time);
        // 日期本身非法时不在这里判 weekday —— 交给下游的 invalid 计数，避免一次错误报两遍
        if (abs !== null) {
            const actual = weekdayOf(Math.floor(abs / 1440));
            const stated = fields.weekday.trim();
            const normalized = stated.replace(/^星期/u, '周').replace(/周天$/u, '周日');
            if (normalized !== actual) {
                warnings.push(`格式 A 的 weekday=${stated} 与 date=${fields.date}（实为${actual}）矛盾，以 date 为准`);
            }
        }
    }
    return time;
}

/**
 * 缺年份回推（§4.4）。相邻十二月到一月可承接下一年。同月保留原年份，
 * 由整轮时钟处理倒流。其余早于参照月份的日期需要明确年份才能采用。
 */
function resolveYearless({ month, day, hour, minute }, refAbs) {
    if (!Number.isFinite(refAbs)) return null;
    const ref = fromAbsMinutes(Math.floor(refAbs));
    if (!ref) return null;
    const nextYear = ref.month === 12 && month === 1;
    if (month < ref.month && !nextYear) return null;
    const year = ref.year + Number(nextYear);
    const resolved = absMinutes({ year, month, day, hour, minute });
    return resolved === null ? null : { absMinutes: resolved, year };
}

/**
 * 抽出正文里全部合法时间点，按出现位置升序。
 *
 * 返回：
 *   points   [{ absMinutes, format, index, year }]  已过闸 1 与闸 3
 *   invalid  格式认得但日期非法（2 月 30 日之类）的个数 —— 属诊断，不抛错
 *   suppressedByHypothetical  被闸 3 排除的个数 —— 属诊断
 *   undated  缺年份且无参照无法回推的个数 —— 属诊断
 *   warnings 不致命的不一致（如 weekday 与 date 矛盾），以 date 为准并记录，不拒整条戳
 *
 * @param text 本轮正文
 * @param options.prevAbsMinutes 上一轮结束时间，供缺年份回推；首轮传 null
 */
export function parseTimestamps(text, options = {}) {
    const points = [];
    const warnings = [];
    let invalid = 0;
    let suppressed = 0;
    let undated = 0;
    const prevAbs = options.prevAbsMinutes ?? null;
    if (typeof text !== 'string' || text.length === 0) {
        return { points, invalid, suppressedByHypothetical: suppressed, undated, warnings };
    }

    const clauses = [];
    let cursor = 0;
    for (const clause of splitClauses(text)) {
        const start = text.indexOf(clause, cursor);
        const from = start === -1 ? cursor : start;
        cursor = from + clause.length + 1;
        clauses.push({ from, to: from + clause.length, hypothetical: isHypotheticalClause(clause) });
    }
    const clauseAt = (index) => clauses.find((c) => index >= c.from && index <= c.to);

    // 先收集**原始匹配**（含缺年份的未定项），再按出现位置排序后顺序回推年份。
    // 必须排序后再回推：回推依赖"上一条"，而"上一条"是按正文位置定的，不是按正则执行顺序。
    const raw = [];
    for (const m of text.matchAll(RE_A)) {
        const t = parseSdc(m[1], warnings);
        if (!t) { raw.push({ index: m.index, format: 'A', bad: true }); continue; }
        raw.push({ index: m.index, format: 'A', time: t });
    }
    for (const m of text.matchAll(RE_B)) {
        raw.push({
            index: m.index, format: 'B',
            time: { year: +m[1], month: +m[2], day: +m[3], hour: +m[4], minute: +m[5] }
        });
    }
    for (const m of text.matchAll(RE_C)) {
        raw.push({
            index: m.index, format: 'B-yearless',
            time: { month: +m[1], day: +m[2], hour: +m[3], minute: +m[4] }
        });
    }
    raw.sort((a, b) => a.index - b.index);

    let lastAbs = prevAbs;
    for (const item of raw) {
        if (item.bad) { invalid += 1; continue; }
        let abs = null;
        let year = item.time.year ?? null;
        if (item.format === 'B-yearless') {
            const r = resolveYearless(item.time, lastAbs);
            if (!r) { undated += 1; continue; }
            abs = r.absMinutes;
            year = r.year;
        } else {
            abs = absMinutes(item.time);
        }
        if (abs === null) { invalid += 1; continue; }
        if (clauseAt(item.index)?.hypothetical) { suppressed += 1; continue; }
        points.push({ absMinutes: abs, format: item.format, index: item.index, year });
        lastAbs = abs;
    }

    points.sort((a, b) => a.index - b.index);
    return { points, invalid, suppressedByHypothetical: suppressed, undated, warnings };
}

/**
 * 跨度分级（§4.2，R-CLK-06）
 *
 * 阈值必须由 H 推导，不得写死；H 变了整套阈值跟着变。
 * SPAN_SPLIT 是结构比例（不是手感参数），可以写死，但必须与附录 A 一致。
 */
export function spanTierFor(delta, options = {}) {
    const H = options.H ?? p('P-SPAN-01');
    const split = options.split ?? p('P-SPAN-02');
    if (typeof delta !== 'number' || !Number.isFinite(delta)) {
        throw new Error('delta 必须为有限数');
    }
    if (typeof H !== 'number' || !Number.isFinite(H) || H <= 0) {
        throw new Error('H 必须为正有限数');
    }
    if (typeof split !== 'number' || !Number.isFinite(split) || split <= 0) {
        throw new Error('split 必须为正有限数');
    }
    if (delta <= 0) return 'none';
    if (delta <= H / split) return 'continuous';
    if (delta <= H) return 'gap';
    return 'epoch';
}

/**
 * 本轮 Δ 的计算（R-CLK-05）
 *
 * 1. 本轮结束时间 T_end = **最后一个**合法时间点的 absMinutes
 *    （不用第一个：一轮可能跨数小时，取末值才反映"这轮结束时到了哪"）
 * 2. Δ_raw = T_end − T_prev_end
 * 3. Δ = max(0, Δ_raw)，倒流按 0 处理但**单独计数**（不得静默钳制后忘记它）
 *
 * 无时间戳时返回 kind='undefined'，**不得**用"上一轮的平均 Δ"顶替 ——
 * 那就是把「轮」偷偷当时间单位（违反 A3）。
 *
 * §4.4「轮内多戳互相矛盾」：后一个早于前一个时取 max，其余丢弃并计数。
 * 取 max 与"取末值"在单调序列下等价，只在矛盾时才有区别 —— 因此这里用 max 实现，
 * 单调数据的行为与规范正文完全一致。
 *
 * @param points 已过闸 1/3 的时间点（parseTimestamps().points）
 * @param prevEndAbsMinutes 上一轮的结束时间；null 表示这是首轮
 */
export function computeTurnDelta(points, prevEndAbsMinutes) {
    if (!Array.isArray(points)) throw new Error('points 必须是数组');
    const previous = prevEndAbsMinutes ?? null;
    if (previous !== null && !Number.isFinite(previous)) {
        throw new Error('prevEndAbsMinutes 必须为有限数或 null');
    }
    if (points.length === 0) {
        return { kind: 'undefined', end: previous, reason: '本轮无合法时间点' };
    }
    let min = Infinity;
    let max = -Infinity;
    let last = -Infinity;
    let withinTurnReversals = 0;
    for (const point of points) {
        const minute = point.absMinutes;
        if (!Number.isFinite(minute)) throw new Error('时间点必须是有限分钟数');
        if (minute < last) withinTurnReversals++;
        min = Math.min(min, minute);
        max = Math.max(max, minute);
        last = minute;
    }
    const span = max - min;
    const conflicting = withinTurnReversals > 0;
    if (previous === null) {
        return { kind: 'first', end: max, span, conflicting, withinTurnReversals, reason: '首轮，无参照点' };
    }
    const raw = max - previous;
    const reversal = raw < 0;
    const delta = Math.max(0, raw);
    return {
        kind: 'ok',
        end: Math.max(previous, max),
        span,
        conflicting,
        withinTurnReversals,
        raw,
        delta,
        reversal,
        tier: spanTierFor(delta)
    };
}

/** 轮前计算。调用方只在整轮成功提交后采用 end。 */
export function resolveStoryClock(previousAcceptedEnd, body, { proposedMinutes, elapsedText = body, elapsedEvidence } = {}) {
    const timestamps = parseTimestamps(body, { prevAbsMinutes: previousAcceptedEnd });
    const absolute = computeTurnDelta(timestamps.points, previousAcceptedEnd);
    const diagnostics = {
        invalid: timestamps.invalid,
        suppressedByHypothetical: timestamps.suppressedByHypothetical,
        undated: timestamps.undated,
        warnings: timestamps.warnings,
    };
    if (absolute.kind !== 'undefined') return { ...absolute, source: 'absolute', diagnostics };
    if (absolute.end !== null) {
        const verified = elapsedObservation({ ...elapsedEvidence, actual: true }, { messageRef: elapsedEvidence?.messageRef, text: elapsedText ?? '' });
        const elapsed = verified ? { source: 'text', minutes: verified.minutes, agreed: null } : resolveElapsedDelta(elapsedText, proposedMinutes);
        if (elapsed.source === 'text') {
            return {
                ...computeTurnDelta([{ absMinutes: absolute.end + elapsed.minutes }], absolute.end),
                source: 'relative',
                proposalAgreed: elapsed.agreed,
                diagnostics,
            };
        }
    }
    return { ...absolute, source: 'none', diagnostics };
}

export default Object.freeze({
    daysInMonth,
    validTime,
    absMinutes,
    fromAbsMinutes,
    splitClauses,
    isHypotheticalClause,
    parseAnyTimeExpression,
    confirmsElapsed,
    resolveElapsedDelta,
    parseTimestamps,
    spanTierFor,
    computeTurnDelta,
    resolveStoryClock
});
