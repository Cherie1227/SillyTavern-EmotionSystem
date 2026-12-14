import { quotedName } from '../domain/roles/mentions.js';
import { passageEvidenceId } from '../domain/history/digest.js';
import { AUTHOR_NUMBER_TOKEN, parseAuthorNumber } from '../domain/author-number.js';
import { overlapsAuthorReadout } from '../domain/author-evidence.js';

export const nonempty = value => typeof value === 'string' && Boolean(value.trim());
export const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const escapeRegex = value => value.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');

export function indexCurrentMessages(current) {
    const byRef = new Map();
    for (const message of current) {
        if (nonempty(message?.messageRef) && typeof message.text === 'string') {
            if (byRef.has(message.messageRef)) byRef.set(message.messageRef, null);
            else byRef.set(message.messageRef, message);
        }
    }
    return byRef;
}

// The bootstrap reader grants citation rights only to projected, earlier
// messages. Never merge this index with the current-turn evidence index.
export function bootstrapMessages(frame) {
    const current = Array.isArray(frame.current) ? frame.current : [];
    const currentRefs = new Set(current.map(row => row.messageRef));
    const boundary = Math.min(...current.map(row => row.messageIndex).filter(Number.isSafeInteger));
    return (Array.isArray(frame.bootstrapHistory) ? frame.bootstrapHistory : []).filter(row =>
        Number.isSafeInteger(row?.messageIndex) && row.messageIndex >= 0 && row.messageIndex < boundary
        && nonempty(row.messageRef) && !currentRefs.has(row.messageRef) && nonempty(row.text));
}

export function withinEvidenceExcerpt(message, quote) {
    return !Array.isArray(message?.excerpts) || message.excerpts.some(excerpt => {
        const text = typeof excerpt === 'string' ? excerpt : excerpt?.text;
        return typeof text === 'string' && text.includes(quote);
    });
}

/** Restore whitespace lost in copied quotations from one already authorized source. */
export function uniqueSourceQuote(text, quote) {
    if (typeof text !== 'string' || !nonempty(quote)) return null;
    const exact = text.indexOf(quote);
    if (exact >= 0) return exact === text.lastIndexOf(quote) ? quote : null;
    const bare = quote.replace(/\s+/gu, '');
    if (!bare || (!/\s/u.test(text) && bare === quote)) return null;
    const offsets = [];
    let compact = '';
    for (const hit of text.matchAll(/\S/g)) {
        offsets.push(hit.index);
        compact += hit[0];
    }
    const at = compact.indexOf(bare);
    return at >= 0 && at === compact.lastIndexOf(bare)
        ? text.slice(offsets[at], offsets[at + bare.length - 1] + 1) : null;
}

export function restoreQuoteFormatting(record, text) {
    if (!record || typeof record.quote !== 'string' || typeof text !== 'string'
        || record.passageStart !== undefined || record.passageEnd !== undefined) return record;
    const quote = uniqueSourceQuote(text, record.quote);
    if (!quote || quote === record.quote) return record;
    const factQuote = record.factQuote && uniqueSourceQuote(quote, record.factQuote);
    return { ...record, quote, ...(factQuote && { factQuote }) };
}

/** Optional Anima provenance must identify the same single sentence in one
 * eligible chat excerpt for this pair, even if the summary was user-confirmed. */
export function backgroundProvenance(frame, note) {
    if (!note?.animaFact) return {};
    const fact = note.animaFact;
    if (fact.characterId !== note.characterId || fact.targetId !== note.targetId || fact.text !== note.text
        || !nonempty(fact.collection) || !nonempty(fact.sliceId) || !nonempty(fact.messageRef)
        || !Number.isSafeInteger(fact.messageIndex) || !nonempty(fact.text)) return null;
    const eligible = frame.bootstrapByRef ?? indexCurrentMessages(bootstrapMessages(frame));
    const source = eligible.get(fact.messageRef);
    if (source?.relationshipEligible === false || source?.messageIndex !== fact.messageIndex || !source.text.includes(fact.text)
        || !withinEvidenceExcerpt(source, fact.text) || source.text.indexOf(fact.text) !== source.text.lastIndexOf(fact.text)) return null;
    return { backgroundSource: 'anima', collection: fact.collection, sliceId: fact.sliceId,
        sourceMessageIndex: fact.messageIndex, sourceMessageRef: fact.messageRef };
}

export function exactEvidence(record, context, { authorReadout = false } = {}) {
    if (record?.occurrence === 'recalled') {
        context.report('repeated-past-event');
        return null;
    }
    const { messageRef, quote } = record ?? {};
    const message = context.current.get(messageRef);
    if (message && nonempty(quote) && message.text.includes(quote) && withinEvidenceExcerpt(message, quote)) {
        const explicit = record.passageStart !== undefined || record.passageEnd !== undefined;
        const start = explicit ? record.passageStart : message.text.indexOf(quote);
        const end = start + quote.length;
        if (!Number.isSafeInteger(start) || start < 0 || message.text.slice(start, end) !== quote
            || (record.passageEnd !== undefined && record.passageEnd !== end)) {
            context.report('invalid-evidence-offset');
            return null;
        }
        if (!explicit && message.text.indexOf(quote, start + 1) !== -1) {
            context.report('ambiguous-evidence');
            return null;
        }
        if (context.canUsePrivateEvidence && !context.canUsePrivateEvidence(context.characterId ?? record.characterId, message, start, end)) {
            context.report('private-evidence-other-observer');
            return null;
        }
        const fragment = record.factQuote;
        if (fragment !== undefined && (!nonempty(fragment) || !quote.includes(fragment)
            || quote.indexOf(fragment) !== quote.lastIndexOf(fragment))) {
            context.report('invalid-fact-quote');
            return null;
        }
        const factStart = fragment ? start + quote.indexOf(fragment) : start;
        const factEnd = fragment ? factStart + fragment.length : end;
        if (!authorReadout && overlapsAuthorReadout(context.authorEvidenceSpans, messageRef, factStart, factEnd)) {
            return context.report('author-readout-is-not-an-observation');
        }
        return {
            messageRef, quote, passageStart: start, passageEnd: end,
            ...(fragment && { factQuote: fragment, ...(context.turnEvidenceVersion >= 1 && { sharedFact: true }) }),
            evidenceId: passageEvidenceId(message, context.characterId ?? record.characterId, factStart, factEnd),
        };
    }
    context.report('invalid-evidence');
    return null;
}

export function relationshipCandidate(effect, characterId, targetId, context) {
    const matches = context.relationshipCandidates.filter(candidate =>
        (candidate.candidateId ?? candidate.candidateRef ?? candidate.id) === effect.candidateRef);
    if (matches.length !== 1) return null;
    const [candidate] = matches;
    if (candidate.characterId !== characterId || candidate.targetId !== targetId
        || !Array.isArray(effect.evidenceRefs) || !effect.evidenceRefs.length) return null;
    if (!Array.isArray(candidate.evidenceRefs)) return null;
    const allowed = new Set(candidate.evidenceRefs.map(ref => typeof ref === 'string' ? ref : ref?.evidenceId));
    if (!effect.evidenceRefs.every(ref => nonempty(ref) && allowed.has(ref))) return null;
    return { candidateRef: effect.candidateRef, evidenceRefs: [...new Set(effect.evidenceRefs)] };
}

function registeredNames(role) {
    return [role.characterId, role.name, role.characterName, role.displayName, ...(Array.isArray(role.aliases) ? role.aliases : [])];
}

/** Match a named desire target using only identities known when the request was frozen. */
export function createDesireTargetResolver(context) {
    const ids = new Set();
    const owners = new Map();
    function register(id, names) {
        if (nonempty(id)) ids.add(id);
        for (const name of names.filter(nonempty)) {
            const key = name.trim();
            const owner = nonempty(id) ? id : null;
            if (!owners.has(key)) owners.set(key, owner);
            else if (owners.get(key) !== owner) owners.set(key, null);
        }
    }
    for (const role of [...context.roles, ...context.knownTargets]) register(role.characterId, registeredNames(role));
    register(context.currentUserId, [context.currentUserName]);
    for (const message of context.current.values()) {
        if (message) register(message.isUser ? context.currentUserId : message.speakerId, [message.speaker]);
    }
    return target => {
        if (ids.has(target)) return target;
        const name = target.trim();
        if (ids.has(name)) return name;
        return owners.has(name) ? owners.get(name) : target;
    };
}

export function ownerNames(characterId, context) {
    const allRoles = [...context.roles, ...context.knownTargets];
    const roles = allRoles.filter(item => item.characterId === characterId);
    const names = roles.flatMap(registeredNames);
    if (characterId === context.currentUserId) names.push(context.currentUserName);
    for (const message of context.current.values()) {
        if (message?.speakerId === characterId || (message?.isUser && characterId === context.currentUserId)) {
            names.push(characterId, message.speaker);
        }
    }
    return [...new Set(names.filter(nonempty))].filter(name => {
        const duplicateRole = allRoles.some(item => item.characterId !== characterId && registeredNames(item).includes(name));
        const duplicateSpeaker = [...context.current.values()].some(message => {
            const speakerId = message?.isUser ? context.currentUserId : message?.speakerId;
            return message?.speaker === name && nonempty(speakerId) && speakerId !== characterId;
        });
        return !duplicateRole && !duplicateSpeaker
            && (characterId === context.currentUserId || name !== context.currentUserName);
    });
}

function nameAlternatives(names) {
    return names.sort((a, b) => b.length - a.length).map(escapeRegex).join('|');
}

// A semantic decision binds its participants and predicate to this occurrence.
// A reported counterfactual, wrong participant, or an invented quote cannot
// fall through to a matching legacy phrase.
function sceneAttribution(basis, evidence, context, actorId, expectedKind, targetId) {
    if (!isRecord(basis)) return undefined;
    const message = context.current.get(evidence.messageRef);
    const quote = evidence.quote;
    if (!message || basis.actual === false || (basis.actorId && basis.actorId !== actorId)
        || (basis.kind && basis.kind !== expectedKind) || (targetId && basis.targetId && basis.targetId !== targetId)) return false;
    if (basis.actual !== true || basis.kind !== expectedKind || !nonempty(basis.factQuote)
        || !nonempty(basis.actorQuote) || (targetId && !nonempty(basis.targetQuote))) return undefined;
    const fact = basis.factQuote.trim();
    const names = [...context.roles, ...context.knownTargets].flatMap(registeredNames).filter(nonempty);
    if (nonempty(context.currentUserName)) names.push(context.currentUserName);
    const participant = (id, name) => ownerNames(id,context).includes(name)
        && quotedName(message.text,quote,evidence.passageStart ?? message.text.indexOf(quote),name,names);
    if (!quote.includes(fact) || !participant(actorId,basis.actorQuote)
        || (targetId && !participant(targetId,basis.targetQuote))
        || fact === basis.actorQuote || fact === basis.targetQuote) return false;
    const before = message.text.slice(0, evidence.passageStart).split(/[。！？!?；;\n]/u).at(-1);
    const after = message.text.slice(evidence.passageEnd).split(/[。！？!?；;\n]/u)[0];
    const factContext = (before + quote.slice(0, quote.indexOf(fact) + fact.length)).split(/[。！？!?；;\n]/u).at(-1);
    if (/(?:如果|假如|假设|要是|假想|梦见|想象中|并未发生|\b(?:if|imagined)\b)/iu.test(factContext)) return false;
    if (/(?:如果|假如|假设|想象|听说|梦见|并非|要是|would have|imagined)\s*$/iu.test(before)
        || /^(?:只是猜测|并未发生|只是想象)/u.test(after)) return false;
    return true;
}

/** Limit this floor to an observed separation of the actual actor/player pair. */
export function witnessedSeparation(characterId, observation, context) {
    if (observation?.targetId !== context.currentUserId || !context.separationEligible?.includes(characterId)) return null;
    const evidence = exactEvidence(observation, context);
    if (!evidence) return null;
    const attribution = sceneAttribution(observation.basis, evidence, context, characterId, 'apart', context.currentUserId);
    if (attribution !== undefined) return attribution ? { ...evidence, targetId: context.currentUserId } : null;
    const owners = ownerNames(characterId, context);
    const players = ownerNames(context.currentUserId, context);
    const message = context.current.get(evidence.messageRef);
    if (message?.isUser) players.push('我', 'I ');
    const knownOthers = [...context.roles, ...context.knownTargets].filter(row =>
        ![characterId, context.currentUserId].includes(row.characterId)).flatMap(registeredNames);
    const start = evidence.passageStart;
    const end = evidence.passageEnd;
    const preceding = message.text.slice(0, start).split(/[。！？!?\n]/u).at(-1);
    const following = /[。！？!?\n]$/u.test(evidence.quote) ? '' : message.text.slice(end).split(/[。！？!?\n]/u)[0];
    if (/(?:如果|假如|要是|可能|想象|听说|梦见|假装|并非|并未|没有|回忆)/u.test(preceding)
        || /(?:就好|也说不定|只是想象|并未发生|仍在一起)/u.test(following)) return null;
    for (const sentence of evidence.quote.split(/[。！？!?\n]/u)) {
        if (!owners.some(name => sentence.includes(name)) || !players.some(name => sentence.includes(name))
            || knownOthers.some(name => name && sentence.includes(name))) continue;
        if (/(?:如果|假如|要是|将要|可能|打算|并未|尚未|没有|并没|从未|并非|并不|没有要|不再|不想|不曾|不会|差点|想起|回忆|别离开|别走|不分开|未曾|尚不|还没|would|might|never|didn.t|did not)/iu.test(sentence)) continue;
        if (/(?:道别后又|仍在一起|一起离开|一同离开|一道离开|说了再见却|并肩|从此形影不离)/u.test(sentence)) continue;
        const actor = '(?:' + nameAlternatives([...owners]) + ')';
        const player = '(?:' + nameAlternatives([...players]) + ')';
        const pair = '(?:' + actor + '(?:与|和|跟|同|、| and )' + player + '|' + player + '(?:与|和|跟|同|、| and )' + actor + ')';
        const apart = '(?:已经|从此|就此|终于|仍然|至今|暂时|两人|两个人|仍|已|便|，|,| )*';
        const separation = '(?:分隔两地|各奔东西|分居两地|身处两地|分头离开|分开了|分别去了|parted ways)';
        const farewell = '(?:向|同|与|跟)' + player + '(?:道别|告别)后(?:独自|便|就|转身)?(?:离开|离去|乘车离去)';
        const reversed = '(?:向|同|与|跟)' + actor + '(?:道别|告别)后(?:独自|便|就|转身)?(?:离开|离去|乘车离去)';
        if (new RegExp(pair + apart + separation + '|' + actor + farewell + '|' + player + reversed, 'iu').test(sentence)) {
            return { ...evidence, targetId: context.currentUserId };
        }
    }
    return null;
}

/** Recognize an explicit scene in the same quote before accepting a non-user source tag. */
export function verifiedPersonalitySource(characterId, record, evidence, context) {
    const message = context.current.get(evidence.messageRef);
    const verified = context.verifyPersonalitySource?.({ characterId, record, message });
    if (verified === 'user' || verified === 'nonUser') return verified;
    if (record.sourceTag === 'user' && message.isUser === true) return 'user';
    if (record.sourceTag !== 'nonUser' || message.isUser) return;
    const basis = record.sourceBasis;
    if (basis) {
        const other = basis.targetId;
        if (other === context.currentUserId || other === characterId || basis.kind === 'user') return;
        if (basis.kind === 'solo' || (basis.kind === 'nonUser' && other && ownerNames(other, context).length)) {
            const attributed = sceneAttribution(basis, evidence, context, characterId, basis.kind, other);
            if (attributed !== undefined) return attributed ? 'nonUser' : undefined;
        } else if (basis.actual === false || other) return;
    }
    if (message.speakerId !== characterId) return;
    const actors = ownerNames(characterId, context);
    if (!actors.length) return;
    const actor = '(?:' + nameAlternatives(actors) + ')';
    const quote = evidence.quote.trim();
    const start = message.text.indexOf(evidence.quote);
    if (start < 0 || message.text.indexOf(evidence.quote, start + 1) !== -1) return;
    const prefix = message.text.slice(0, start).trimEnd();
    if (prefix && !/[。！？.!?；;]$/u.test(prefix) && !message.text.slice(prefix.length, start).includes('\n')) return;
    const solo = new RegExp('^' + actor + '(?:在([^，。！？；「」“”\\n]+?))?(?:独自(?:一人)?|独处时|一个人待在)', 'u').exec(quote);
    if (solo) {
        // A location may precede the actor's solitary action. A second actor in
        // that phrase, reported speech or explicit interaction needs separate attribution.
        const prefixPlace = solo[1] ?? '';
        const otherNames = [...context.roles, ...context.knownTargets]
            .filter(role => role.characterId !== characterId).flatMap(registeredNames).filter(nonempty);
        const playerNames = ownerNames(context.currentUserId, context).filter(nonempty);
        if (!otherNames.some(name => prefixPlace.includes(name)) && !playerNames.some(name => quote.includes(name))
            && !/[“”「」]|看见|看到|看着|听说|要求|安排|让|指使|声称|假装|并非|不是/u.test(prefixPlace)) return 'nonUser';
    }
    const others = [...context.roles, ...context.knownTargets].filter(role =>
        role.characterId !== characterId && role.characterId !== context.currentUserId);
    for (const other of others) {
        const names = ownerNames(other.characterId, context);
        if (names.length && new RegExp('^' + actor + '(?:对|向)(?:' + nameAlternatives(names)
            + ')(?:说|问|道谢|道歉|解释|承诺|保证)', 'u').test(quote)) return 'nonUser';
    }
}

export function hasExplicitEmotionTarget(characterId, evidence, context, actorId) {
    const message = context.current.get(evidence.messageRef);
    if (typeof context.verifyEmotionTarget === 'function') {
        return context.verifyEmotionTarget({ characterId, actorId, evidence, message }) === true;
    }
    return ownerNames(characterId, context).some(name => {
        // Surround short Latin identifiers with token boundaries.
        if (/^[a-z\d_-]+$/i.test(name)) {
            const boundary = '[^\\p{L}\\p{N}_]';
            return new RegExp('(?:^|' + boundary + ')' + escapeRegex(name) + '(?=$|' + boundary + ')', 'u').test(evidence.quote);
        }
        return [...name].length > 1 && evidence.quote.includes(name);
    });
}

// Membership in an emotion quote suffices to retain its general observation.
// For the directed cross-scene channel, also bind the actor to that addressee.
export function directedEmotionTarget(actorId, targetId, evidence, context, basis) {
    if (typeof context.verifyEmotionTarget === 'function') return true; // Already checked for this actor and evidence.
    const attribution = sceneAttribution(basis, evidence, context, actorId, 'directed', targetId);
    if (attribution !== undefined) return attribution;
    const actors = ownerNames(actorId, context), targets = ownerNames(targetId, context);
    if (!actors.length || !targets.length) return false;
    const actor = '(?:' + nameAlternatives(actors) + ')', target = '(?:' + nameAlternatives(targets) + ')';
    const cn = new RegExp(actor + '(?:仍然|依然|终于|再次|仍|又|也|一直|始终|心里|内心|愈发|渐渐)*'
        + '(?:(?:对|向|冲|朝|针对)' + target + '(?!的|说|问|解释|转述)|'
        + '(?:怨恨|怨|气恼|恼怒|讨厌|嫉妒|羡慕|喜欢|牵挂|担心|心疼|记恨|憎恨)' + target + '(?!的)|'
        + '(?:因|因为)' + target + '[^，。！？；]+(?:而|感到)(?:失望|生气|难过|愤怒))', 'u');
    const en = new RegExp(actor + "\\s+(?:is|was|remains?|felt|feels?)\\s+(?:[a-z]+\\s+){0,3}"
        + '(?:angry|disappointed|upset|worried|furious|envious|jealous|delighted)\\s+(?:at|with|about|of|for)\\s+'
        + target + '(?![\\p{L}\\p{N}_])', 'iu');
    return evidence.quote.split(/[，,。.!?！？；;\n]/u).some(clause => cn.test(clause) || en.test(clause));
}

// Manual keys can appear in an unfamiliar panel. A cited, standalone name heading
// owns its consecutive registered rows until another heading or narrative line starts.
function namedLedgerBlock(owners, entry, evidence, start, message, context) {
    if (!owners.length || message.isUser || message.speakerId !== entry.characterId) return false;
    const prefix = message.text.slice(0, start);
    const lines = prefix.split('\n');
    if (lines.length < 2 || lines.at(-1).trim()) return false;
    const keys = context.ledgerEntries.filter(item => item.characterId === entry.characterId && item.enabled !== false)
        .map(item => item.key).filter(nonempty);
    const row = new RegExp('^(?:' + nameAlternatives(keys) + ')[ \\t]*[:：=]', 'u');
    const owner = '(?:' + nameAlternatives(owners) + ')';
    const heading = new RegExp('^(?:【' + owner + '】|\\[' + owner + '\\]|#{1,6}[ \\t]+' + owner + '|' + owner + '[:：])$', 'u');
    let offset = start - lines.at(-1).length;
    for (let index = lines.length - 2; index >= 0; index--) {
        const line = lines[index].trim();
        offset -= lines[index].length + 1;
        if (heading.test(line)) {
            if (evidence.passageStart > offset + lines[index].indexOf(line)) return false;
            const preamble = lines.slice(0,index).join('\n').trimEnd();
            let fence;
            for (const match of preamble.matchAll(/^ {0,3}(`{3,}|~{3,})([^\n]*)$/gmu)) {
                if (!fence) fence = match[1];
                else if (match[1].startsWith(fence) && !match[2].trim()) fence = undefined;
            }
            return !/(?:示例|举例|例如|假设|假如|如果)[^。！？；;\n]*[:：]?$/u.test(preamble)
                && !fence;
        }
        if (!row.test(line)) return false;
    }
    return false;
}

export function verifyLedgerValue(reading, entry, evidence, context) {
    const message = context.current.get(evidence.messageRef);
    const hasRawText = Object.hasOwn(reading, 'rawText');
    const hasStageName = Object.hasOwn(reading, 'stageName');
    if (hasRawText === hasStageName) return null;
    let readingValue;
    if (hasRawText) {
        if (entry.kind === 'stage' || !parseAuthorNumber(reading.rawText)) return null;
        readingValue = { rawText: reading.rawText };
    } else {
        if (entry.kind !== 'stage' || !nonempty(reading.stageName)
            || !entry.stages?.some(stage => stage.name === reading.stageName)) return null;
        readingValue = { stageName: reading.stageName };
    }
    const value = readingValue.rawText ?? readingValue.stageName;
    const owners = ownerNames(reading.characterId, context);
    const key = escapeRegex(reading.key);
    const allNames = new Set([...owners, ...context.roles.flatMap(registeredNames), ...context.knownTargets.flatMap(registeredNames),
        context.currentUserName].filter(nonempty));
    const owner = '(' + (allNames.size ? nameAlternatives([...allNames]) : '(?!)') + ')[ \\t]*(?:的|[·.:：])?[ \\t]*';
    const connector = '[ \\t]*(设(?:置|定)?为|改为|改成|调整为|[:：=]|现在是|当前为|升至|降至|变为|达到|为|是)?[ \\t]*';
    const token = entry.kind === 'stage' ? nameAlternatives(entry.stages.map(stage => stage.name)) : AUTHOR_NUMBER_TOKEN;
    const field = new RegExp('(?:' + owner + ')?' + key + connector + '(' + token + ')', 'gu');
    const otherNames = [...allNames].filter(name => !owners.includes(name));
    const otherHeading = otherNames.length
        ? new RegExp('(?:' + nameAlternatives(otherNames) + ')的[^\\s，,。！？!?；;：:]+[ \\t]+$', 'u') : null;
    const matches = [...message.text.matchAll(field)].filter(match => match[1] ? owners.includes(match[1])
        : !otherHeading?.test(message.text.slice(0, match.index)));
    if (matches.length !== 1) return null;
    const [match] = matches;
    const start = match.index, end = start + match[0].length;
    if (start < evidence.passageStart || end > evidence.passageEnd || match[3] !== value) return null;
    // Preserve qualifiers around a short quoted value, including a clipped range or denominator.
    const before = message.text.slice(0, start).split(/[。！？!?；;\n]/u).at(-1);
    const after = message.text.slice(end).split(/[。！？!?；;\n]/u)[0].normalize('NFKC');
    if ((entry.kind === 'stage' && /^[\p{L}\p{N}_]/u.test(after)) || /^[A-Za-z_]/u.test(after)
        || /(?:如果|假如|假设|举例|示例|例如|并非|并不是|不是|尚未|还没|目标是|希望|预计|传闻)[^，,]*$/u.test(before)
        || /^(?:\.\d|[\d%％]|[ \t]*(?:[~～\/／]|至[+-]?\d|[-–—][+-]?\d|仅为示例|只是示例|只是举例|是误报|是假的))/u.test(after)) return null;
    const fromPlayer = message.isUser === true && nonempty(context.currentUserId)
        && (!message.speakerId || message.speakerId === context.currentUserId);
    const commandPrefix = /^(?:\s*|\s*(?:我(?:现在|要)?|请)?\s*(?:明确|直接)?\s*(?:指定|设定|设置|将|把)[：:，,\s]*(?:将|把)?\s*)$/u;
    const plainUserField = fromPlayer && commandPrefix.test(before)
        && context.ledgerEntries.filter(row => row.enabled !== false && row.key === entry.key).length === 1;
    if (!match[1] && !plainUserField && !namedLedgerBlock(owners, entry, evidence, start, message, context)
        && context.verifyLedgerAttribution?.({ entry, reading, message }) !== true) return null;
    if (hasRawText && /^[+-]/u.test(value.normalize('NFKC')) && !match[2]) {
        context.report('ledger-delta-needs-value');
        return null;
    }
    const setVerb = /^(?:设(?:定|置)?为|改为|改成|调整为)$/u.test(match[2] ?? '');
    if (hasRawText && fromPlayer && commandPrefix.test(before) && (setVerb || /(?:指定|设置|设定)/u.test(before))) {
        readingValue.directOverride = true;
    }
    return readingValue;
}
