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
        const digest = sha256(JSON.stringify([2, characterId, frame.currentUserId, frame.currentUserName, Boolean(source.incomplete), materials]));
        const prior = previousStatuses.find(row => row.characterId === characterId &&
            row.targetId === frame.currentUserId && row.authorReview?.digest === digest)?.authorReview;
        const checked = new Set(prior?.checked ?? []);
        const pending = materials.flatMap(({ title, text }, i) => checked.has(i) ? [] : [{ i, title, text }]);
        const currentProgress = frame.current.at(-1)?.speakerId === characterId
            && (pending.length || source.stages?.length || source.metrics?.length
                || prior?.rows?.some(row => row.plan?.names?.length || row.metrics?.length));
        if (pending.length || currentProgress) {
            requests.push({ characterId, ...(pending.length && { materials: pending }),
                ...(currentProgress && { currentProgress:true }),
                ...(prior?.rows?.length && { knownRules: prior.rows.map(({ i, plan, metrics }) => ({
                    i, ...(plan?.names && { stages: plan.names }), ...(metrics?.length && { keys: metrics.map(metric => metric.key) }),
                })) }) });
        }
        return { source, materials, digest, prior, pending, checked };
    });
    function resolve(responses = [], completedIds) {
        const reviews = new Map(), progress = new Map(), readouts = new Map();
        const resolved = scoped.map(({ source, materials, digest, prior, pending, checked }) => {
            if (!digest) return source;
            const { characterId } = source;
            const matches = responses.filter(row => row?.characterId === characterId);
            const reply = matches.length === 1 && (!completedIds || completedIds.includes(characterId)) ? matches[0] : null;
            if (reply && frame.current.at(-1)?.speakerId === characterId) {
                if (Array.isArray(reply.progress)) progress.set(characterId, reply.progress);
                if (Array.isArray(reply.readouts)) readouts.set(characterId, reply.readouts);
            }
            const decisions = new Map((prior?.rows ?? []).map(({ i, ...rules }) => [materials[i]?.id, rules]));
            const completed = new Set(checked);
            const rows = Array.isArray(reply?.rows) ? reply.rows : [];
            for (const { i } of pending) {
                const picks = rows.filter(row => row?.i === i);
                if (picks.length === 0 && reply?.complete === true && Array.isArray(reply.rows)) completed.add(i);
                if (picks.length !== 1) continue;
                const { plan, opening, metrics } = picks[0], material = materials[i];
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
                        && Array.isArray(proof.names) && proof.names.length > 0 && new Set(proof.names).size === proof.names.length
                        && proof.names.every(name => typeof name === 'string' && name.trim() && proof.orderQuote.includes(name))) {
                        let end = 0;
                        const ordered = proof.names.every(name => {
                            const start = proof.orderQuote.indexOf(name, end);
                            end = start + name.length;
                            return start >= 0;
                        });
                        if (ordered) clean.plan = { scopeQuote:proof.scopeQuote, orderQuote:proof.orderQuote,
                            names:proof.names, reason:proof.reason };
                    }
                    if (key === 'opening' && typeof proof.quote === 'string' && proof.quote.trim() && material.text.includes(proof.quote)
                        && typeof proof.name === 'string' && proof.name.trim() && proof.quote.includes(proof.name))
                        clean.opening = { scopeQuote:proof.scopeQuote, quote:proof.quote, name:proof.name, reason:proof.reason };
                }
                if (Array.isArray(metrics) && metrics.length) {
                    const declared = metrics.filter(metric => typeof metric?.key === 'string' && metric.key.trim()
                        && typeof metric.definitionQuote === 'string' && metric.definitionQuote.includes(metric.key)
                        && (material.title + '\n' + material.text).includes(metric.definitionQuote)
                        && typeof metric.reason === 'string' && metric.reason.trim());
                    if (declared.length) clean.metrics = declared.map(({ key, definitionQuote, reason, field, meaningQuote, range, initial }) =>
                        ({ key, definitionQuote, reason, field, meaningQuote, range, initial }));
                }
                if (Object.keys(clean).length) {
                    decisions.set(material.id, clean);
                    if (reply?.complete === true && (!plan || clean.plan) && (!opening || clean.opening)
                        && (!metrics || clean.metrics?.length === metrics.length || metrics.length === 0)) completed.add(i);
                }
            }
            if (!completed.size && !decisions.size) return source;
            const saved = materials.flatMap(({ id }, i) => decisions.has(id) ? [{ i, ...decisions.get(id) }] : []);
            reviews.set(characterId, { digest, checked: [...completed], rows:saved });
            const normalized = materials.map(({ id:sourceId, title, text }) => ({ sourceId, title, text }));
            const registration = registerAuthorMaterials(characterId, normalized, frame.currentUserName, decisions) ?? { characterId };
            return source.incomplete ? { ...registration, incomplete:true } : registration;
        });
        return { sources:resolved, reviews, progress, readouts };
    }
    return { requests, resolve };
}
