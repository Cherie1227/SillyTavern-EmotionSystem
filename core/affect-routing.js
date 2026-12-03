import { APPRAISAL_FIELDS } from './constants.js';
import { verifyAppraisalEvidence } from './evidence.js';
import { buildJudgeMessages, hashString } from './prompt.js';
import { getEmotionAppraisalSchema, normalizeAppraisal, parseAppraisalJson } from './schema.js';

const desireRows = ['desireUpdates', 'driveUpdates', 'motivationUpdates'];
const actorCore = ['characterId', 'characterName', 'characterKind', 'eventId', 'facts'];
const clock = ['timeQuote', 'sceneQuote', 'storyTimeAdvanceMinutes', 'sceneTransition'];

function selectFields(node, allow) {
    return { ...node, properties: Object.fromEntries(Object.entries(node.properties).filter(([key]) => allow(key))),
        required: node.required.filter(allow) };
}

function scopeSchema(schema, module) {
    if (!module) return schema;
    const floor = selectFields(schema.value, key => module === 'emotion' || !clock.includes(key));
    const actors = floor.properties.characters;
    floor.properties.characters = { ...actors, items: selectFields(actors.items, key => module === 'emotion'
        ? !desireRows.includes(key) : actorCore.includes(key) || desireRows.includes(key)) };
    return { ...schema, name: module === 'emotion' ? 'EmotionObservation' : 'DesireObservation', value: floor };
}

// The existing validator and journal share the complete evidence.v1 format.
// Fill only fields owned by the other module; required fields in this reply
// still go through the full live validator.
function toFullReport(report, module) {
    if (!module || !Array.isArray(report?.characters)) return report;
    if (module === 'emotion') return { ...report, characters: report.characters.map(actor => ({
        ...actor, desireUpdates: [], driveUpdates: [], motivationUpdates: [],
    })) };
    return { ...report, timeQuote: '', sceneQuote: '', storyTimeAdvanceMinutes: 0, sceneTransition: false,
        characters: report.characters.map(actor => ({ ...actor, stateEvidenceId: '', stateEvidenceQuote: '',
            appraisal: Object.fromEntries(APPRAISAL_FIELDS.map(key => [key, ''])), padDelta: { P: 0, A: 0, D: 0 },
            stressDelta: 0, fatigueDelta: 0, emotionUpdates: [], immediateEmotionUpdates: [], releaseUpdates: [] })) };
}

function savedEmotionSide(report) {
    if (!report) return undefined;
    const characters = [];
    for (const actor of report.characters) {
        const rows = [...(actor.emotionUpdates || []), ...(actor.immediateEmotionUpdates || []), ...(actor.releaseUpdates || [])];
        const used = new Set([actor.stateEvidenceId, ...rows.map(row => row.evidenceId)].filter(Boolean));
        const facts = (actor.facts || []).filter(fact => used.has(fact.evidenceId));
        if (facts.length) characters.push({ ...actor, facts, desireUpdates: [], driveUpdates: [], motivationUpdates: [] });
    }
    return { ...report, characters };
}

function emotionReferences(report) {
    return (report?.characters || []).map(({ characterId, eventId, facts, emotionUpdates, immediateEmotionUpdates, releaseUpdates }) => ({
        characterId, eventId, facts,
        reactions: [...(emotionUpdates || []), ...(immediateEmotionUpdates || []), ...(releaseUpdates || [])]
            .map(({ emotionId, rootId, evidenceId }) => ({ emotionId, rootId, evidenceId })),
    }));
}

function factKey(fact) {
    return JSON.stringify([fact.type, fact.anchorQuote, fact.reactionQuote || '']);
}

function attachDesires(emotion, desire) {
    const facts = [...emotion.facts];
    const byProof = new Map(facts.map(fact => [factKey(fact), fact.evidenceId]));
    const used = new Set(facts.map(fact => fact.evidenceId));
    const aliases = new Map();
    for (const fact of desire.facts) {
        const key = factKey(fact);
        let id = byProof.get(key);
        if (!id) {
            id = fact.evidenceId;
            // Two independent judges may both call unrelated facts "f1".
            // Re-key only that local collision; all downstream references follow.
            if (used.has(id)) {
                const stem = 'desire-' + hashString(key);
                id = stem;
                for (let n = 2; used.has(id); n++) id = stem + '-' + n;
            }
            byProof.set(key, id);
            used.add(id);
            facts.push({ ...fact, evidenceId: id });
        }
        aliases.set(fact.evidenceId, id);
    }
    const actor = { ...emotion, facts };
    for (const field of desireRows) {
        actor[field] = desire[field].map(row => ({ ...row, evidenceId: aliases.get(row.evidenceId) || row.evidenceId }));
    }
    return actor;
}

function combine(emotion, desire, options) {
    const actors = new Map(emotion.characters.map(actor => [actor.characterId, actor]));
    for (const actor of desire.characters) {
        const before = actors.get(actor.characterId);
        actors.set(actor.characterId, before ? attachDesires(before, actor) : actor);
    }
    const allowed = new Set(options.allowedCharacterIds);
    const all = [...actors.values()];
    if (all.length > options.maxUpdatedCharacters
        || all.filter(actor => actor.characterKind === 'npc' && !allowed.has(actor.characterId)).length > options.maxNewNpcs) {
        throw new Error('情绪和欲望合并后的角色人数超过本楼设定上限，本楼尚未结算。');
    }
    return verifyAppraisalEvidence({ ...emotion, characters: all,
        evidenceDiagnostics: [...(emotion.evidenceDiagnostics || []), ...(desire.evidenceDiagnostics || [])] }, options);
}

export async function judgeAffectModules({ input, options, modules, separate, savedEmotions, request }) {
    const selected = ['emotion', 'desire'].filter(key => !modules || modules.includes(key));
    const schema = getEmotionAppraisalSchema(input.currentStates);
    async function judge(module, prior) {
        const messages = buildJudgeMessages({ ...input, module, floorEmotions: module === 'desire' ? emotionReferences(prior) : undefined });
        const raw = await request(messages, scopeSchema(schema, module), module === 'emotion' ? 'emotion-only' : module || 'emotion');
        const report = normalizeAppraisal(toFullReport(parseAppraisalJson(raw), module), options);
        if (report.turnId !== input.turnId) throw new Error('判定结果 turnId 不一致，已放弃本次结算。');
        return report;
    }
    if (selected.length === 2 && !separate) return judge();
    if (selected.length === 1 && selected[0] === 'emotion') return judge('emotion');
    const emotion = selected.includes('emotion') ? await judge('emotion') : savedEmotionSide(savedEmotions);
    const desire = await judge('desire', emotion);
    if (!emotion) return desire;
    // The stored floor omits time/scene quotes. A selective replacement uses
    // its original clock when replaying; freshly judged floors use the verified clock.
    return combine({ ...emotion, turnId: input.turnId }, desire, options);
}
