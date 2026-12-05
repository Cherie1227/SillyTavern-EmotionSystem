import { sha256 } from '../domain/history/digest.js';
import { PERSONALITY_LABELS } from '../domain/personality-labels.js';
import { isRecord, nonempty } from './response-evidence.js';

const stabilities = new Set(['core', 'general', 'local']);

/** A material reference belongs only to the named role in the frozen request. */
export function readPersonalityAnchors(records, characterId, context) {
    if (records === undefined) return [];
    if (context.initializePersonality !== true || !Array.isArray(records)) {
        context.report('invalid-personality-anchors');
        return [];
    }
    const role = context.roles.find(item => item.characterId === characterId);
    const materials = (Array.isArray(role?.materials) ? role.materials : [role?.materials]).filter(nonempty);
    const anchors = [];
    for (const row of records) {
        const material = Number.isSafeInteger(row?.materialIndex) ? materials[row.materialIndex] : null;
        if (!isRecord(row) || typeof row.code !== 'string' || !Object.hasOwn(PERSONALITY_LABELS, row.code)
            || !Number.isInteger(row.level) || Math.abs(row.level) > 5 || !stabilities.has(row.stability)
            || (row.scope !== undefined && row.scope !== 'shared' && row.scope !== 'conditional')
            || !material || !nonempty(row.quote) || !material.includes(row.quote)) {
            context.report('invalid-personality-anchor');
            continue;
        }
        const { code, level, stability, materialIndex, quote } = row;
        anchors.push({ code, level, stability, scope: row.scope ?? 'shared', baselineSource: 'card', materialIndex, quote,
            evidenceId: sha256(JSON.stringify(['role-material', characterId, materialIndex, material, quote])) });
    }
    return anchors;
}

/** Suppress contradictory nominations even if the model split one role into several rows. */
export function reconcilePersonalityAnchors(characters, report) {
    const claimed = new Map();
    const conflicts = new Set();
    for (const row of characters) {
        for (const anchor of row.anchors ?? []) {
            const key = JSON.stringify([row.characterId, anchor.code]);
            const previous = claimed.get(key);
            if (!previous) claimed.set(key, anchor);
            else if (previous.level !== anchor.level || previous.stability !== anchor.stability
                || previous.scope !== anchor.scope) conflicts.add(key);
        }
    }
    for (const key of conflicts) {
        claimed.delete(key);
        report('conflicting-personality-anchor');
    }
    for (const row of characters) {
        if (!row.anchors) continue;
        row.anchors = row.anchors.filter(anchor => {
            const key = JSON.stringify([row.characterId, anchor.code]);
            if (claimed.get(key) !== anchor) return false;
            claimed.delete(key);
            return true;
        });
        if (!row.anchors.length) delete row.anchors;
    }
}
