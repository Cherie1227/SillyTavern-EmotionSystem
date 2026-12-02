import { remapAffectHistory } from './affect-history.js';
import { remapRelationship } from './relationship.js';

// The host reports only the new length. Message objects that survived a deletion
// keep their identity, including adjacent messages with identical text.
export function deletedRange(previous, current) {
    const count = previous.length - current.length;
    if (count <= 0) return null;
    let start = 0;
    while (start < current.length && previous[start] === current[start]) start++;
    for (let index = start; index < current.length; index++) {
        if (previous[index + count] !== current[index]) return null;
    }
    return { start, count };
}

// Remove evidence with a deleted source and preserve its offset *within* each
// surviving floor when a preceding interval disappears from the story.
export function remapPersonalityHistory(state, turnId) {
    const removedTimeAtTurn = new Map();
    let deletedMinutes = 0;
    state.personalityTimeline = (state.personalityTimeline || []).flatMap((entry) => {
        const nextId = turnId(entry.turnId);
        if (!nextId) {
            deletedMinutes += entry.minutes;
            return [];
        }
        removedTimeAtTurn.set(nextId, deletedMinutes);
        return [{ ...entry, turnId: nextId }];
    });

    state.relationshipSourceSnapshots = (state.relationshipSourceSnapshots || []).flatMap(row => {
        const id = turnId(row.turnId);
        if (!id) return [];
        if (id === row.turnId) return [row];
        const remapSource = source => ({ ...source, turnId: id,
            readings: (source.readings || []).map(reading => ({ ...reading, turnId: id })) });
        return [{ ...row, turnId: id, pre: row.pre.map(remapSource), end: row.end.map(remapSource) }];
    });
    for (const characters of [state.characters, ...state.snapshots.map((snap) => snap?.characters)]) {
        for (const character of Object.values(characters || {})) {
            if (!character || typeof character !== 'object') continue;
            if (character.relationship) character.relationship = remapRelationship(character.relationship, turnId);
            if (Array.isArray(character.personalityProcessedTurns)) {
                character.personalityProcessedTurns = character.personalityProcessedTurns.map(turnId)
                    .filter(Boolean);
            }
            const model = character.personality;
            for (const key of ['notes', 'observations']) {
                if (!Array.isArray(model?.[key])) continue;
                model[key] = model[key].flatMap((row) => {
                    if (key === 'notes' && row && !row.turnId) return [row];
                    const nextId = row?.turnId && turnId(row.turnId);
                    if (!nextId) return [];
                    const shift = removedTimeAtTurn.get(nextId) || 0;
                    const time = Number.isFinite(row.storyMinutes) ? Math.max(0, row.storyMinutes - shift) : null;
                    const earliest = Number.isFinite(row.earliestMinute) ? Math.max(0, row.earliestMinute - shift) : time;
                    return [{ ...row, turnId: nextId, storyMinutes: time, earliestMinute: earliest }];
                });
            }
        }
    }
}

export function prunePersonalityTurns(state, obsoleteIds) {
    if (!obsoleteIds.size) return;
    remapPersonalityHistory(state, (id) => obsoleteIds.has(id) ? null : id);
}

export function updatePersonalityMinutes(state, turnId, minutes) {
    const row = state.personalityTimeline.find(r => r.turnId === turnId);
    if (!row) return;
    const delta = minutes - row.minutes;
    row.minutes = minutes;
    if (!delta) return;
    const later = new Set(state.personalityTimeline.slice(state.personalityTimeline.indexOf(row) + 1).map(r => r.turnId));
    for (const group of [state.characters, ...state.snapshots.map(s => s.characters)]) {
        for (const c of Object.values(group || {})) {
            for (const key of ['notes', 'observations']) for (const item of c.personality?.[key] || []) {
                if (!later.has(item.turnId)) continue;
                for (const field of ['storyMinutes','earliestMinute']) if (Number.isFinite(item[field])) item[field] = Math.max(0, item[field] + delta);
            }
        }
    }
}

export function reindexChatHistory(state, start, count) {
    function messageIndex(index) {
        if (!Number.isInteger(index) || index < start) return index;
        return index < start + count ? -1 : index - count;
    }

    function turnId(value) {
        const match = typeof value === 'string' && /^m(\d+)(-s.*)$/.exec(value);
        if (!match) return value;
        const index = messageIndex(Number(match[1]));
        // Retain the event as history, outside all current message namespaces.
        return index < 0 ? `deleted-${state.revision}-${value}` : `m${index}${match[2]}`;
    }

    if (state.deferredAffectTurns) state.deferredAffectTurns = state.deferredAffectTurns.flatMap(row => {
        const id = turnId(row.turnId);
        return id.startsWith('deleted-') ? [] : [{ ...row, turnId:id }];
    });

    remapPersonalityHistory(state, (value) => {
        const id = turnId(value);
        return id.startsWith('deleted-') ? null : id;
    });

    function updateCharacters(characters) {
        for (const character of Object.values(characters || {})) {
            if (!character || typeof character !== 'object') continue;
            if (character.lastChangedTurn) character.lastChangedTurn = turnId(character.lastChangedTurn);
            for (const item of [...Object.values(character.desires || {}), ...(Array.isArray(character.drives) ? character.drives : [])]) {
                if (item?.createdTurn) item.createdTurn = turnId(item.createdTurn);
                if (item?.lastChangedTurn) item.lastChangedTurn = turnId(item.lastChangedTurn);
                if (item?.motivation?.lastTurnId) item.motivation.lastTurnId = turnId(item.motivation.lastTurnId);
                if (item?.motivation?.observationTurn) item.motivation.observationTurn = turnId(item.motivation.observationTurn);
            }
        }
    }

    state.worldInfoSnapshots = (state.worldInfoSnapshots || []).flatMap((row) => {
        const id = turnId(row.turnId);
        return id.startsWith('deleted-') ? [] : [{ ...row, turnId: id }];
    });
    state.processedTurns = state.processedTurns.map(turnId);
    updateCharacters(state.characters);
    for (const snapshot of state.snapshots) {
        if (!snapshot || typeof snapshot !== 'object') continue;
        snapshot.turnId = turnId(snapshot.turnId);
        updateCharacters(snapshot.characters);
    }
    for (const entry of [...state.eventLog, ...state.injectionLog, ...state.judgeInputLog, ...state.generationInjectionLog]) {
        if (entry && typeof entry === 'object') entry.turnId = turnId(entry.turnId);
    }
    for (const entry of state.generationInjectionLog) {
        if (!entry || typeof entry !== 'object') continue;
        for (const key of ['messageIndex', 'expectedMessageIndex', 'previousCharacterMessageIndex']) {
            if (Number.isInteger(entry[key])) entry[key] = messageIndex(entry[key]);
        }
    }
    for (const entry of state.judgeInputLog) {
        if (!entry || typeof entry !== 'object') continue;
        const messages = [entry.targetMessage, ...(Array.isArray(entry.contextMessages) ? entry.contextMessages : [])];
        for (const message of messages) {
            if (Number.isInteger(message?.messageIndex)) message.messageIndex = messageIndex(message.messageIndex);
        }
        if (entry.filterReport) entry.filterReport.firstContextMessageIndex = messageIndex(entry.filterReport.firstContextMessageIndex);
    }
    remapAffectHistory(state, turnId);
    state.revision += 1;
}
