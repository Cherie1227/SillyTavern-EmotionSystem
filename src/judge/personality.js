import { sha256 } from '../domain/history/digest.js';
import { hasRelationshipContext, statedPersonalityDomain } from '../domain/relationship/context.js';
import { PERSONALITY_LABELS } from '../domain/personality-labels.js';
import { bootstrapMessages, indexCurrentMessages, isRecord, nonempty, ownerNames, restoreQuoteFormatting, withinEvidenceExcerpt } from './response-evidence.js';
import { createDesireActorCheck } from './desire-actor.js';
import { roleProfileMaterials } from '../input/profile-materials.js';
import { readAnchorValue } from '../domain/personality/anchor-values.js';

const stabilities = new Set(['core', 'general', 'local']);

function evidencedCondition(row, context, sentence, recognized) {
    const proof = row.conditionEvidence;
    if (!(context.personalityAnchorValueVersion >= 1) || !isRecord(proof) || row.scope !== 'conditional'
        || !nonempty(proof.conditionQuote) || !nonempty(proof.traitQuote) || !nonempty(proof.reason)) return null;
    const trimEnding = text => text.trim().replace(/[。.!！]+$/u, '').trim();
    const quote = trimEnding(row.quote);
    if (trimEnding(sentence) !== quote || /[？?]/u.test(quote)) return null;
    const condition = proof.conditionQuote.trim(), trait = proof.traitQuote.trim();
    const start = quote.indexOf(condition), fact = quote.indexOf(trait);
    if (start < 0 || fact < 0 || start !== quote.lastIndexOf(condition) || fact !== quote.lastIndexOf(trait)
        || (start < fact + trait.length && fact < start + condition.length)) return null;
    const between = start < fact ? quote.slice(start + condition.length, fact) : quote.slice(fact + trait.length, start);
    if (/[。！？.!?；;\r\n]/u.test(between)) return null;
    const before = quote.slice(0, start), after = quote.slice(start + condition.length);
    if (/(?:并非|未必|并不是|据说|听说|\b(?:allegedly|supposedly)|\bit (?:is|was) (?:unclear|untrue))[^，,;；]*$/iu.test(before)
        || /(?:除了?|除外|\b(?:except(?: for)?|other than|unless))\s*$/iu.test(before)
        || /^\s*(?:以外|之外|除外|\bexcept\b)/iu.test(after)) return null;
    // A narrower quotation must never discard a scope restriction established by the source.
    if (recognized?.restricted && row.contextId !== recognized.name && !condition.includes(recognized.name)) return null;
    const people = [...context.roles, ...context.knownTargets];
    const userNames = nonempty(context.currentUserId) ? [...ownerNames(context.currentUserId, context), '{{user}}'] : [];
    const peers = people.filter(person => person.characterId !== context.currentUserId && person.characterId !== context.characterId)
        .flatMap(person => ownerNames(person.characterId, context));
    if (peers.some(name => condition.includes(name))) return null;
    let selector;
    if (row.targetId !== undefined) {
        if (row.contextId !== undefined || row.targetId !== context.currentUserId || !userNames.some(name => condition.includes(name))) return null;
        selector = { targetId: row.targetId };
    } else {
        // A cited clause can include its preposition while the selector names the
        // complete object. Keep the exclusion or other scope restriction intact.
        const namesCitedScope = row.contextId === condition
            || (recognized?.name === row.contextId && condition.includes(recognized.name));
        if (!nonempty(row.contextId) || !namesCitedScope || userNames.some(name => condition.includes(name))) return null;
        selector = { contextId: row.contextId };
    }
    return { ...selector, conditionEvidence: { conditionQuote: condition, traitQuote: trait, reason: proof.reason.trim() } };
}

function hasForeignTraitSubject(material, quote, peerNames) {
    const at = material.indexOf(quote);
    const lead = material.slice(0,at).split(/[。！？.!?；;，,\n]/u).at(-1);
    return (lead + quote).split(/[。！？.!?；;，,\n]/u).some(part => {
        const clause = part.trim().replace(/^[-•*]\s*/u,'');
        return peerNames.some(name => clause.startsWith(name)
            && /^(?:的(?:性格|脾气|性情|习惯|人设)|(?:一向|向来|从来|平日|通常|性格|为人|天性|常常|总是|极其|格外|非常|特别|很有|毫无|缺乏|缺少|最怕|容易|是个|是一个))/u.test(clause.slice(name.length)));
    });
}

// A named selector must be the condition of the card sentence, not merely
// another name or location mentioned somewhere in the same material.
function readCondition(row, context, material) {
    const sentence = quotedSentence(material, row.quote);
    const at = material.indexOf(row.quote);
    const repeated = material.indexOf(row.quote, at + 1) >= 0;
    const domain = statedPersonalityDomain(row.quote);
    const excerpt = row.quote.trim();
    const offset = sentence.indexOf(excerpt);
    const preceding = sentence.slice(0, offset);
    const following = sentence.slice(offset + excerpt.length).split(/[，,；;]/u)[0];
    const parts = preceding.split(/[，,；;]/u);
    // “对……之外的事物，他缺乏耐心” still qualifies the predicate after
    // the comma. An independent earlier assertion does not.
    const leading = parts.at(-2) ?? '';
    const tail = parts.at(-1) + excerpt + following;
    const fronted = leading && statedPersonalityDomain(leading + '，' + tail);
    const clause = fronted?.restricted && leading.trim().endsWith(fronted.name) ? leading + '，' + tail : tail;
    const sourceDomain = statedPersonalityDomain(clause);
    const verifiedDomain = domain && domain.name === sourceDomain?.name;
    const nonfactual = /(?:如果|假如|假设|要是|据说|听说|未必|是否)/u.test(preceding) || /[？?]/u.test(clause);
    const domainSelector = () => {
        if (!verifiedDomain || nonfactual || repeated) return null;
        const userNames = nonempty(context.currentUserId) ? [...ownerNames(context.currentUserId, context), '{{user}}'] : [];
        if (userNames.includes(domain.name)) return row.contextId ? null : { scope: 'conditional', targetId: context.currentUserId };
        if ([...context.roles, ...context.knownTargets].some(role => ownerNames(role.characterId, context).includes(domain.name))) return null;
        return { scope: 'conditional', contextId: domain.name };
    };
    if (row.targetId === undefined && row.contextId === undefined) {
        // Historical selectorless conditional facets were already excluded from
        // general weighting. Keep their saved representation on recheck.
        if (row.scope === 'conditional' && !(context.personalityAnchorValueVersion >= 1)
            && sourceDomain?.exclusive && verifiedDomain && !nonfactual && !repeated) return {};
        // Never allow a shortened quote or an omitted selector to promote a
        // qualified trait into the general baseline.
        if (sourceDomain?.restricted || domain?.restricted) return domainSelector();
        if (context.personalityAnchorValueVersion >= 1 && (row.scope === 'conditional' || row.conditionEvidence !== undefined)) return null;
        return {};
    }
    if (row.scope !== 'conditional' || (row.targetId !== undefined && row.contextId !== undefined)) return null;
    if (repeated) return null;
    if (isRecord(row.conditionEvidence) && context.personalityAnchorValueVersion >= 1
        && [row.conditionEvidence.conditionQuote, row.conditionEvidence.traitQuote, row.conditionEvidence.reason].every(nonempty)) {
        return evidencedCondition(row, context, sentence, sourceDomain);
    }
    if (row.contextId !== undefined && verifiedDomain && row.contextId === domain.name) {
        return domainSelector();
    }
    const prefix = material.slice(0, at).split(/[。！？.!?：:\n]/u).at(-1);
    const suffix = material.slice(at + row.quote.length).split(/[。！？.!?\n]/u)[0];
    if (prefix.trim() || (suffix.trim() && !/[。！？.!?]$/u.test(row.quote))) return null;
    if (row.targetId !== undefined) {
        if (!nonempty(context.currentUserId) || row.targetId !== context.currentUserId) return null;
        const names = [...ownerNames(context.currentUserId, context), '{{user}}'];
        const matches = names.some(name => ['只对', '唯独对', '面对', '在与', '当着'].some(prefix => {
            const parts = row.quote.split(prefix + name);
            return parts.length === 2 && !/(?:并非|不是|并不|不会|如果|假如)$/u.test(parts[0])
                && /^(?:[，、：。\s]|才|时|会|格外|特别|相处时|表现|更|的面)/u.test(parts[1]);
        }));
        return matches ? { targetId: row.targetId } : null;
    }
    if (!nonempty(row.contextId) || row.contextId !== row.contextId.trim()) return null;
    return hasRelationshipContext(row.quote, row.contextId) ? { contextId: row.contextId } : null;
}

/** A material reference belongs only to the named role in the frozen request. */
export function readPersonalityAnchors(records, characterId, context) {
    if (records === undefined) return [];
    if (context.initializePersonality !== true || (context.personalityInitIds && !context.personalityInitIds.includes(characterId))
        || !Array.isArray(records)) {
        context.report('invalid-personality-anchors');
        return [];
    }
    const role = context.roles.find(item => item.characterId === characterId);
    const materials = (Array.isArray(role?.materials) ? role.materials : [role?.materials]).filter(nonempty);
    const people = [...context.roles,...context.knownTargets,{characterId:context.currentUserId,name:context.currentUserName}];
    const peerNames = people.filter(person => person.characterId && person.characterId !== characterId)
        .flatMap(person => ownerNames(person.characterId,context));
    const owned = new Map();
    const anchors = [];
    for (let row of records) {
        const scores = readAnchorValue(row, context.personalityAnchorValueVersion);
        const allowedCodes = row?.source === 'story'
            ? context.personalityStoryInitCodes ?? context.personalityInitCodes : context.personalityInitCodes;
        const missingGeneral = !allowedCodes || allowedCodes[characterId]?.includes(row?.code);
        if (!missingGeneral && (row?.source === 'story' || row?.scope !== 'conditional')) {
            context.report('ineligible-personality-anchor');
            continue;
        }
        if (row?.source === 'story') {
            if (context.cardOnlyInitialization) {
                context.report('invalid-personality-anchor');
                continue;
            }
            const matches = context.allowStoryInitialization === true && Array.isArray(context.storyMaterials)
                ? context.storyMaterials.filter(item => item.characterId === characterId && item.messageIndex === row.messageIndex
                    && (!row.messageRef || item.messageRef === row.messageRef)) : [];
            let [material] = matches;
            if (!matches.length && context.allowStoryInitialization === true && context.bootstrapByRef) {
                const eligible = [...context.bootstrapByRef.values()].filter(item => item?.messageIndex === row.messageIndex
                    && !item.isUser && item.speakerId === characterId);
                if (eligible.length === 1) material = eligible[0];
            }
            row = restoreQuoteFormatting(row, material?.text);
            if (matches.length > 1 || !nonempty(material?.messageRef) || !nonempty(row.quote)
                || !material.text?.includes(row.quote) || material.text.indexOf(row.quote) !== material.text.lastIndexOf(row.quote)
                || !withinEvidenceExcerpt(material, row.quote) || typeof row.code !== 'string' || !Object.hasOwn(PERSONALITY_LABELS, row.code)
                || !scores || !stabilities.has(row.stability)
                || (row.scope !== undefined && row.scope !== 'shared')) { context.report('invalid-personality-anchor'); continue; }
            const materialContext = { ...context, current: indexCurrentMessages([material]) };
            if (hasForeignTraitSubject(material.text,row.quote,peerNames)) {
                context.report('unverified-personality-story-actor');
                continue;
            }
            const at = material.text.indexOf(row.quote);
            if (context.canUsePrivateEvidence && !context.canUsePrivateEvidence(characterId,material,at,at + row.quote.length)) {
                context.report('private-evidence-other-observer');
                continue;
            }
            const otherIds = [...context.roles, ...context.knownTargets].map(item => item.characterId).concat(context.currentUserId);
            const mentions = id => ownerNames(id, materialContext).some(name => row.quote.includes(name));
            if ((material.sourceKind === 'animaSlice' && !mentions(characterId)) || (!mentions(characterId) && otherIds.some(id => id && id !== characterId && mentions(id)))
                || !createDesireActorCheck(materialContext)(characterId, { messageRef: material.messageRef, quote: row.quote })) {
                context.report('unverified-personality-story-actor');
                continue;
            }
            anchors.push({ code: row.code, ...scores, stability: row.stability, scope: 'shared', baselineSource: 'story',
                messageRef: material.messageRef, messageIndex: material.messageIndex, quote: row.quote,
                evidenceId: sha256(JSON.stringify(['story', characterId, material.messageRef, row.quote])) });
            continue;
        }
        const material = Number.isSafeInteger(row?.materialIndex) ? materials[row.materialIndex] : null;
        row = restoreQuoteFormatting(row, material);
        if (!isRecord(row) || typeof row.code !== 'string' || !Object.hasOwn(PERSONALITY_LABELS, row.code)
            || !scores || !stabilities.has(row.stability)
            || (row.scope !== undefined && row.scope !== 'shared' && row.scope !== 'conditional')
            || !material || !nonempty(row.quote) || !material.includes(row.quote)) {
            context.report('invalid-personality-anchor');
            continue;
        }
        const condition = readCondition(row, { ...context, characterId }, material);
        if (!owned.has(material)) owned.set(material,roleProfileMaterials([material],role,people));
        if (!owned.get(material).some(passage => passage.includes(row.quote)) || hasForeignTraitSubject(material,row.quote,peerNames)) {
            context.report('foreign-personality-material');
            continue;
        }
        if (!condition) {
            context.report('invalid-personality-condition');
            continue;
        }
        if (!missingGeneral && !condition.contextId && !condition.targetId) {
            context.report('ineligible-personality-anchor');
            continue;
        }
        const { code, stability, materialIndex, quote } = row;
        anchors.push({ code, ...scores, stability, scope: row.scope ?? 'shared', baselineSource: 'card', materialIndex, quote, ...condition,
            sentenceDigest: sha256(quotedSentence(material, quote)),
            evidenceId: sha256(JSON.stringify(['role-material', characterId, materialIndex, material, quote])) });
    }
    return anchors;
}

const anchorKey = (id, anchor) => JSON.stringify([id, anchor.code, anchor.targetId ?? null, anchor.contextId ?? null]);
const sameReading = (a, b) => a.level === b.level && a.direction === b.direction && a.value === b.value
    && a.stability === b.stability && a.scope === b.scope;

// Retain the sentence that gave the quote its meaning. A substring may still
// match after the author has negated it or qualified who it applies to.
function quotedSentence(text, quote) {
    const at = text?.indexOf(quote) ?? -1;
    if (at < 0) return null;
    const boundary = /[。！？.!?\r\n]/u;
    const prefix = text.slice(0, at).split(boundary).at(-1);
    const rest = text.slice(at + quote.length);
    const end = rest.search(boundary);
    const suffix = boundary.test(quote.at(-1)) ? '' : end < 0 ? rest : rest.slice(0, end + 1);
    return (prefix + quote + suffix).trim();
}

/** Restore omitted baseline evidence only when its source is still permitted and unchanged. */
export function retainPersonalityAnchors(previous, current, previousFrame, frame, selected) {
    const rows = current.map(row => ({ ...row, anchors: [...(row.anchors ?? [])] }));
    const freshByScope = new Map(rows.flatMap(row => row.anchors.map(anchor => [anchorKey(row.characterId, anchor), anchor])));
    const context = { ...frame, current: indexCurrentMessages(frame.current ?? []), knownTargets: frame.knownTargets ?? [],
        bootstrapByRef: indexCurrentMessages(bootstrapMessages(frame)), report: () => null };
    const historicalSources = input => [
        ...(input.storyMaterials ?? []), ...bootstrapMessages(input).filter(row => !row.isUser),
    ];
    const oldStory = historicalSources(previousFrame);
    const freshStory = historicalSources(frame);
    for (const { characterId, anchors = [] } of previous) {
        if (!selected.get(characterId)?.includes('personality')) continue;
        const materials = frame.roles.find(role => role.characterId === characterId)?.materials ?? [];
        const oldMaterials = previousFrame.roles.find(role => role.characterId === characterId)?.materials ?? [];
        for (const anchor of anchors) {
            const key = anchorKey(characterId, anchor);
            const replacement = freshByScope.get(key);
            if (!nonempty(anchor.quote) || (replacement && (replacement.baselineSource === anchor.baselineSource
                ? !sameReading(replacement, anchor) : replacement.baselineSource === 'card'))) continue;
            const scoreContext = { ...context, personalityAnchorValueVersion: anchor.value !== undefined ? 1
                : anchor.conditionEvidence || anchor.level === null ? 2 : 0 };
            if (anchor.baselineSource === 'story') {
                const sameSource = item => item.messageRef === anchor.messageRef && (item.characterId ?? item.speakerId) === characterId;
                const old = oldStory.find(sameSource), next = freshStory.find(sameSource);
                if (!old || !next || old.text !== next.text) continue;
                const [verified] = readPersonalityAnchors([{ ...anchor, source: 'story', messageIndex: next.messageIndex }], characterId, scoreContext);
                if (!verified || verified.evidenceId !== anchor.evidenceId) continue;
                let row = rows.find(item => item.characterId === characterId);
                if (!row) { row = { characterId, anchors: [] }; rows.push(row); }
                row.anchors.push(verified);
                continue;
            }
            if (anchor.baselineSource !== 'card') continue;
            const original = oldMaterials[anchor.materialIndex];
            const oldSentence = quotedSentence(original, anchor.quote);
            // Older archives only have the digest of the original material and index.
            // Another module may have been rejudged after the materials were reordered.
            const matchesSource = material => {
                const sentence = quotedSentence(material, anchor.quote);
                if (!sentence) return false;
                if (anchor.sentenceDigest) return sha256(sentence) === anchor.sentenceDigest;
                const originalId = text => sha256(JSON.stringify(['role-material', characterId, anchor.materialIndex, text, anchor.quote]));
                return originalId(material) === anchor.evidenceId ||
                    (sentence === oldSentence && originalId(original) === anchor.evidenceId);
            };
            const index = materials[anchor.materialIndex] && matchesSource(materials[anchor.materialIndex])
                ? anchor.materialIndex : materials.findIndex(matchesSource);
            if (index < 0) continue;
            const [verified] = readPersonalityAnchors([{ ...anchor, materialIndex: index }], characterId, scoreContext);
            if (!verified) continue;
            let row = rows.find(item => item.characterId === characterId);
            if (!row) { row = { characterId, anchors: [] }; rows.push(row); }
            row.anchors.push(verified);
        }
    }
    reconcilePersonalityAnchors(rows, () => null);
    return rows;
}

/** Suppress contradictory nominations even if the model split one role into several rows. */
export function reconcilePersonalityAnchors(characters, report) {
    const grouped = new Map();
    for (const row of characters) {
        for (const anchor of row.anchors ?? []) {
            const key = anchorKey(row.characterId, anchor);
            if (!grouped.has(key)) grouped.set(key, []);
            grouped.get(key).push(anchor);
        }
    }
    const accepted = new Set();
    for (const [key, anchors] of grouped) {
        const card = anchors.filter(anchor => anchor.baselineSource === 'card');
        const candidates = card.length ? card : anchors;
        if (candidates.some(anchor => !sameReading(candidates[0], anchor))) {
            const [characterId, facet] = JSON.parse(key);
            report('conflicting-personality-anchor', { characterId, facet });
            continue;
        }
        const sources = new Set();
        for (const anchor of candidates) {
            if (sources.has(anchor.evidenceId)) continue;
            sources.add(anchor.evidenceId);
            accepted.add(anchor);
        }
    }
    for (const row of characters) {
        if (!row.anchors) continue;
        row.anchors = row.anchors.filter(anchor => accepted.delete(anchor));
        if (!row.anchors.length) delete row.anchors;
    }
}
