import { PERSONALITY_DOMAINS, PERSONALITY_FACETS, getPersonalityFacet } from './personality-catalog.js';
import { developPersonality, noteStatuses } from './personality-development.js';
import { createPersonalityEvidenceGate } from './evidence.js';
import { cardEvidenceContext, cardEvidenceKey, reconcileFloorEventIds, sameCardEvidence, sameFloorEvidence, supersededCardEvidence } from './card-evidence.js';
import { collectHabitRecords, habitDetails, habitIdentity, legacyHabitNote } from './habits.js';

export { PERSONALITY_DOMAINS, PERSONALITY_FACETS } from './personality-catalog.js';
const scopes = ['general', 'situation', 'relationship'];
const legacyKinds = ['choice', 'shock', 'practice'];
const observationKinds = ['observe', 'start', 'repeat', 'contrast', 'feeling', 'confirmation'];
const audiences = ['shared', 'user', 'others', 'specific'];
const unnamedTargets = new Set(['他', '她', '它', '他们', '她们', '对方', '别人', '外人', '旁人', '其他人', '他人',
    '所有人', '大家', '众人', '陌生人', '同事们', '某人', '某个角色', 'you', 'he', 'she', 'they', 'someone', 'others', 'people']);
const cardRank = new Map([['description', 3], ['personality', 3], ['scenario', 2], ['mes_example', 1]]);
const weekMinutes = 7 * 24 * 60;
const step = 2;
const maxOffset = 12;

function text(value) {
    return typeof value === 'string' ? value.trim() : '';
}

// Older extractions also used "others" for a character's unqualified disposition.
// Only recover a card author's affirmative generalization; an observation about
// an interlocutor, an explicitly limited audience, or a condition stays local.
function generalCardDisposition(row) {
    if (row.audience !== 'others' || row.turnId || row.target || row.scope !== 'general'
        || row.condition || row.domain || row.stage || !text(row.source)) return false;
    const quote = text(row.quote);
    if (/[?？]|只对|仅对|除了|除外|除此|唯独|唯有|唯在|仅在|只在|只有|仅限|私下|公开场合|陌生|不熟|外人|亲友|亲近的人|家人|同事|同学|上司|同僚|敌人|路人|客户|下属|朋友|伙伴|熟人|恋人|玩家|\{\{user\}\}|(?:与|面对|对待|遇到|对着|对|给|跟|在|当)(?!所有人|任何人|每个人|大家|人交往|人相处|人都|人一向|人向来|人总是|人一直)|\b(?:strangers?|outsiders?|friends?|partner|family|colleagues?|except|unless|only|towards?|with|around|when)\b/iu.test(quote)) return false;
    return /性格|为人|生性|本性|天性|天生|待人|向来|历来|一向|素来|通常|总是|一贯|平时|平日|日常|惯于|惯有|一直|不论是谁|无论是谁|所有人|任何人|每个人|每天|每次|习惯|惯常|\b(?:generally|by nature|naturally|typically|always|usually|everyone|habitually)\b/iu.test(quote);
}

function readContext(row) {
    if (!row || !audiences.includes(row.audience) || !scopes.includes(row.scope)) return null;
    const scopeKey = row.scope === 'general' ? '' : text(row.scopeKey);
    if (row.scope !== 'general' && !scopeKey) return null;
    const condition = text(row.condition) || (row.scope === 'situation' ? scopeKey : '');
    const audience = generalCardDisposition(row) ? 'shared' : row.audience;
    return { audience, audienceKey: audience === 'shared' ? '' : text(row.audienceKey), target: text(row.target),
        scope: row.scope, scopeKey, domain: text(row.domain), condition };
}

function readScope(row) {
    const facet = getPersonalityFacet(row?.facet);
    const context = readContext(row);
    if (!context || !facet || row.mode === 'habit' || row.evidenceType !== 'personality' || (facet.code === '44' && !context.domain)) return null;
    const stabilityQuote = text(row.stabilityQuote);
    const stability = stabilityQuote && ['local', 'general', 'core'].includes(row.stability) ? row.stability : 'unknown';
    return { ...context, facet: facet.id, evidenceType: 'personality', stability, stabilityQuote,
        mode: row.mode === 'skill' ? 'skill' : 'trait' };
}

function readBaseline(row) {
    const scope = readScope(row);
    const quote = text(row?.quote);
    if (!scope || !quote) return null;
    const level = [-2, -1, 0, 1, 2].includes(row.level) ? row.level : null;
    const direction = level === null ? ([-1, 1].includes(row.direction) ? row.direction : null) : Math.sign(level);
    if (direction === null) return null;
    return { ...scope, level, direction, quote, source: text(row.source),
        ...(row.sourceContext ? { sourceContext: text(row.sourceContext) } : {}) };
}

function readObservation(row) {
    const scope = readScope(row);
    const legacy = legacyKinds.includes(row?.kind);
    if (!scope || (!legacy && !observationKinds.includes(row.kind))) return null;
    const direction = [-1, 1].includes(row.direction) ? row.direction : 0;
    if (legacy && (!direction || (row.kind !== 'shock' && row.voluntary !== true))) return null;
    const scene = text(row.scene), context = text(row.context), eventId = text(row.eventId);
    const quote = text(row.quote), reason = text(row.reason), turnId = text(row.turnId);
    const currentQuote = text(row.currentQuote) || text(row.triggerQuote);
    if (!scene || !context || !eventId || !quote || !reason || !turnId) return null;
    if (!legacy && (row.current !== true || !currentQuote)) return null;
    const storyMinutes = Number.isFinite(row.storyMinutes) && row.storyMinutes >= 0 ? row.storyMinutes : null;
    const earliestMinute = storyMinutes !== null && Number.isFinite(row.earliestMinute) && row.earliestMinute >= 0
        && row.earliestMinute <= storyMinutes ? row.earliestMinute : storyMinutes;
    return { ...scope, earliestMinute, kind: row.kind, direction, scene, context, eventId, quote, reason,
        voluntary: row.voluntary === true, comparisonQuote: text(row.comparisonQuote), catalystId: text(row.catalystId), turnId, storyMinutes,
        ...(!legacy ? { current: true, currentQuote, sourceType: text(row.sourceType) || 'present', originId: text(row.originId) || text(row.rootId), topic: text(row.topic),
            diagnostic: row.diagnostic === true, free: row.free === true, retention: row.retention === true,
            interpersonal: row.interpersonal !== false } : {}) };
}

function readNote(row) {
    const context = readContext(row);
    if (!context || (row.evidenceType && row.evidenceType !== 'personality' && !(row.type === 'habit' && row.evidenceType === 'behavior'))
        || !['principle', 'habit', 'description'].includes(row.type) || !text(row.meaning) || !text(row.quote)) return null;
    const turnId = text(row.turnId);
    const currentQuote = text(row.currentQuote) || text(row.triggerQuote);
    if (turnId && (row.current !== true || !currentQuote || !text(row.eventId)
        || !['observe', 'start', 'repeat', 'confirmation'].includes(row.kind))) return null;
    const storyMinutes = Number.isFinite(row.storyMinutes) ? row.storyMinutes : null;
    return { ...context, type: row.type, meaning: text(row.meaning), noteKey: text(row.noteKey) || text(row.meaning),
        ...(row.type === 'habit' ? { ...habitDetails(row), legacyHabit: row.legacyHabit === true || (!turnId && !Object.hasOwn(row, 'habitState')) } : {}),
        quote: text(row.quote), source: text(row.source), trigger: text(row.trigger), exception: text(row.exception),
        ...(!turnId && row.sourceContext ? { sourceContext: text(row.sourceContext) } : {}),
        reactions: Array.isArray(row.reactions) ? row.reactions.map(text).filter(Boolean) : [],
        stability: ['general','core','local'].includes(row.stability) && text(row.stabilityQuote) ? row.stability : 'unknown',
        stabilityQuote: text(row.stabilityQuote), turnId, kind: text(row.kind), eventId: text(row.eventId),
        current: Boolean(turnId), currentQuote, sourceType: text(row.sourceType) || 'present', reason: text(row.reason), originId: text(row.originId), scene: text(row.scene), context: text(row.context), free: row.free === true,
        retention: row.retention === true, storyMinutes,
        earliestMinute: Number.isFinite(row.earliestMinute) ? row.earliestMinute : storyMinutes };
}

function rows(value, read) {
    return Array.isArray(value) ? value.map(read).filter(Boolean) : [];
}

export function readPersonality(raw) {
    const notes = rows(raw?.notes, row => readNote(row?.type === 'habit' && !Object.hasOwn(row, 'habitState')
        ? { ...row, legacyHabit: true } : row));
    const bases = Array.isArray(raw?.baselines) ? raw.baselines : [];
    const events = Array.isArray(raw?.observations) ? raw.observations : [];
    // Old versions stored the same action both as a numbered facet and a note.
    // Migrate each original quotation once, within its own audience and scope.
    const origin = n => JSON.stringify([n.audience, n.audienceKey, n.target, n.scope, n.scopeKey, n.condition, n.domain, n.stage, n.turnId, n.quote]);
    const known = new Set(notes.filter(n => n.type === 'habit').map(origin));
    for (const [list, story] of [[bases, false], [events, true]]) {
        for (const item of list) {
            const old = legacyHabitNote(item, story);
            if (!old) continue;
            const note = readNote(old);
            if (!note || known.has(origin(note))) continue;
            notes.push(note);
            known.add(origin(note));
        }
    }
    const seenSharedBases = new Set();
    const baselines = rows(bases, readBaseline).filter(row => {
        if (row.audience !== 'shared') return true;
        // Old player views could each contain the same quoted general baseline.
        // Retain actual disagreements and distinct conditions for review.
        const key = JSON.stringify(row);
        if (seenSharedBases.has(key)) return false;
        seenSharedBases.add(key);
        return true;
    });
    return {
        cardKey: text(raw?.cardKey), playerKey: text(raw?.playerKey),
        sourceVersions: Object.fromEntries(Object.entries(raw?.sourceVersions || {}).filter(([, value]) => typeof value === 'string')),
        cardViews: Array.isArray(raw?.cardViews) ? [...new Set(raw.cardViews.filter(value => typeof value === 'string' && value))] : [],
        baselines, observations: rows(events, readObservation), notes,
    };
}

export function getHabitRecords(raw, playerKey = raw?.playerKey, names = []) {
    return collectHabitRecords(readPersonality(raw).notes, playerKey, names);
}

// Ambiguous audiences never create a second generalization. For the outside
// profile, count independently identified interlocutors; "strangers" is not
// an interlocutor ID. A card can still explicitly describe the entire group.
function acceptAudience(row, source, isObservation) {
    const aliases = (Array.isArray(source.userAliases) ? source.userAliases : []).map(text).filter(Boolean);
    aliases.push('{{user}}');
    const isUser = aliases.includes(row.target);
    if (row.audience === 'shared') return !row.target && row.scope !== 'relationship';
    if (row.audience === 'user') return isUser;
    if (isUser || unnamedTargets.has(row.target.toLowerCase())) return false;
    if (row.audience === 'specific') return Boolean(row.target);
    if (!isObservation) return !row.target && row.scope !== 'relationship';
    if (row.interpersonal === false && !row.target && row.scope !== 'relationship') return true;
    return row.target && typeof source.bodyText === 'string' && source.bodyText.includes(row.target);
}

function evidenceTime(raw, source) {
    const elapsed = raw?.elapsedMinutes;
    if (Number.isFinite(source.storyStartMinutes) && Number.isFinite(elapsed)
        && elapsed >= 0 && source.storyStartMinutes + elapsed <= source.storyMinutes) {
        const minute = source.storyStartMinutes + elapsed;
        return { earliestMinute: minute, storyMinutes: minute };
    }
    return { earliestMinute: source.storyStartMinutes, storyMinutes: source.storyMinutes };
}

// Replacing a card annotation checks the original field, not a prior summary
// or chat prose. Narrative choices stay with the chat when a card is edited.
function originalField(row, source) {
    return source.profileFields && Object.keys(source.profileFields).length
        ? (Object.hasOwn(source.profileFields, row.source) ? source.profileFields[row.source] : '')
        : source.profileText;
}

function checkStability(row, original) {
    if (row.stabilityQuote && !original.includes(row.stabilityQuote)) {
        row.stability = 'unknown';
        row.stabilityQuote = '';
    }
    return row;
}

function groundHabit(note, sourceText, story) {
    // A supporting quotation must belong to the same accepted passage, not a
    // second person's action somewhere else in a long turn or card field.
    const within = quote => quote && sourceText.includes(quote) && (note.quote.includes(quote) || note.currentQuote.includes(quote));
    if (!within(note.habitQuote)) {
        note.habitState = 'unknown';
        note.habitQuote = '';
    }
    if (!story || !within(note.habitTriggerQuote) || !note.currentQuote.includes(note.habitTriggerQuote)) {
        note.habitTriggerStatus = 'unknown';
        note.habitTriggerQuote = '';
    }
}

function recordKey(row) {
    // Named interlocutors are observations for the outside lens, not separate
    // trait slots, unless the source expressly describes a particular person.
    return JSON.stringify([row.audienceKey, row.audience, row.audience === 'specific' ? row.target : '',
        row.condition, row.domain, row.scope === 'relationship' && row.audience !== 'user' ? row.scopeKey : '']);
}

export function applyPersonality(previous, report = {}, source = {}) {
    const model = readPersonality(previous);
    const priorPlayer = model.playerKey;
    if (typeof source.playerKey === 'string') model.playerKey = text(source.playerKey);
    const keyAudience = row => ({ ...row, audienceKey: row.audience === 'shared' ? '' : model.playerKey });
    const groundedCard = row => {
        const original = originalField(row, source);
        if (typeof original !== 'string' || !original.includes(row.quote) || !acceptAudience(row, source, false)) return false;
        const context = cardEvidenceContext(original, row.quote);
        if (supersededCardEvidence(context)) return false;
        row.sourceContext = cardEvidenceKey(context);
        checkStability(row, original);
        if (row.type === 'habit') groundHabit(row, original, false);
        return true;
    };
    if (Array.isArray(report?.baselines)) {
        const upgrade = source.isCatalogUpgrade === true && model.cardKey === text(source.previousCardKey);
        const incomingSources = source.sourceVersions || {};
        const versioned = Object.keys(model.sourceVersions).length > 0;
        const sameVersion = versioned && JSON.stringify(model.sourceVersions) === JSON.stringify(incomingSources);
        const sameCard = Boolean(model.cardKey && model.cardKey === text(source.cardKey));
        const sameField = field => Object.hasOwn(model.sourceVersions, field) && model.sourceVersions[field] === incomingSources[field];
        const legacySwitch = !versioned && model.cardKey && priorPlayer && priorPlayer !== model.playerKey;
        const retainCard = row => {
            if (row.turnId) return row;
            const original = originalField(row, source);
            const sameSource = sameField(row.source) || upgrade || sameCard;
            if (!sameCardEvidence(original, row.quote, row.sourceContext, sameSource)) return null;
            const context = cardEvidenceContext(original, row.quote);
            return { ...row, sourceContext: cardEvidenceKey(context) };
        };
        const keepBases = model.baselines.map(retainCard).filter(Boolean);
        const keepNotes = model.notes.map(retainCard).filter(Boolean);
        const slot = row => JSON.stringify([row.facet, recordKey(row), row.mode, row.source]);
        const noteSlot = row => JSON.stringify([row.type, row.type === 'habit' ? habitIdentity(row) : row.noteKey,
            recordKey(row), row.source]);
        const baseSlots = new Set(keepBases.map(slot));
        const noteSlots = new Set(keepNotes.filter(row => !row.turnId).map(noteSlot));
        // An unchanged source can still contain evidence omitted by the first extraction.
        const accept = (row, slots, key) => !slots.has(key(row))
            || !(row.audience === 'shared' || source.fillBaselineGaps)
            || !(sameVersion || sameCard || sameField(row.source) || legacySwitch);
        const incomingBases = rows(report.baselines, readBaseline).filter(groundedCard).map(keyAudience)
            .filter(row => accept(row, baseSlots, slot));
        const updatedBases = new Set(incomingBases.map(slot));
        model.baselines = [...keepBases.filter(row => !updatedBases.has(slot(row))), ...incomingBases];
        const incomingNotes = Array.isArray(report.notes) ? report.notes.map(row => ({ ...row, turnId: '' })) : [];
        const nextNotes = rows(incomingNotes, readNote).filter(groundedCard).map(keyAudience)
            .filter(row => accept(row, noteSlots, noteSlot));
        const updatedNotes = new Set(nextNotes.map(noteSlot));
        model.notes = [...keepNotes.filter(row => row.turnId || !updatedNotes.has(noteSlot(row))), ...nextNotes];
        model.cardKey = text(source.cardKey);
        model.cardViews = [...new Set([...(sameVersion ? model.cardViews : []), model.cardKey].filter(Boolean))];
        model.sourceVersions = incomingSources;
    }
    const body = typeof source.bodyText === 'string' ? source.bodyText : '';
    if (!body || !Array.isArray(report?.observations)) return model;
    const isCurrent = createPersonalityEvidenceGate({ targetText: body,
        backgroundTexts: source.backgroundTexts || [], reservedEvidenceIds: source.reservedEvidenceIds || [] });
    const observationSlot = row => JSON.stringify([row.facet, recordKey(row), row.mode]);
    const noteSlot = row => JSON.stringify([row.type, row.type === 'habit' ? habitIdentity(row) : row.noteKey, recordKey(row)]);
    const supports = row => row && body.includes(row.quote) && acceptAudience(row, source, true)
        && (!row.current || isCurrent(row));
    let accepted = report.observations.map(raw => readObservation({ ...raw, turnId: source.turnId, ...evidenceTime(raw, source) }))
        .filter(supports).map(keyAudience);
    let acceptedNotes = (Array.isArray(report.notes) ? report.notes : [])
        .map(raw => readNote({ ...raw, turnId: source.turnId, source: 'story', ...evidenceTime(raw, source) }))
        .filter(row => row?.current && supports(row)).map(keyAudience);
    const slotForRow = row => row.facet ? 'observation:' + observationSlot(row) : 'note:' + noteSlot(row);
    const proofOrderKey = row => JSON.stringify([row.turnId, slotForRow(row), row.quote, row.currentQuote || row.quote]);
    let originalOrder;
    if (source.replaceObservation) {
        const isSelectedFloor = row => row.turnId === source.turnId
            && (row.audience === 'shared' || !row.audienceKey || row.audienceKey === source.playerKey);
        const previous = [...model.observations, ...model.notes];
        originalOrder = new Map(previous.map((row, index) => [proofOrderKey(row), index]));
        const merged = reconcileFloorEventIds(previous.filter(isSelectedFloor), [...accepted, ...acceptedNotes], slotForRow);
        acceptedNotes = merged.slice(accepted.length);
        accepted = merged.slice(0, accepted.length);
        const retain = (row, updates, slot) => !isSelectedFloor(row)
            || (supports(row) && !updates.some(next => slot(row) === slot(next) && sameFloorEvidence(row, next)));
        model.observations = model.observations.filter(row => retain(row, accepted, observationSlot));
        model.notes = model.notes.filter(row => retain(row, acceptedNotes, noteSlot));
    }
    const evidenceKey = row => JSON.stringify([observationSlot(row), row.eventId]);
    const seen = new Map();
    for (const row of model.observations) {
        const key = evidenceKey(row);
        if (!seen.has(key)) seen.set(key, new Set());
        seen.get(key).add(row.diagnostic ? row.direction : 0);
    }
    for (const row of accepted) {
        const key = evidenceKey(row);
        const signs = seen.get(key);
        const sign = row.diagnostic ? row.direction : 0;
        if (signs && (!sign || signs.has(sign))) continue;
        const knownQuote = model.baselines.some(entry => entry.quote === row.comparisonQuote)
            || model.observations.some(entry => entry.quote === row.comparisonQuote);
        if (!body.includes(row.comparisonQuote) && !knownQuote) row.comparisonQuote = '';
        if (signs) signs.add(sign);
        else seen.set(key, new Set([sign]));
        model.observations.push(checkStability(row, body));
    }
    const noteId = row => row.type === 'habit'
        ? JSON.stringify([row.type, habitIdentity(row), row.eventId, row.habitState, row.habitTriggerStatus])
        : JSON.stringify([row.type, row.noteKey, recordKey(row), row.eventId]);
    const seenNotes = new Set(model.notes.filter(row => row.turnId).map(noteId));
    for (const row of acceptedNotes) {
        if (row.type === 'habit') groundHabit(row, body, true);
        if (seenNotes.has(noteId(row))) continue;
        seenNotes.add(noteId(row));
        model.notes.push(checkStability(row, body));
    }
    if (originalOrder) {
        const position = row => originalOrder.get(proofOrderKey(row)) ?? Number.MAX_SAFE_INTEGER;
        const earlier = (left, right) => position(left) - position(right);
        model.observations.sort(earlier);
        model.notes.sort(earlier);
    }
    return model;
}

function baselineValue(baselines) {
    if (!baselines.length) return null;
    // Draft dialogue may illustrate a trait, but explicit character settings
    // take precedence. Conflicting same-priority directions remain uncertain.
    const best = Math.max(...baselines.map((row) => cardRank.get(row.source) ?? 2));
    const preferred = baselines.filter((row) => (cardRank.get(row.source) ?? 2) === best);
    if (!preferred.every(row => row.direction === preferred[0].direction)) return null;
    const levels = preferred.map(row => row.level).filter(Number.isInteger);
    if (!levels.length) return null;
    if (!levels.every((level) => Math.sign(level) === Math.sign(levels[0]))) return null;
    return 50 + 20 * Math.sign(levels[0]) * Math.min(...levels.map(Math.abs));
}

function choiceTally() {
    return { count: 0, contexts: new Set(), targets: new Set(), earliest: Infinity, latest: -Infinity, compared: false };
}

function newBatch() {
    return { up: choiceTally(), down: choiceTally() };
}

function tallyChoice(batch, row) {
    const votes = row.direction > 0 ? batch.up : batch.down;
    votes.count++;
    votes.contexts.add(row.context);
    if (row.target) votes.targets.add(row.target);
    if (row.storyMinutes !== null) {
        // Prove separation even if a time skip falls after a choice in that
        // message: the earliest choice's latest possible time versus the
        // latest choice's earliest possible time.
        votes.earliest = Math.min(votes.earliest, row.storyMinutes);
        votes.latest = Math.max(votes.latest, row.earliestMinute);
    }
    votes.compared ||= Boolean(row.comparisonQuote);
}

// Multiple decisions in one occasion yield at most one independent vote.
// If the choices point both ways, the occasion cannot demonstrate a direction.
function* independentEvents(observations) {
    const directionByScene = new Map();
    for (const row of observations) {
        if (row.kind !== 'choice') continue;
        const direction = directionByScene.get(row.scene);
        directionByScene.set(row.scene, direction === undefined || direction === row.direction ? row.direction : 0);
    }
    // A later visit to a named scene must never move a catalyst backwards in
    // the timeline. Traverse the original observations, consuming each scene's
    // first unambiguous choice at its actual position.
    for (const row of observations) {
        if (row.kind !== 'choice') yield row;
        else if (directionByScene.get(row.scene) === row.direction) {
            directionByScene.delete(row.scene);
            yield row;
        }
    }
}

function consensus(batch, direction, required, audience, requireTime) {
    const yes = direction > 0 ? batch.up : batch.down;
    const no = direction > 0 ? batch.down : batch.up;
    if (yes.count - no.count < required || yes.contexts.size < 2) return false;
    if (audience === 'others' && yes.targets.size < 2) return false;
    return !requireTime || yes.latest - yes.earliest >= weekMinutes;
}

function stateForScope(baselines, observations, audience, fallback = null) {
    const scope = 'general', scopeKey = '';
    let baseline = baselineValue(baselines);
    let baselineSource = baseline === null ? 'unknown' : 'card';
    if (baseline === null && !baselines.length && fallback?.baseline != null) {
        baseline = fallback.baseline;
        baselineSource = fallback.baselineSource;
    }
    let establishedQuote = fallback?.establishedQuote || '';
    let current = baseline;
    const changes = [];
    let batch = newBatch();
    const anchors = new Map();

    for (const row of independentEvents(observations)) {
        if (row.kind !== 'choice') {
            anchors.set(row.eventId, { row, batch: newBatch() });
            continue;
        }
        const direction = row.direction;
        tallyChoice(batch, row);
        const anchor = anchors.get(row.catalystId);
        if (anchor && row.scene !== anchor.row.scene) tallyChoice(anchor.batch, row);
        const longTerm = consensus(batch, direction, 3, audience, true);
        const confirmedAnchor = anchor && anchor.row.direction === direction
            && row.scene !== anchor.row.scene && consensus(anchor.batch, direction, 2, audience, false);
        if (baseline === null) {
            // Learning a previously undocumented preference is discovery;
            // without a prior reference it cannot be measured as a change.
            if (longTerm) {
                baseline = current = 50 + direction * 20;
                baselineSource = 'story';
                establishedQuote = row.quote;
                batch = newBatch();
                anchors.clear();
            }
        } else if (longTerm || confirmedAnchor) {
            const votes = direction > 0 ? batch.up : batch.down;
            const returnsToBaseline = (current - baseline) * direction < 0;
            const sameAsBaseline = (baseline - 50) * direction > 0;
            if (!sameAsBaseline || returnsToBaseline || votes.compared || confirmedAnchor) {
                const limit = direction > 0 ? Math.min(100, baseline + maxOffset) : Math.max(0, baseline - maxOffset);
                const amount = Math.min(step, Math.abs(limit - current));
                if (amount > 0) {
                    const before = current;
                    current += direction * amount;
                    changes.push({ before, after: current, delta: current - before,
                        route: confirmedAnchor ? anchor.row.kind : 'long_term',
                        turnId: row.turnId, quote: row.quote, reason: row.reason, scope, scopeKey, audience });
                }
            }
            // Routine reinforcement consumes this batch, without accumulating
            // an ever-growing backlog which could hide future counterevidence.
            batch = newBatch();
            if (confirmedAnchor || !sameAsBaseline || returnsToBaseline || votes.compared) anchors.clear();
        }
    }
    return { scope, scopeKey, baseline, current, offset: current === null ? 0 : current - baseline, baselineSource, establishedQuote, changes };
}

function contributes(row, audience) {
    return row.audience === audience && (row.scope === 'general'
        || (audience === 'user' && row.scope === 'relationship'));
}

function legacyLens(facet, model, lens) {
    const visible = (row) => row.facet === facet.id && (row.audience === 'shared'
        || (row.audienceKey === model.playerKey && (row.audience === lens
            || (lens === 'others' && row.audience === 'specific'))));
    const baselines = model.baselines.filter(visible);
    const observations = model.observations.filter(visible);
    const relevant = (list, audience) => list.filter((row) => contributes(row, audience));
    const shared = stateForScope(relevant(baselines, 'shared'), relevant(observations, 'shared'), 'shared');
    const order = new Map(observations.map((row, i) => [row.quote, i]));
    const scopedBases = relevant(baselines, lens);
    // A general turning point can later express itself with only one audience.
    // Only that audience's choices can confirm its local effect.
    const scopedChoices = observations.filter((row) => contributes(row, lens)
        || (row.kind !== 'choice' && contributes(row, 'shared')));
    let scoped = stateForScope(scopedBases, scopedChoices, lens, shared.baselineSource === 'card' ? shared : null);
    let inherited = !scopedBases.length && shared.baselineSource === 'card';
    // A preference first established from the story can only serve as a
    // reference for choices occurring after that discovery.
    if (!scopedBases.length && shared.baselineSource === 'story') {
        const discovery = order.get(shared.establishedQuote);
        if (scoped.baseline === null || discovery <= order.get(scoped.establishedQuote)) {
            scoped = stateForScope([], scopedChoices.filter((row) => order.get(row.quote) > discovery), lens, shared);
            inherited = true;
        }
    }
    const baseline = scoped.baseline;
    const baselineAudience = inherited ? 'shared' : lens;
    // Apply each shared change once, then the independently evidenced local
    // changes. Opposing offsets may cancel. The effective profile shares the
    // same cap even if both signals agree or the card's two baselines differ.
    const changes = [...shared.changes, ...scoped.changes].sort((a, b) => order.get(a.quote) - order.get(b.quote));
    let current = baseline;
    const visibleChanges = [];
    if (baseline !== null) {
        for (const change of changes) {
            if (scoped.establishedQuote && order.get(change.quote) <= order.get(scoped.establishedQuote)) continue;
            const lower = Math.max(0, baseline - maxOffset), upper = Math.min(100, baseline + maxOffset);
            const next = Math.max(lower, Math.min(upper, current + change.delta));
            if (next !== current) visibleChanges.push({ ...change, before: current, after: next, delta: next - current });
            current = next;
        }
    }
    return { ...facet, baseline, current, offset: current === null ? 0 : current - baseline,
        baselineSource: scoped.baselineSource, baselineAudience, baselines, observations, local: [], changes: visibleChanges };
}

function baselineDirection(baselines) {
    if (!baselines.length) return null;
    const rank = Math.max(...baselines.map(row => cardRank.get(row.source) ?? 2));
    const chosen = baselines.filter(row => (cardRank.get(row.source) ?? 2) === rank);
    return chosen.every(row => row.direction === chosen[0].direction) ? chosen[0].direction : null;
}

function visible(row, playerKey, lens) {
    return row.audience === 'shared' || (row.audienceKey === playerKey && (row.audience === lens
        || (lens === 'others' && row.audience === 'specific')));
}

function qualified(row) {
    return Boolean(row.condition || row.domain || row.audience === 'specific' || (row.scope === 'relationship' && row.audience !== 'user'));
}

function initialState(bases, legacy, fallback, owns) {
    const source = bases.length || legacy.baseline !== null ? legacy : fallback || legacy;
    const direction = source.current !== null ? Math.sign(source.current - 50)
        : bases.length ? baselineDirection(bases) : source.direction ?? null;
    const proven = bases.find(row => row.stability === 'core') || bases.find(row => row.stability !== 'unknown');
    return { baseline: source.baseline, current: source.current, offset: source.offset ?? 0,
        baselineSource: source.baselineSource === 'unknown' && direction !== null ? 'card' : source.baselineSource,
        establishedQuote: source.establishedQuote || '', baselineDirection: source.baseline !== null
            ? Math.sign(source.baseline - 50) : source.baselineDirection ?? direction,
        direction, trend: source.trend ?? null, changes: [...(source.changes || [])], stability: proven?.stability || fallback?.stability || 'unknown',
        stabilityQuote: proven?.stabilityQuote || fallback?.stabilityQuote || '', ownsReading: owns };
}

function facetView(facet, model, lens) {
    const selected = row => row.facet === facet.id && visible(row, model.playerKey, lens);
    const baselines = model.baselines.filter(selected), observations = model.observations.filter(selected);
    const generalBaselines = baselines.filter(row => !qualified(row));
    const generalEvents = observations.filter(row => !qualified(row));
    // Previously saved rows were settled by the v0.4.4 algorithm. Preserve their
    // recorded interpretation and continue the known value under the new rules.
    const oldEvents = generalEvents.filter(row => legacyKinds.includes(row.kind));
    const allLegacy = legacyLens(facet, { ...model, baselines: generalBaselines, observations: oldEvents }, lens);
    const sharedBases = generalBaselines.filter(row => row.audience === 'shared');
    const lensBases = generalBaselines.filter(row => row.audience === lens);
    const sharedLegacy = stateForScope(sharedBases, oldEvents.filter(row => row.audience === 'shared'), 'shared');
    const sharedStart = initialState(sharedBases, sharedLegacy, null, true);
    const modeFor = bases => bases.find(row => row.mode === 'skill')?.mode || 'trait';
    const modern = generalEvents.filter(row => !legacyKinds.includes(row.kind));
    const playbackIndex = new Map(observations.map((row, i) => [row, i]));
    const before = (list, stop) => stop ? list.filter(row => playbackIndex.get(row) < playbackIndex.get(stop)) : list;
    const sharedEvents = modern.filter(row => row.audience === 'shared');
    const sharedInfo = { audience: 'shared', domain: '', condition: '', mode: modeFor(sharedBases) };
    const sharedAt = stop => developPersonality(sharedStart, facet, sharedInfo, before(sharedEvents, stop));
    const scopedEvents = modern.filter(row => row.audience === lens);
    const lensInfo = { audience: lens, domain: '', condition: '', mode: modeFor(lensBases) };
    const lensSpecific = baselineDirection(lensBases) !== null || allLegacy.changes.some(row => row.audience === lens)
        || (allLegacy.baselineSource === 'story' && allLegacy.baselineAudience === lens);
    const lensStart = initialState(lensBases.length ? lensBases : sharedBases, allLegacy, sharedStart, lensSpecific);
    const lensAt = stop => {
        const general = sharedAt(stop);
        const specific = developPersonality(lensStart, facet, lensInfo, before(scopedEvents, stop), sharedAt);
        if (specific.ownsReading) return { ...specific, readingAudience: lens };
        return { ...general, readingAudience: 'shared', stability: specific.stability === 'unknown' ? general.stability : specific.stability,
            tier: specific.stability === 'unknown' ? general.tier : specific.tier };
    };
    const general = lensAt(null);
    const groups = new Map();
    const collect = (row, prop) => {
        if (!qualified(row)) return;
        const key = recordKey(row);
        if (!groups.has(key)) groups.set(key, { head: row, baselines: [], observations: [] });
        groups.get(key)[prop].push(row);
    };
    baselines.forEach(row => collect(row, 'baselines'));
    observations.forEach(row => collect(row, 'observations'));
    function localAt(group, stop) {
        const { head, baselines: bases, observations: events } = group;
        const info = { audience: head.audience, mode: modeFor(bases), condition: head.condition, domain: head.domain };
        const sharedGroup = head.audience !== 'shared' && groups.get(recordKey({
            ...head, audience: 'shared', audienceKey: '', target: '',
        }));
        const parentAt = sharedGroup ? end => localAt(sharedGroup, end) : head.audience === 'shared' ? sharedAt : lensAt;
        const old = stateForScope(bases, [], head.audience);
        const initial = initialState(bases, old, parentAt(stop), Boolean(bases.length));
        const record = developPersonality(initial, facet, info, before(events, stop).filter(row => !legacyKinds.includes(row.kind)), parentAt);
        return { ...info, ...record, target: head.target, scope: head.scope, scopeKey: head.scopeKey,
            baselines: bases, observations: events };
    }
    const local = [...groups.values()].map(group => localAt(group, null));
    return { ...facet, ...general, baselineAudience: general.readingAudience,
        baselines, observations, local };
}

export function getPersonalityView(raw, lens = 'others') {
    const model = readPersonality(raw);
    const audience = lens === 'user' ? 'user' : 'others';
    const facets = PERSONALITY_FACETS.map((facet) => facetView(facet, model, audience));
    const domains = Object.entries(PERSONALITY_DOMAINS).filter(([id]) => id !== 'D').map(([id, label]) => {
        const domainFacets = facets.filter((facet) => facet.domain === id);
        const known = domainFacets.filter((facet) => facet.current !== null);
        const mean = (field) => known.length
            ? Math.round(known.reduce((sum, facet) => sum + facet[field], 0) / known.length * 10) / 10 : null;
        return { id, label, known: known.length, total: domainFacets.length, baseline: mean('baseline'), current: mean('current') };
    });
    return { facets, domains, audience, notes: noteStatuses(model.notes.filter(row => row.type !== 'habit' && visible(row, model.playerKey, audience)), recordKey) };
}
