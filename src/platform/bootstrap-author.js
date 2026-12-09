import { sha256 } from '../domain/history/digest.js';
import { filterJudgeText } from '../input/filter.js';
import { readAuthorStatus } from '../judge/author-status.js';
import { activeSwipeText } from './anchor.js';
import { historicalPersonaId } from './bootstrap-history.js';

function precedingPlayer(context, row, byFloor, frame) {
    const previous = byFloor.get(row.messageIndex - 1);
    if (!previous?.isUser || previous.relationshipEligible === false || previous.speakerId !== frame.currentUserId) return false;
    const source = context.chat[previous.messageIndex];
    if (!source?.is_user || source.is_system || source.is_hidden || source.name !== previous.speaker) return false;
    const persona = historicalPersonaId(source);
    return persona ? persona === frame.currentUserId : previous.speaker === frame.currentUserName;
}

function replaceReadings(values, mentioned, readings) {
    for (const [key, reading] of values) {
        if (mentioned.has(key) || mentioned.has(reading.parentKey)) values.delete(key);
    }
    for (const reading of readings) values.set(reading.key, reading);
}

/** Current, most recent eligible history, then registered prior snapshot.
 * Evidence from previous floors stays addressed to its own source message. */
export function bootstrapAuthorStatuses(context, turn, { sources, enabled, history = turn.frame.bootstrapHistory ?? [],
    resolveMessageId, previousStatuses = [], preprocessRules, excludeVariableUpdates, progressByActor }) {
    const { frame } = turn;
    const current = frame.current.at(-1);
    const result = new Map();
    if (!enabled || !frame.currentUserId || !current) return result;
    const boundary = Math.min(...frame.current.map(row => row.messageIndex).filter(Number.isSafeInteger));
    const byFloor = new Map(history.map(row => [row.messageIndex, row]));
    const currentRefs = new Set(frame.current.map(row => row.messageRef));
    const recent = new Set(frame.bootstrapCoverage?.floors ?? history.map(row => row.messageIndex));
    const scoped = history.filter(row => Number.isSafeInteger(row.messageIndex) && recent.has(row.messageIndex)
        && row.messageIndex >= 0 && row.messageIndex < boundary && !currentRefs.has(row.messageRef));
    const ids = new Set();
    const ambiguous = new Set();
    for (const row of scoped) {
        if (ids.has(row.messageRef)) ambiguous.add(row.messageRef);
        ids.add(row.messageRef);
    }
    const options = { preprocessRules, excludeVariableUpdates, includeAuthorMarkup: true };
    for (const source of sources) {
        const id = source?.characterId;
        if (!id || source.unavailable || (!source.templates?.length && !source.initialStageSource)
            || sources.filter(item => item?.characterId === id).length !== 1
            || !frame.roles.some(role => role.characterId === id && role.modules.includes('relationship'))) continue;
        const basis = sha256(JSON.stringify([source.templates, source.stages, source.stageConflict,
            source.initialStageSource, preprocessRules, excludeVariableUpdates]));
        const values = new Map();
        const seenAt = new Map();
        const approved = scoped.filter(row => row.relationshipEligible !== false && row.speakerId === id
            && row.isUser === false && !ambiguous.has(row.messageRef))
            .sort((a, b) => a.messageIndex - b.messageIndex);
        if (current.messageIndex === 0 && current.speakerId === id && !source.stageConflict && source.initialStageSource) {
            const { stage, quote, sourceId } = source.initialStageSource;
            const stageNumber = source.stages?.indexOf(stage) + 1;
            if (stageNumber > 0) {
                const key = source.templates?.flatMap(template => template.fields ?? []).find(field => field.kind === 'stage')?.key ?? '当前阶段';
                values.set(key, { key, stageName: stage, stageNumber, quote, sourceId, origin: 'card', messageIndex: 0,
                    evidenceId: sha256(JSON.stringify([id, frame.currentUserId, sourceId, quote])) });
            }
        }
        for (const row of approved) {
            const raw = context.chat[row.messageIndex];
            if (!raw || raw.is_user || raw.is_hidden || raw.is_system || raw.original_avatar && raw.original_avatar !== id) continue;
            const ref = resolveMessageId?.(raw, row.messageIndex);
            if (ref && ref !== row.messageRef) continue;
            const filtered = filterJudgeText(activeSwipeText(raw), options);
            if (filtered.text !== row.text) continue;
            const seenFields = new Set();
            const [author] = readAuthorStatus({ ...frame, current: [row] }, {
                sources: [source], activeText: filtered.authorMarkup, seenFields,
                requirePlayerTitle: !precedingPlayer(context, row, byFloor, frame),
            });
            for (const field of seenFields) seenAt.set(field, row.messageIndex);
            const readings = (author?.readings ?? []).map(reading => ({ ...reading,
                origin: 'history', messageIndex: row.messageIndex, messageDigest: sha256(row.text) }));
            replaceReadings(values, seenFields, readings);
        }
        const prior = previousStatuses.find(item => item.characterId === id)?.author;
        if (prior?.targetId === frame.currentUserId && prior.sourceBasis === basis) {
            for (const reading of prior.readings ?? []) {
                if (Number.isSafeInteger(reading.messageIndex) && byFloor.get(reading.messageIndex)?.relationshipEligible !== false
                    && reading.messageIndex < boundary
                    && reading.messageIndex > (seenAt.get(reading.key) ?? -1)
                    && reading.messageIndex > (seenAt.get(reading.parentKey) ?? -1)
                    && reading.messageIndex >= (values.get(reading.key)?.messageIndex ?? -1)) {
                    values.set(reading.key, { ...reading, origin: 'snapshot' });
                }
            }
        }
        if (current.speakerId === id) {
            const seenFields = new Set();
            const [live] = readAuthorStatus(frame, { sources: [source], activeText: turn.authorMarkup, seenFields,
                progress:progressByActor?.get(id) });
            const readings = (live?.readings ?? []).map(reading => ({ ...reading, messageIndex: current.messageIndex }));
            replaceReadings(values, seenFields, readings);
        }
        if (!values.size) continue;
        const readings = [...values.values()];
        const stages = readings.filter(row => row.stageName);
        const author = { characterId: id, targetId: frame.currentUserId, sourceBasis: basis, readings,
            ...(stages.length === 1 && { stageName: stages[0].stageName, stageNumber: stages[0].stageNumber }) };
        const authorBaseline = readings.filter(row => row.origin === 'history')
            .map(reading => ({ ...reading, characterId: id, targetId: frame.currentUserId }));
        result.set(id, { author, ...(authorBaseline.length && { authorBaseline }) });
    }
    return result;
}
