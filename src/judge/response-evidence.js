import { sha256 } from '../domain/history/digest.js';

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

export function exactEvidence(record, context) {
    const { messageRef, quote } = record ?? {};
    const message = context.current.get(messageRef);
    if (message && nonempty(quote) && message.text.includes(quote)) {
        // Body/variant identity distinguishes identical quotations from edited versions.
        const identity = message.turnId ?? message.variant?.turnId ?? sha256(message.text);
        return {
            messageRef,
            quote,
            evidenceId: sha256(JSON.stringify([messageRef, identity, quote])),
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

/** Recognize an explicit scene in the same quote before accepting a non-user source tag. */
export function verifiedPersonalitySource(characterId, record, evidence, context) {
    const message = context.current.get(evidence.messageRef);
    const verified = context.verifyPersonalitySource?.({ characterId, record, message });
    if (verified === 'user' || verified === 'nonUser') return verified;
    if (record.sourceTag === 'user' && message.isUser === true) return 'user';
    if (record.sourceTag !== 'nonUser' || message.speakerId !== characterId || message.isUser) return;
    const actors = ownerNames(characterId, context);
    if (!actors.length) return;
    const actor = '(?:' + nameAlternatives(actors) + ')';
    const quote = evidence.quote.trim();
    const start = message.text.indexOf(evidence.quote);
    if (start < 0 || message.text.indexOf(evidence.quote, start + 1) !== -1) return;
    const prefix = message.text.slice(0, start).trimEnd();
    if (prefix && !/[。！？.!?；;]$/u.test(prefix) && !message.text.slice(prefix.length, start).includes('\n')) return;
    if (new RegExp('^' + actor + '(?:独自(?:一人)?|独处时|一个人待在)', 'u').test(quote)) return 'nonUser';
    const others = [...context.roles, ...context.knownTargets].filter(role =>
        role.characterId !== characterId && role.characterId !== context.currentUserId);
    for (const other of others) {
        const names = ownerNames(other.characterId, context);
        if (names.length && new RegExp('^' + actor + '(?:对|向)(?:' + nameAlternatives(names)
            + ')(?:说|问|道谢|道歉|解释|承诺|保证)', 'u').test(quote)) return 'nonUser';
    }
}

export function hasExplicitEmotionTarget(characterId, evidence, context) {
    const message = context.current.get(evidence.messageRef);
    if (typeof context.verifyEmotionTarget === 'function') {
        return context.verifyEmotionTarget({ characterId, evidence, message }) === true;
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

const relationshipWords = {
    liking: '好感|喜欢|喜爱|反感|不喜欢|厌弃|厌烦|lik(?:e|es|ed)|dislik(?:e|es|ed)',
    trust: '信任|信赖|相信|不信|不信任|怀疑|trust(?:s|ed)?|distrust(?:s|ed)?',
    respect: '尊重|敬重|敬意|不敬|蔑视|看不起|respect(?:s|ed)?|disrespect(?:s|ed)?',
    attachment: '依恋|依赖|离不开|牵挂|attached',
    tension: '紧张|别扭|不安|tension|tense',
    resentment: '积怨|怨恨|怨言|记恨|心结|resent(?:s|ed|ment)?',
};

export function directlyAttributesRelationship(characterId, targetId, effect, evidence, context) {
    const message = context.current.get(evidence.messageRef);
    if (typeof context.verifyRelationshipTarget === 'function') {
        return context.verifyRelationshipTarget({ characterId, targetId, effect, message }) === true;
    }
    const sources = ownerNames(characterId, context);
    const targets = ownerNames(targetId, context);
    if (!sources.length || !targets.length) return false;
    const quote = evidence.quote.trim();
    const offset = message.text.indexOf(quote);
    const prefix = message.text.slice(0, offset).trimEnd();
    const startsAfterLineBreak = message.text.slice(prefix.length, offset).includes('\n');
    if (offset < 0 || (prefix && !/[。！？.!?;；]$/u.test(prefix) && !startsAfterLineBreak)) {
        return false;
    }
    const actor = '(?:' + nameAlternatives(sources) + ')';
    const user = '(?:' + nameAlternatives(targets) + ')';
    const word = '(?:' + relationshipWords[effect.field] + ')';
    // Accept only a short, explicit actor -> user form. Ambiguous narrative
    // coreference is left to an independent trusted attribution verifier.
    const patterns = [
        '^' + actor + '\\s*(?:对|向)\\s*' + user + '\\s*(?:多了一分|少了一分|更|很|再次|逐渐|产生了|有了|不再)?\\s*' + word,
        '^' + actor + '\\s*' + word + '\\s*' + user + '(?=$|[，。！？；\\s,.!?;])',
        '^' + actor + '\\s+' + word + '\\s+' + user + '(?=$|[\\s,.!?;])',
    ];
    return patterns.some(pattern => new RegExp(pattern, 'u').test(quote));
}

const signedDecimal = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;

export function verifyLedgerValue(reading, entry, evidence, context) {
    const message = context.current.get(evidence.messageRef);
    const hasRawText = Object.hasOwn(reading, 'rawText');
    const hasStageName = Object.hasOwn(reading, 'stageName');
    if (hasRawText === hasStageName) return null;
    let readingValue;
    if (hasRawText) {
        if (entry.kind === 'stage' || !nonempty(reading.rawText) || !signedDecimal.test(reading.rawText)
            || !Number.isFinite(Number(reading.rawText))) return null;
        readingValue = { rawText: reading.rawText };
    } else {
        if (entry.kind !== 'stage' || !nonempty(reading.stageName)
            || !entry.stages?.some(stage => stage.name === reading.stageName)) return null;
        readingValue = { stageName: reading.stageName };
    }
    const value = readingValue.rawText ?? readingValue.stageName;
    const owners = ownerNames(reading.characterId, context);
    const key = escapeRegex(reading.key);
    const owner = owners.length ? '(?:' + nameAlternatives(owners) + ')\\s*(?:的\\s*|[·.:：]\\s*|\\s+)' : '(?!)';
    const labeled = new RegExp('^(?:' + owner + ')?' + key + '\\s*[:：=]\\s*(.*?)\\s*$', 'u');
    const owned = new RegExp('^' + owner + key + '\\s*[:：=]\\s*(.*?)\\s*$', 'u');
    const quotedLine = evidence.quote.trim();
    const labeledReading = labeled.exec(quotedLine);
    if (!labeledReading || labeledReading[1] !== value) return null;
    const occurrences = message.text.split(/\r?\n/u).map(line => line.trim()).filter(line => labeled.test(line));
    if (occurrences.length !== 1 || occurrences[0] !== quotedLine) return null;
    if (owned.test(quotedLine)) return readingValue;
    if (typeof context.verifyLedgerAttribution === 'function'
        && context.verifyLedgerAttribution({ entry, reading, message }) === true) return readingValue;
    return null;
}
