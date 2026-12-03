import { findLast } from './array-search.js';
// Display-only readings from the active text of completed character messages.
import { filterJudgeText } from './input-filter.js';

const pulseWord = /心跳|心率|心律|脉搏|脈搏|\b(?:heart\s*rate|heartbeat|pulse)\b/iu;
const nonCurrent = /[?？]|仿佛|彷彿|好像|像是|犹如|猶如|就像|(?:声|聲|音|响|響)像|假如|假设|假設|如果|要是|会不会|會不會|也许|也許|可能|(?:并|並)?没(?:有)?|沒有|不是|从未|從未|不曾|不会|不會|昨天|昨晚|当年|當年|从前|從前|那时|那時|回忆|回憶|\b(?:if|would|might|not|never|like|yesterday)\b/iu;
const otherPossessor = /(?:他|她|你|别人|別人|对方|對方|那人|病人|患者|某人|孩子|母亲|母親|父亲|父親|朋友)(?:自己)?的?\s*$/u;
const pronoun = /^[“「『"'*\s]*(?:她|他|she\b|he\b)/iu;
const speechAction = /说|說|答|道|问|問|看表|腕表|腕錶|手表|手錶|低语|低語|开口|開口|\b(?:said|says|replied|answered|watch)\b/iu;
const numeric = /^(?:\s*(?:[:：=]|是|为|為|约|約|大约|大約|每分钟|每分鐘|达到了?|達到了?|显示|顯示|记录为|記錄為|已|(?:升|降)(?:到|至)|(?:加快|放缓|放緩)至|was\b|is\b|of\b|at\b|reads?\b))*\s*([0-9]{1,3}(?:\.[0-9]+)?|[零〇一二两兩三四五六七八九十百]{1,6})(?![0-9])/iu;
const tempo = /^(?:\s*(?:正|也|又|已|着|著|是|变得|變得|开始|開始|忽然|突然|顿时|頓時|渐渐|漸漸|逐渐|逐漸|慢慢|明显|明顯|微微|稍微|一下子|不由|愈发|愈發|越发|越發|越来越|越來越|得|was\b|is\b|suddenly\b|gradually\b))*/iu;
const faster = /^(?:加快|加速|快了|急促|变快|變快|快起来|快起來|快得|跳得(?:很|更)?快|跳得急|猛跳|狂跳|raced\b|racing\b|sped up\b|quickened\b|accelerated\b)/iu;
const slower = /^(?:放慢|减慢|減慢|放缓|放緩|变慢|變慢|慢下来|慢下來|慢了|平缓下来|平緩下來|slowed\b|slowing\b|decelerated\b)/iu;
const cleanBeginning = text => text.trimStart().replace(/^[*“「『"\s]+/u, '');
const only = names => names.length === 1 ? names[0] : '';

function asNumber(token) {
    if (/^[0-9]/u.test(token)) return Number(token);
    const digits = '零一二三四五六七八九';
    let total = 0, digit = 0;
    for (const char of token.replace(/[两兩]/gu, '二').replace(/〇/gu, '零')) {
        if (char === '百' || char === '十') {
            total += (digit || 1) * (char === '百' ? 100 : 10);
            digit = 0;
        } else digit = digits.indexOf(char);
    }
    return total + digit;
}

function plainCue(term, tail) {
    const finalReading = tail.replace(/^\s*[从從][0-9]{1,3}(?:\.[0-9]+)?\s*(?=(?:升|降)(?:到|至))/u, '');
    const value = numeric.exec(finalReading);
    if (value) {
        const bpm = asNumber(value[1]);
        const rest = finalReading.slice(value[0].length).trimStart();
        const prefix = value[0].slice(0, -value[1].length);
        const perMinute = /每(?:分钟|分鐘|分)\s*$/u.test(prefix)
            || /^(?:bpm\b|(?:次|拍|下)\s*(?:[/／]\s*|每)(?:分钟|分鐘|分|min\b)|beats?\s*(?:per\s+|a\s+|each\s+|[/]\s*)(?:minute|min)\b)/iu.test(rest);
        const countedBeats = /^(?:次|拍|下|beats?\b|times?\b)/iu.test(rest);
        const isRateLabel = /心率|heart\s*rate/iu.test(term);
        const isReading = /[:：=]|(?:是|为|為|was|is|at|of|reads?)\s*$/iu.test(prefix);
        if (!perMinute && (countedBeats || (!isRateLabel && !isReading))) return null;
        if (bpm <= 0 || /^[-–~至到％%]|^(?:秒|分钟|分鐘)/u.test(rest)) return null;
        return { kind: 'literal', bpm, trend: '' };
    }
    const action = tail.replace(tempo, '').trimStart();
    if (faster.test(action)) return { kind: 'estimate', trend: 'faster' };
    if (slower.test(action)) return { kind: 'estimate', trend: 'slower' };
    return null;
}

function nameMatcher(names) {
    const escaped = [...names].sort((a,b) => b.length - a.length).map(name => {
        const literal = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
        return literal + (/[\p{Script=Latin}\d]$/u.test(name) ? '(?![\\p{Script=Latin}\\d_])' : '');
    });
    // A zero-width match lets the next candidate start inside a rejected name.
    const pattern = new RegExp('(?=(' + escaped.join('|') + '))', 'gu');
    return text => {
        const found = new Set();
        let next = 0;
        for (const match of text.matchAll(pattern)) {
            const name = match[1];
            if (match.index < next) continue;
            const before = text.slice(Math.max(0, match.index - 2), match.index);
            if (/^[\p{Script=Latin}\d]/u.test(name) && /[\p{Script=Latin}\d_]$/u.test(before)) continue;
            found.add(name);
            next = match.index + name.length;
        }
        return [...found];
    };
}

function* evidenceSegments(paragraph) {
    const sentences = /[^。！？!?；;\n.]+(?:\.(?=\d)\d+[^。！？!?；;\n.]*)*[。！？!?；;.]?[”」』"]*/gu;
    for (const match of paragraph.matchAll(sentences)) {
        const sentence = match[0].trim();
        const first = pulseWord.exec(sentence);
        if (first && pulseWord.test(sentence.slice(first.index + first[0].length)) && !/[“「『”」』"]/u.test(sentence)) {
            yield* sentence.match(/[^，,]+[，,]?/gu) || [];
        } else yield sentence;
    }
}

function paragraphCues(paragraph, author, namesIn) {
    const cues = [];
    let previous = '';
    let speech = null;
    for (const quote of evidenceSegments(paragraph)) {
        const whole = cleanBeginning(quote);
        const people = namesIn(whole);
        const topic = only(people);
        const cue = pulseWord.exec(quote);
        const previousTopic = previous;
        previous = topic && whole.startsWith(topic) ? topic : '';
        // Remember the speaker across sentence punctuation inside the same quoted speech.
        const open = /[“「『"]/.exec(quote);
        const startInSpeech = speech !== null;
        if (open && !startInSpeech) {
            const intro = cleanBeginning(quote.slice(0,open.index));
            const speaker = only(namesIn(intro));
            speech = !intro ? (previousTopic || author)
                : speaker && intro.startsWith(speaker) && speechAction.test(intro) ? speaker : '';
        }
        const speakerAtCue = startInSpeech || (open && cue && open.index < cue.index) ? speech : null;
        if (/[”」』]/.test(quote) || (quote.includes('"') && (startInSpeech || quote.indexOf('"') !== quote.lastIndexOf('"')))) speech = null;
        if (!cue || nonCurrent.test(quote)) continue;
        const head = quote.slice(0, cue.index);
        const tail = quote.slice(cue.index + cue[0].length);
        if (pulseWord.test(tail)) continue;
        const signal = plainCue(cue[0], tail);
        if (!signal || /听(?:见|到)(?:了)?\s*$|聽(?:見|到)(?:了)?\s*$|像\s*$/u.test(head)) continue;

        const namedOwner = namesIn(head).find(name => {
            const suffix = head.slice(head.lastIndexOf(name) + name.length);
            return /^\s*(?:的|自己(?:的)?|['’]s)?\s*$/iu.test(suffix);
        });
        const quotedAt = Math.max(head.lastIndexOf('“'), head.lastIndexOf('「'), head.lastIndexOf('『'), head.lastIndexOf('"'));
        const spoken = quotedAt >= 0 ? head.slice(quotedAt + 1) : head;
        let owner = '';
        if (namedOwner && !/(?:和|与|與|及|、|或)\s*$/u.test(head.slice(0,head.lastIndexOf(namedOwner)))) owner = namedOwner;
        else if (/(?:我的|我|\bmy\s+)\s*$/iu.test(spoken) || (/^(?:我|I\b)/iu.test(cleanBeginning(spoken))
            && !people.length && !/(?:他|她|你|的\s*$|别人|別人|对方|對方|孩子|患者|病人)/u.test(spoken.slice(1)))) {
            if (speakerAtCue !== null) owner = speakerAtCue;
            else if (!people.length || only(people) === author) owner = author;
        } else if (speakerAtCue === null && !/[“「『"]/u.test(quote)) {
            if (!people.length && previousTopic && pronoun.test(whole)
                && !/(?:他|她|其|对方|對方|别人|別人|的\s*$)/u.test(cleanBeginning(head).replace(/^(?:她|他|she\b|he\b)(?:自己(?:的)?|的)?/iu, ''))) owner = previousTopic;
            else if (topic && whole.startsWith(topic) && !otherPossessor.test(head) && !/的\s*$/u.test(head)
                && !/(?:他|她|你|对方|對方|别人|別人|孩子|病人|患者)/u.test(head.slice(topic.length))) owner = topic;
        }
        if (owner) cues.push({ owner, ...signal, quote });
    }
    return cues;
}

export function createHeartReader() {
    let cache = new WeakMap(), optionsKey = '';
    return {
        reset() { cache = new WeakMap(); optionsKey = ''; },
        read(chat, actorName, knownNames = [], preprocessRules = []) {
            const messages = Array.isArray(chat) ? chat : [];
            const floor = messages.length - 1;
            if (!actorName) return { floor, reading: null, history: [] };
            const names = [...new Set([actorName, ...knownNames, ...messages.map(m => m?.name)].filter(n => typeof n === 'string' && n.trim()))];
            names.sort();
            const key = JSON.stringify([names, preprocessRules]);
            if (key !== optionsKey) { cache = new WeakMap(); optionsKey = key; }
            const namesIn = nameMatcher(names);
            let reading = null;
            const history = [];
            for (let index = 0; index <= floor; index++) {
                const message = messages[index];
                const body = message?.mes;
                if (!body || typeof body !== 'string' || message.is_user || message.is_system) continue;
                let saved = cache.get(message);
                if (!saved || saved.body !== body || saved.swipe !== message.swipe_id || saved.author !== message.name) {
                    let cues = [];
                    if (pulseWord.test(body)) {
                        try {
                            const prose = filterJudgeText(body.replace(/<(think|thinking|analysis|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/giu, ''), { preprocessRules }).text;
                            cues = prose.split(/\n+/u).flatMap(p => paragraphCues(p, message.name, namesIn));
                        } catch { /* Invalid stored text filters leave the whole floor unread. */ }
                    }
                    saved = { body, author:message.name, swipe:message.swipe_id, cues };
                    cache.set(message,saved);
                }
                const attributed = saved.cues.filter(c => c.owner === actorName);
                const cue = findLast(attributed, c => c.kind === 'literal') || attributed.at(-1);
                if (!cue) continue;
                const previous = reading?.bpm ?? 72;
                const bpm = cue.kind === 'literal' ? cue.bpm : cue.trend === 'faster'
                    ? Math.min(previous + 12, Math.max(180, previous)) : Math.max(previous - 12, Math.min(42, previous));
                reading = { floor:index, bpm, kind:cue.kind, trend:cue.trend, quote:cue.quote };
                history.push(reading);
            }
            return { floor, reading, history };
        },
    };
}
