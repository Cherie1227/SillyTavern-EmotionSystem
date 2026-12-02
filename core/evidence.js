import { confirmsElapsed } from './story-clock.js';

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
    return { currentQuote, currentClock, verifiedFact, framedAsPast, freshOccurrence, attributedElsewhere };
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

function verifyCharacter(actor, verifier, candidates) {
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
    function supports(id, sourceQuote) {
        const fact = facts.get(id);
        const quote = text(sourceQuote);
        if (!fact || verifier.attributedElsewhere(quote, actor, otherNames)) return false;
        if (!verifier.currentQuote(quote) && !(fact.type === 'present' && fact.reactionQuote.includes(quote)
            && verifier.freshOccurrence(fact.anchorQuote, fact.reactionQuote))) return false;
        const containsQuote = (item) => item.reactionQuote.includes(quote)
            || (item.type === 'present' && item.anchorQuote.includes(quote));
        if (!containsQuote(fact)) return false;
        // A shared phrase ("she said", a name or a repeated response) cannot
        // disambiguate two independent facts. Request a longer local excerpt.
        for (const other of facts.values()) {
            if (other !== fact && containsQuote(other)) return false;
        }
        used.add(id);
        return true;
    }
    const result = { ...actor };
    for (const key of changeGroups) {
        result[key] = (actor[key] || []).filter((row) => supports(row.evidenceId, row.evidenceQuote));
    }
    const changesLoad = Object.values(actor.padDelta || {}).some(Boolean) || actor.stressDelta || actor.fatigueDelta;
    const explainsChange = used.has(actor.stateEvidenceId) && Object.values(actor.appraisal || {}).some((value) => text(value));
    if (!(changesLoad || explainsChange) || !supports(actor.stateEvidenceId, actor.stateEvidenceQuote)) {
        result.padDelta = { P: 0, A: 0, D: 0 };
        result.stressDelta = 0;
        result.fatigueDelta = 0;
        result.appraisal = Object.fromEntries(Object.keys(actor.appraisal || {}).map((key) => [key, '']));
        result.stateEvidenceId = '';
        result.stateEvidenceQuote = '';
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
    return {
        ...appraisal,
        timeQuote: timeValid ? timeQuote : '',
        storyTimeAdvanceMinutes: timeValid ? appraisal.storyTimeAdvanceMinutes : 0,
        sceneQuote: sceneValid ? sceneQuote : '',
        sceneTransition: Boolean(sceneValid && appraisal.sceneTransition),
        characters: (appraisal.characters || []).map((actor) => verifyCharacter(actor, verifier, candidates)).filter(Boolean),
    };
}
