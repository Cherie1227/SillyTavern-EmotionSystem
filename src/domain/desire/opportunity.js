import { sha256 } from '../history/digest.js';
import { cnToNumber, parseAnyTimeExpression } from '../time/index.js';

const prospective = /(?:再|将|约|准备|打算|等|届时|来接|去接|接你|接她|接他|出发|见面|碰面|会合|来找|去找|I'll|I will|we'll|meet you|pick you up)/iu;
const denied = /(?:还没|尚未|没有|没能|没法|未能|并未|仍未|不再|不能|不通|不准|不许|不同意|暂不|不会|别|拒绝|免了|算了|取消|作罢|不必|不用|都没|从未|仍不|依然不|not\b|never\b|won't\b|cancelled\b|refused\b)/iu;
const uncertain = /[?？]|(?:如果|假如|要是|也许|可能|预计|是否|听说|据说|假设|以为|希望|等到|在等|等.{1,18}再|什么时候|明天|还要|即将|将会|if\b|maybe\b|might\b|whether\b|supposed to\b)/iu;
const clean = text => String(text ?? '').trim().normalize('NFKC');
const num = '[0-9零一二两三四五六七八九十]+';
const clockPattern = new RegExp('(今天|今晚|明天|明早|明晚|后天|次日|翌日)?\\s*(凌晨|清晨|早上|上午|中午|下午|傍晚|晚上|夜里)?\\s*(' + num
    + ')(?:(?::([0-9]{2}))(?![0-9])|[点时](半|一刻|三刻|' + num + '分?)?)', 'gu');

function clockMatches(text) {
    return [...text.matchAll(clockPattern)].filter(match => {
        const [, day, period, hour, minute24, minuteText] = match;
        const suffix = text.slice(match.index + match[0].length);
        if (!day && !period && /^[一1]点$/u.test(match[0].trim()) && /^(?:儿|也|都|点)/u.test(suffix)) return false;
        const h = cnToNumber(hour);
        const m = minute24 ? Number(minute24) : !minuteText ? 0 : minuteText === '半' ? 30
            : minuteText === '一刻' ? 15 : minuteText === '三刻' ? 45 : cnToNumber(minuteText.replace(/分$/u, ''));
        return Number.isInteger(h) && h <= (period ? 12 : 23) && Number.isInteger(m) && m >= 0 && m <= 59;
    });
}

/** Recognizing an expressed appointment needs no timeline anchor. Calculating its due minute does. */
export function hasTimeReference(text) {
    const relative = parseAnyTimeExpression(text);
    return clockMatches(text).length > 0 || Boolean(relative && relative.minutes > 0
        && /^\s*(?:以?后|之?后|过后)/u.test(text.slice(relative.index + relative.raw.length)));
}

/** Resolve only an explicit prospective time against the narrative minute at which it was stated. */
export function decisionDeadline(quote, minute, statedTimeCondition = false) {
    if (!Number.isSafeInteger(minute) || minute < 0) return null;
    // A stated day becomes eligible on that narrative day; no hour is implied for the actual action.
    if (statedTimeCondition && /^(?:明天|次日|翌日|后天|tomorrow|the day after tomorrow)$/iu.test(clean(quote))) {
        const days = /后天|after tomorrow/iu.test(quote) ? 2 : 1;
        return minute - minute % 1440 + days * 1440;
    }
    const candidates = [];
    for (const [clause] of clean(quote).matchAll(/[^。！？!?；;\n]+[。！？!?；;]?/gu)) {
        if ((!statedTimeCondition && !prospective.test(clause)) || denied.test(clause)
            || /[?？]|当时|那次|上次|曾经|昨天|前天|已经|如果|假如|也许|可能/u.test(clause)) continue;
        const relative = parseAnyTimeExpression(clause);
        if (relative && /^\s*(?:以?后|之?后|过后)/u.test(clause.slice(relative.index + relative.raw.length))) {
            if (relative.minutes > 0 && Number.isSafeInteger(relative.minutes)) candidates.push(minute + relative.minutes);
            continue;
        }
        const times = clockMatches(clause);
        if (times.length !== 1) continue;
        const [full, day, period, h, m24, m] = times[0];
        const prefix = clause.slice(0, times[0].index);
        if (/[年月日]\s*$/u.test(prefix) || /星期|周[一二三四五六日天]|下周|下月/.test(prefix)) continue;
        let hour = cnToNumber(h);
        const clockMinute = m24 ? Number(m24) : !m ? 0 : m === '半' ? 30 : m === '一刻' ? 15 : m === '三刻' ? 45 : cnToNumber(m.replace(/分$/u, ''));
        if (!Number.isInteger(hour) || hour > 23 || !Number.isInteger(clockMinute) || clockMinute < 0 || clockMinute > 59) continue;
        const dayOffset = day === '后天' ? 2 : /^(?:明|次|翌)/u.test(day ?? '') ? 1 : 0;
        const phase = period || ({ 今晚: '晚上', 明晚: '晚上', 明早: '早上' }[day] ?? '');
        if (phase) {
            if (hour > 12) continue;
            if (/下午|傍晚|晚上|夜里/u.test(phase) && hour < 12) hour += 12;
            if (phase === '中午' && hour < 6) hour += 12;
            if (phase === '凌晨' && hour === 12) hour = 0;
        } else if (!m24 && hour >= 1 && hour <= 12 && !/^[0-9]{2}时/u.test(full.trim())) {
            const tod = minute % 1440;
            const morning = (hour % 12) * 60 + clockMinute;
            // A future appointment on this same day may have only one remaining occurrence.
            if (dayOffset || morning > tod || morning + 720 <= tod) continue;
            hour = (hour % 12) + 12;
        }
        const due = minute - minute % 1440 + dayOffset * 1440 + hour * 60 + clockMinute;
        if (due > minute || (statedTimeCondition && due === minute)) candidates.push(due);
    }
    return candidates.length === 1 ? candidates[0] : null;
}

export function opportunityClosed(motivation) {
    return (motivation?.lastOutcomeStatus === 'success' && motivation.lastOutcomeScope !== 'step') || motivation?.decisionRefused === true;
}

export function hasPendingDeadline(desire) {
    const m = desire.motivation;
    return (desire.lifecycle === 'active' || desire.lifecycle === 'dormant') && Boolean(m?.lastActionEvidence)
        && Boolean(m.lastAction?.quote) && Number.isSafeInteger(m.lastAction.dueMinute)
        && !m.lastAction.cancelled && m.response !== 'none' && !opportunityClosed(m);
}

/** Inputs are accepted third-stage evidence. The desire ID and last action are selected by the host. */
export function scheduledOpportunity(desire, previousMinute, currentMinute, includePendingDeadlines = false) {
    const m = desire.motivation;
    const due = m?.lastAction?.dueMinute;
    if (!hasPendingDeadline(desire) || !Number.isSafeInteger(currentMinute) || currentMinute < due) return null;
    if (includePendingDeadlines) {
        if (Object.hasOwn(m.lastAction, 'plan')) return null;
        if (Number.isSafeInteger(previousMinute) && currentMinute < previousMinute) return null;
    } else if (desire.lifecycle !== 'active' || !Number.isSafeInteger(previousMinute) || previousMinute >= due) return null;
    return { kind: 'opportunityChange', before: 'blocked', after: 'available', origin: 'clock',
        actionRef: m.lastActionEvidence, evidenceId: sha256(JSON.stringify([desire.id, m.lastActionEvidence, due])),
        messageRef: m.lastAction.messageRef, quote: m.lastAction.quote, dueMinute: due };
}

const deniedRelease = /(?:未|没|不|别|无望|假|误传|骗|谎|传闻|预计|似乎|好像|本来|到时|将要|据说|可能|[?？])/u;
const equivalents = [
    [/恢复通行|恢复开放|重新通车|恢复通车|开放通行|重新开放|重新通行|修复通车|解除封锁|通车|开通|可以通行|通行/gu, '通'],
    [/开锁|解锁|打开|开启/gu, '开'],
    [/获准|批准|获批|批下来/gu, '批准'],
];
export function conditionForm(text) {
    const plain = text.toLowerCase().replace(/(?:已经|终于|如今|现在|目前|确实|果然|已然|现已|已|了|又|才|的确|the |is |was |has |now |already |[，。、“”「」：,\s])/gu, '');
    return equivalents.reduce((form, [pattern, replacement]) => form.replace(pattern, replacement), plain);
}
export function verifiedOpening(signal, prior, message, sourceQuote, currentUserId) {
    if (!prior?.lastAction?.quote || !prior.lastActionRef || signal.actionRef !== prior.lastActionRef
        || prior.opportunityClosed || signal.before !== 'blocked' || signal.after !== 'available'
        || !sourceQuote || !message?.text) return false;
    const blocks = clean(prior.lastAction.quote);
    const fact = clean(sourceQuote);
    const whole = clean(message.text);
    const pos = whole.indexOf(fact);
    if (pos < 0 || whole.indexOf(fact, pos + 1) >= 0) return false;
    // Check the containing sentence too: quoting only “桥通了” out of “如果桥通了” cannot release the wait.
    const suffix = whole.slice(pos + fact.length).match(/^[^。！？!?；;\n]*[。！？!?；;]?/u)[0];
    const full = whole.slice(0, pos).split(/[。！？!?；;\n]/u).at(-1) + fact + suffix;
    // A verified earlier denial may be lifted in the same sentence. Limit this
    // exception to an explicit past-to-present transition in the original text.
    const transition = full.match(/(?:刚才|刚刚|先前|此前|之前|原先)[^，,。！？!?]*[，,]\s*(?:但|不过|但是)?((?:现在|如今|目前|这会儿).+)$/u);
    const assertion = transition && !uncertain.test(full) && (transition[1].includes(fact) || fact.includes(transition[1]))
        ? transition[1] : full;
    if (denied.test(assertion) || deniedRelease.test(assertion) || uncertain.test(assertion)
        || /(?:消息|传闻|说法).{0,4}(?:假|不实|不真)|并非事实|撤回/u.test(full)) return false;
    const condition = clean(signal.conditionQuote);
    if (!condition || !blocks.includes(condition) || denied.test(condition)) return false;
    const conditionFact = conditionForm(condition);
    if (!conditionFact || [...conditionFact].length < 2 || !conditionForm(fact).includes(conditionFact)) return false;
    // “桥通了” is present in “等东桥通了再出发” but a report about the west bridge
    // cannot satisfy it. Retain the subject of an explicitly named condition.
    const priorGate = blocks.match(/(?:等到?|只有|只要|一旦)([^，,。！？!?；;：“”「」\n]+?)(?:之后|以后)?[，,\s]*(?:我们|我|他|她)?(?:就|再|才)/u)?.[1];
    if (priorGate?.endsWith(condition) && !conditionForm(full).includes(conditionForm(priorGate))) return false;
    const gate = blocks.replace(condition, '〈条件〉');
    const gated = /(?:等到?|待|只有|只要|一旦|when\s+|once\s+|until\s+)〈条件〉|〈条件〉(?:之后|以后|了)?[，,\s]*(?:我|我们|他|她)?(?:就|再|才)/iu.test(gate);
    if (!gated) {
        const permission = message.isUser === true && message.speakerId === currentUserId
            && /允许|准许|同意|现在可以|现在能|you (?:may|can) now/iu.test(fact);
        if (!permission || !/(?:请|问|想|希望|等|申请|征求|不准|不让|尚未|还没)/u.test(blocks)) return false;
    }
    return /(?:了|已经|终于|现已|已|准许|同意|可以|允许|恢复|现在能|now\b|is\b|has\b)/iu.test(fact);
}

export function refusalIndex(quote) {
    const mask = match => ' '.repeat(match.length);
    const asserted = quote.replace(/(?:并没有|没有|并未|从未|并非|不曾|没|未)(?:明确|直接|当面)?(?:拒绝|取消)/gu, mask)
        .replace(/\b(?:did not|didn't|never)\s+(?:refuse|cancel)\b/giu, mask);
    return asserted.search(/拒绝|别再|不用来|不许|不准|不要(?:来|再|见|接)|不接受|不同意|取消|不愿意|不见了|do not|don't|refus|cancel/iu);
}

export function isExplicitRefusal(quote) {
    return refusalIndex(clean(quote)) >= 0;
}
