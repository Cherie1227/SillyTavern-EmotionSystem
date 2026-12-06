import { UNIPOLAR_FIELDS } from './bands/index.js';
import { p } from './params/index.js';
import { clamp } from './primitives/index.js';
import { RELATIONSHIP_FIELDS } from './relationship/values.js';
import { passageEvidenceId, sha256 } from './history/digest.js';

const text = value => typeof value === 'string' && value.trim().length > 0;
const finite = Number.isFinite;
const band = value => Number.isInteger(value) && value >= 0 && value <= 4;
const numericReading = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))(?:\s*[%％])?$/u;

/** Resolve a registered key once per source message, using the currently retained variant only. */
export function mergeAuthorReadings(current, modelReadings, relationshipStatuses, diagnostics) {
    const reply = current.at(-1);
    const local = [];
    for (const row of relationshipStatuses ?? []) {
        if (!reply || reply.isUser || !text(reply.text) || !row.authorEnabled || row.authorUnavailable
            || row.characterId !== reply.speakerId || row.author?.characterId !== row.characterId) continue;
        const identity = reply.turnId ?? reply.variant?.turnId ?? sha256(reply.text);
        for (const reading of row.author.readings ?? []) {
            if (reading.messageRef !== reply.messageRef || !text(reading.sourceId) || !text(reading.quote)) continue;
            const start = reply.text.indexOf(reading.quote);
            if (start < 0 || reply.text.indexOf(reading.quote, start + 1) >= 0) continue;
            const end = start + reading.quote.length;
            const verified = reading.passageStart === undefined && reading.passageEnd === undefined
                ? reading.evidenceId === sha256(JSON.stringify([reply.messageRef, identity, reading.quote]))
                : reading.passageStart === start && reading.passageEnd === end
                    && reading.evidenceId === passageEvidenceId(reply, row.characterId, start, end);
            if (!verified) continue;
            local.push({ ...reading, characterId: row.characterId });
        }
    }
    const groups = new Map();
    for (const reading of [...local, ...(modelReadings ?? [])]) {
        if (!text(reading.characterId) || !text(reading.key) || !text(reading.evidenceId)) continue;
        const address = JSON.stringify([reading.characterId, reading.key, reading.messageRef]);
        const number = text(reading.rawText) && numericReading.exec(reading.rawText);
        const value = number && finite(Number(number[1])) ? Number(number[1]) : reading.stageName;
        if (value === undefined) continue;
        if (!groups.has(address)) groups.set(address, new Map());
        const values = groups.get(address);
        if (!values.has(value)) values.set(value, reading);
    }
    const readings = [];
    for (const values of groups.values()) {
        const reading = values.values().next().value;
        if (values.size === 1) readings.push(reading);
        else diagnostics.push({ code: 'conflicting-author-readings', characterId: reading.characterId,
            key: reading.key, messageRef: reading.messageRef });
    }
    return readings;
}

function authorRange(entry, stages) {
    if (entry.range !== undefined) {
        if (!Array.isArray(entry.range) || entry.range.length !== 2 || !entry.range.every(finite)
            || entry.range[0] > entry.range[1]) throw new RangeError('作者值域无效');
        return entry.range;
    }
    if (!stages.length || stages.some(stage => !finite(stage.from) || !finite(stage.to))) return null;
    return [Math.min(...stages.map(s => s.from)), Math.max(...stages.map(s => s.to))];
}

function definitions(entries, characterId, targetId, diagnostics) {
    const byKey = new Map();
    const fields = new Set();
    const active = entries.filter(entry => entry?.characterId === characterId && entry.enabled !== false);
    for (const entry of active.slice(0, p('P-LED-01'))) {
        if (entry.targetId !== targetId) {
            diagnostics.push({ code: 'author-mapping-target-mismatch', key: entry.key });
            continue;
        }
        const field = entry.mapsTo;
        if (field !== undefined && (!RELATIONSHIP_FIELDS.includes(field) || field === 'resentment')) throw new RangeError('不支持的作者关系映射');
        if (!text(entry.key) || byKey.has(entry.key) || (field !== undefined && fields.has(field))) throw new RangeError('作者关系映射地址重复或缺少键名');
        const stages = entry.stages ?? [];
        if (!Array.isArray(stages) || stages.length > p('P-LED-03')
            || stages.some(stage => !text(stage?.name) || ((stage.from !== undefined || stage.to !== undefined)
                && !(finite(stage.from) && finite(stage.to) && stage.from <= stage.to)))
            || new Set(stages.map(stage => stage.name)).size !== stages.length) throw new RangeError('作者阶段表无效');
        const range = authorRange(entry, stages);
        const floorIndex = stages.findIndex(stage => stage.name === entry.stageFloorAfter);
        if (entry.stageFloorAfter !== undefined && floorIndex < 0) throw new RangeError('最低阶段须填写已登记的阶段名');
        const step = entry.stepRule;
        if (step != null && (!finite(step.min) || !finite(step.max) || step.min > step.max)) throw new RangeError('作者步长无效');
        const bands = stages.map((stage, index) => {
            if (entry.stageMap !== undefined) return Object.hasOwn(entry.stageMap, stage.name) && band(entry.stageMap[stage.name])
                ? entry.stageMap[stage.name] : null;
            return stages.length === 5 ? index : null;
        });
        // A changed stage table starts a fresh comparison baseline even if stage names are reused.
        const comparison = [field, stages.map(s => [s.name, s.from, s.to]), bands, range, Boolean(entry.inverted)];
        // Keep the original serialized basis for previously recorded entries with no floor.
        if (floorIndex >= 0) comparison.push(entry.stageFloorAfter);
        byKey.set(entry.key, { ...entry, field, stages, range, bands, basis: JSON.stringify(comparison), floorIndex });
        if (field !== undefined) fields.add(field);
    }
    return byKey;
}

export function validateAuthorEntries(entries) {
    if (!Array.isArray(entries)) throw new TypeError('作者条目清单须为数组');
    const pairs = new Map();
    for (const entry of entries) {
        if (!text(entry?.characterId) || !text(entry.targetId) || entry.characterId === entry.targetId || !text(entry.key)) {
            throw new RangeError('作者条目需指定角色、当前玩家和键名');
        }
        const pair = JSON.stringify([entry.characterId, entry.targetId]);
        if (!pairs.has(pair)) pairs.set(pair, []);
        pairs.get(pair).push(entry);
    }
    for (const rows of pairs.values()) {
        if (new Set(rows.map(row => row.key)).size !== rows.length) throw new RangeError('同角色账本键名重复');
        // Validate even entries outside the current run's quota, before accepting a configuration.
        const fields = rows.filter(row => row.mapsTo !== undefined).map(row => row.mapsTo);
        if (new Set(fields).size !== fields.length) throw new RangeError('作者关系映射地址重复');
        for (const row of rows) definitions([row], row.characterId, row.targetId, []);
    }
}

function settle(entry, prior, reading, message, turnId, turnStartValue, diagnostics) {
    if (prior?.lastEvidenceId === reading.evidenceId || (prior && finite(entry.frozenAt) && prior.value === entry.frozenAt)) return null;
    let value = prior?.value;
    let ledgerViolation = prior?.ledgerViolation ?? 0;
    let ledgerOverride = prior?.ledgerOverride ?? 0;
    let matches;
    if (text(reading.stageName)) {
        matches = entry.stages.filter(s => s.name === reading.stageName);
        if (matches.length !== 1) return null;
    } else {
        // The parser verifies the whole number token against the attributed source quote before this reducer.
        const amount = text(reading.rawText) && numericReading.exec(reading.rawText);
        if (!amount || !finite(Number(amount[1]))) return null;
        value = Number(amount[1]);
        // Direct override authorizations come from the validated command source, never from the model response.
        if (message.isUser && reading.directOverride === true) ledgerOverride++;
        else if (entry.stepRule && finite(turnStartValue)) {
            const delta = value - turnStartValue;
            if (delta < entry.stepRule.min || delta > entry.stepRule.max) {
                value = turnStartValue + clamp(delta, entry.stepRule.min, entry.stepRule.max);
                ledgerViolation++;
            }
        }
        if (entry.range) value = clamp(value, ...entry.range);
        matches = entry.stages.filter(s => finite(s.from) && finite(s.to) && s.from <= value && value <= s.to);
    }
    let index = matches.length === 1 ? entry.stages.indexOf(matches[0]) : -1;
    if (index >= 0 && index < entry.floorIndex
        && entry.stages.findIndex(s => s.name === prior?.stageName) >= entry.floorIndex) {
        index = entry.floorIndex;
    }
    const stage = entry.stages[index];
    if (!stage && entry.stages.length) diagnostics.push({ code: 'ambiguous-or-missing-author-stage', key: entry.key });
    const afterBand = stage ? entry.bands[index] : null;
    if (entry.field && stage && afterBand === null) diagnostics.push({ code: 'unmapped-author-stage', key: entry.key });
    const current = {
        key: entry.key, field: entry.field, basis: entry.basis, ledgerViolation, ledgerOverride,
        ...(finite(value) && { value }), stageName: stage?.name ?? prior?.stageName ?? null,
        ...(text(stage?.behavior) && { behavior: stage.behavior }),
        band: stage ? afterBand : prior?.band ?? null,
        ...(!stage && entry.stages.length > 0 && { stageAmbiguous: true }),
        lastEvidenceId: reading.evidenceId, lastQuote: reading.quote, updatedAtTurn: turnId,
    };
    return { current, afterBand };
}

/** §9.3.1 / §10.7.5. Input readings have already passed owner, key, value and quotation validation. */
export function reduceAuthorRelationshipTurn(previous, {
    characterId, currentUserId, turnId, storyMinute, ledgerEntries = [], ledgerReadings = [], current = [],
}) {
    const diagnostics = [];
    const changes = [];
    const fields = {};
    if (!text(characterId) || !text(currentUserId) || characterId === currentUserId || !text(turnId)
        || (previous && (previous.characterId !== characterId || previous.targetId !== currentUserId))) {
        return { state: previous, mappedFields: [], fields, changes, diagnostics: [{ code: 'author-mapping-identity-mismatch' }] };
    }
    const mappings = definitions(ledgerEntries, characterId, currentUserId, diagnostics);
    const state = { characterId, targetId: currentUserId, entries: [] };
    const applied = previous?.turnId === turnId;
    for (const entry of mappings.values()) {
        let row = previous?.entries.find(item => item.key === entry.key && item.basis === entry.basis);
        let turnStartValue = row?.value;
        // Preserve the actual order of source messages even if the model returns readings in reverse order.
        const readings = applied ? [] : ledgerReadings.filter(r => r?.characterId === characterId && r.key === entry.key);
        const seen = new Set();
        for (const msg of current) {
            for (const reading of readings.filter(r => r.messageRef === msg.messageRef)) {
                if (!text(reading.evidenceId) || !text(reading.messageRef) || !text(reading.quote)
                    || !msg.text?.includes(reading.quote) || seen.has(reading.evidenceId)) continue;
                seen.add(reading.evidenceId);
                const result = settle(entry, row, reading, msg, turnId, turnStartValue, diagnostics);
                if (!result) continue;
                const { afterBand } = result;
                if (entry.field && band(row?.band) && band(afterBand) && row.band !== afterBand) {
                    const { evidenceId, messageRef, quote } = reading;
                    changes.push({ kind: 'mapped', characterId, targetId: currentUserId, field: entry.field,
                        beforeBand: row.band, afterBand, turnId, minute: finite(storyMinute) ? storyMinute : null,
                        primary: { factKey: evidenceId, evidenceId, messageRef, quote, ...(text(msg.sceneId) && { sceneId: msg.sceneId }) },
                        lineage: [],
                    });
                }
                row = result.current;
                if (!finite(turnStartValue) || (msg.isUser && reading.directOverride === true)) turnStartValue = row.value;
            }
        }
        if (!row) continue;
        state.entries.push(row);
        if (!entry.field) continue;
        if (!entry.range || entry.range[1] === entry.range[0]) diagnostics.push({ code: 'missing-author-projection-range', key: entry.key });
        else if (finite(row.value)) {
            const [lo, hi] = entry.range;
            const fraction = clamp((row.value - lo) / (hi - lo), 0, 1);
            const position = entry.inverted ? 1 - fraction : fraction;
            fields[entry.field] = UNIPOLAR_FIELDS.includes(entry.field) ? 100 * position : 200 * position - 100;
        }
    }
    state.turnId = turnId;
    return { state, fields, mappedFields: [...mappings.values()].map(entry => entry.field).filter(Boolean), changes, diagnostics };
}
