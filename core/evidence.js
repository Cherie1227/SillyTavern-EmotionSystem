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
                || (reactionQuote && (!currentQuote(reactionQuote) || isMemoryReference(reactionQuote) || framedAsPast(reactionQuote, true)))) return null;
        } else if (contextualTypes.has(raw.type)) {
            if (!currentQuote(reactionQuote) || onlyRecollects(reactionQuote) || !hasLinkExplanation(connection, anchorQuote, reactionQuote)
                || !separateQuotes(target, anchorQuote, reactionQuote) || framedAsPast(reactionQuote)) return null;
            // The first encounter can quote something old verbatim. Recollection
            // and reappraisal must also locate the character's present trigger.
            if (raw.type !== 'first_learning' && (!currentQuote(anchorQuote) || framedAsPast(anchorQuote))) return null;
        } else {
            return null;
        }
        return { evidenceId, type: raw.type, anchorQuote, reactionQuote, connection };
    }

    function currentClock(quote) {
        return currentQuote(quote) && !isMemoryReference(quote) && !framedAsPast(quote, true);
    }
    return { currentQuote, currentClock, verifiedFact, framedAsPast };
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

function verifyCharacter(actor, verifier) {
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
        const fact = verifier.verifiedFact(raw);
        if (fact) facts.set(id, fact);
    }
    const used = new Set();
    function supports(id, sourceQuote) {
        const fact = facts.get(id);
        const quote = text(sourceQuote);
        if (!fact || !verifier.currentQuote(quote)) return false;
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
    const timeValid = verifier.currentClock(timeQuote);
    const sceneValid = verifier.currentClock(sceneQuote);
    return {
        ...appraisal,
        timeQuote: timeValid ? timeQuote : '',
        storyTimeAdvanceMinutes: timeValid ? appraisal.storyTimeAdvanceMinutes : 0,
        sceneQuote: sceneValid ? sceneQuote : '',
        sceneTransition: Boolean(sceneValid && appraisal.sceneTransition),
        characters: (appraisal.characters || []).map((actor) => verifyCharacter(actor, verifier)).filter(Boolean),
    };
}
