import { EMOTION_BY_ID } from '../core/constants.js';
import { filterJudgeText } from '../core/input-filter.js';
import { createTurnId } from '../core/prompt.js';
import { round } from '../core/state.js';

function floorOf(turnId) {
    const match = /^m(\d+)-s/.exec(turnId || '');
    return match ? Number(match[1]) : null;
}

function readings(character, id) {
    const roots = (character.immediateEmotions || []).filter(r => r.emotionId === id && r.value > 0);
    return {
        instant: round(roots.reduce((peak, r) => Math.max(peak, r.value), 0)),
        long: round(character.emotions?.[id]?.value || 0), roots: roots.length,
    };
}

// Snapshots contain pre-floor states. The next snapshot owns the settled value of
// the previous floor. A missing floor or pending replay must never acquire a different floor's score.
export function emotionSeries(selected, {state, chat = [], preprocessRules = []} = {}) {
    if (!selected) return [];
    const id = selected.characterId;
    const character = state?.characters?.[id] || {
        emotions: Object.fromEntries(selected.emotions.map(e => [e.id, e])), immediateEmotions: selected.immediateEmotions,
    };
    const snapshots = state?.snapshots || [];
    const journal = state?.affectHistory?.rows || [];
    const index = new Map(journal.map((entry, i) => [entry.turnId, i]));
    const events = (state?.eventLog || []).filter(e => e.characterId === id);
    const frames = [];
    for (const [i, snapshot] of snapshots.entries()) {
        const n = floorOf(snapshot.turnId);
        if (n == null) continue;
        const next = snapshots[i + 1];
        const j = index.get(snapshot.turnId);
        const entry = journal[j];
        if (entry?.pending || entry?.check) continue;
        if (entry && (next ? journal[j + 1]?.turnId !== next.turnId : j !== journal.length - 1)) continue;
        const message = chat[n];
        if (chat.length && (!message || message.is_user || message.is_system || createTurnId(n, message) !== snapshot.turnId)) continue;
        const actor = next ? next.characters?.[id] : character;
        if (!actor) continue;
        const appraisal = entry?.moduleAppraisals?.emotion || entry?.appraisal;
        const report = appraisal?.characters?.find(a => a.characterId === id);
        frames.push({floor:n, turnId:snapshot.turnId, actor, message, report, events:events.filter(e=>e.turnId===snapshot.turnId)});
    }
    if (!frames.length || frames.at(-1).actor !== character) {
        frames.push({floor:null, actor:character, events:[], turnId:null});
    }
    const active = new Set();
    for (const {actor, events:rows} of frames) {
        for (const r of Object.values(actor.emotions || {})) if (r.value > 0) active.add(r.id);
        for (const r of actor.immediateEmotions || []) if (r.value > 0) active.add(r.emotionId);
        for (const event of rows) for (const change of event.changes || []) active.add(change.emotionId);
    }
    const series = [];
    for (const key of active) {
        const def = EMOTION_BY_ID[key];
        if (!def || def.legacy) continue;
        const points = frames.map(frame => ({
            floor:frame.floor, ...readings(frame.actor, key), frame,
        }));
        series.push({id:key, label:def.label, valence:def.valence, group:def.group, points,
            evidence(point) { return floorEvidence(point.frame, key, preprocessRules); }});
    }
    return series.sort((a,b) => {
        const peak = s => Math.max(s.points.at(-1).long, s.points.at(-1).instant);
        return peak(b) - peak(a) || a.label.localeCompare(b.label,'zh');
    });
}

function floorEvidence(frame, id, preprocessRules) {
    const changes = frame.events.flatMap(e => e.changes || []).filter(c => c.emotionId === id);
    const reasons = [...new Set(changes.map(c => c.cause).filter(Boolean))];
    const report = frame.report;
    if (!report || !frame.message) return {reasons, quotes:[]};
    const updates = [...(report.immediateEmotionUpdates || []), ...(report.emotionUpdates || []), ...(report.releaseUpdates || [])]
        .filter(r => r.emotionId === id);
    if (!updates.length) return {reasons, quotes:[]};
    let body;
    try { body = filterJudgeText(frame.message.mes, {preprocessRules}).text; }
    catch { return {reasons, quotes:[]}; }
    const quotes = new Set();
    for (const r of updates) {
        const fact = report.facts?.find(f => f.evidenceId === r.evidenceId);
        const quote = r.evidenceQuote || fact?.reactionQuote || fact?.anchorQuote;
        if (quote && body.includes(quote)) quotes.add(quote);
    }
    return {reasons, quotes:[...quotes]};
}
