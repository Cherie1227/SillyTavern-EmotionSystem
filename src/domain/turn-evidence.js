// Keep one provenance record for a fact. Explicitly cited observations may
// reach more than one module, while each calculation still deduplicates its effect.
export function attributeTurnEvidence(sections) {
    const atoms = new Map();
    function register(actor, module, row) {
        if (!row?.evidenceId || !row.messageRef || !row.quote) return;
        const key = JSON.stringify([actor, row.evidenceId]);
        let fact = atoms.get(key);
        if (!fact) {
            const { evidenceId, messageRef, quote, passageStart, passageEnd } = row;
            fact = { characterId: actor, evidenceId, messageRef, quote, primary: module, links: [],
                ...(Number.isInteger(passageStart) && { passageStart, passageEnd }) };
            atoms.set(key, fact);
        }
        if (fact.primary !== module && !fact.links.some(item => item.module === module)) {
            fact.links.push({ module, linkedFrom: fact.evidenceId });
        }
    }
    const list = key => sections[key]?.characters ?? [];
    for (const row of list('relationship')) {
        for (const fact of row.effects ?? []) if (!fact.candidateRef) register(row.characterId, 'relationship', fact);
    }
    for (const row of list('personality')) {
        for (const fact of row.observations ?? []) register(row.characterId, 'personality', fact);
    }
    for (const row of list('emotion')) {
        for (const root of row.roots ?? []) {
            for (const fact of [...(root.stimulus ?? []), ...(root.repair ?? [])]) register(row.characterId, 'emotion', fact);
        }
    }
    for (const row of list('desire')) {
        for (const item of [...(row.desires ?? []), ...(row.inferredCandidates ?? [])]) {
            for (const fact of [item, item.driveDelta, item.responseEvidence, item.outcome, item.replySignal,
                item.cancelOpportunity, ...(item.conditionUpdates ?? [])]) {
                register(row.characterId, 'desire', fact);
            }
        }
    }
    const owns = (actor, module, row) => {
        const fact = atoms.get(JSON.stringify([actor, row?.evidenceId]));
        return !fact || fact.primary === module || row?.sharedFact === true;
    };
    const filtered = { ...sections };
    if (sections.personality) filtered.personality = { ...sections.personality, characters: list('personality').map(row => ({
        ...row, observations: (row.observations ?? []).filter(fact => owns(row.characterId, 'personality', fact)),
    })) };
    if (sections.emotion) filtered.emotion = { ...sections.emotion, characters: list('emotion').map(row => ({
        ...row, roots: (row.roots ?? []).map(root => ({ ...root,
            stimulus: (root.stimulus ?? []).filter(fact => owns(row.characterId, 'emotion', fact)),
            repair: (root.repair ?? []).filter(fact => owns(row.characterId, 'emotion', fact)),
        })),
    })) };
    if (sections.desire) filtered.desire = { ...sections.desire, characters: list('desire').map(row => ({
        ...row, desires: (row.desires ?? []).map(item => {
            if (!item.driveDelta || owns(row.characterId, 'desire', item.driveDelta)) return item;
            const { driveDelta, ...linked } = item;
            return { ...linked, linkedFrom: driveDelta.evidenceId };
        }),
    })) };
    return { sections: filtered, evidenceAtoms: [...atoms.values()] };
}
