import { createCharacterState } from './state.js';
import { applyAppraisal, resolveAffectEvidence, settledAffectEvidence } from './update.js';

const emotionFields = ['pad','stress','fatigue','emotions','immediateEmotions','processedEmotionEvidence'];
const desireFields = ['desires','drives','processedDesireEvidence'];
const emotionRows = ['emotionUpdates','immediateEmotionUpdates','releaseUpdates'];
const desireRows = ['desireUpdates','driveUpdates','motivationUpdates'];

function referencedFacts(update, module) {
    const fields = module === 'emotion' ? emotionRows : desireRows;
    const ids = new Set(fields.flatMap(key => (update?.[key] || []).map(item => item.evidenceId)).filter(Boolean));
    if (module === 'emotion' && update?.stateEvidenceId) ids.add(update.stateEvidenceId);
    return ids;
}

function evaluate(characters, row, report, evidenceEvents) {
    const saved = row.appraisal;
    return applyAppraisal({characters}, {...report, turnId:row.turnId, storyTimeAdvanceMinutes:saved.storyTimeAdvanceMinutes,
        sceneTransition:saved.sceneTransition}, {...row.options,evidenceEvents}).state;
}

// Desire calculations can consult the emotion evidence and immediate reactions
// from their own judgment. Run both from the same before-image; never feed the
// newly computed emotion into an unselected old desire operation (or vice versa).
export function applySplitAffect(characters, row, evidenceEvents = []) {
    const originalReport = resolveAffectEvidence(row.appraisal);
    const reports = {emotion:row.moduleAppraisals.emotion ? resolveAffectEvidence(row.moduleAppraisals.emotion) : originalReport,
        desire:row.moduleAppraisals.desire ? resolveAffectEvidence(row.moduleAppraisals.desire) : originalReport};
    const sides = {};
    for (const [module, report] of Object.entries(reports)) {
        const result = evaluate(characters,row,report,evidenceEvents);
        sides[module] = {characters:result.characters, events:new Map(result.eventLog.map(e=>[e.characterId,e])),
            updates:new Map(report.characters.map(c=>[c.characterId,c]))};
    }
    const original = new Map(originalReport.characters.map(c=>[c.characterId,c]));
    const result = {...characters}, events = [];
    for (const id of new Set([...Object.keys(sides.emotion.characters),...Object.keys(sides.desire.characters),...original.keys()])) {
        const previous = characters[id];
        const before = previous || createCharacterState(id);
        const sources = new Map(), eventIds = new Set(), old = original.get(id);
        // Fact-only observations on the original floor are independent of either module.
        const emotionIds = referencedFacts(old,'emotion'), desireIds = referencedFacts(old,'desire');
        const prior = settledAffectEvidence(before, evidenceEvents);
        for (const fact of old?.facts || []) if (!emotionIds.has(fact.evidenceId) && !desireIds.has(fact.evidenceId)
            && !prior.has(fact.evidenceId)) {
            sources.set(fact.evidenceId,fact);
            if (old.eventId) eventIds.add(old.eventId);
        }
        const output = {...before};
        let changed = false;
        for (const [module, fields] of [['emotion',emotionFields],['desire',desireFields]]) {
            const side = sides[module], update = side.updates.get(id), log = side.events.get(id);
            const keys = referencedFacts(update,module);
            for (const fact of log?.facts || []) if (keys.has(fact.evidenceId)) {
                sources.set(fact.evidenceId,fact);
                if (update.eventId) eventIds.add(update.eventId);
            }
            const after = side.characters[id] || before;
            for (const field of fields) {
                output[field] = after[field];
                if (JSON.stringify(before[field]) !== JSON.stringify(after[field])) changed = true;
            }
            if (update && (keys.size || update === old && sources.size) && !previous) {
                output.characterKind = after.characterKind;
                output.characterName = after.characterName;
                output.profileSource = after.profileSource;
                output.trackingEnabled = after.trackingEnabled;
            }
        }
        if (!changed && !sources.size) continue;
        output.processedFactIds = [...new Set([...before.processedFactIds,...sources.keys()])];
        output.processedEvents = [...new Set([...before.processedEvents,...eventIds])].slice(-300);
        output.lastChangedTurn = row.turnId;
        result[id] = output;
        const e = sides.emotion.events.get(id), d = sides.desire.events.get(id);
        events.push({turnId:row.turnId,eventId:[...eventIds][0] || '',characterId:id,characterName:output.characterName,
            storyTimeAdvanceMinutes:row.appraisal.storyTimeAdvanceMinutes || 0, emotionIds:e?.emotionIds || [],releaseIds:e?.releaseIds || [],
            changes:e?.changes || [],desireIds:d?.desireIds || [],desireChanges:d?.desireChanges || [],facts:[...sources.values()],
            padDelta:e?.padDelta || {P:0,A:0,D:0},stressDelta:e?.stressDelta || 0,fatigueDelta:e?.fatigueDelta || 0,appliedAt:row.options.appliedAt});
    }
    return {characters:result,eventLog:events};
}
