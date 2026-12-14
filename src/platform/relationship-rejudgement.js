import { readRelationshipInitialization, relationshipMaterialsOf } from '../judge/relationship.js';
import { readRelationshipBaseline, reconcileRelationshipBaselines } from '../judge/relationship-baselines.js';
import { CURRENT_RELATIONSHIP_INPUT_VERSION } from '../domain/relationship/values.js';
import { baselineClaims } from '../domain/relationship/evidence.js';
import { normalizeLedger } from '../judge/response.js';
import { bootstrapMessages, indexCurrentMessages } from '../judge/response-evidence.js';

function recheck(fact, read, characterId, targetId, prior, context) {
    if (!fact) return null;
    const verify = candidate => {
        const verified = read(candidate, characterId, targetId, { ...context, characterId });
        return verified && (fact.supportingEvidence ?? []).every(item =>
            verified.supportingEvidence?.some(row => row.evidenceId === item.evidenceId)) ? verified : null;
    };
    if (fact.source === 'card') {
        const materials = relationshipMaterialsOf(context.roles.find(role => role.characterId === characterId));
        for (const [materialIndex, material] of materials.entries()) {
            if (!material.includes(fact.quote)) continue;
            const verified = verify({ ...fact, materialIndex });
            if (verified) return verified;
        }
        return null;
    }
    if (fact.source === 'userBackground') {
        const verified = verify(fact);
        return verified?.evidenceId === fact.evidenceId ? verified : null;
    }
    const history = fact.source === 'history';
    const current = (history ? context.bootstrapByRef : context.current).get(fact.messageRef);
    const priorRows = history ? bootstrapMessages(prior.frame) : prior.frame.current;
    const unchanged = current && priorRows?.some(message => message.messageRef === fact.messageRef
        && message.text === current.text && message.speakerId === current.speakerId && message.speaker === current.speaker
        && message.isUser === current.isUser);
    const verified = unchanged ? verify(fact) : null;
    return verified?.evidenceId === fact.evidenceId ? verified : null;
}

function restorePair(previous, prior, fresh, rows, selected, context) {
    const { characterId, targetId, initialization, baselines = [] } = previous;
    if (targetId !== context.currentUserId) return;
    const pair = rows.filter(row => row.characterId === characterId && row.targetId === targetId);
    const checked = selected.get(characterId)?.includes('relationship') && fresh.sections.relationship
        && !fresh.failedSections?.includes('relationship');
    const oldContract = (previous.relationshipInputVersion ?? prior.frame.relationshipInputVersion ?? 1) < CURRENT_RELATIONSHIP_INPUT_VERSION;
    if (!checked) {
        // A former judge could accept an observation before the old calculator had a stage.
        // Rejudging a different module must not apply that dormant observation under the new rules.
        if (oldContract && fresh.frame.relationshipInputVersion === CURRENT_RELATIONSHIP_INPUT_VERSION && rows.includes(previous)) {
            rows[rows.indexOf(previous)] = { ...previous, relationshipInputVersion: 1 };
        }
        return;
    }
    const legacy = previous.legacyInitialization ?? (
        oldContract && initialization?.basis !== 'interaction' ? initialization : null);
    const restore = (fact, reader) => recheck(fact, reader, characterId, targetId, prior, context);
    const supplements = {};
    if (legacy && fresh.frame.relationshipInputVersion === CURRENT_RELATIONSHIP_INPUT_VERSION && !pair.some(row => row.legacyInitialization)) {
        const original = restore(legacy, readRelationshipInitialization);
        if (original && original.basis !== 'interaction') supplements.legacyInitialization = original;
    }
    if (initialization && !pair.some(row => row.initialization)) {
        const start = restore(initialization, readRelationshipInitialization);
        if (start) supplements.initialization = start;
    }
    const known = new Map(pair.flatMap(row => (row.baselines ?? []).map(baseline => [baseline.field, baseline.value])));
    for (const baseline of baselines.flatMap(baselineClaims)) {
        if (known.has(baseline.field) && known.get(baseline.field) !== baseline.value) continue;
        const verified = restore(baseline, readRelationshipBaseline);
        if (!verified) continue;
        (supplements.baselines ??= []).push(verified);
    }
    if (!Object.keys(supplements).length) return;
    const first = pair[0];
    if (!first) rows.push({ characterId, targetId, effects: [], ...supplements });
    else rows[rows.indexOf(first)] = { ...first, ...supplements,
        ...(supplements.baselines && { baselines: [...(first.baselines ?? []), ...supplements.baselines] }) };
    return Boolean(supplements.baselines);
}

/** Retain sourced relationship facts in a replacement turn, never the previous turn's effects. */
export function restoreRelationshipFacts(prior, fresh, sections, selected) {
    const frame = fresh.frame;
    if (!frame.currentUserId || prior.frame.currentUserId !== frame.currentUserId) return;
    const roles = frame.roles;
    const context = { ...frame, current: indexCurrentMessages(frame.current ?? []), knownTargets: frame.knownTargets ?? [],
        bootstrapByRef: indexCurrentMessages(bootstrapMessages(frame)),
        authorized: new Set(roles.map(role => role.characterId)), ledgerEntries: frame.ledgerEntries ?? [], report: () => null };
    if (sections.relationship) {
        const rows = [...sections.relationship.characters];
        const restoredActors = new Set();
        for (const previous of prior.sections.relationship?.characters ?? []) {
            if (restorePair(previous, prior, fresh, rows, selected, context)) restoredActors.add(previous.characterId);
        }
        // Frozen and newly judged evidence share the same conflict resolution as a single judge response.
        const merged = rows.map(row => restoredActors.has(row.characterId) ? { ...row, effects: row.effects ?? [] } : row);
        reconcileRelationshipBaselines(merged.filter(row => restoredActors.has(row.characterId)), context.report);
        sections.relationship = { characters: merged };
    }
    if (!fresh.sections.external || fresh.failedSections?.includes('external')) return;
    const readings = [...sections.external.ledgerReadings];
    for (const old of prior.sections.external?.ledgerReadings ?? []) {
        const registered = context.ledgerEntries.some(entry => entry.characterId === old.characterId
            && entry.targetId === frame.currentUserId && entry.key === old.key && entry.enabled !== false);
        if (!registered || readings.some(row => row.characterId === old.characterId && row.key === old.key && row.messageRef === old.messageRef)) continue;
        const verified = normalizeLedger(old, context);
        if (verified) readings.push(verified);
    }
    sections.external = { ledgerReadings: readings };
}
