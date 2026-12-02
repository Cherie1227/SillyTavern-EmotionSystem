import { remapAffectHistory } from './affect-history.js';
import { remapPersonalityHistory } from './chat-history.js';
import { createTurnId, hashString } from './prompt.js';
import { clone } from './state.js';

const floorOf = id => Number(/^m(\d+)-s/.exec(id)?.[1] ?? -1);
const variantOf = id => id?.slice(id.indexOf('-s') + 1);
const anchorCache = new WeakMap();

// A display position can move. Keep only fingerprints, never another copy of the transcript.
export function messageAnchor(message) {
    const kind = message?.is_user ? 'u' : message?.is_system ? 's' : 'c';
    const author = message?.original_avatar || message?.avatar || message?.force_avatar || '';
    const stamp = message?.extra?.message_id || message?.send_date || '';
    const identity = JSON.stringify([kind, message?.name, author, stamp]);
    const prior = message && anchorCache.get(message);
    if (prior && prior.text === message.mes && prior.swipe === message.swipe_id && prior.identity === identity) return prior.anchor;
    const anchor = kind + hashString(identity) + '/' + variantOf(createTurnId(0, message));
    if (message && typeof message === 'object') anchorCache.set(message, {text:message.mes, swipe:message.swipe_id, identity, anchor});
    return anchor;
}

function recordedTurns(state) {
    const owners = new Map();
    for (const row of [...state.processedTurns.map(turnId => ({turnId})), ...state.snapshots,
        ...(state.affectHistory?.rows || []), ...state.personalityTimeline, ...(state.deferredAffectTurns || [])]) {
        if (floorOf(row.turnId) >= 0) owners.set(row.turnId, row.playerKey || owners.get(row.turnId) || '');
    }
    return owners;
}

function oldBranch(state, owners, live) {
    if (state.messageHistory) return state.messageHistory;
    // Old saves have only the position, swipe and body digest for tracked messages.
    // Unobserved rows tell us nothing about whether a predating conversation changed.
    const old = live.slice();
    const known = new Set([...owners.keys(), ...state.relationshipSourceSnapshots.map(r => r.turnId),
        ...state.worldInfoSnapshots.map(r => r.turnId), ...state.generationInjectionLog.map(r => r.turnId)]);
    for (const actor of Object.values(state.characters)) for (const p of actor.relationship?.profiles || []) {
        for (const id of [...p.initializationHistory, ...p.processedTurns]) known.add(id);
    }
    for (const id of known) {
        const i = floorOf(id);
        if (i < 0) continue;
        const suffix = variantOf(id);
        if (live[i]?.endsWith('/' + suffix) && (!owners.has(id) || live[i].startsWith('c'))) continue;
        old[i] = '/' + suffix;
    }
    return old;
}

function remapSources(frames, replacements) {
    return frames.flatMap(frame => {
        const id = replacements.get(frame.turnId);
        if (!id) return [];
        const stamp = row => ({ ...row, turnId: id, readings: (row.readings || []).map(r => ({ ...r, turnId: id })) });
        return [{ ...frame, turnId: id, pre: frame.pre.map(stamp), end: frame.end.map(stamp) }];
    });
}

// Retract derived state before it is made available to either prompt. Requeue only
// previously tracked messages whose original player can be identified.
export function reconcileBranch(state, chat, live) {
    const owners = recordedTurns(state);
    const old = oldBranch(state, owners, live);
    let first = 0;
    while (first < old.length && first < live.length && old[first] === live[first]) first++;
    if (first === old.length) return false;
    const suffix = id => floorOf(id) >= first;
    const visibleByAnchor = new Map();
    for (let i = first; i < live.length; i++) {
        if (!live[i].startsWith('c')) continue;
        for (const key of [live[i], live[i].slice(live[i].indexOf('/'))]) {
            const list = visibleByAnchor.get(key) || [];
            list.push(i);
            visibleByAnchor.set(key, list);
        }
    }
    const queue = new Map(), replacements = new Map(), used = new Set();
    const records = [...owners].filter(([id]) => suffix(id)).sort((a,b) => floorOf(a[0]) - floorOf(b[0]))
        .map(([id, owner]) => ({ id, owner, index: floorOf(id), anchor: old[floorOf(id)] || '/' + variantOf(id) }));
    const groups = new Map();
    for (const row of records) {
        const group = groups.get(row.anchor) || [];
        group.push(row);
        groups.set(row.anchor, group);
    }
    function bind(row, dest) {
        used.add(dest);
        const turnId = createTurnId(dest, chat[dest]);
        if (row.owner) queue.set(dest, {turnId, playerKey: row.owner});
        return turnId;
    }
    // Reserve exact surviving messages first. Otherwise a deleted floor can
    // steal the next speaker's slot and replay a surviving turn under its player.
    for (const [anchor, group] of groups) {
        const positions = (visibleByAnchor.get(anchor) || []).filter(pos => !used.has(pos));
        if (positions.length !== group.length && new Set(group.map(row => row.owner)).size > 1) {
            for (const row of group) row.ambiguous = true;
            continue;
        }
        for (let n = 0; n < Math.min(positions.length, group.length); n++) {
            const row = group[n];
            replacements.set(row.id, bind(row, positions[n]));
        }
    }
    for (const row of records) {
        if (row.ambiguous || replacements.has(row.id) || used.has(row.index)) continue;
        const candidate = live[row.index];
        if (!candidate?.startsWith('c')) continue;
        // Without an old author/stamp, only a direct replacement at the same
        // visible position is attributable. Unknown player ownership stays empty.
        const sameAuthor = row.anchor.startsWith('/') || row.anchor.split('/')[0] === candidate.split('/')[0];
        if (sameAuthor) bind(row, row.index);
    }
    const sources = remapSources(state.relationshipSourceSnapshots, replacements);
    const world = state.worldInfoSnapshots.filter(row => replacements.has(row.turnId))
        .map(row => ({...row, turnId: replacements.get(row.turnId)}));
    const oldRows = [...new Set([...state.processedTurns, ...state.snapshots.map(s => s.turnId),
        ...(state.affectHistory?.rows || []).map(r => r.turnId)])].filter(suffix);
    const firstAffect = oldRows.sort((a,b) => floorOf(a)-floorOf(b))[0];
    const checkpoint = state.snapshots.find(s => s.turnId === firstAffect);
    const journal = state.affectHistory;
    // A journal begun after the cut has a future base. Prefer an exact legacy
    // checkpoint; without one, no imported affect is safe to carry backwards.
    const outsideJournal = !journal?.rows.length || floorOf(firstAffect) < floorOf(journal.rows[0].turnId);
    if (firstAffect && outsideJournal) {
        if (checkpoint) {
            state.characters = clone(checkpoint.characters);
            delete state.affectHistory;
        } else state.affectHistory = {base:{},rows:[]};
    }
    remapPersonalityHistory(state, id => suffix(id) ? null : id);
    const branchIds = new Set(state.affectHistory?.rows.filter(r => !suffix(r.turnId))
        .flatMap(r => [r.appraisal, ...Object.values(r.moduleAppraisals || {})].flatMap(a => a?.characters.map(c => c.characterId) || [])) || []);
    if (state.affectHistory) {
        for (const [id,c] of Object.entries(state.characters)) {
            if (c.profileSource === 'narrative' && !Object.hasOwn(state.affectHistory.base,id) && !branchIds.has(id)) delete state.characters[id];
        }
        remapAffectHistory(state,id => suffix(id) ? null : id);
        const frames = state.affectHistory.frames;
        if (frames) {
            const kept = new Set(state.affectHistory.rows.map(row => row.frameKey));
            for (const key of Object.keys(frames)) if (!kept.has(key)) delete frames[key];
        }
    }
    state.processedTurns = state.processedTurns.filter(id => !suffix(id));
    for (const key of ['snapshots','eventLog','injectionLog','judgeInputLog','generationInjectionLog','worldInfoSnapshots']) {
        state[key] = state[key].filter(row => !suffix(row.turnId));
    }
    state.worldInfoSnapshots.push(...world);
    state.relationshipSourceSnapshots.push(...sources);
    state.deferredAffectTurns = [...(state.deferredAffectTurns || []).filter(r => !suffix(r.turnId)),
        ...[...queue].sort((a,b) => a[0]-b[0]).map(([,row]) => row)];
    state.messageHistory = live;
    state.revision++;
    return { missingCheckpoint: Boolean(firstAffect && !checkpoint && outsideJournal) };
}
