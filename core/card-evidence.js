import { hashString } from './prompt.js';

const boundary = /[。！？.!?；;\r\n]/u;
const precedingFraming = /(?:以下|下文|下一(?:句|条)).{0,18}(?:只是|仅作|只作|假设|举例|不再|作废|撤销|仅适用|只适用|失效)/u;
const followingFraming = /(?:上述|上文|上一(?:句|条)|这(?:一)?(?:句|条|个说法|项设定)|该(?:句|条|设定)).{0,18}(?:只是|仅作|只作|假设|举例|不再|作废|撤销|仅适用|只适用|失效)/u;
const scopeHeading = /^(?:#{1,6}\s*)?(?:【|\[)?(?:限定对象|适用范围|适用对象|仅对|只对|仅在|只在|开场|当前阶段).{0,32}[：:】\]]$/u;
const revoked = /仅(?:作为|作)反例|只(?:作为|作)反例|只是(?:假设|例句|旧设定|旧版本)|作废|撤销|失效|不再适用|不再成立/u;
const separator = /[。！？.!?；;\s]/u;

function sentenceStart(text, from) {
    while (from > 0 && !boundary.test(text[from - 1])) from--;
    return from;
}

function sentenceEnd(text, from) {
    while (from < text.length && !boundary.test(text[from])) from++;
    return from;
}

function trimSentence(text) {
    return text.trim().replace(/[。！？.!?；;]+$/u, '').trim().replace(/\s+/gu, ' ');
}

export function cardEvidenceContext(text, quote) {
    if (typeof text !== 'string' || !quote) return null;
    const at = text.indexOf(quote);
    if (at < 0 || text.indexOf(quote, at + 1) !== -1) return null;
    const start = sentenceStart(text, at);
    const end = boundary.test(quote.at(-1)) ? at + quote.length - 1 : sentenceEnd(text, at + quote.length);
    let prior = start - 1, next = end + 1;
    while (prior >= 0 && separator.test(text[prior])) prior--;
    while (next < text.length && separator.test(text[next])) next++;
    const before = trimSentence(text.slice(sentenceStart(text, prior + 1), prior + 1));
    const after = trimSentence(text.slice(next, sentenceEnd(text, next)));
    const sentence = trimSentence(text.slice(start, end));
    const qualifier = [(precedingFraming.test(before) || scopeHeading.test(before)) && before,
        followingFraming.test(after) && after].filter(Boolean).join(' ');
    return { sentence, qualifier };
}

export function supersededCardEvidence(context) {
    return Boolean(context && revoked.test(context.qualifier));
}

export function cardEvidenceKey(context) {
    if (!context) return '';
    const passage = JSON.stringify(context);
    return `${passage.length}:${hashString(passage)}:${hashString([...passage].reverse().join(''))}`;
}

export function sameCardEvidence(text, quote, original, sameVersion) {
    const present = cardEvidenceContext(text, quote);
    if (!present) return !original && sameVersion && typeof text === 'string' && Boolean(quote) && text.includes(quote);
    if (supersededCardEvidence(present)) return false;
    if (original) return cardEvidenceKey(present) === original;
    return sameVersion || !present.qualifier && present.sentence === trimSentence(quote);
}

export function sameFloorEvidence(left, right) {
    return Boolean(left.quote && left.quote === right.quote
        && (left.currentQuote || left.quote) === (right.currentQuote || right.quote));
}

// An event ID belongs to a model reply until it is tied to verified floor text.
// Partial reanalysis can renumber the remaining proposals when omitting a row.
export function reconcileFloorEventIds(previous, incoming, slot) {
    const knownIds = new Set(previous.map(row => row.eventId));
    const reserved = new Set([...knownIds, ...incoming.map(row => row.eventId)]);
    const matches = incoming.map(row => previous.find(old => slot(old) === slot(row) && sameFloorEvidence(old, row)));
    const aliases = new Map(), collisions = new Map();
    for (const [index, row] of incoming.entries()) {
        const match = matches[index];
        if (!match?.eventId) continue;
        const ids = aliases.get(row.eventId) || new Set();
        ids.add(match.eventId);
        aliases.set(row.eventId, ids);
    }
    function unclaimedId(row) {
        if (!knownIds.has(row.eventId)) return row.eventId;
        if (!collisions.has(row.eventId)) {
            const base = 'reanalysis-' + hashString(JSON.stringify([row.turnId, row.eventId]));
            let id = base;
            for (let n = 2; reserved.has(id); n++) id = base + '-' + n;
            reserved.add(id);
            collisions.set(row.eventId, id);
        }
        return collisions.get(row.eventId);
    }
    return incoming.map((row, index) => {
        const match = matches[index];
        const ids = aliases.get(row.eventId);
        const sharedId = ids?.size === 1 ? ids.values().next().value : '';
        const eventId = match?.eventId || sharedId || unclaimedId(row);
        return { ...row, eventId, ...(Number.isFinite(match?.sequence) ? { sequence: match.sequence } : {}) };
    });
}

const authorSection = /^\s*(?:#{1,6}\s*)?(?:【\s*)?(?:第\s*[一二三四五六七八九十\d]+\s*(?:组|个?阶段|段)|阶段\s*[一二三四五六七八九十\d]+|(?:试探值|任务进度|探索度|战斗值)\s*[:：]|(?:人物关系|当前关系|感情发展|情感发展|关系阶段|任务进程|剧情进程|玩法规则)\s*[:：】])/u;

export function authorRulePassage(text, quote) {
    if (typeof text !== 'string' || !quote) return {};
    const at = text.indexOf(quote);
    if (at < 0 || text.indexOf(quote, at + 1) >= 0) return {};
    const end = at + quote.length;
    const headings = [...text.matchAll(/^.*$/gmu)].filter(line => authorSection.test(line[0]));
    const previousHeading = headings.filter(line => line.index <= at).at(-1)?.index;
    const nextHeading = headings.find(line => line.index >= end)?.index ?? text.length;
    const paragraphs = [...text.matchAll(/\r?\n[\t ]*\r?\n/gu)];
    const previousParagraph = paragraphs.filter(line => line.index + line[0].length <= at).at(-1);
    const nextParagraph = paragraphs.find(line => line.index >= end)?.index ?? text.length;
    const start = previousHeading ?? (previousParagraph ? previousParagraph.index + previousParagraph[0].length : 0);
    const stop = previousHeading === undefined ? Math.min(nextParagraph, nextHeading) : nextHeading;
    const original = text.slice(start, stop);
    return { sourcePassage: original.trim(), sourceOffset: start + (original.length - original.trimStart().length) };
}

