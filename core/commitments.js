import { hashString } from './prompt.js';

export const COMMITMENT_KINDS = Object.freeze([
    'undertake', 'acknowledge', 'condition_met', 'progress', 'fulfill', 'expire', 'breach', 'release',
]);
export const COMMITMENT_LABELS = Object.freeze({
    conditional: '待条件', pending: '待履行', partial: '部分履行', fulfilled: '已履行',
    expired: '到期结果未明', broken: '已证实失约', released: '已解除',
});

const text = value => typeof value === 'string' ? value.trim() : '';
const roles = ['actor', 'user'];
const promise = /答应|承诺|保证|约好|约定|说定|说好了|一言为定|我也会|各自.{0,12}(?:交换|交付)|交换各自|\b(?:promise[sd]?|give (?:you|my) word|agreed to|we (?:will|shall) exchange)\b/iu;
const ownPromise = /^[“「『"'‘\s]*(?:我(?:(?:现在|这就|在这里|向你|跟你|对你|郑重|也|一定会)[，,\s]*){0,3}(?:答应|承诺|保证|也会)|I\s+(?:(?:now|also|hereby|solemnly)\s+){0,2}(?:promise|give you my word)\b)/iu;
const mutual = /双方(?:都|共同)|两人(?:都|共同|分别)|都(?:答应|承诺|保证)|分别(?:答应|承诺)|\b(?:both agreed|each promised)\b/iu;
const hypothetical = /(?:可不可以|能不能|要不要|愿不愿意|有机会想|只是想|打算|并不|没有|并未|尚未|还没|未曾|不愿|拒绝)(?:[^。！？!?；;]{0,14})(?:答应|承诺|保证|约定)|(?:没|不)(?:有|再)?(?:答应|承诺|保证)|\b(?:might promise|never promised|did not promise|would you|what if)\b/iu;
const achieved = /已经|已(?:经)?(?:把|将|发|交|寄|送|签|付|完|做|到|收到)|如约|兑现|完成|履行|(?:发|送|交|寄|付|签|收)了|抵达|交到|\b(?:has|have|already|delivered|sent|received|finished|completed|fulfilled|handed|paid|arrived)\b/iu;
const unfulfilled = /尚未|还没|并未|没有|未能|未(?:收到|发出|交付|完成|履行|到场)|打算|计划|尚待|准备|将(?:会|于|要)|试图|声称|听说|据说|好像|似乎|\b(?:not yet|will|plans? to|intends? to|claims? to|allegedly|perhaps)\b/iu;
const incomplete = /只(?:发|交|寄|送|付|做|到|完成|写|收到|有)|仅|部分|一半|剩下|其余|第[一二三四五六七八九十\d]+[页份件项]|\b(?:only|partial|first page|half|rest of)\b/iu;
const receipt = /亲手交|当面交|交到.{0,8}(?:手中|手里)|确(?:认|保).{0,12}收到|收(?:到|讫)|签收|\b(?:received|receipt|hand delivered|in person|signed for)\b/iu;
const sending = /发(?:给|出|送)|寄(?:给|出|送)|发送|\b(?:sent|send|mailed)\b/iu;
const acknowledgment = /听(?:见|清|到).{0,15}(?:答应|承诺|保证|约定)|明确知[晓道]|同意|应允|接受|点头说好|\b(?:heard the promise|acknowledged|accepted|agreed)\b/iu;
const breakProof = /失约|违约|爽约|未赴约|没有按约|没能履行|\b(?:broke the promise|failed to fulfill|missed the appointment)\b/iu;
const expireProof = /(?:截止|期限|约定时间).{0,12}(?:已过|已经过去|届满|过去了)|期限已届满|\b(?:deadline passed|deadline has passed|expired)\b/iu;
const releaseProof = /双方.{0,16}(?:同意|解除|作废|取消)|两人.{0,16}(?:同意|都答应).{0,12}(?:取消|作废|不用|不必)|(?:不用|不必)再.{0,20}(?:履行|兑现)|\b(?:mutually agreed to cancel|released .* from the promise)\b/iu;

function includesName(proof, names) {
    const source = proof.toLowerCase();
    return names.map(text).some(name => name && name !== '{{user}}' && source.includes(name.toLowerCase()));
}

function namesFor(role, context) {
    return role === 'actor' ? [context.actorName] : [context.playerName, ...(context.playerAliases || [])];
}

function explicitPromisor(quote, context) {
    const marker = quote.search(promise);
    const lead = quote.slice(0, marker).split(/[，,。！？!?；;\n]/u).at(-1).toLowerCase();
    const named = roles.flatMap(role => namesFor(role, context).map(text).filter(Boolean).map(name => ({ role, name: name.toLowerCase() })));
    const directed = named.flatMap(({name}) => ['向', '对', '朝', '跟', '给', '和'].map(preposition => lead.lastIndexOf(preposition + name)))
        .filter(index => index >= 0);
    const subject = directed.length ? lead.slice(0, Math.min(...directed)) : lead;
    const labels = named.map(({role, name}) => ({role, offset: subject.lastIndexOf(name)})).filter(row => row.offset >= 0);
    const nearest = Math.max(-1, ...labels.map(row => row.offset));
    const rolesAt = new Set(labels.filter(row => row.offset === nearest).map(row => row.role));
    return rolesAt.size === 1 ? rolesAt.values().next().value : '';
}

export function normalizeCommitmentEvent(raw, stamp) {
    if (!raw || !COMMITMENT_KINDS.includes(raw.kind) || !roles.includes(raw.promisor)
        || !roles.includes(raw.recipient) || raw.promisor === raw.recipient
        || !text(stamp?.turnId) || !text(stamp?.eventId) || !text(stamp?.quote)) return null;
    const kind = raw.kind;
    const quote = text(stamp.quote);
    const literal = value => {
        const part = text(value);
        return part && quote.includes(part) ? part : '';
    };
    const action = kind === 'undertake' ? literal(raw.action) : '';
    if (kind === 'undertake' && !action) return null;
    const commitmentId = kind === 'undertake' ? text(raw.commitmentId)
        || 'promise:' + hashString(JSON.stringify([stamp.turnId, raw.promisor, raw.recipient, action, quote])) : text(raw.commitmentId);
    if (!commitmentId || !roles.includes(raw.speaker) && raw.speaker !== 'narrator') return null;
    return {
        ...stamp, record: 'commitment', kind, commitmentId,
        promisor: raw.promisor, recipient: raw.recipient, speaker: raw.speaker,
        action, condition: literal(raw.condition), due: literal(raw.due), place: literal(raw.place),
        criterion: literal(raw.criterion), result: literal(raw.result), acknowledgment: literal(raw.acknowledgment), link: literal(raw.link),
        trigger: literal(raw.trigger), actionCue: literal(raw.actionCue),
    };
}

function currentClause(body, quote, result) {
    const matches = [];
    for (let occurrence = body.indexOf(quote); occurrence >= 0; occurrence = body.indexOf(quote, occurrence + quote.length)) {
        const offset = occurrence + quote.indexOf(result);
        const before = body.slice(0, offset).split(/[，,。！？!?；;\n]/u).at(-1);
        const after = body.slice(offset + result.length).split(/[，,。！？!?；;\n]/u)[0];
        matches.push(before + result + after);
    }
    return matches;
}

function firstPersonPromise(quote) {
    if (ownPromise.test(quote)) return quote;
    return [...quote.matchAll(/“[^”\r\n]+”|「[^」\r\n]+」|『[^』\r\n]+』|"[^"\r\n]+"|‘[^’\r\n]+’/gu)]
        .find(match => ownPromise.test(match[0]))?.[0] || '';
}

function directVoice(body, quote, role, context) {
    const alternatives = names => names.map(text).filter(Boolean)
        .map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    const speaker = alternatives(namesFor(role, context));
    if (!speaker) return false;
    const target = alternatives(namesFor(role === 'actor' ? 'user' : 'actor', context));
    const speech = '(?:(?:低声|轻声|终于|郑重|坦率地|直截了当|私下|又|则)\\s*)?(?:说(?:道)?|答道|回答|道|承诺|写道|said|replied|wrote)\\s*[:：，,]';
    const namedSpeech = new RegExp(`^(?:${speaker})\\s*(?:[:：]|${speech})$`, 'iu');
    const addressedSpeech = target
        ? new RegExp(`^(?:${speaker})\\s*(?:对(?:着)?|向|朝(?:着)?|跟)\\s*(?:${target})[，,]?\\s*${speech}$`, 'iu')
        : null;
    const addressedInQuote = target && new RegExp(`(?:答应|承诺|保证|\\bpromise(?:d)?\\s+)\\s*(?:${target})`, 'iu').test(quote);
    const directHost = role === 'actor' && context.directPair === true && context.messageName === context.actorName;
    const directAddressee = directHost && (/你|\byou\b/iu.test(quote) || addressedInQuote);
    let found = false;
    for (let at = body.indexOf(quote); at >= 0; at = body.indexOf(quote, at + quote.length)) {
        const prefix = body.slice(0, at).replace(/[“「『"‘\s]+$/u, '');
        const intro = prefix.split(/[。！？!?；;\n]/u).at(-1).trim();
        if (!addressedSpeech?.test(intro) && !(directAddressee && (!prefix || namedSpeech.test(intro)))) return false;
        found = true;
    }
    return found;
}

// Accreditation is intentionally conservative: the same local passage must name
// the participants and independently establish the specific event reported.
export function verifyCommitmentCandidate(raw, context) {
    const quote = text(raw?.quote);
    const currentQuote = text(raw?.currentQuote) || quote;
    if (raw?.current !== true || raw.sourceType !== 'present' || !quote || !currentQuote
        || !context.gate({ ...raw, currentQuote })) return false;
    const grounded = normalizeCommitmentEvent({ ...raw, ...(raw.kind === 'undertake' ? { commitmentId: '' } : {}) }, {
        turnId: context.turnId, eventId: raw.eventId, quote,
    });
    if (!grounded) return false;
    const passage = `${currentQuote} ${quote}`;
    const named = role => includesName(passage, namesFor(role, context));
    const pronoun = /我|\bi\b/iu.test(quote) && /你|\byou\b/iu.test(quote);
    const narrator = grounded.speaker === 'narrator';
    const pair = named(grounded.recipient) && named(grounded.promisor);
    const identifiesPerformingParty = named(grounded.promisor) || pronoun && grounded.speaker === grounded.promisor;
    const result = grounded.result || quote;
    const directResult = !unfulfilled.test(result)
        && currentClause(text(context.bodyText) || passage, quote, result).some(clause => !unfulfilled.test(clause));
    switch (grounded.kind) {
    case 'undertake': {
        // Narration or a script label can override the host message author.
        // Ground a quoted speaker and addressee before binding a first-person promise.
        const quoted = firstPersonPromise(quote);
        const directStatement = quoted && (grounded.speaker === grounded.promisor || narrator)
            && directVoice(text(context.bodyText) || passage, quoted, grounded.promisor, context);
        if (quoted && (!directStatement || /(?:答应|承诺|保证)(?:了)?(?:自己|我自己|本人)|\bpromised?\s+(?:to\s+)?myself\b/iu.test(quoted))) return false;
        const hasMutualConsent = mutual.test(quote) || /交换各自|exchange our own/iu.test(quote) && /提议.{0,40}(?:回答|答应|同意|说好)|\b(?:proposed|suggested).{0,60}(?:agreed|accepted)\b/iu.test(passage);
        const explicit = explicitPromisor(quote, context) || explicitPromisor(currentQuote, context);
        return (pair || directStatement) && (hasMutualConsent || (grounded.speaker === grounded.promisor || narrator)
            && (explicit === grounded.promisor || !explicit && directStatement))
            && promise.test(quote) && !hypothetical.test(quote) && !/[?？]/u.test(quote)
            && !/^(?:希望|打算|有机会|或许|也许|\b(?:hope|plan|maybe)\b)/iu.test(grounded.action)
            && (!text(raw.acknowledgment) || Boolean(grounded.acknowledgment && acknowledgment.test(grounded.acknowledgment)));
    }
    case 'acknowledge':
        return named(grounded.recipient) && acknowledgment.test(result) && directResult;
    case 'condition_met':
        return pair && Boolean(grounded.result) && achieved.test(result) && directResult;
    case 'progress':
    case 'fulfill':
        return (receipt.test(result) ? named(grounded.recipient) : identifiesPerformingParty)
            && Boolean(grounded.result) && achieved.test(result) && directResult;
    case 'expire':
        return expireProof.test(result) && directResult;
    case 'breach':
        return pair && breakProof.test(result) && !/(?:也许|可能|猜|怀疑|听说|据说|\b(?:maybe|perhaps|suspects?)\b)/iu.test(result);
    case 'release':
        return named(grounded.recipient) && releaseProof.test(result) && !unfulfilled.test(result);
    default:
        return false;
    }
}

export function collectCommitmentEvents(rows, context, prior, eventStamp) {
    const local = new Map();
    const known = new Map(prior.map(entry => [entry.id, entry]));
    const candidates = Array.isArray(rows) ? rows.slice() : [];
    const events = [];
    for (const raw of candidates.sort((a, b) => (a?.sequence ?? 0) - (b?.sequence ?? 0))) {
        if (!verifyCommitmentCandidate(raw, context)) continue;
        const reference = text(raw.commitmentId);
        const alias = JSON.stringify([reference, raw.promisor, raw.recipient]);
        const priorId = local.get(alias) || reference;
        const event = normalizeCommitmentEvent({ ...raw, commitmentId: raw.kind === 'undertake' ? '' : priorId }, eventStamp(raw));
        if (event.kind === 'undertake') {
            local.set(alias, event.commitmentId);
            known.set(event.commitmentId, event);
        } else {
            const origin = known.get(event.commitmentId);
            if (!origin || origin.promisor !== event.promisor || origin.recipient !== event.recipient
                || !event.link || event.link.length < 2
                || ![origin.action, origin.criterion, origin.condition, origin.due].some(part => part?.includes(event.link))
                || (['progress', 'fulfill'].includes(event.kind) && !event.result.includes(event.link))) continue;
        }
        events.push(event);
    }
    return events;
}

function fulfilled(promiseRow, event) {
    const result = event.result;
    const required = promiseRow.criterion || promiseRow.action;
    // Acknowledgment of a promise and dispatch of an item do not prove that
    // the recipient got it. A specified partial result stays partial.
    if (incomplete.test(result) && !/(?:全部|两页都|已发齐|全部完成|\ball\b)/iu.test(result)) return false;
    if (receipt.test(required)) return receipt.test(result);
    if (sending.test(required)) return sending.test(result) || receipt.test(result);
    return achieved.test(result);
}

export function projectCommitments(events) {
    const entries = new Map();
    const ordered = [...events].sort((a, b) => a.order - b.order || a.sequence - b.sequence);
    for (const event of ordered) {
        const { commitmentId: id, kind } = event;
        let entry = entries.get(id);
        if (kind === 'undertake') {
            if (entry) continue;
            entry = {
                id, promisor: event.promisor, recipient: event.recipient, action: event.action,
                condition: event.condition, due: event.due, place: event.place, criterion: event.criterion,
                trigger: event.trigger, actionCue: event.actionCue,
                status: event.condition ? 'conditional' : 'pending', acknowledged: Boolean(event.acknowledgment),
                result: '', turnId: event.turnId, events: [event],
            };
            entries.set(id, entry);
            continue;
        }
        if (!entry || entry.promisor !== event.promisor || entry.recipient !== event.recipient
            || entry.events.some(previous => previous.turnId === event.turnId && previous.eventId === event.eventId && previous.kind === kind)) continue;
        if (kind === 'acknowledge') entry.acknowledged = true;
        else {
            if (['fulfilled', 'broken', 'released'].includes(entry.status)) continue;
            if (kind === 'condition_met' && entry.status === 'conditional') entry.status = 'pending';
            else if (kind === 'progress' || kind === 'fulfill') {
                if (entry.status === 'conditional') continue;
                entry.status = kind === 'fulfill' && fulfilled(entry, event) ? 'fulfilled' : 'partial';
            } else if (kind === 'expire' && entry.due && entry.status !== 'conditional') entry.status = 'expired';
            else if (kind === 'release' && entry.status !== 'expired') entry.status = 'released';
            else if (kind === 'breach' && entry.status !== 'conditional') entry.status = 'broken';
            else continue;
            if (event.result) entry.result = event.result;
        }
        entry.turnId = event.turnId;
        entry.events.push(event);
    }
    return [...entries.values()].reverse();
}
