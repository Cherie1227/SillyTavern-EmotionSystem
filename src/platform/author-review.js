import { sha256 } from '../domain/history/digest.js';
import { registerAuthorMaterials } from './author-ledger.js';

// Keep raw author material in the pending request. Saved reviews contain only
// the digest and verified declarations, so reopening a chat needs no model call.
export function prepareAuthorReview(sources, frame, previousStatuses = []) {
    const requests = [];
    const scoped = sources.map(source => {
        if (!source.materials?.length || source.unavailable) return { source };
        const { characterId } = source;
        // A linked book often duplicates the complete embedded book under a
        // different UID. Keep the first real source and send its text once.
        const seen = new Set();
        const materials = source.materials.filter(({ title, text }) => {
            const key = JSON.stringify([title, text]);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
        const digest = sha256(JSON.stringify([characterId, frame.currentUserId, frame.currentUserName, materials]));
        const prior = previousStatuses.find(row => row.characterId === characterId &&
            row.targetId === frame.currentUserId && row.authorReview?.digest === digest)?.authorReview;
        const currentProgress = frame.current.at(-1)?.speakerId === characterId &&
            (!prior || source.stages?.length || prior.rows?.some(row => row.plan?.names?.length));
        if (!prior || currentProgress) {
            requests.push({ characterId, ...(!prior && { materials:materials.map(({ title, text }, i) => ({ i, title, text })) }),
                ...(currentProgress && { currentProgress:true }) });
        }
        return { source, materials, digest, prior };
    });
    function resolve(responses = [], completedIds = []) {
        const reviews = new Map(), progress = new Map();
        const resolved = scoped.map(({ source, materials, digest, prior }) => {
            if (!digest) return source;
            const { characterId } = source;
            const matches = responses.filter(row => row?.characterId === characterId);
            const reply = matches.length === 1 ? matches[0] : null;
            if (reply && frame.current.at(-1)?.speakerId === characterId && Array.isArray(reply.progress)) {
                progress.set(characterId, reply.progress);
            }
            // A successful relation judgement can legitimately find no author
            // declarations. The same unchanged text need not be sent next turn.
            const rows = prior?.rows ?? reply?.rows ?? (completedIds.includes(characterId) ? [] : null);
            if (!Array.isArray(rows)) return source;
            const decisions = new Map(), saved = [];
            for (let i = 0; i < materials.length; i++) {
                const picks = rows.filter(row => row?.i === i);
                if (picks.length !== 1) continue;
                const { plan, opening } = picks[0], material = materials[i];
                const clean = {};
                for (const [key, proof] of Object.entries({ plan, opening })) {
                    if (!proof || typeof proof.reason !== 'string' || !proof.reason.trim()) continue;
                    const full = material.title + '\n' + material.text;
                    if (proof.excluded === true) {
                        if (typeof proof.quote === 'string' && proof.quote.trim() && full.includes(proof.quote))
                            clean[key] = { excluded:true, quote:proof.quote, reason:proof.reason };
                        continue;
                    }
                    if (typeof proof.scopeQuote !== 'string' || !proof.scopeQuote.trim() || !full.includes(proof.scopeQuote)) continue;
                    if (key === 'plan' && typeof proof.orderQuote === 'string' && proof.orderQuote.trim() && material.text.includes(proof.orderQuote)
                        && Array.isArray(proof.names) && proof.names.length >= 2 && new Set(proof.names).size === proof.names.length
                        && proof.names.every(name => typeof name === 'string' && name.trim() && proof.orderQuote.includes(name)))
                        clean.plan = { scopeQuote:proof.scopeQuote, orderQuote:proof.orderQuote, names:proof.names, reason:proof.reason };
                    if (key === 'opening' && typeof proof.quote === 'string' && proof.quote.trim() && material.text.includes(proof.quote)
                        && typeof proof.name === 'string' && proof.name.trim() && proof.quote.includes(proof.name))
                        clean.opening = { scopeQuote:proof.scopeQuote, quote:proof.quote, name:proof.name, reason:proof.reason };
                }
                if (Object.keys(clean).length) {
                    saved.push({ i, ...clean });
                    decisions.set(material.id, clean);
                }
            }
            reviews.set(characterId, { digest, rows:saved });
            const normalized = materials.map(({ id:sourceId, title, text }) => ({ sourceId, title, text }));
            return registerAuthorMaterials(characterId, normalized, frame.currentUserName, decisions) ?? { characterId };
        });
        return { sources:resolved, reviews, progress };
    }
    return { requests, resolve };
}
