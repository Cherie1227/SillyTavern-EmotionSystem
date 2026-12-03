import { applySplitAffect } from './selective-affect.js';
import { mergeReanalyzedAffect } from './affect-reanalysis.js';
import { clone, createCharacterState } from './state.js';
import { hashString } from './prompt.js';
import { applyAppraisal } from './update.js';

// Only fields owned by the emotion/desire engine are reconstructed. Character
// identity, the roster and all independently managed models keep their owners.
const fields = ['pad', 'stress', 'fatigue', 'emotions', 'immediateEmotions', 'desires', 'drives',
    'processedEvents', 'processedFactIds', 'processedDesireEvidence', 'processedEmotionEvidence', 'lastChangedTurn'];
const floor = id => Number(/^m(\d+)-s/.exec(id)?.[1] ?? -1);

function affectCharacters(characters) {
    return Object.fromEntries(Object.values(characters).map(c => [c.characterId, Object.fromEntries(
        ['characterId', 'characterName', 'characterKind', 'trackingEnabled', 'profile', 'profileSource', ...fields].map(k => [k, clone(c[k])]))]));
}

function overlay(characters, rebuilt) {
    for (const id of new Set([...Object.keys(characters), ...Object.keys(rebuilt)])) {
        const from = rebuilt[id] || createCharacterState(id);
        const c = characters[id] || (characters[id] = { ...createCharacterState(id, from.characterName, from.characterKind),
            profile:from.profile, profileSource:from.profileSource, trackingEnabled:from.trackingEnabled });
        for (const key of fields) c[key] = clone(from[key]);
    }
}

function sourceRow(state, appraisal, options, playerKey) {
    const { turnId, characters, contractVersion, storyTimeAdvanceMinutes, sceneTransition } = appraisal;
    const row = { turnId, playerKey, options, appraisal: { characters, contractVersion, storyTimeAdvanceMinutes, sceneTransition } };
    if (storyTimeAdvanceMinutes || sceneTransition) row.tracked = Object.values(state.characters).filter(c => c.trackingEnabled).map(c => c.characterId);
    return row;
}

export function inputSignature(value) {
    const text = JSON.stringify(value);
    return text.length + ':' + hashString(text) + ':' + hashString([...text].reverse().join(''));
}

export function recordAffect(state, appraisal, options, playerKey, input) {
    if (state.affectHistory?.rows.some(r => r.turnId === appraisal.turnId))
        return { state, applied: false, changedCharacterIds: [] };
    const frozen = { ...options, appliedAt: new Date().toISOString() };
    const result = applyAppraisal(state, appraisal, frozen);
    if (!result.applied) return result;
    const journal = result.state.affectHistory ||= { base: affectCharacters(state.characters), rows: [] };
    const row = sourceRow(state, appraisal, frozen, playerKey);
    if (input) {
        journal.frames ||= {};
        const key = inputSignature(input.frame);
        journal.frames[key] ||= input.frame;
        Object.assign(row, { frameKey: key, digest: input.digest });
    }
    journal.rows.push(row);
    return result;
}

// Pre-journal installs have exact pre-floor checkpoints for their most recent
// floors. Re-judge just the missing inputs after the checkpoint. Never invent
// a pre-install baseline or discard imported state outside that window.
export function prepareAffectHistory(state, oldId, playerKey, options) {
    if (state.affectHistory?.rows.some(r => r.turnId === oldId)) return true;
    const index = state.snapshots.findIndex(s => s.turnId === oldId);
    if (index < 0) return false;
    const start = floor(oldId);
    const journal = state.affectHistory;
    const existing = new Map((journal?.rows || []).map(r => [r.turnId, r]));
    const rows = state.snapshots.slice(index).map(s => existing.get(s.turnId) || ({
        turnId: s.turnId, playerKey: state.personalityTimeline.find(r => r.turnId === s.turnId)?.playerKey || '',
        options: { ...options, appliedAt: s.createdAt }, pending: true,
    }));
    if (rows.some(r => r.pending && !r.playerKey)) return false;
    for (const row of existing.values()) if (floor(row.turnId) >= start && !rows.some(r => r.turnId === row.turnId)) rows.push(row);
    state.affectHistory = { frames: journal?.frames || {}, base: affectCharacters(state.snapshots[index].characters), rows: rows.sort((a,b) => floor(a.turnId) - floor(b.turnId)) };
    return true;
}

function replay(state, beforeId, persist) {
    const j = state.affectHistory;
    let characters = clone(j.base);
    const journalIds = new Set(j.rows.map(r => r.turnId));
    const events = state.eventLog.filter(e => !journalIds.has(e.turnId) && !e.turnId.startsWith('deleted-'));
    const prefix = state.processedTurns.filter(id => !journalIds.has(id) && !id.startsWith('deleted-'));
    const snapshots = persist ? new Map(state.snapshots.map(s => [s.turnId, s])) : new Map();
    const processed = [];
    for (const row of j.rows) {
        if (row.turnId === beforeId) break;
        const snapshot = snapshots.get(row.turnId);
        if (snapshot) overlay(snapshot.characters, characters);
        if (row.pending || row.check || !row.appraisal) continue;
        if (row.tracked) {
            const ids = new Set(row.tracked);
            for (const c of Object.values(characters)) c.trackingEnabled = ids.has(c.characterId);
        }
        if (row.moduleAppraisals) {
            const result = applySplitAffect(characters, row, events);
            characters = result.characters;
            events.push(...result.eventLog);
        } else if (row.appraisal.characters.length || row.appraisal.storyTimeAdvanceMinutes || row.appraisal.sceneTransition) {
            const result = applyAppraisal({characters}, { ...row.appraisal, turnId: row.turnId },
                { ...row.options, evidenceEvents: events });
            characters = result.state.characters;
            events.push(...result.state.eventLog);
        }
        processed.push(row.turnId);
    }
    const target = persist ? state : { ...state, characters };
    if (persist) overlay(target.characters, characters);
    target.eventLog = events.slice(-100);
    target.processedTurns = [...prefix, ...processed].slice(-100);
    return target;
}

export const affectBefore = (state, turnId) => replay(state, turnId, false);

export function replaceAffectFloor(state, oldId, newId) {
    const row = state.affectHistory?.rows.find(r => r.turnId === oldId);
    if (!row) return false;
    for (const name of ['eventLog', 'injectionLog', 'judgeInputLog', 'generationInjectionLog']) {
        state[name] = state[name].filter(entry => entry.turnId !== oldId);
    }
    state.processedTurns = state.processedTurns.filter(id => id !== oldId);
    const snapshot = state.snapshots.find(s => s.turnId === oldId);
    if (snapshot) snapshot.turnId = newId;
    row.turnId = newId;
    row.pending = true;
    for (const later of state.affectHistory.rows) if (floor(later.turnId) > floor(newId)) later.check = true;
    delete row.appraisal;
    delete row.moduleAppraisals;
    replay(state, null, true);
    return true;
}

export function settleAffectEdit(state, appraisal, input) {
    const row = state.affectHistory?.rows.find(r => r.turnId === appraisal.turnId && (r.pending || r.check));
    if (!row) return false;
    const before = affectBefore(state, row.turnId);
    Object.assign(row, sourceRow(before, appraisal, row.options, row.playerKey));
    delete row.moduleAppraisals;
    if (input) Object.assign(row, { digest: input.digest });
    delete row.pending;
    delete row.check;
    replay(state, null, true);
    return true;
}

export function replaceAffectModules(state, appraisal, modules) {
    const journal = state.affectHistory;
    const row = journal?.rows.at(-1);
    if (!row?.appraisal || row.turnId !== appraisal.turnId || row.pending || row.check)
        throw new Error('该楼缺少可独立替换的原判定，或其后已有其他判定。');
    const { turnId, ...incoming } = appraisal;
    const report = mergeReanalyzedAffect(row.appraisal, row.moduleAppraisals, incoming, modules);
    if (modules.includes('emotion') && modules.includes('desire')) {
        row.appraisal = {...report, storyTimeAdvanceMinutes:row.appraisal.storyTimeAdvanceMinutes, sceneTransition:row.appraisal.sceneTransition};
        delete row.moduleAppraisals;
    } else {
        row.moduleAppraisals ||= {};
        row.moduleAppraisals[modules.includes('emotion') ? 'emotion' : 'desire'] = report;
    }
    replay(state, null, true);
    return state;
}

export function keepAffectInput(state, turnId) {
    const row = state.affectHistory?.rows.find(row => row.turnId === turnId);
    if (!row?.check || row.pending) return false;
    delete row.check;
    replay(state, null, true);
    return true;
}

export function checkAffectAfter(state, index) {
    if (!state.affectHistory) return false;
    const rows = state.affectHistory.rows.filter(row => floor(row.turnId) > index);
    if (!rows.length) return false;
    for (const row of rows) row.check = true;
    replay(state, null, true);
    return true;
}

// Removing an unscored preceding message does not erase a surviving floor's
// literal, self-contained current body reading. Goal, recall and relationship
// interpretations still take the ordinary context-dependency check.
function onlyLocalLoad(row) {
    const a = row.appraisal;
    if (row.moduleAppraisals) return false;
    if (!a?.characters?.length || a.sceneTransition || a.storyTimeAdvanceMinutes) return false;
    return a.characters.every(c => c.facts?.length === 1 && c.facts[0].type === 'present'
        && c.facts[0].anchorQuote === c.stateEvidenceQuote && !c.facts[0].connection
        && ['emotionUpdates','releaseUpdates','immediateEmotionUpdates','desireUpdates','driveUpdates','motivationUpdates'].every(k => !c[k]?.length));
}

// Called after ordinary chat IDs have been remapped. Closed branches disappear
// from the replay set; surviving source IDs follow their visible message.
export function remapAffectHistory(state, remap) {
    const j = state.affectHistory;
    if (!j) return;
    const removed = new Set();
    const removedSource = j.rows.some(row => {
        const id = remap(row.turnId);
        return !id || id.startsWith('deleted-');
    });
    j.rows = j.rows.flatMap(row => {
        const id = remap(row.turnId);
        if (!id || id.startsWith('deleted-')) {
            removed.add(row.turnId);
            return [];
        }
        return [{ ...row, turnId: id, ...(id !== row.turnId && (removedSource || !onlyLocalLoad(row)) ? { check: true } : {}) }];
    });
    // Middle deletions have already renamed affected IDs; a tail cut retains
    // its old numeric IDs until this call.
    const surviving = new Set(j.rows.map(r => r.turnId));
    const discarded = id => id.startsWith('deleted-') || (removed.has(id) && !surviving.has(id));
    state.eventLog = state.eventLog.filter(e => !discarded(e.turnId));
    state.processedTurns = state.processedTurns.filter(id => !discarded(id));
    state.snapshots = state.snapshots.filter(s => !discarded(s.turnId));
    replay(state, null, true);
}
