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
    state.revision += 1;
}
