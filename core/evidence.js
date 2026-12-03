import { confirmsElapsed } from './story-clock.js';
import { findLastIndex } from './array-search.js';

const changeGroups = [
    'emotionUpdates', 'immediateEmotionUpdates', 'releaseUpdates',
    'desireUpdates', 'driveUpdates', 'motivationUpdates',
];
const contextualTypes = new Set(['recall', 'reinterpretation', 'first_learning']);
const containerId = /anima_(?:chat_history|knowledge)_container/iu;
const missingExplanation = /^(?:无|未知|不明|无关|有关联?|相关|不适用|同上|同一事件|引发了?反应|none|unknown|related|n\/a|null)[。.！!]?$/iu;

function text(value) {
    return typeof value === 'string' ? value.trim().replace(/\s+/gu, ' ') : '';
}

function hasWords(quote) {
    return /[\p{L}\p{N}].*[\p{L}\p{N}]/u.test(quote);
}

function reactionFromJoinedQuote(quote, fact) {
    const { anchorQuote, reactionQuote } = fact;
    if (!anchorQuote || !reactionQuote || anchorQuote === reactionQuote
        || !quote.startsWith(anchorQuote) || !quote.endsWith(reactionQuote)
        || quote.length < anchorQuote.length + reactionQuote.length) return '';
    const join = quote.slice(anchorQuote.length, quote.length - reactionQuote.length);
    return /^[\s,，、.。!！?？;；:：…—–-]*$/u.test(join) ? reactionQuote : '';
}

const mildJoy = /(?:有|略有)?(?:一?点|些许|微微|稍微)[的地]?(?:高兴|开心|愉悦|欣喜)|\b(?:a little|slightly) (?:happy|pleased|glad)\b/iu;
const strongAffect = /强烈|极度|极其|极为|难以克制|无法抑制|快要崩溃|几乎.{0,10}(?:压倒|无法|不能)|\b(?:overwhelming|extreme|completely overcome|uncontrollable)\b/iu;
const explicitExtremes = [
    ['joy', /欣喜若狂|喜[到得].{0,12}(?:发抖|说不出话|失控)/u, /兴奋|欣喜|高兴|狂喜|愉悦|开心|\b(?:joy|delight|happy)\b/iu],
    ['fear', /惊恐万分|怕[到得].{0,12}(?:发抖|说不出话|失控)/u, /惊恐|恐惧|害怕|惊惧|\b(?:terror|fear|afraid)\b/iu],
    ['anger', /怒不可遏|怒[到得].{0,12}(?:发抖|说不出话|失控)/u, /愤怒|怒火|生气|恼怒|\b(?:rage|anger|angry)\b/iu],
    ['sadness', /痛不欲生|悲[到得].{0,12}(?:发抖|说不出话|失控)/u, /悲伤|悲痛|难过|\b(?:grief|sadness|sad)\b/iu],
];
const continuedAffect = /(?:依然|依旧|仍然?|还是|持续|照样).{0,10}(?:内疚|愧疚|焦虑|悲伤|害怕|紧张|惭愧|难过|生气|愤怒)|\bstill (?:felt |feels )?(?:guilty|afraid|sad|anxious|angry)\b/iu;
const affectChange = /再次|一阵|重新|忽然|猛然|越想越|加(?:深|重|剧)|更加|更(?:恼|难|气|内疚|愧疚|焦虑|害怕)|减轻|退(?:去|尽)|松解|消(?:失|退)|\b(?:again|stronger|worse|deepened|intensified)\b/iu;
const unrealizedResult = /(?:始终|一直|仍然?|还|并|根本|最终)?(?:没(?:有|能)?|未(?:能|曾)?|尚未)(?:得到|收到|等到|获得|看见|听见)?(?:答复|回复|回信|回应|确认|归还|交(?:付|给)|完成|解决|到账|送达|收到|做到|达成)|\b(?:no|without an?) (?:answer|reply|response|confirmation)|\b(?:was not|not yet) (?:delivered|completed|fulfilled|received)/iu;

function supportsExtreme(row, quote) {
    const witnesses = explicitExtremes.filter(([, idiom]) => idiom.test(quote));
    if (witnesses.some(([id]) => id === row.emotionId)) return true;
    const specific = explicitExtremes.find(([id]) => id === row.emotionId);
    if (specific && !specific[2].test(quote)) return false;
    return strongAffect.test(quote);
}

function resultStillUnrealized(quote) {
    const clauses = quote.split(/[，,。！？!?；;\n]/u);
    const lastNegative = findLastIndex(clauses, clause => unrealizedResult.test(clause));
    if (lastNegative < 0) return false;
    const initialReply = /(?:没有|没|尚未|未)(?:收到|得到|等到|获得)(?:任何|明确的|确切的|正式的|对方的|同一份)?(?:答复|回复|回信|回应)/u;
    const confirmedReply = /(?:终于|这才|随后|已经|总算)(?:收到|得到|等到|获得)(?:明确的|确切的|正式的|对方的|同一份)?(?:答复|回复|回信|回应)/u;
    return !initialReply.test(clauses[lastNegative])
        || !clauses.slice(lastNegative + 1).some(clause => confirmedReply.test(clause));
}

function semanticReason(group, row, quote) {
    if (group === 'immediateEmotionUpdates') {
        if (row.value >= 90 && !supportsExtreme(row, quote)) return '极强即时情绪缺少对应程度的引文';
        if (row.value === 0 && continuedAffect.test(quote) && !affectChange.test(quote)) return '引文仍在延续感受，未证实归零';
        if (row.emotionId === 'joy' && row.value > 0 && /(?:毫不|并不|并没(?:有)?|没有一点|一点也不)(?:高兴|开心|愉悦|欣喜)/u.test(quote)) return '引文明示没有这种愉悦';
    }
    if (group === 'emotionUpdates' && row.S > 0 && continuedAffect.test(quote) && !affectChange.test(quote)) {
        return '引文仅说明延续，未证实新刺激或加重';
    }
    if ((group === 'emotionUpdates' || group === 'immediateEmotionUpdates') && row.emotionId === 'anticipation'
        && /(?:有点|有些|想|打算|计划|准备|希望)/u.test(quote) && !/期待|盼|憧憬|迫不及待|等不及|\blook(?:s|ed)? forward\b/iu.test(quote)) {
        return '引文只说明意愿或计划，缺少独立的期待依据';
    }
    if (group === 'releaseUpdates' && row.Q === 100 && resultStillUnrealized(quote)) return '引文表明结果尚未达成，未证实起因已完全解决';
    if (group === 'desireUpdates' && row.status === 'satisfied' && resultStillUnrealized(quote)) return '引文表明目标结果尚未达成';
    return '';
}

function hasLinkExplanation(connection, anchor, reaction) {
    return hasWords(connection) && !missingExplanation.test(connection)
        && connection !== anchor && connection !== reaction;
}

function separateQuotes(target, anchor, reaction) {
    // A single old quote supplied twice, even with a shorter excerpt, cannot
    // establish both a present trigger and the character's new response.
    return anchor && reaction && !anchor.includes(reaction) && !reaction.includes(anchor)
        && (target.indexOf(anchor) + anchor.length <= target.lastIndexOf(reaction)
            || target.indexOf(reaction) + reaction.length <= target.lastIndexOf(anchor));
}

function isMemoryReference(quote) {
    return /回忆(?:起|里|中|当时)|回想|想起|记起|忆起|记忆[里中]|往事[里中]|重提旧事|(?:还|只)记得|\b(?:in (?:that|the|a) memory|in retrospect|remembered|recalled|flashback)\b/iu.test(quote);
}

const pastFrame = /(?:当年|那一年|那年|彼时|那时候|那时的|多年前|小时候|曾经|当时曾|那天曾)|\b(?:back then|at that time|years ago|in (?:her|his|their) childhood)\b/iu;
const currentFrame = /(?:此刻|眼前|现在|这一刻|如今|这才|这回|直到今天|方才意识到|终于明白)|\b(?:right now|this time|only now|at present)\b/iu;
const interruption = /(?:却|但|而)(?:突然|忽然|猛地)|打断了?(?:.{0,10})(?:回忆|思绪)|(?:从|自)(?:回忆|思绪)中(?:惊醒|回过神)|\b(?:interrupted (?:her|his|their) thoughts|broke (?:her|his|their) reverie)\b/iu;

function onlyRecollects(quote) {
    // "She remembered the letter" establishes recall but gives no material
    // response. An additional reaction can be quoted as its own clause.
    const clauses = quote.split(/[，,。.!！？?；;]/u).map((part) => part.trim()).filter(Boolean);
    const recall = /^(?:.{0,12}?(?:想起|回忆起|回想起|记起|忆起|还记得)|.{0,8}(?:复述|重述)(?:了|起)?(?:往事|旧事|这件事))|^(?:[\p{L}'’-]+\s+){0,3}(?:remember(?:s|ed)?|recalled)\b/iu;
    const reappraisal = /(?:引得|不禁|忍不住|竟[又使让]|却[又才]|才(?:发现|察觉|懂得|明白)|(?:不愿|害怕|拒绝)再)/u;
    return clauses.some((clause) => recall.test(clause)) && clauses.every((clause) =>
        !reappraisal.test(clause) && (recall.test(clause) || (pastFrame.test(clause) && !currentFrame.test(clause))));
}

function makeVerifier(appraisal, options) {
    const target = text(options.targetText);
    const sentenceStarts = [0, ...Array.from(target.matchAll(/[。.!！？?；;]/gu), (item) => item.index + 1)];
    const background = (options.backgroundTexts || []).map(text).filter(Boolean);
    const reserved = new Set(Array.from(options.reservedEvidenceIds || [], (id) => String(id).trim()).filter(Boolean));
    const history = (appraisal.characters || []).flatMap((actor) => (actor.facts || [])
        .filter((fact) => fact.type === 'background')
        .flatMap((fact) => [text(fact.anchorQuote), text(fact.reactionQuote)])
        .filter((quote) => hasWords(quote) && target.includes(quote)));

    function inTarget(quote) {
        return hasWords(quote) && target.includes(quote);
    }

    function currentQuote(quote) {
        return inTarget(quote)
            && !background.some((entry) => entry.includes(quote))
            && !history.some((entry) => entry.includes(quote));
    }

    function freshOccurrence(anchor, reaction) {
        if (!currentQuote(anchor) || !inTarget(reaction) || !separateQuotes(target, anchor, reaction)
            || isMemoryReference(anchor) || isMemoryReference(reaction) || framedAsPast(reaction, true)) return false;
        for (let at = target.indexOf(anchor); at !== -1; at = target.indexOf(anchor, at + anchor.length)) {
            const end = at + anchor.length;
            const pos = target.indexOf(reaction, end);
            if (pos < 0) continue;
            const between = target.slice(end, pos);
            // The new scene cue must introduce this occurrence locally, before the same words are spoken.
            if (between.length <= 100 && (between.match(/[。.!！？?；;]/gu) || []).length <= 1
                && !isMemoryReference(between) && !pastFrame.test(between)) return true;
        }
        return false;
    }

    function orderedSpans(anchor, reaction) {
        for (let at = target.indexOf(anchor); at !== -1; at = target.indexOf(anchor, at + anchor.length)) {
            const end = at + anchor.length;
            const pos = target.indexOf(reaction, end);
            if (pos >= end && pos - end <= 120) return true;
        }
        return false;
    }

    function framedAsPast(quote, includeRecall = false, extraPastFrame) {
        // A short excerpt may omit the explicit retrospective framing of the
        // sentence it came from. A later occurrence in a present scene is valid.
        let i = target.indexOf(quote);
        let sentenceIndex = 0;
        while (i !== -1) {
            while (sentenceIndex + 1 < sentenceStarts.length && sentenceStarts[sentenceIndex + 1] <= i) sentenceIndex++;
            const sentence = target.slice(sentenceStarts[sentenceIndex], i);
            const clauses = (sentence + quote).split(/[，,]/u);
            // A current interruption starts a new scene clause even inside a
            // sentence that opened with a flashback.
            let start = includeRecall ? 0 : clauses.length - 1;
            for (let ci = start + 1; ci < clauses.length; ci++) {
                if (interruption.test(clauses[ci])) start = ci;
            }
            const local = clauses.slice(start).join('，');
            if (currentFrame.test(local) || !(pastFrame.test(local) || extraPastFrame?.test(local) || (includeRecall && isMemoryReference(local)))) return false;
            i = target.indexOf(quote, i + Math.max(1, quote.length));
        }
        return true;
    }

    function verifiedFact(raw) {
        const evidenceId = text(raw.evidenceId);
        const anchorQuote = text(raw.anchorQuote);
        const reactionQuote = text(raw.reactionQuote);
        const connection = text(raw.connection);
        if (!evidenceId || reserved.has(evidenceId) || containerId.test(evidenceId) || !inTarget(anchorQuote)) return null;
        if (raw.type === 'present') {
            if (!currentQuote(anchorQuote) || isMemoryReference(anchorQuote) || framedAsPast(anchorQuote, true)
                || (reactionQuote && ((!currentQuote(reactionQuote) && !freshOccurrence(anchorQuote, reactionQuote))
                    || isMemoryReference(reactionQuote) || framedAsPast(reactionQuote, true)))) return null;
        } else if (contextualTypes.has(raw.type)) {
            if (!currentQuote(reactionQuote) || onlyRecollects(reactionQuote) || !hasLinkExplanation(connection, anchorQuote, reactionQuote)
                || !separateQuotes(target, anchorQuote, reactionQuote) || framedAsPast(reactionQuote)) return null;
            // The first encounter can quote something old verbatim. Recollection
            // and reappraisal must also locate the character's present trigger.
            if (raw.type !== 'first_learning' && (!currentQuote(anchorQuote) || framedAsPast(anchorQuote))) return null;
        } else {
            return null;
        }
        return { evidenceId, type: raw.type, anchorQuote, reactionQuote, connection,
            ...(raw.subjectId ? { subjectId: raw.subjectId, awareness: raw.awareness } : {}) };
    }

    function currentClock(quote) {
        return currentQuote(quote) && !isMemoryReference(quote) && !framedAsPast(quote, true);
    }
    function attributedElsewhere(quote, actor, otherNames) {
        if (!quote || !otherNames.length) return false;
        let at = target.indexOf(quote);
        while (at !== -1) {
            let first = 0, last = sentenceStarts.length;
            while (first + 1 < last) {
                const middle = (first + last) >>> 1;
                if (sentenceStarts[middle] <= at) first = middle;
                else last = middle;
            }
            const local = target.slice(sentenceStarts[first], at + quote.length);
            const scene = target.slice(sentenceStarts[Math.max(0, first - 1)],
                Math.max(at + quote.length, sentenceStarts[first + 2] ?? target.length));
            if (!contradictsAttribution(local, actor, otherNames, scene)) return false;
            at = target.indexOf(quote, at + quote.length);
        }
        return target.includes(quote);
    }
    return { currentQuote, currentClock, verifiedFact, framedAsPast, freshOccurrence, attributedElsewhere, orderedSpans };
}

// The scene anchor can distinguish an actual new opportunity even when the
// character says the same words as on an earlier floor.
export function createPersonalityEvidenceGate(options) {
    const verifier = makeVerifier({}, options);
    const target = text(options.targetText);
    const reserved = new Set((options.reservedEvidenceIds || []).map(id => String(id).trim()).filter(Boolean));
    const narratedPast = /(?:去年(?:那时|的那次|他|她|我)|上个月(?:他|她|我)|回顾|追述|复述|重述|旧事重提)|\b(?:last year|years earlier|retold|recounted)\b/iu;
    return (row) => {
        if (!row || row.current !== true) return false;
        const evidenceId = text(row.eventId), type = row.sourceType;
        const anchor = text(row.currentQuote), reaction = text(row.quote);
        if (!anchor || !reaction || !target.includes(reaction) || !evidenceId || reserved.has(evidenceId)) return false;
        if (verifier.framedAsPast(reaction, type === 'present', narratedPast) || onlyRecollects(reaction)) return false;
        const fact = { type, evidenceId, anchorQuote: anchor, reactionQuote: reaction, connection: text(row.reason) };
        if (verifier.verifiedFact(fact)) return true;
        // A repeated utterance alone proves nothing; the same utterance can be
        // backed by a distinct sentence locating a fresh current opportunity.
        return type === 'present' && !containerId.test(evidenceId)
            && anchor !== reaction && !reaction.includes(anchor) && !verifier.currentQuote(reaction)
            && verifier.currentQuote(anchor) && !isMemoryReference(anchor) && !isMemoryReference(reaction)
            && !verifier.framedAsPast(anchor, true, narratedPast);
    };
}

function contradictsAttribution(quote, actor, otherNames, scene) {
    if (!quote) return false;
    const feeling = /(?:吓(?:得|了)|紧张|害怕|恐惧|不安|焦虑|欣喜|愤怒|生气|伤心|高兴|担忧|慌张|悲伤|惭愧|难过|心酸|落泪|发抖|肩膀一缩|手心发|心头|\b(?:felt|feels|feared|trembled|panicked|rejoiced)\b)/iu;
    const clauses = quote.split(/[，,。.!！？?；;]/u).map(clause => clause.trim().replace(/^[“「『"'‘]/u, ''));
    const absence = /^(?:[此当这彼]时|人|依然|却|也|仍然?|尚且?|还|根本|并|完全|正|一直|那时)*[未没不](?:有)?(?:在场|到场|赶到|出现|知情|在现场|知[道晓])/u;
    if (actor.characterName) {
        if (clauses.some(line => line.startsWith(actor.characterName)
            && !absence.test(line.slice(actor.characterName.length)))) return false;
        const explicitlyAbsent = scene.split(actor.characterName).slice(1).some(rest => absence.test(rest));
        if (explicitlyAbsent && otherNames.some(other => quote.includes(other))) return true;
    }
    return clauses.some(line => {
        // Reject only a named experiencer, leaving indirect and pronominal attribution to the judge.
        return otherNames.some(name => line.startsWith(name) && feeling.test(line.slice(name.length))
            && !/对[他她我]|问[他她我]|看[见着]|听[见到]|转述|告诉|写道/u.test(line.slice(name.length)));
    });
}

function verifyCharacter(actor, verifier, candidates, diagnostics) {
    const otherNames = [...new Set(candidates.filter(c => c.characterId !== actor.characterId)
        .map(c => c.characterName).filter(name => name && name !== actor.characterName))];
    const facts = new Map();
    const ids = new Set();
    for (const raw of actor.facts || []) {
        const id = text(raw.evidenceId);
        if (ids.has(id)) {
            // A reference resolving to multiple facts has no unique source.
            facts.delete(id);
            continue;
        }
        ids.add(id);
        if (raw.subjectId !== undefined && (raw.subjectId !== actor.characterId || !['self','witnessed','learned'].includes(raw.awareness))) continue;
        if (verifier.attributedElsewhere(text(raw.reactionQuote) || text(raw.anchorQuote), actor, otherNames)) continue;
        const fact = verifier.verifiedFact(raw);
        if (fact) facts.set(id, fact);
    }
    const used = new Set();
    function supportedQuote(id, sourceQuote) {
        const fact = facts.get(id);
        if (!fact) return '';
        const rawQuote = text(sourceQuote);
        const joinedReaction = reactionFromJoinedQuote(rawQuote, fact);
        const quote = joinedReaction && verifier.orderedSpans(fact.anchorQuote, joinedReaction) ? joinedReaction : rawQuote;
        if (verifier.attributedElsewhere(quote, actor, otherNames)) return '';
        if (!verifier.currentQuote(quote) && !(fact.type === 'present' && fact.reactionQuote.includes(quote)
            && verifier.freshOccurrence(fact.anchorQuote, fact.reactionQuote))) return '';
        const containsQuote = (item) => item.reactionQuote.includes(quote)
            || (item.type === 'present' && item.anchorQuote.includes(quote));
        if (!containsQuote(fact)) return '';
        // A shared phrase ("she said", a name or a repeated response) cannot
        // disambiguate two independent facts. Request a longer local excerpt.
        for (const other of facts.values()) {
            if (other !== fact && containsQuote(other)) return '';
        }
        return quote;
    }
    function rejected(field, row, reason) {
        diagnostics.push({ characterId: actor.characterId, characterName: actor.characterName,
            field, item: row.emotionId || row.desireId || row.label || '', evidenceId: row.evidenceId, reason });
    }
    const result = { ...actor };
    for (const key of changeGroups) {
        result[key] = [];
        for (const row of actor[key] || []) {
            const quote = supportedQuote(row.evidenceId, row.evidenceQuote);
            const reason = quote ? semanticReason(key, row, quote) : '引文无法定位到同一人物的有效事实';
            if (reason) { rejected(key, row, reason); continue; }
            used.add(row.evidenceId);
            const value = key === 'immediateEmotionUpdates' && row.emotionId === 'joy' && row.value > 0
                && mildJoy.test(quote) && !strongAffect.test(quote) ? 18 : row.value;
            result[key].push({ ...row, ...(key === 'immediateEmotionUpdates' ? { value } : {}), evidenceQuote: quote });
        }
    }
    const changesLoad = Object.values(actor.padDelta || {}).some(Boolean) || actor.stressDelta || actor.fatigueDelta;
    const explainsChange = used.has(actor.stateEvidenceId) && Object.values(actor.appraisal || {}).some((value) => text(value));
    const stateQuote = (changesLoad || explainsChange) && supportedQuote(actor.stateEvidenceId, actor.stateEvidenceQuote);
    if (!stateQuote) {
        if (changesLoad) rejected('state', { evidenceId: actor.stateEvidenceId }, '状态变化缺少可核对的本楼引文');
        result.padDelta = { P: 0, A: 0, D: 0 };
        result.stressDelta = 0;
        result.fatigueDelta = 0;
        result.appraisal = Object.fromEntries(Object.keys(actor.appraisal || {}).map((key) => [key, '']));
        result.stateEvidenceId = '';
        result.stateEvidenceQuote = '';
    } else {
        used.add(actor.stateEvidenceId);
        result.stateEvidenceQuote = stateQuote;
        const bodilyOnly = /腿酸|肌肉酸|腰酸|体力透支|身体疲(?:惫|劳)|困倦|\b(?:aching legs|muscle soreness|physically tired)\b/iu.test(stateQuote)
            && !/压力|心理负荷|担忧|担心|紧张|烦躁|焦虑|不安|\bstress(?:ed)?\b/iu.test(stateQuote);
        if (actor.stressDelta && bodilyOnly) {
            result.stressDelta = 0;
            rejected('stressDelta', { evidenceId: actor.stateEvidenceId }, '体力或身体感觉缺少独立心理负荷依据');
        }
    }
    result.facts = [...facts.values()].filter((fact) => used.has(fact.evidenceId));
    return result.facts.length ? result : null;
}

// Apply on every live assessment, after normalizing its schema. This verifies
// source and attribution references; interpreting their meaning is the judge's task.
export function verifyAppraisalEvidence(appraisal, options = {}) {
    const verifier = makeVerifier(appraisal, options);
    const timeQuote = text(appraisal.timeQuote);
    const sceneQuote = text(appraisal.sceneQuote);
    const timeValid = verifier.currentClock(timeQuote) && confirmsElapsed(timeQuote, appraisal.storyTimeAdvanceMinutes);
    const sceneValid = verifier.currentClock(sceneQuote);
    const candidates = [...(options.knownCharacters || []), ...(appraisal.characters || [])];
    const evidenceDiagnostics = [...(appraisal.evidenceDiagnostics || [])];
    const characters = (appraisal.characters || []).map(actor => verifyCharacter(actor, verifier, candidates, evidenceDiagnostics)).filter(Boolean);
    return {
        ...appraisal,
        timeQuote: timeValid ? timeQuote : '',
        storyTimeAdvanceMinutes: timeValid ? appraisal.storyTimeAdvanceMinutes : 0,
        sceneQuote: sceneValid ? sceneQuote : '',
        sceneTransition: Boolean(sceneValid && appraisal.sceneTransition),
        characters,
        ...(evidenceDiagnostics.length ? { evidenceDiagnostics } : {}),
    };
}
