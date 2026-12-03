import { hashString } from './prompt.js';

const modulesByRows = {
    emotion: ['emotionUpdates', 'immediateEmotionUpdates', 'releaseUpdates'],
    desire: ['desireUpdates', 'driveUpdates', 'motivationUpdates'],
};
const loadFields = ['padDelta', 'stressDelta', 'fatigueDelta', 'appraisal', 'stateEvidenceId', 'stateEvidenceQuote'];
const emotionKey = row => [row.emotionId, row.rootId];
const goalKey = row => row.desireId || [row.label, row.target];
const rowKeys = {
    emotionUpdates: emotionKey,
    immediateEmotionUpdates: emotionKey,
    releaseUpdates: emotionKey,
    desireUpdates: row => [row.operation, goalKey(row)],
    driveUpdates: row => [row.kind, goalKey(row)],
    motivationUpdates: row => [row.driveId || goalKey(row), row.emotionId, row.rootId],
};

function factsFor(actors) {
    const byProof = new Map(), facts = new Map(), aliases = new Map();
    for (const actor of actors) {
        if (!actor || aliases.has(actor)) continue;
        const ids = new Map();
        aliases.set(actor, ids);
        for (const fact of actor.facts || []) {
            const proof = JSON.stringify([fact.type, fact.subjectId, fact.awareness, fact.anchorQuote, fact.reactionQuote]);
            let id = byProof.get(proof);
            if (!id) {
                id = fact.evidenceId;
                if (facts.has(id)) {
                    const base = 'reanalysis-' + hashString(proof);
                    id = base;
                    for (let n = 2; facts.has(id); n++) id = `${base}-${n}`;
                }
                byProof.set(proof, id);
                facts.set(id, { ...fact, evidenceId: id });
            }
            ids.set(fact.evidenceId, id);
        }
    }
    return { facts, idFor: (actor, id) => aliases.get(actor)?.get(id) || id };
}

function sameProof(first, second) {
    return first.evidenceId === second.evidenceId
        || Boolean(first.evidenceQuote && first.evidenceQuote === second.evidenceQuote);
}

function replaceRows(previous, incoming, field, idFor) {
    const read = actor => (actor?.[field] || []).map(row => ({ ...row, evidenceId: idFor(actor, row.evidenceId) }));
    const proposals = read(incoming);
    const used = new Set();
    const slot = row => JSON.stringify(rowKeys[field](row));
    const retained = read(previous).map(old => {
        const next = proposals.find(row => !used.has(row) && slot(row) === slot(old) && sameProof(old, row));
        if (!next) return old;
        used.add(next);
        // A partial reply can renumber the surviving steps. Keep their place
        // among the verified steps from the same unchanged floor.
        return old.sequence === undefined ? next : { ...next, sequence: old.sequence };
    });
    return [...retained, ...proposals.filter(row => !used.has(row))];
}

export function mergeReanalyzedAffect(original, overrides, incoming, modules) {
    const index = report => new Map((report?.characters || []).map(actor => [actor.characterId, actor]));
    const old = { emotion: index(overrides?.emotion || original), desire: index(overrides?.desire || original) };
    const newActors = index(incoming);
    const characters = [];
    for (const id of new Set([...old.emotion.keys(), ...old.desire.keys(), ...newActors.keys()])) {
        const previousEmotion = old.emotion.get(id), previousDesire = old.desire.get(id), next = newActors.get(id);
        const { facts, idFor } = factsFor([previousEmotion, previousDesire, next]);
        const actor = { ...next, ...(previousEmotion || previousDesire) };
        const load = modules.includes('emotion') && next && (next.stateEvidenceId || !incoming.contractVersion)
            ? next : previousEmotion;
        for (const field of loadFields) actor[field] = load?.[field];
        actor.stateEvidenceId = idFor(load, actor.stateEvidenceId);
        const used = new Set([actor.stateEvidenceId]);
        for (const [module, fields] of Object.entries(modulesByRows)) {
            for (const field of fields) {
                actor[field] = replaceRows(old[module].get(id), modules.includes(module) ? next : null, field, idFor);
                for (const row of actor[field]) used.add(row.evidenceId);
            }
        }
        actor.facts = [...facts.values()].filter(fact => used.has(fact.evidenceId));
        characters.push(actor);
    }
    return { ...incoming, characters };
}
