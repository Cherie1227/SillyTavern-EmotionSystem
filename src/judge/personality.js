import { sha256 } from '../domain/history/digest.js';
import { hasRelationshipContext } from '../domain/relationship/context.js';
import { PERSONALITY_LABELS } from '../domain/personality-labels.js';
import { indexCurrentMessages, isRecord, nonempty, ownerNames } from './response-evidence.js';

const stabilities = new Set(['core', 'general', 'local']);

// A named selector must be the condition of the card sentence, not merely
// another name or location mentioned somewhere in the same material.
function readCondition(row, context, material) {
    if (row.targetId === undefined && row.contextId === undefined) return {};
    if (row.scope !== 'conditional' || (row.targetId !== undefined && row.contextId !== undefined)) return null;
    const at = material.indexOf(row.quote);
    if (at < 0 || material.indexOf(row.quote, at + 1) >= 0) return null;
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
    const anchors = [];
    for (const row of records) {
        if (row?.source === 'story') {
            const matches = context.allowStoryInitialization === true && Array.isArray(context.storyMaterials)
                ? context.storyMaterials.filter(item => item.characterId === characterId && item.messageIndex === row.messageIndex) : [];
            const [material] = matches;
            if (matches.length !== 1 || !nonempty(material?.messageRef) || !nonempty(row.quote)
                || !material.text?.includes(row.quote) || typeof row.code !== 'string' || !Object.hasOwn(PERSONALITY_LABELS, row.code)
                || !Number.isInteger(row.level) || Math.abs(row.level) > 5 || !stabilities.has(row.stability)
                || (row.scope !== undefined && row.scope !== 'shared')) { context.report('invalid-personality-anchor'); continue; }
            anchors.push({ code: row.code, level: row.level, stability: row.stability, scope: 'shared', baselineSource: 'story',
                messageRef: material.messageRef, quote: row.quote,
                evidenceId: sha256(JSON.stringify(['story', characterId, material.messageRef, row.quote])) });
            continue;
        }
        const material = Number.isSafeInteger(row?.materialIndex) ? materials[row.materialIndex] : null;
        if (!isRecord(row) || typeof row.code !== 'string' || !Object.hasOwn(PERSONALITY_LABELS, row.code)
            || !Number.isInteger(row.level) || Math.abs(row.level) > 5 || !stabilities.has(row.stability)
            || (row.scope !== undefined && row.scope !== 'shared' && row.scope !== 'conditional')
            || !material || !nonempty(row.quote) || !material.includes(row.quote)) {
            context.report('invalid-personality-anchor');
            continue;
        }
        const condition = readCondition(row, context, material);
        if (!condition) {
            context.report('invalid-personality-condition');
            continue;
        }
        const { code, level, stability, materialIndex, quote } = row;
        anchors.push({ code, level, stability, scope: row.scope ?? 'shared', baselineSource: 'card', materialIndex, quote, ...condition,
            sentenceDigest: sha256(quotedSentence(material, quote)),
            evidenceId: sha256(JSON.stringify(['role-material', characterId, materialIndex, material, quote])) });
    }
    return anchors;
}

const anchorKey = (id, anchor) => JSON.stringify([id, anchor.code, anchor.targetId ?? null, anchor.contextId ?? null]);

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

/** Only card baselines survive an omission on a successful same-turn replacement. */
export function retainPersonalityCardAnchors(previous, current, previousFrame, frame, selected) {
    const rows = current.map(row => ({ ...row, anchors: [...(row.anchors ?? [])] }));
    const renewed = new Set(rows.flatMap(row => row.anchors.filter(a => a.baselineSource === 'card')
        .map(a => anchorKey(row.characterId, a))));
    const context = { ...frame, current: indexCurrentMessages(frame.current ?? []), knownTargets: frame.knownTargets ?? [],
        report: () => null };
    for (const { characterId, anchors = [] } of previous) {
        if (!selected.get(characterId)?.includes('personality')) continue;
        const materials = frame.roles.find(role => role.characterId === characterId)?.materials ?? [];
        const oldMaterials = previousFrame.roles.find(role => role.characterId === characterId)?.materials ?? [];
        for (const anchor of anchors) {
            const key = anchorKey(characterId, anchor);
            if (anchor.baselineSource !== 'card' || renewed.has(key) || !nonempty(anchor.quote)) continue;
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
            const [verified] = readPersonalityAnchors([{ ...anchor, materialIndex: index }], characterId, context);
            if (!verified) continue;
            let row = rows.find(item => item.characterId === characterId);
            if (!row) { row = { characterId, anchors: [] }; rows.push(row); }
            row.anchors.push(verified);
            renewed.add(key);
        }
    }
    reconcilePersonalityAnchors(rows, () => null);
    return rows;
}

/** Suppress contradictory nominations even if the model split one role into several rows. */
export function reconcilePersonalityAnchors(characters, report) {
    const claimed = new Map();
    const conflicts = new Set();
    for (const row of characters) {
        for (const anchor of row.anchors ?? []) {
            const key = anchorKey(row.characterId, anchor);
            const previous = claimed.get(key);
            if (!previous) claimed.set(key, anchor);
            else if (previous.baselineSource !== anchor.baselineSource) {
                if (anchor.baselineSource === 'card') { claimed.set(key, anchor); conflicts.delete(key); }
            }
            else if (previous.level !== anchor.level || previous.stability !== anchor.stability
                || previous.scope !== anchor.scope) conflicts.add(key);
        }
    }
    for (const key of conflicts) {
        claimed.delete(key);
        report('conflicting-personality-anchor');
    }
    for (const row of characters) {
        if (!row.anchors) continue;
        row.anchors = row.anchors.filter(anchor => {
            const key = anchorKey(row.characterId, anchor);
            if (claimed.get(key) !== anchor) return false;
            claimed.delete(key);
            return true;
        });
        if (!row.anchors.length) delete row.anchors;
    }
}
