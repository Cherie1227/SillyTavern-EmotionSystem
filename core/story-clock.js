import { isHypotheticalClause } from '../src/domain/time/index.js';

// The judge proposes an elapsed duration; only an independently readable time phrase can confirm it.
const chineseDigits = '零一二三四五六七八九';
const englishNumbers = { a:1, an:1, one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9, ten:10, half:.5 };
const quantities = /([\d.]+|[零〇一二两三四五六七八九十百千万半]+|\b(?:an?|one|two|three|four|five|six|seven|eight|nine|ten|half))\s*(?:个|an?\s+)?(分钟|小时|刻钟|钟头|星期|礼拜|周|天|日|minutes?\b|hours?\b|days?\b|weeks?\b)/giu;

function amount(raw) {
    const value = raw.toLowerCase().replaceAll('两','二').replaceAll('〇','零');
    if (value === '半') return .5;
    if (Object.hasOwn(englishNumbers, value)) return englishNumbers[value];
    if (/^\d+(?:\.\d+)?$/.test(value)) return Number(value);
    let sum = 0, part = 0, digit = 0;
    for (const char of value) {
        if (chineseDigits.includes(char)) digit = chineseDigits.indexOf(char);
        else if (char === '万') { sum += (part + digit || 1) * 10000; digit = part = 0; }
        else if ('十百千'.includes(char)) { part += (digit || 1) * ({十:10, 百:100, 千:1000}[char]); digit = 0; }
        else return NaN;
    }
    return sum + part + digit;
}

function unitMinutes(unit) {
    if (/^(?:星期|礼拜|周|week)/i.test(unit)) return 10080;
    if (/^(?:天|日|day)/i.test(unit)) return 1440;
    if (/^(?:小时|钟头|hour)/i.test(unit)) return 60;
    if (unit === '刻钟') return 15;
    return 1;
}

function clockTimes(clause) {
    const points = [];
    const clocks = /(?:(凌晨|清晨|早上|上午|中午|下午|傍晚|晚上|夜里)\s*)?(?:(\d{1,2})[:：]([0-5]\d)|([零〇一二两三四五六七八九十\d]{1,3})[点时](半|[零〇一二两三四五六七八九十\d]{1,3}分)?)(?:\s*(a\.?m\.?|p\.?m\.?))?/giu;
    for (const match of clause.matchAll(clocks)) {
        let hour = amount(match[2] || match[4]);
        const minute = match[3] ? Number(match[3]) : match[5] === '半' ? 30 : match[5] ? amount(match[5].slice(0,-1)) : 0;
        if ((/下午|傍晚|晚上|夜里/.test(match[1] || '') || /^p/i.test(match[6] || '')) && hour < 12) hour += 12;
        else if ((match[1] === '凌晨' || /^a/i.test(match[6] || '')) && hour === 12) hour = 0;
        if (hour > 23 || minute >= 60) return [];
        points.push({ at: match.index, end: match.index + match[0].length, minutes: hour * 60 + minute });
    }
    if (points.length !== 2) return [];
    const between = clause.slice(points[0].end, points[1].at);
    if (!/到|至|变成|走到|过后|直到|—|–|-|\b(?:to|until)\b/iu.test(between)) return [];
    const dayOffset = /次日|第二天|翌日|隔天|\b(?:next day|following day)\b/iu.test(between) ? 1440 : 0;
    return [points[1].minutes - points[0].minutes + dayOffset];
}

export function confirmsElapsed(quote, proposed) {
    if (!quote || !(proposed > 0)) return false;
    for (const clause of quote.split(/[。！？!?；;\n]/u)) {
        if (isHypotheticalClause(clause) || /(?:约好|约定).{0,10}(?:后|点)/u.test(clause)) continue;
        const aligns = minutes => minutes > 0 && Math.abs(minutes - proposed) < .01;
        if (clockTimes(clause).some(aligns)) return true;
        const durations = [...clause.matchAll(quantities)];
        for (let i = 0; i < durations.length; i++) {
            const start = durations[i].index;
            let end = start, total = 0;
            do {
                const part = durations[i], unit = unitMinutes(part[2]);
                total += amount(part[1]) * unit;
                end = part.index + part[0].length;
                if (clause[end] === '半' && durations[i + 1]?.index !== end) { total += unit / 2; end++; }
                if (i + 1 >= durations.length || !/^(?:\s*(?:又|零|和|and)?\s*)$/iu.test(clause.slice(end,durations[i+1].index))) break;
                i++;
            } while (true);
            const before = clause.slice(Math.max(0, start - 24), start), after = clause.slice(end);
            if (/^\s*(?:前|以后要|后将|后会|后再|ago\b|from now\b)/iu.test(after)) continue;
            const elapsed = /(?:过(?:去)?了?|经过|相隔|时隔|持续(?:了)?|历时|用了|花了|足足|[\p{Script=Han}]了|\b(?:after|for))\s*$/iu.test(before)
                || /^\s*(?:之后|以后|过后|后|过去(?:了)?|已过|later\b|passed\b|elapsed\b)/iu.test(after);
            if (elapsed && aligns(total)) return true;
        }
    }
    return false;
}
