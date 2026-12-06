import { hasTimeReference } from '../domain/desire/opportunity.js';

const vague = /(?:改天|以后有机会|有机会|过两天|回头再说|到时候|下次有空|哪天|另找时间|有朝一日|some\s*day|sometime|one day)/giu;
const calendar = /(?:明天|后天|今晚|明早|明晚|翌日|次日|今天(?:早上|中午|下午|晚上)|(?:周|星期|礼拜)[一二三四五六日天]|[\d一二三四五六七八九十]+月[\d一二三四五六七八九十]+[日号]|\b(?:tomorrow|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|at \d{1,2}(?:[.:]\d{2})?\s*(?:am|pm))\b)/iu;
const conditional = /(?:等(?:到)?|待|一旦|只要|只有|直到|如果)([^，,。；;！？!?：:“”「」『』\n]+)|([^，,。；;！？!?：:“”「」『』\n]+?)(?:结束后|完成后|之后|的时候|之时|后[，,再我你他她就])|\b(?:when|once|until|after|as soon as)\s+([\w'-]+(?:\s+[\w'-]+)+)/iu;
const mental = /心(?:想|说|里(?:想|盘算|打算|默念|说))|暗(?:想|忖|自盘算)|默想|想着|打算|盘算|thought (?:to (?:him|her|them)self|about)|privately planned/iu;
const expressed = /[“「『"]|(?:开口|出声|告诉|答应|约定|写下|留言|发消息|发去|发给|说道|说[：:]|said\b|told\b|wrote\b|texted\b)/iu;

// Exact citation and actor attribution are checked upstream. Include the lead-in so an inner
// monologue cannot become an observable promise just by omitting “he thought” from its quote.
export function hasDeferralEvidence(evidence, message) {
    const quote = evidence.quote.normalize('NFKC');
    const before = message.text.slice(0, evidence.passageStart).split(/[。！？!?；;\n]/u).at(-1);
    const sentence = (before + quote).normalize('NFKC');
    const thought = mental.exec(sentence);
    if (thought) {
        const speech = /(?:开口|出声|告诉|写下|发消息|说道|说[：:]|said\b|told\b|wrote\b|texted\b)/iu;
        const spokenThought = expressed.test(sentence.slice(0, thought.index)) && !/心想|暗想|默想/u.test(thought[0]);
        if (!spokenThought && !speech.test(sentence.slice(thought.index + thought[0].length))) return false;
    }
    const precise = quote.replace(vague, '');
    if (calendar.test(precise) || hasTimeReference(precise)) return true;
    const gate = conditional.exec(precise);
    const implied = /([^，,。；;！？!?：:“”「」『』\n]+?)[，,]?\s*(?:我们|咱们|我|你|他|她)(?:就|才|再)/u.exec(precise);
    const clause = gate?.[1] ?? gate?.[2] ?? gate?.[3] ?? implied?.[1];
    if (!clause) return false;
    const condition = clause.split(/再|才|(?:我|我们|他|她)?就/u)[0].trim();
    return condition.length >= 2 && !/^(?:以后|以后再说|一下|一会儿?|有空|下次|机会|方便|later|sometime)$/iu.test(condition);
}

export function hasRestraintTrace({ evidence }) {
    const text = evidence.quote;
    return /(?:伸(?:出|了)?手|手伸|抬(?:起|了)?手|话到(?:了)?嘴边|张(?:了张|开)?嘴|刚(?:要|想)开口|迈(?:出|了)?步)[^。！？!?；;\n]{0,32}(?:收(?:了)?回|缩(?:了)?回|咽(?:了)?回|吞(?:了)?回|停(?:住|下)|闭上|顿住|没有说|没说出口)|(?:reached|opened (?:his|her|their) mouth|began to speak)[^.!?\n]{0,50}(?:pulled back|stopped|closed|fell silent)/iu.test(text);
}
