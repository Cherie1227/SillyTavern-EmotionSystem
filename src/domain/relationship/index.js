import {
    CURRENT_RELATIONSHIP_INPUT_VERSION, NEUTRAL_RELATIONSHIP_FIELDS, RELATIONSHIP_FIELDS, initialRelationshipFields, limitRelationshipCrossing, relationshipDecay,
    relationshipDelta, relationshipNovelty, relationshipSpeed, relationshipSpeedAnchors,
    relationshipStrengthBand, validRelationshipStage, validRelationshipValue,
} from './values.js';
import { baselineClaims, combineBaselineClaims, isRelationshipChangeEvidence, sharesRelationshipEvidence } from './evidence.js';

const windows = {
    meaningful: { minutes: 180, amount: 3 },
    major: { minutes: 10080, amount: 8 },
    decisive: { minutes: 43200, amount: 12, count: 1 },
};
const grades = ['daily', 'light', ...Object.keys(windows)];
const text = value => typeof value === 'string' && value.trim().length > 0;
const list = value => Array.isArray(value) ? value : [];
const key = (...parts) => JSON.stringify(parts);
const compareText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const order = value => Number.isFinite(value) ? value : Infinity;

export function hasExplicitRelationshipStage(state) {
    return validRelationshipStage(state?.stage, state?.position) && state.initialization?.basis !== 'interaction';
}

function legacyBasis(state) {
    if (state?.legacyInitialization && state.legacyInitialization.basis !== 'interaction'
        && validRelationshipStage(state.legacyInitialization.stage, state.legacyInitialization.position)) return state.legacyInitialization;
    return state?.relationshipInputVersion !== CURRENT_RELATIONSHIP_INPUT_VERSION && hasExplicitRelationshipStage(state)
        && text(state.initialization?.quote) && text(state.initialization.evidenceId) ? state : null;
}

export function relationshipNeedsInitialization(state, targetId) {
    return state?.targetId !== targetId || !hasExplicitRelationshipStage(state) || unobservedRelationshipFields(state).length > 0;
}

function retainedFields(source, omit = []) {
    return Object.fromEntries(RELATIONSHIP_FIELDS.filter(field => !omit.includes(field) && validRelationshipValue(field, source?.[field]))
        .map(field => [field, source[field]]));
}

// Some old saves have a displayed fields object but no native event journal. A mapped author
// value in that object must never be restored as a native score.
export function nativeRelationshipSource(character, characterId, targetId) {
    if (!text(characterId) || !text(targetId) || characterId === targetId || characterId === '__user__') return null;
    const native = character?.relationshipState;
    if (native && (native.characterId !== characterId || native.targetId !== targetId)) return null;
    if (Array.isArray(native?.entries)) return native;
    const view = character?.relationship;
    if (view?.targetId !== targetId || (view.characterId !== undefined && view.characterId !== characterId)) return native ?? null;
    const mapped = character.authorRelationship;
    const omit = mapped?.state?.targetId === targetId && mapped.state.characterId === characterId ? mapped.mappedFields ?? [] : [];
    const fields = retainedFields(view.fields ?? view.values, [...omit, ...(view.unobservedFields ?? [])]);
    if (native) return { ...native, fields: { ...fields, ...retainedFields(native.fields ?? native.values) } };
    if (!Object.keys(fields).length && !validRelationshipStage(view.stage, view.position)) return null;
    return { characterId, targetId, stage: view.stage, position: view.position, relationshipInputVersion: view.relationshipInputVersion, fields };
}

/** Pure projection for saved and pre-judgement views. Does not claim a stage for an unknown pair. */
export function readNativeRelationshipFields(character, characterId, targetId) {
    if (!text(characterId) || !text(targetId) || characterId === targetId || characterId === '__user__') return null;
    const source = nativeRelationshipSource(character, characterId, targetId);
    if (Array.isArray(source?.entries)) return replayRelationshipFields(source) ?? { ...NEUTRAL_RELATIONSHIP_FIELDS };
    const legacy = legacyBasis(source);
    const basis = legacy ? initialRelationshipFields(legacy.stage, legacy.position) : NEUTRAL_RELATIONSHIP_FIELDS;
    return { ...basis, ...retainedFields(source?.fields ?? source?.values) };
}

export function unobservedRelationshipFields(state, author) {
    const known = new Set(legacyBasis(state) ? RELATIONSHIP_FIELDS
        : Object.keys(retainedFields(state?.restoredFields ?? state?.fields ?? state?.values)));
    for (const entry of state?.entries ?? []) if (entry.kind === 'baseline' || entry.delta !== 0) known.add(entry.field);
    for (const field of author?.mappedFields ?? []) {
        if (author.authorScale ? Number.isFinite(author.fields?.[field]) : validRelationshipValue(field, author.fields?.[field])) known.add(field);
        else known.delete(field);
    }
    return RELATIONSHIP_FIELDS.filter(field => !known.has(field));
}

export function withMappedRelationshipFields(nativeFields, author) {
    const fields = { ...nativeFields };
    for (const field of author?.mappedFields ?? []) {
        if (!RELATIONSHIP_FIELDS.includes(field)) continue;
        if (author.authorScale) {
            if (Number.isFinite(author.fields?.[field])) fields[field] = author.fields[field];
            else delete fields[field];
        } else fields[field] = validRelationshipValue(field, author.fields?.[field]) ? author.fields[field] : 0;
    }
    return fields;
}

export function relationshipRankingFields(character, characterId, targetId) {
    const pair = character?.relationship;
    const author = character?.authorRelationship;
    const values = pair?.targetId === targetId && (!pair.characterId || pair.characterId === characterId) ? pair.fields : {};
    if (author?.state?.characterId !== characterId || author.state.targetId !== targetId) return values;
    if (author.authorScale) return retainedFields(values, author.mappedFields);
    return { ...values, ...author.fields };
}

/** A displayed relationship may omit the actor stored in the enclosing character key.
 * An explicit mismatch or an unidentified target can never refer to this player. */
export function currentPlayerRelationships(state, currentUserId) {
    let characters;
    for (const [actor, record] of Object.entries(state?.characters ?? {})) {
        const matches = row => text(currentUserId) && actor !== currentUserId && actor !== '__user__'
            && row?.targetId === currentUserId && (row.characterId === undefined || row.characterId === actor);
        const native = record.relationshipState;
        const author = record.authorRelationship;
        const badState = native && (!matches(native) || native.characterId !== actor
            || (Array.isArray(native.entries) && native.entries.some(entry => !matches(entry) || entry.characterId !== actor)));
        const badAuthor = author && (!matches(author.state) || author.state?.characterId !== actor);
        const badView = record.relationship && (!matches(record.relationship) || badState || badAuthor);
        if (!badState && !badAuthor && !badView) continue;
        characters ??= { ...state.characters };
        const next = { ...record };
        if (badState) delete next.relationshipState;
        if (badAuthor) delete next.authorRelationship;
        if (badView) {
            delete next.relationship;
            const fields = withMappedRelationshipFields(!badState && native ? replayRelationshipFields(native) : {}, badAuthor ? null : author);
            const unknown = unobservedRelationshipFields(next.relationshipState, next.authorRelationship)
                .filter(field => Object.hasOwn(fields, field));
            if (Object.keys(fields).length) next.relationship = { targetId: currentUserId, fields,
                stage: next.relationshipState?.stage, position: next.relationshipState?.position, changes: [],
                ...(unknown.length && { unobservedFields: unknown }) };
        }
        characters[actor] = next;
    }
    return characters ? { ...state, characters } : state;
}

function validFact(fact, pair) {
    return text(fact?.factKey) && text(fact.evidenceId) && text(fact.quote)
        && (fact.characterId === undefined || fact.characterId === pair.characterId)
        && (fact.targetId === undefined || fact.targetId === pair.targetId);
}

function recordedFact(fact) {
    const result = { factKey: fact.factKey, evidenceId: fact.evidenceId, quote: fact.quote };
    for (const name of ['messageRef', 'matter', 'sceneId', 'sourceId', 'factKind', 'storyMinute', 'independentOf']) {
        if (fact[name] !== undefined) result[name] = fact[name];
    }
    return result;
}

function differentOrigin(a, b) {
    return (text(a.sceneId) && text(b.sceneId) && a.sceneId !== b.sceneId)
        || (text(a.sourceId) && text(b.sourceId) && a.sourceId !== b.sourceId);
}

const quoteBody = quote => quote.trim().replace(/[。！.!\s]+$/u, '');

function validBaseline(row, state) {
    return row && validRelationshipValue(row.field, row.value) && text(row.evidenceId) && text(row.quote)
        && (row.characterId === undefined || row.characterId === state.characterId)
        && (row.targetId === undefined || row.targetId === state.targetId)
        && ((['current', 'history'].includes(row.source) && text(row.messageRef))
            || (row.source === 'card' && Number.isSafeInteger(row.materialIndex) && row.materialIndex >= 0)
            || (row.source === 'userBackground' && text(row.originRef)));
}

function actualGrade(effect, requested, proof, sources, lastDecisive) {
    const level = grades.indexOf(requested);
    const independent = sources.filter(fact => fact.factKey !== effect.factKey && fact.evidenceId !== effect.evidenceId
        && quoteBody(fact.quote) !== quoteBody(effect.quote));
    if (requested === 'decisive' && proof.irreversible
        && independent.some(fact => differentOrigin(fact, effect)
            || fact.independentOf === effect.factKey
            || (text(effect.factKind) && text(fact.factKind) && effect.factKind !== fact.factKind))
        && lastDecisive?.matter !== effect.matter) return 'decisive';
    if (level >= 3 && proof.judgement && independent.some(fact =>
        text(fact.matter) && fact.matter !== effect.matter && differentOrigin(fact, effect))) return 'major';
    if (level >= 2 && proof.reaction) return 'meaningful';
    if (level >= 1 && effect.explicitShift === true) return 'light';
    return 'daily';
}

// Initialization and committed event rows are authoritative. There is no writable views copy.
export function replayRelationshipFields(state) {
    if (!state || !Array.isArray(state.entries)
        || !text(state.characterId) || !text(state.targetId) || state.characterId === state.targetId || state.characterId === '__user__') return null;
    const knownStage = validRelationshipStage(state.stage, state.position);
    if (!knownStage && (state.stage !== null || state.position !== null)) return null;
    const at = state.calibrationIndex;
    const legacy = legacyBasis(state);
    if (at !== undefined && (!legacy || !Number.isInteger(at) || at < 0 || at > state.entries.length)) return null;
    const basis = legacy ? initialRelationshipFields(legacy.stage, legacy.position) : NEUTRAL_RELATIONSHIP_FIELDS;
    const fields = { ...(at === undefined ? basis : NEUTRAL_RELATIONSHIP_FIELDS) };
    const known = new Set();
    for (const [field, value] of Object.entries(state.restoredFields ?? {})) {
        if (value == null && RELATIONSHIP_FIELDS.includes(field)) continue;
        if (!validRelationshipValue(field, value)) return null;
        fields[field] = value;
        known.add(field);
    }
    for (let i = 0; i <= state.entries.length; i++) {
        // Apply the sourced baseline at its original boundary. Earlier event rows and their
        // budgets stay byte-for-byte intact, including weak evidence with zero delta.
        if (i === at) for (const field of RELATIONSHIP_FIELDS) if (!known.has(field)) fields[field] = basis[field];
        if (i === state.entries.length) break;
        const entry = state.entries[i];
        if (entry?.kind === 'baseline') {
            if (entry.characterId !== state.characterId || entry.targetId !== state.targetId || !validBaseline(entry, state)
                || known.has(entry.field) || (legacy && (at === undefined || i >= at))) return null;
            fields[entry.field] = entry.value;
            known.add(entry.field);
            continue;
        }
        if (!RELATIONSHIP_FIELDS.includes(entry?.field) || entry.characterId !== state.characterId || entry.targetId !== state.targetId
            || fields[entry.field] !== entry.before || !validRelationshipValue(entry.field, entry.after) || entry.after - entry.before !== entry.delta
            || !['event', 'decay'].includes(entry.kind)) return null;
        if (entry.kind === 'event' && (!validFact(entry.primary, state) || entry.primary.factKey !== entry.factKey
            || entry.primary.evidenceId !== entry.evidenceId || !grades.includes(entry.grade) || ![-1, 1].includes(entry.direction))) return null;
        fields[entry.field] = entry.after;
        if (entry.delta !== 0) known.add(entry.field);
    }
    return fields;
}

function newState(previous, input, diagnostics) {
    const init = input.initialization;
    if (init && (!validRelationshipStage(init.stage, init.position)
        || (init.characterId !== undefined && init.characterId !== input.characterId)
        || (init.targetId !== undefined && init.targetId !== input.targetId))) return null;
    if (previous && Array.isArray(previous.entries) && Array.isArray(previous.turnIds)
        && Array.isArray(previous.budgetGaps) && previous.counters?.byGrade) {
        if (previous.budgetGaps.some(gap => !RELATIONSHIP_FIELDS.includes(gap?.field) || !Object.hasOwn(windows, gap.grade)
            || (gap.minute !== null && !Number.isFinite(gap.minute)))) return null;
        // Reuse immutable history rows; append to fresh collections for retries and branches.
        return { ...previous, entries: [...previous.entries], turnIds: [...previous.turnIds],
            budgetGaps: [...previous.budgetGaps], counters: { ...previous.counters, byGrade: { ...previous.counters.byGrade } } };
    }
    const origin = previous ?? init;
    if (origin && (origin.stage != null || origin.position != null) && !validRelationshipStage(origin.stage, origin.position)) return null;
    const state = {
        characterId: input.characterId, targetId: input.targetId, stage: origin?.stage ?? null, position: origin?.position ?? null,
        initialization: previous?.initialization ?? (!previous && origin ? { ...origin } : null),
        firstMinute: null, lastMinute: null, entries: [], turnIds: [], budgetGaps: [],
        counters: { byGrade: {}, suppressedByCap: 0, suppressedByNovelty: 0 },
    };
    if (previous?.relationshipInputVersion === CURRENT_RELATIONSHIP_INPUT_VERSION || (!legacyBasis(previous) && input.relationshipInputVersion !== 1)) {
        state.relationshipInputVersion = CURRENT_RELATIONSHIP_INPUT_VERSION;
    }
    if (previous) {
        // A restored checkpoint with no event history cannot start out with empty budgets.
        const fields = previous.fields ?? previous.values;
        state.restoredFields = retainedFields(fields);
        state.lastMinute = Number.isFinite(previous.lastMinute) ? previous.lastMinute : null;
        state.budgetGaps = Object.keys(state.restoredFields).flatMap(field => Object.keys(windows).map(grade => ({
            field, grade, minute: Number.isFinite(input.storyMinute) ? input.storyMinute : state.lastMinute,
        })));
        diagnostics.push({ reason: 'incomplete-relationship-history' });
    }
    return state;
}

function createHistory() {
    return { facts: new Set(), evidence: new Set(), matters: new Map(), weak: new Map(),
        staticAttitudes: new Map(), budgets: new Map(), decisive: new Map() };
}

function applyBaselines(state, fields, input, effects, diagnostics) {
    const unknown = new Set(unobservedRelationshipFields(state));
    const grouped = new Map();
    for (const row of list(input.baselines).flatMap(item => item ? baselineClaims(item) : [item])) {
        if (!validBaseline(row, state)) {
            diagnostics.push({ reason: 'unverified-relationship-baseline', field: row?.field });
            continue;
        }
        if (!unknown.has(row.field) || input.mappedFields?.includes(row.field)) continue;
        if (!grouped.has(row.field)) grouped.set(row.field, []);
        grouped.get(row.field).push(row);
    }
    for (const [field, rows] of grouped) {
        if (new Set(rows.map(row => row.value)).size > 1) {
            diagnostics.push({ reason: 'conflicting-relationship-baseline', field });
            continue;
        }
        const retained = rows.filter(fact => !state.entries.some(entry => entry.kind === 'event' && entry.field === field
            && sharesRelationshipEvidence(fact, { ...entry.primary, field }))
            && !effects.some(effect => sharesRelationshipEvidence(fact, effect) && isRelationshipChangeEvidence(effect)));
        if (!retained.length) continue;
        const row = combineBaselineClaims(retained);
        state.entries.push({ ...row, kind: 'baseline', characterId: state.characterId, targetId: state.targetId, turnId: input.turnId });
        fields[field] = row.value;
    }
}

function staticAttitude(field, direction, factKind, explicitShift) {
    return !explicitShift && factKind === 'attitude:' + field + ':' + direction;
}

function indexEvent(history, entry) {
    if (entry.kind !== 'event') return;
    const { field, grade, direction, factKey, evidenceId } = entry;
    history.facts.add(key(field, factKey));
    history.evidence.add(key(field, evidenceId));
    history.matters.set(key(field, entry.matter), entry);
    if (history.staticAttitudes.get(field) !== direction) history.staticAttitudes.delete(field);
    if (staticAttitude(field, direction, entry.primary?.factKind, entry.explicitShift)) history.staticAttitudes.set(field, direction);
    let pending = history.weak.get(field) ?? [];
    if (pending.length && pending[0].direction !== direction) pending = [];
    if (grade === 'daily') pending = entry.weakCount < 3 ? [...pending, entry] : [];
    history.weak.set(field, pending);
    if (!windows[grade] || !entry.delta) return;
    const address = key(field, grade);
    if (!history.budgets.has(address)) history.budgets.set(address, []);
    history.budgets.get(address).push(entry);
    if (grade === 'decisive') history.decisive.set(field, entry);
}

function budgetFor(state, history, field, grade, minute) {
    const limits = windows[grade];
    if (!limits) return { remaining: Infinity };
    const inWindow = time => minute === null || minute - (time ?? state.firstMinute) < limits.minutes;
    if (state.budgetGaps.some(gap => gap.field === field && gap.grade === grade && inWindow(gap.minute))) {
        return { remaining: 0, reason: 'incomplete-budget' };
    }
    const rows = (history.budgets.get(key(field, grade)) ?? []).filter(row => inWindow(row.minute));
    if (limits.count && rows.length >= limits.count) return { remaining: 0, reason: 'window-count' };
    const remainder = limits.amount - rows.reduce((sum, row) => sum + Math.abs(row.delta), 0);
    return { remaining: remainder < 1e-12 ? 0 : remainder, reason: 'window-budget' };
}

function settle(state, fields, history, effect, input, anchors) {
    const { field, direction, strength, matter, evidenceId, factKey } = effect;
    const requestedGrade = effect.grade ?? 'daily';
    const supportsEvent = fact => validFact(fact, state) && (fact.field === undefined || fact.field === field)
        && (fact.direction === undefined || fact.direction === direction);
    const supporting = list(effect.corroboration).filter(supportsEvent);
    const proof = {};
    for (const role of ['reaction', 'judgement', 'irreversible']) {
        const fact = effect.proof?.[role];
        if (supportsEvent(fact) && fact.factKey === factKey) proof[role] = recordedFact(fact);
    }
    const grade = actualGrade(effect, requestedGrade, proof, supporting, history.decisive.get(field));
    const before = fields[field];
    const minute = state.lastMinute;
    const primary = recordedFact(effect);
    const row = {
        kind: 'event', turnId: input.turnId, characterId: state.characterId, targetId: state.targetId,
        field, direction, strength, matter, factKey, evidenceId, minute, before, after: before, delta: 0,
        beforeBand: relationshipStrengthBand(field, before), afterBand: relationshipStrengthBand(field, before),
        requestedGrade, grade, primary, sourceRefs: [evidenceId],
        lineage: [...list(effect.lineage)], proof, corroboration: supporting.map(recordedFact),
    };
    if (effect.explicitShift) row.explicitShift = true;
    if (effect.candidateRef) {
        row.candidateRef = effect.candidateRef;
        row.evidenceRefs = [...list(effect.evidenceRefs)];
    }
    if (grade === 'daily') {
        const pending = (history.weak.get(field) ?? []).filter(event => event.direction === direction);
        row.weakCount = pending.length + 1;
        row.sourceRefs = [...pending.map(event => event.evidenceId), evidenceId];
        if (row.weakCount < 3) return { ...row, reason: 'weak-pending' };
    }
    const prior = history.matters.get(key(field, matter));
    const elapsed = Number.isFinite(input.storyMinute) && Number.isFinite(prior?.minute) ? minute - prior.minute : null;
    const novelty = relationshipNovelty({ hasPrevious: Boolean(prior), elapsedMinutes: elapsed, strength });
    const { speed, matchedProfiles, contributingCodes } = relationshipSpeed({ field, direction, anchors,
        conditionalProfiles: input.conditionalProfiles, targetId: state.targetId, contextId: effect.contextId });
    const step = relationshipDelta({ field, grade, direction, value: before, strength, speed, novelty });
    const adjacent = limitRelationshipCrossing(field, before, before + step.delta);
    const budget = budgetFor(state, history, field, grade, minute);
    const desired = Math.abs(adjacent - before);
    const after = desired > budget.remaining ? before + direction * budget.remaining : adjacent;
    if (grade !== 'daily' && after !== before) {
        for (const code of contributingCodes) {
            if (!row.lineage.some(item => item?.characterId === state.characterId && item.code === code)) {
                row.lineage.push({ module: 'personality', characterId: state.characterId, code });
            }
        }
    }
    if (desired > budget.remaining) row.reason = budget.reason;
    else if (!desired) row.reason = 'field-endpoint';
    if (step.suppressedByCap) state.counters.suppressedByCap++;
    if (step.suppressedByNovelty) state.counters.suppressedByNovelty++;
    return { ...row, speed, matchedProfiles, novelty, rawDelta: step.rawDelta, singleDelta: step.delta,
        after, delta: after - before, afterBand: relationshipStrengthBand(field, after) };
}

/** Apply verified observations for one authorized actor and the unique frozen player. */
export function reduceRelationshipTurn(previous, input) {
    const diagnostics = [];
    const changes = [];
    const { characterId, currentUserId, targetId, turnId } = input;
    const refused = reason => ({ state: null, fields: null, changes, diagnostics: [{ reason }] });
    if (!text(characterId) || !text(currentUserId) || characterId === currentUserId || targetId !== currentUserId
        || characterId === '__user__' || input.qualified === false || !text(turnId)
        || (previous && (previous.characterId !== characterId || previous.targetId !== targetId))) {
        return refused('relationship-identity-mismatch');
    }
    if (input.relationshipInputVersion === 1 && !previous && !input.initialization) return refused('missing-relationship-initialization');
    const state = newState(previous, input, diagnostics);
    if (!state) return refused(previous ? 'incomplete-relationship-history' : 'missing-relationship-initialization');
    if (state.turnIds.includes(turnId)) {
        const fields = replayRelationshipFields(state);
        return fields ? { state, fields, changes, diagnostics } : refused('incomplete-relationship-history');
    }
    const modern = input.relationshipInputVersion !== 1;
    if (modern && !legacyBasis(state)) state.relationshipInputVersion = CURRENT_RELATIONSHIP_INPUT_VERSION;
    const init = input.initialization;
    const saved = modern ? input.legacyInitialization : state.relationshipInputVersion === CURRENT_RELATIONSHIP_INPUT_VERSION ? init : null;
    if (saved && !legacyBasis(state) && saved.basis !== 'interaction' && validRelationshipStage(saved.stage, saved.position)
        && text(saved.evidenceId) && text(saved.quote) && ['card', 'current'].includes(saved.source)
        && (saved.characterId === undefined || saved.characterId === characterId) && (saved.targetId === undefined || saved.targetId === targetId)) {
        state.legacyInitialization = { ...saved };
        state.calibrationIndex = state.entries.length;
        if (!init && state.stage === null) {
            state.stage = saved.stage;
            state.position = saved.position;
            state.initialization = { ...saved };
        }
    }
    const upgraded = previous && init && !hasExplicitRelationshipStage(state)
        && (init.basis !== 'interaction' || state.stage === null || init.stage > state.stage);
    if (upgraded) {
        state.stage = init.stage;
        state.position = init.position;
        state.initialization = { ...init };
        if (!modern && init.basis !== 'interaction') state.calibrationIndex = state.entries.length;
    }
    const fields = replayRelationshipFields(state);
    if (!fields) return refused('incomplete-relationship-history');
    state.turnIds.push(turnId);
    if (Number.isFinite(input.storyMinute)) {
        state.lastMinute = Math.max(state.lastMinute ?? input.storyMinute, input.storyMinute);
        state.firstMinute ??= state.lastMinute;
    }
    for (const gap of list(input.budgetGaps)) {
        if (RELATIONSHIP_FIELDS.includes(gap?.field) && Object.hasOwn(windows, gap.grade)) {
            state.budgetGaps.push({ field: gap.field, grade: gap.grade, minute: state.lastMinute });
        }
    }
    const history = createHistory();
    for (const entry of state.entries) indexEvent(history, entry);
    // Replay the clock-only entries of archived inputs. New turns change an attitude through evidence for that pair.
    if (input.relationshipTimingVersion === 0 && previous && !upgraded
        && validRelationshipStage(state.stage, state.position) && input.spanTier === 'epoch') {
        const unknown = new Set(unobservedRelationshipFields(state));
        for (const field of RELATIONSHIP_FIELDS) {
            if (unknown.has(field) || input.mappedFields?.includes(field)) continue;
            const before = fields[field];
            const after = relationshipDecay({ ...input, field, value: before, stage: state.stage, position: state.position });
            if (after === before) continue;
            changes.push({ kind: 'decay', characterId, targetId, field, turnId, minute: state.lastMinute, before, after, delta: after - before,
                beforeBand: relationshipStrengthBand(field, before), afterBand: relationshipStrengthBand(field, after) });
            fields[field] = after;
        }
        state.entries.push(...changes);
    }
    const effects = list(input.effects).filter(effect => !input.mappedFields?.includes(effect?.field)).filter(effect => {
        const accepted = validFact(effect, state) && RELATIONSHIP_FIELDS.includes(effect.field)
            && [-1, 1].includes(effect.direction) && text(effect.matter)
            && Number.isFinite(effect.strength) && effect.strength >= 0 && effect.strength <= 100
            && grades.includes(effect.grade ?? 'daily');
        if (!accepted) diagnostics.push({ reason: 'unverified-relationship-event', field: effect?.field });
        return accepted;
    }).sort((a, b) => order(a.messageOrder) - order(b.messageOrder) || order(a.position) - order(b.position)
        || compareText(a.factKey, b.factKey) || compareText(a.field, b.field)
        || grades.indexOf(a.grade ?? 'daily') - grades.indexOf(b.grade ?? 'daily') || a.strength - b.strength
        || compareText(a.evidenceId, b.evidenceId) || compareText(JSON.stringify(a), JSON.stringify(b)));
    const directions = new Map();
    for (const effect of effects) {
        for (const address of [key('fact', effect.field, effect.factKey), key('quote', effect.field, effect.evidenceId)]) {
            if (!directions.has(address)) directions.set(address, effect.direction);
            else if (directions.get(address) !== effect.direction) directions.set(address, 0);
        }
    }
    const anchors = relationshipSpeedAnchors(input.facets);
    if (modern && list(input.baselines).length) applyBaselines(state, fields, input, effects, diagnostics);
    const baselines = effects.length ? state.entries.filter(row => row.kind === 'baseline') : [];
    for (const effect of effects) {
        if (!directions.get(key('fact', effect.field, effect.factKey)) || !directions.get(key('quote', effect.field, effect.evidenceId))) {
            diagnostics.push({ reason: 'conflicting-relationship-direction', field: effect.field, evidenceId: effect.evidenceId });
            continue;
        }
        const restatement = staticAttitude(effect.field, effect.direction, effect.factKind, effect.explicitShift)
            && history.staticAttitudes.get(effect.field) === effect.direction;
        if (restatement || history.facts.has(key(effect.field, effect.factKey)) || history.evidence.has(key(effect.field, effect.evidenceId))
            || baselines.some(row => sharesRelationshipEvidence(row, effect))) {
            diagnostics.push({ reason: 'duplicate-relationship-fact', field: effect.field, evidenceId: effect.evidenceId });
            continue;
        }
        const row = settle(state, fields, history, effect, input, anchors);
        indexEvent(history, row);
        fields[row.field] = row.after;
        state.counters.byGrade[row.grade] = (state.counters.byGrade[row.grade] ?? 0) + 1;
        state.entries.push(row);
        changes.push(row);
    }
    return { state, fields, changes, diagnostics };
}
