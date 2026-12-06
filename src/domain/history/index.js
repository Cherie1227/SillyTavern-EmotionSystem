import { sha256 } from './digest.js';

export const BODY_VERSION = 'l0-v1';
export const INPUT_FRAME_VERSION = 1;

function requireText(value, field) {
    if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${field} must be a nonempty string`);
    return value;
}

function bodyIdentity(swipe, body, bodyVersion) {
    if (typeof body !== 'string') throw new TypeError('effectiveBody must be a string');
    if (typeof swipe === 'number' && !Number.isSafeInteger(swipe)) throw new TypeError('Invalid swipeId');
    const swipeId = requireText(typeof swipe === 'number' ? String(swipe) : swipe, 'swipeId');
    const bodyDigest = sha256(JSON.stringify([requireText(bodyVersion, 'bodyVersion'), body]));
    return { swipeId, bodyVersion, bodyDigest };
}

function turnVariant(messageId, identity) {
    const { swipeId, bodyVersion, bodyDigest } = identity;
    const turnId = JSON.stringify([messageId, swipeId, bodyVersion, bodyDigest]);
    return Object.freeze({ messageId, swipeId, bodyVersion, bodyDigest, turnId });
}

export function createTurnVariant(messageId, swipeId, effectiveBody, bodyVersion = BODY_VERSION) {
    return turnVariant(requireText(messageId, 'messageId'), bodyIdentity(swipeId, effectiveBody, bodyVersion));
}

// Verify the indexed payload, including the version used to compute the full UTF-8 digest.
export function sameTurnVariant(left, right) {
    return Boolean(typeof left?.turnId === 'string' && right && left.turnId === right.turnId
        && left.messageId === right.messageId && left.swipeId === right.swipeId
        && left.bodyVersion === right.bodyVersion && left.bodyDigest === right.bodyDigest);
}

function localSequence(id) {
    const match = /^local:([1-9]\d*)$/.exec(id);
    const sequence = match ? Number(match[1]) : 0;
    if (!Number.isSafeInteger(sequence)) throw new RangeError('Local message ID is out of range');
    return sequence;
}

function persistentId({ hostId, localId }) {
    if (hostId != null) return 'host:' + requireText(hostId, 'hostId');
    if (localId == null) return null;
    if (typeof localId !== 'string' || !localSequence(localId)) throw new TypeError('Invalid localId');
    return localId;
}

function indexBy(items, keyOf) {
    const index = new Map();
    for (const item of items) {
        const key = keyOf(item);
        if (key == null) continue;
        const matches = index.get(key) ?? [];
        matches.push(item);
        index.set(key, matches);
    }
    return index;
}

function datedAnchor({ anchor }) {
    return anchor.sentAt == null ? null : JSON.stringify([anchor.speakerId, anchor.sentAt]);
}

function exactAnchor({ anchor, variant }) {
    return JSON.stringify([anchor.speakerId, anchor.sentAt, variant.swipeId, variant.bodyVersion, variant.bodyDigest]);
}

function normalizeMessage(message) {
    const { sentAt = null, bodyVersion = BODY_VERSION, swipeId = 0 } = message;
    if (sentAt !== null && (typeof sentAt !== 'string' || !sentAt.trim()) && !Number.isSafeInteger(sentAt)) {
        throw new TypeError('sentAt must be a timestamp string, an integer, or null');
    }
    return {
        messageId: persistentId(message),
        anchor: { speakerId: requireText(message.speakerId, 'speakerId'), sentAt },
        variant: bodyIdentity(swipeId, message.effectiveBody, bodyVersion),
        hidden: message.hidden === true,
    };
}

// The host adapter reuses frozen descriptors for unchanged messages. Avoid rehashing
// historical long replies on every append; mutable callers still get full validation.
const normalizedMessages = new WeakMap();
function normalizedIdentity(message) {
    if (!Object.isFrozen(message)) return normalizeMessage(message);
    if (!normalizedMessages.has(message)) {
        const normalized = normalizeMessage(message);
        Object.freeze(normalized.anchor);
        Object.freeze(normalized.variant);
        normalizedMessages.set(message, Object.freeze(normalized));
    }
    return normalizedMessages.get(message);
}

/**
 * Match within one chat using host IDs or extension IDs persisted on messages.
 * Fallback anchors may identify a renamed floor, but can only resolve a unique match.
 * The returned state can be saved without storing an additional copy of the transcript.
 */
export function reconcileMessageIdentities(previous, messages) {
    const prior = [...(previous?.entries ?? []).filter(entry => entry.messageId), ...(previous?.unresolved ?? [])];
    const current = messages.map(normalizedIdentity);
    const priorById = new Map(prior.map(entry => [entry.messageId, entry]));
    if (priorById.size !== prior.length) throw new TypeError('Duplicate stored message identity');

    let nextLocalId = previous?.nextLocalId ?? 1;
    if (!Number.isSafeInteger(nextLocalId) || nextLocalId < 1) throw new TypeError('Invalid local ID counter');
    for (const entry of [...prior, ...current]) {
        if (entry.messageId) nextLocalId = Math.max(nextLocalId, localSequence(entry.messageId) + 1);
    }

    const matched = new Map();
    const used = new Set();
    const ambiguous = new Set();
    const unresolved = new Set();
    for (const [id, entries] of indexBy(current, entry => entry.messageId)) {
        const existing = priorById.get(id);
        if (entries.length > 1) {
            for (const entry of entries) ambiguous.add(entry);
            if (existing) unresolved.add(existing);
        } else if (existing) {
            matched.set(entries[0], existing);
            used.add(existing);
        }
    }

    const unbound = () => current.filter(entry => !entry.messageId && !matched.has(entry) && !ambiguous.has(entry));
    function matchAnchors(keyOf, deferCollisions) {
        const live = indexBy(unbound(), keyOf);
        const unused = prior.filter(entry => !used.has(entry) && !unresolved.has(entry));
        for (const [key, stored] of indexBy(unused, keyOf)) {
            const candidates = live.get(key);
            if (!candidates?.length) continue;
            if (stored.length === 1 && candidates.length === 1) {
                matched.set(candidates[0], stored[0]);
                used.add(stored[0]);
            } else if (!deferCollisions) {
                for (const entry of candidates) ambiguous.add(entry);
                for (const entry of stored) unresolved.add(entry);
            }
        }
    }

    // Reserve unique exact matches before considering edits and swipe changes.
    matchAnchors(exactAnchor, true);
    matchAnchors(datedAnchor, false);
    matchAnchors(exactAnchor, false);

    // Where either original timestamp is unavailable, speaker alone cannot
    // distinguish an edit from replacing one message with another.
    const remainingBySpeaker = indexBy(unbound(), entry => entry.anchor.speakerId);
    for (const stored of prior) {
        if (used.has(stored) || unresolved.has(stored)) continue;
        for (const entry of remainingBySpeaker.get(stored.anchor.speakerId) ?? []) {
            if (stored.anchor.sentAt !== null && entry.anchor.sentAt !== null) continue;
            ambiguous.add(entry);
            unresolved.add(stored);
        }
    }

    const entries = current.map(entry => {
        if (ambiguous.has(entry)) {
            return { ...entry, messageId: null, status: 'ambiguous' };
        }
        const existing = matched.get(entry);
        let messageId = entry.messageId ?? existing?.messageId;
        if (!messageId) {
            if (!Number.isSafeInteger(nextLocalId + 1)) throw new RangeError('Local message IDs exhausted');
            messageId = `local:${nextLocalId++}`;
        }
        return {
            messageId,
            anchor: { ...(existing?.anchor ?? entry.anchor) },
            variant: turnVariant(messageId, entry.variant),
            hidden: entry.hidden,
            status: existing ? 'matched' : 'new',
        };
    });
    return {
        entries,
        nextLocalId,
        unresolved: [...unresolved],
        deletedMessageIds: prior.filter(entry => !used.has(entry) && !unresolved.has(entry)).map(entry => entry.messageId),
    };
}

function snapshot(value, field) {
    if (value === null || ['string', 'boolean'].includes(typeof value) || Number.isFinite(value)) return value;
    if (Array.isArray(value)) return Object.freeze(Array.from(value, (item, i) => snapshot(item, `${field}[${i}]`)));
    if (value && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
        return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, item]) =>
            [key, snapshot(item, `${field}.${key}`)])));
    }
    throw new TypeError(`${field} must contain serializable input data`);
}

export function createInputFrame({
    frameId, variant, previousFrameId, currentUserId, rulesVersion,
    config, clock, participants, observations, partitionStatus,
}) {
    const id = requireText(frameId, 'frameId');
    const predecessor = previousFrameId === null ? null : requireText(previousFrameId, 'previousFrameId');
    if (predecessor === id) throw new TypeError('A frame cannot precede itself');
    const expectedVariant = turnVariant(requireText(variant?.messageId, 'variant.messageId'), variant);
    if (!sameTurnVariant(expectedVariant, variant) || !/^[0-9a-f]{64}$/.test(variant.bodyDigest)) {
        throw new TypeError('Invalid turn variant');
    }
    return Object.freeze({
        version: INPUT_FRAME_VERSION,
        frameId: id,
        variant: expectedVariant,
        previousFrameId: predecessor,
        currentUserId: currentUserId === null ? null : requireText(currentUserId, 'currentUserId'),
        rulesVersion: requireText(rulesVersion, 'rulesVersion'),
        config: snapshot(config, 'config'),
        clock: snapshot(clock, 'clock'),
        participants: snapshot(participants, 'participants'),
        observations: snapshot(observations, 'observations'),
        partitionStatus: snapshot(partitionStatus, 'partitionStatus'),
    });
}

export function matchesFrameContext(frame, { variant, previousFrameId, currentUserId, rulesVersion }) {
    return frame?.version === INPUT_FRAME_VERSION && sameTurnVariant(frame.variant, variant)
        && frame.previousFrameId === previousFrameId && frame.currentUserId === currentUserId
        && frame.rulesVersion === rulesVersion;
}
