import { createPersonalityEvidenceGate } from './evidence.js';
import { readRelationshipRule, relationshipConditions, evaluateRelationshipCondition } from './relationship-decision.js';
import { bindingRelationshipScale, developRelationship, relationshipFields, relationshipStage, signedRelationship, resolveRelationshipStages } from './relationship-development.js';

const str = value => typeof value === 'string' ? value.trim() : '';
const array = value => Array.isArray(value) ? value : [];
const finite = value => Number.isFinite(value) ? value : null;
const speed = value => [0.65,1,1.35].includes(value) ? value : 1;
const sign = value => value === -1 || value === 1 ? value : 0;
const rank = { weak: 1, inferred: 2, relative: 3, absolute: 4, author_delta: 5, external: 6 };
const slotKey = row => JSON.stringify([row.field, row.scope, row.field === 'custom' ? row.binding : '']);
const tagKey = row => JSON.stringify([row.id, row.scope, row.authority === 'external' ? row.source : '']);
const primitive = value => typeof value === 'boolean' || Number.isFinite(value) || typeof value === 'string' && value.trim() !== '';

function scaleOf(scale, fallback) {
    if (scale === 'center50' || scale === 'legacy_50_neutral') return 'center50';
    if (scale === 'native' || scale === 'raw') return 'raw';
    return ['signed','negative100','intensity100'].includes(scale) ? scale : fallback;
}

function turnOrder(turnId, fallback = 0) {
    const match = /^m(\d+)-s/.exec(turnId);
    return match ? Number(match[1]) : fallback;
}

function stamp(raw) {
    const turnId = str(raw.turnId);
    return { turnId, order: turnOrder(turnId, finite(raw.order) ?? 0), sequence: finite(raw.sequence) ?? 0,
        eventId: str(raw.eventId), source: str(raw.source), quote: str(raw.quote), currentQuote: str(raw.currentQuote),
        sourceType: str(raw.sourceType) || 'present', reason: str(raw.reason), phase: str(raw.phase) };
}

function slot(raw) {
    const field = raw?.field === 'concern' ? 'care' : str(raw?.field);
    const binding = str(raw?.binding || raw?.key);
    if (!Object.hasOwn(relationshipFields,field) && !(field === 'custom' && binding)) return null;
    return { field, binding, scope: str(raw.scope), label: field === 'custom' ? (str(raw.label) || binding) : relationshipFields[field] };
}

function baseline(raw) {
    const ref = slot(raw);
    if (!ref) return null;
    const owner = ['card','external'].includes(raw.owner) ? raw.owner : 'generic';
    const increments = array(raw.increments).filter(row => str(row?.id) && Number.isFinite(row.delta) && str(row.quote))
        .map(row => ({ id: str(row.id), delta: row.delta, quote: str(row.quote), source: str(row.source) }));
    return { ...ref, ...stamp(raw), owner, authority: str(raw.authority) || owner, sourceId: str(raw.sourceId),
        scale: scaleOf(raw.scale,ref.field === 'custom' ? 'raw' : 'signed'), value: finite(raw.value),
        min: finite(raw.min), max: finite(raw.max), direction: sign(raw.direction),
        speedUp: speed(raw.speedUp), speedDown: speed(raw.speedDown), speedQuote: str(raw.speedQuote), speedSource: str(raw.speedSource),
        rangeMin: finite(raw.rangeMin), rangeMax: finite(raw.rangeMax), locked: raw.locked === true, increments };
}

function tag(raw) {
    if (!raw || !str(raw.id || raw.key) || !primitive(raw.value)) return null;
    return { ...stamp(raw), id: str(raw.id || raw.key), key: str(raw.key || raw.id), label: str(raw.label || raw.id || raw.key),
        value: raw.value, scope: str(raw.scope), lifetime: ['persistent','scene'].includes(raw.lifetime) ? raw.lifetime : '', initiator: str(raw.initiator), recipient: str(raw.recipient),
        opportunityId: str(raw.opportunityId), authority: str(raw.authority), sourceId: str(raw.sourceId) };
}

function calculationBasis(raw) {
    if (!raw || !['generic','card','external','conflict'].includes(raw.owner)) return null;
    return { owner: raw.owner, binding: str(raw.binding), scale: scaleOf(raw.scale,'signed'), allowed: raw.allowed === true,
        delta: finite(raw.delta), min: finite(raw.min), max: finite(raw.max), speed: speed(raw.speed) };
}

function effect(raw) {
    const ref = slot(raw);
    if (!ref || !Object.hasOwn(rank,raw.kind)) return null;
    if (['absolute','external'].includes(raw.kind) ? !Number.isFinite(raw.value)
        : raw.kind === 'author_delta' ? !str(raw.ruleId) : !sign(raw.direction)) return null;
    return { ...ref, ...stamp(raw), kind: raw.kind, value: finite(raw.value), direction: sign(raw.direction),
        grade: ['light','meaningful','major','decisive'].includes(raw.grade) ? raw.grade : 'light',
        basis: calculationBasis(raw.basis), eventSpeed: [0.65,1,1.35].includes(raw.eventSpeed) ? raw.eventSpeed : null,
        speedSource: str(raw.speedSource), speedQuote: str(raw.speedQuote), boundAtEvent: raw.boundAtEvent === true,
        matter: str(raw.matter), depth: ['preference','deep'].includes(raw.depth) ? raw.depth : 'ordinary',
        scale: scaleOf(raw.scale,''), ruleId: str(raw.ruleId), estimated: raw.estimated !== false };
}

function rule(raw) {
    const normalized = readRelationshipRule(raw);
    return normalized && { ...normalized, turnId: str(raw.turnId), sourceId: str(raw.sourceId) };
}

function stageDefinition(raw) {
    if (!str(raw?.id) || !str(raw.slot) || !str(raw.quote) || !str(raw.source)) return null;
    const label = str(raw.label) || str(raw.value);
    if (!label) return null;
    return { id: str(raw.id), slot: str(raw.slot), label, value: str(raw.value) || label, scope: str(raw.scope),
        source: str(raw.source), quote: str(raw.quote), turnId: str(raw.turnId), effectiveAfter: finite(raw.effectiveAfter) ?? -1, overrides: str(raw.overrides),
        conditions: relationshipConditions(raw.conditions), exitConditions: relationshipConditions(raw.exitConditions),
        initialActive: raw.initialActive === true && Boolean(str(raw.initialQuote)), initialQuote: str(raw.initialQuote), latched: raw.latched === true };
}

function event(raw) {
    if (!raw || !str(raw.turnId) || !str(raw.eventId)) return null;
    let row;
    if (raw.record === 'effect') row = effect(raw);
    if (raw.record === 'fact' || raw.record === 'stage') row = tag(raw);
    return row && { ...row, record: raw.record };
}

function cleanRows(list, clean) {
    return array(list).filter(r => r && typeof r === 'object').map(clean).filter(Boolean);
}

function profile(raw) {
    return { playerKey: str(raw.playerKey), cardKey: str(raw.cardKey), cutoffTurnId: str(raw.cutoffTurnId),
        baselines: cleanRows(raw.baselines,baseline), facts: cleanRows(raw.facts,tag),
        stages: cleanRows(raw.stages,tag), rules: cleanRows(raw.rules,rule), stageDefinitions: cleanRows(raw.stageDefinitions,stageDefinition),
        actorNames: array(raw.actorNames).map(str).filter(Boolean), playerNames: array(raw.playerNames).map(str).filter(Boolean), events: cleanRows(raw.events,event),
        activeBindings: Array.isArray(raw.activeBindings) ? raw.activeBindings.map(str).filter(Boolean) : null,
        initializationHistory: array(raw.initializationHistory).map(str).filter(Boolean),
        processedTurns: [...new Set(array(raw.processedTurns).map(str).filter(Boolean))] };
}

// Version 1 persisted the generic resentment axis backwards. Migrate the
// normalized copy, never the source: snapshots and before-turn replay can be
// read independently without flipping the same ledger twice.
function migrateResentment(player) {
    const flip = n => Number.isFinite(n) && n !== 0 ? -n : n;
    for (const row of player.baselines.filter(row => row.field === 'resentment')) {
        row.direction = flip(row.direction);
        [row.speedUp, row.speedDown] = [row.speedDown, row.speedUp];
        if (row.scale !== 'signed') continue;
        if (row.owner !== 'generic') {
            row.scale = 'negative100';
            continue;
        }
        row.value = flip(row.value);
        [row.rangeMin, row.rangeMax] = [flip(row.rangeMax), flip(row.rangeMin)];
        [row.min, row.max] = [flip(row.max), flip(row.min)];
    }
    for (const row of player.events.filter(row => row.record === 'effect' && row.field === 'resentment')) {
        row.direction = flip(row.direction);
        if (row.kind === 'external' && row.scale === 'signed') row.scale = 'negative100';
        if (row.kind === 'absolute' && (!row.scale || row.scale === 'signed')) row.value = flip(row.value);
        if (row.basis?.scale === 'signed' && row.basis.owner !== 'generic') row.basis.scale = 'negative100';
    }
    for (const rule of [...player.rules, ...player.stageDefinitions]) {
        for (const test of [...rule.conditions, ...(rule.exceptions || []), ...(rule.exitConditions || [])]) {
            if (test?.kind === 'field' && test.key === 'resentment') test.legacyResentmentAxis = true;
        }
    }
}

export function readRelationship(raw) {
    const profiles = cleanRows(raw?.profiles,profile);
    if ((raw?.resentmentScaleVersion ?? 1) < 2) profiles.forEach(migrateResentment);
    return { resentmentScaleVersion: 2, profiles };
}

function hasQuote(original, quote) {
    return typeof original === 'string' && Boolean(quote) && original.includes(quote);
}

function cardEvidence(raw, source) {
    if (!raw || !str(raw.quote)) return null;
    const key = str(raw.source);
    if (source.profileFields && Object.hasOwn(source.profileFields,key) && hasQuote(source.profileFields[key],raw.quote)) {
        return { ...raw, turnId: '' };
    }
    const historic = array(source.historyRows).find(row => row.turnId === key && hasQuote(row.text,raw.quote));
    return historic ? { ...raw, turnId: historic.turnId } : null;
}

function groundedBaseline(raw, source) {
    const row = cardEvidence(raw,source);
    if (!row) return null;
    const speedSource = str(row.speedSource) || row.source;
    const speedEvidence = cardEvidence({ source: speedSource, quote: str(row.speedQuote) },source);
    return baseline({ ...row, speedSource: speedEvidence ? speedSource : '', speedQuote: speedEvidence ? row.speedQuote : '',
        speedUp: speedEvidence ? row.speedUp : 1, speedDown: speedEvidence ? row.speedDown : 1, increments: array(row.increments).filter(item =>
        cardEvidence({ ...item, source: item?.source || row.source },source)) });
}

function storyEntries(report, source) {
    const incoming = [];
    const gate = createPersonalityEvidenceGate({ targetText: source.bodyText,
        backgroundTexts: source.backgroundTexts || [], reservedEvidenceIds: source.reservedEvidenceIds || [] });
    const collect = (items, record, clean) => {
        for (const raw of array(items)) {
            if (!raw || raw.current === false || (record === 'effect' && raw.kind === 'external')) continue;
            const hasSpeed = ['inferred','weak'].includes(raw.kind) && str(raw.speedSource) && str(raw.speedQuote)
                && Object.hasOwn(source.personalitySources || {},raw.speedSource)
                && hasQuote(source.personalitySources[raw.speedSource],raw.speedQuote);
            const metric = slot(raw);
            const boundAtEvent = metric && array(source.bindings).some(item => {
                const bound = slot({ ...item, field: item.field || 'custom', binding: item.key });
                return bound && slotKey(metric) === slotKey(bound);
            });
            const row = clean({ ...raw, basis: null, eventSpeed: hasSpeed ? raw.eventSpeed : null, boundAtEvent,
                speedSource: hasSpeed ? raw.speedSource : '', speedQuote: hasSpeed ? raw.speedQuote : '', authority: 'story', source: 'story', sourceId: '', phase: '', currentQuote: raw.currentQuote || raw.quote,
                turnId: source.turnId, order: source.order, sequence: finite(raw.sequence) ?? incoming.length });
            if (row && gate({ ...row, current: true })) incoming.push({ ...row, record });
        }
    };
    collect(report.effects,'effect',effect);
    collect(report.facts,'fact',tag);
    collect(report.stages,'stage',tag);
    return incoming;
}

function externalEntries(source) {
    const incoming = [];
    for (const item of array(source.externalValues)) {
        if (!item || (item.playerKey && item.playerKey !== source.playerKey)
            || (item.turnId && item.turnId !== source.turnId) || !primitive(item.value)) continue;
        const binding = str(item.binding || item.key);
        if (!binding) continue;
        const turnId = source.turnId;
        const row = { ...item, binding, turnId, order: source.order, source: str(item.source || item.sourceId || binding),
            authority: 'external', quote: str(item.quote) || binding,
            eventId: str(item.eventId) || JSON.stringify(['reading',turnId,binding,item.phase || 'end']),
            sequence: Number.isFinite(item.sequence) ? item.sequence : item.phase === 'pre' ? -1 : Number.MAX_SAFE_INTEGER };
        const field = item.field || 'custom', scale = bindingRelationshipScale(field,item.scale);
        if (typeof item.value === 'number' && field !== 'custom' && scale !== 'raw' && signedRelationship(field,item.value,scale) === null) continue;
        const fact = tag({ ...row, id: binding, key: binding });
        if (fact) incoming.push({ ...fact, record: 'fact' });
        const reading = effect({ ...row, field, scale, kind: 'external' });
        if (reading) incoming.push({ ...reading, record: 'effect' });
    }
    return incoming;
}

// External rows are supplied by the host binding reader. Model responses can
// never assert an external reading merely by labeling their own output as one.
export function applyRelationship(previous, report = {}, source = {}) {
    const model = readRelationship(previous);
    const key = str(source.playerKey);
    if (!key) return model;
    let player = model.profiles.find(p => p.playerKey === key);
    if (!player) {
        player = profile({ playerKey: key });
        model.profiles.push(player);
    }
    if (!source.turnId) {
        if (!Array.isArray(report.baselines)) return model;
        player.cardKey = str(source.cardKey);
        player.actorNames = array(source.actorNames).map(str).filter(Boolean);
        player.playerNames = [...new Set([key,...array(source.playerNames).map(str).filter(Boolean)])];
        const previousStages = player.stageDefinitions;
        player.stageDefinitions = cleanRows(report.stageDefinitions, raw => {
            const proven = cardEvidence(raw,source);
            if (!proven || proven.turnId) return null;
            const def = stageDefinition({ ...proven, effectiveAfter: -1, initialActive: raw.initialActive === true
                && hasQuote(source.profileFields[raw.source],str(raw.initialQuote)) });
            if (!def) return null;
            const same = previousStages.find(old => JSON.stringify({ ...old,effectiveAfter: -1 }) === JSON.stringify(def));
            def.effectiveAfter = same?.effectiveAfter ?? finite(source.order) ?? -1;
            return def;
        });
        player.cutoffTurnId = str(source.cutoffTurnId);
        player.activeBindings = Array.isArray(source.bindings) ? source.bindings.map(item => str(item?.key)).filter(Boolean) : null;
        player.initializationHistory = array(source.historyRows).map(r => str(r?.turnId)).filter(Boolean);
        player.baselines = cleanRows(report.baselines, row => groundedBaseline(row,source));
        for (const item of array(source.bindings)) {
            if (!str(item?.key)) continue;
            const declared = baseline({ ...item, field: item.field || 'custom', binding: item.key,
                owner: 'external', source: item.key, scale: bindingRelationshipScale(item.field,item.scale) });
            if (!declared) continue;
            const same = row => slotKey(row) === slotKey(declared);
            // A bound source owns its named metric; an unavailable reading is
            // unknown, even if story evidence for the generic axis exists.
            player.baselines = player.baselines.filter(row => !same(row) || row.owner === 'external' && row.binding !== declared.binding);
            player.baselines.push(declared);
        }
        for (const [name, clean] of [['facts',tag],['stages',tag],['rules',rule]]) {
            player[name] = cleanRows(report[name], raw => {
                const checked = cardEvidence(raw,source);
                return checked && clean({ ...checked, authority: checked.turnId ? 'history' : 'card', phase: '', sourceId: checked.source });
            });
        }
        return model;
    }
    const incoming = storyEntries(report,source);
    const declared = grouped(player.baselines,slotKey);
    for (const row of incoming.filter(item => item.record === 'effect')) {
        const rows = declared.get(slotKey(row));
        const observed = array(source.authorityFields).find(item => slotKey(item) === slotKey(row));
        const cell = observed || (rows ? buildCell(rows) : defaultCell(row));
        const parent = row.scope && !observed && !rows && declared.get(slotKey({ ...row, scope: '' }));
        const rates = parent ? buildCell(parent) : cell;
        row.basis = calculationBasis({ owner: cell.owner, binding: cell.binding, scale: cell.scale,
            allowed: Boolean(chooseEffect(cell,[row])), delta: cell.increments.find(i => i.id === row.ruleId)?.delta,
            min: cell.min, max: cell.max, speed: row.direction > 0 ? rates.speedUp : rates.speedDown });
    }
    incoming.push(...externalEntries(source));
    const seen = new Set(player.events.map(row => JSON.stringify(row)));
    for (const row of incoming) {
        const id = JSON.stringify(row);
        if (!seen.has(id)) { player.events.push(row); seen.add(id); }
    }
    if (!player.processedTurns.includes(source.turnId)) player.processedTurns.push(source.turnId);
    return model;
}

export function remapRelationship(raw, mapTurn) {
    const model = readRelationship(raw);
    for (const p of model.profiles) {
        for (const name of ['baselines','facts','stages','rules','stageDefinitions','events']) {
            p[name] = p[name].flatMap(row => {
                if (!row.turnId) return [row];
                const id = mapTurn(row.turnId);
                if (!id) {
                    if (name !== 'events') p.cardKey = '';
                    return [];
                }
                const source = row.source === row.turnId ? id : row.source;
                const originalReadingId = JSON.stringify(['reading',row.turnId,row.binding || row.id,row.phase || 'end']);
                const eventId = row.eventId === originalReadingId
                    ? JSON.stringify(['reading',id,row.binding || row.id,row.phase || 'end']) : row.eventId;
                return [{ ...row, source, turnId: id, order: turnOrder(id,row.order), ...(eventId ? {eventId} : {}) }];
            });
        }
        for (const def of p.stageDefinitions) {
            // The source becomes active after this floor. When the entire
            // interval is deleted it moves to the last surviving predecessor.
            let at = def.effectiveAfter;
            while (at >= 0) {
                const moved = mapTurn('m' + at + '-s-stage-boundary');
                if (moved) { at = turnOrder(moved,at); break; }
                at--;
            }
            def.effectiveAfter = at;
        }
        const history = p.initializationHistory.map(mapTurn).filter(Boolean);
        if (history.length !== p.initializationHistory.length) p.cardKey = '';
        p.initializationHistory = history;
        p.processedTurns = p.processedTurns.map(mapTurn).filter(Boolean);
        if (p.cutoffTurnId) {
            const cutoff = mapTurn(p.cutoffTurnId);
            if (!cutoff) p.cardKey = '';
            p.cutoffTurnId = cutoff || history.at(-1) || '';
        }
    }
    return model;
}

function defaultCell(ref) {
    return { field: ref.field, scope: ref.scope || '', label: ref.label, binding: ref.binding || '',
        owner: 'generic', source: 'generic', sourceId: '', authority: 'generic', evidenceSource: '',
        value: null, rawValue: null, baseline: null, openingValue: null, openingRawValue: null,
        rangeMin: null, rangeMax: null, scale: ref.field === 'custom' ? 'raw' : 'signed',
        direction: 0, speedUp: 1, speedDown: 1, trend: 0, pendingCount: 0, pendingEvidence: [], locked: false,
        min: null, max: null, increments: [], quote: '', reason: '', turnId: '', stage: '未知' };
}

function buildCell(rows) {
    const c = defaultCell(rows[0]);
    // Independent annotations can provide speed and initial standing separately.
    // Two incompatible declarations of equal authority cannot decide a value.
    const authored = rows.filter(r => r.owner !== 'generic');
    const selected = authored.length ? authored : rows;
    const owners = new Set(selected.map(r => JSON.stringify([r.owner,r.scale,r.binding])));
    if (owners.size > 1) return { ...c, owner: 'conflict', source: 'conflict', authority: 'conflict' };
    const hasReading = r => r.value !== null || r.rangeMin !== null && r.rangeMax !== null;
    const relevant = selected.filter(hasReading);
    const opening = relevant.filter(r => !r.turnId && r.value !== null);
    if (opening.length && opening.every(r => r.value === opening[0].value)) {
        c.openingRawValue = opening[0].value;
        c.openingValue = signedRelationship(c.field,opening[0].value,opening[0].scale);
    }
    const moment = r => r.turnId ? r.order : -1;
    const latest = relevant.length ? Math.max(...relevant.map(moment)) : -1;
    const valued = relevant.filter(r => moment(r) === latest);
    const row = valued.at(-1) || selected.at(-1);
    const numbers = new Set(valued.map(r => JSON.stringify([r.value,r.rangeMin,r.rangeMax])));
    let initial = numbers.size === 1 ? row.value : null;
    if (numbers.size === 1 && row.rangeMin !== null && row.rangeMax !== null && row.rangeMin <= row.rangeMax) {
        c.rangeMin = row.rangeMin; c.rangeMax = row.rangeMax;
        const lo = signedRelationship(c.field,row.rangeMin,row.scale), hi = signedRelationship(c.field,row.rangeMax,row.scale);
        if (initial === null && lo !== null && hi !== null && relationshipStage(c.field,lo) === relationshipStage(c.field,hi)) {
            initial = (row.rangeMin + row.rangeMax) / 2;
        }
    }
    const known = initial !== null && (row.scale === 'raw' || row.field === 'custom'
        || signedRelationship(row.field,initial,row.scale) !== null);
    c.owner = c.source = row.owner; c.authority = row.authority;
    c.sourceId = row.sourceId || row.source; c.evidenceSource = row.source;
    c.scale = row.scale; c.binding = row.binding; c.min = row.min; c.max = row.max;
    c.rawValue = known ? initial : null;
    c.baseline = c.value = signedRelationship(row.field,c.rawValue,c.scale);
    const dirs = new Set(selected.map(r => r.direction).filter(Boolean));
    c.direction = c.value === null && dirs.size === 1 ? [...dirs][0] : 0;
    for (const prop of ['speedUp','speedDown']) {
        const rates = new Set(rows.map(r => r[prop]).filter(k => k !== 1));
        c[prop] = rates.size === 1 ? [...rates][0] : 1;
    }
    c.locked = selected.some(r => r.locked);
    c.increments = selected.flatMap(r => r.increments).filter((inc, i, all) =>
        !all.some(other => other.id === inc.id && other.delta !== inc.delta) && all.findIndex(other => other.id === inc.id) === i);
    c.quote = row.quote; c.turnId = row.turnId;
    return c;
}

function grouped(rows,key) {
    const result = new Map();
    for (const row of rows) {
        const id = key(row);
        if (!result.has(id)) result.set(id,[]);
        result.get(id).push(row);
    }
    return result;
}

function opKey(row) {
    return JSON.stringify([row.record, row.record === 'effect' ? slotKey(row) : tagKey(row), row.eventId]);
}

function chooseEffect(cell, rows) {
    const eligible = rows.filter(row => {
        if (cell.owner === 'conflict') return false;
        if (row.kind === 'external') {
            return (!cell.locked || cell.owner === 'external') && (!cell.binding || row.binding === cell.binding)
                && (row.scale === 'raw' || row.field === 'custom' || signedRelationship(row.field,row.value,row.scale) !== null);
        }
        if (row.basis) {
            // Re-read the frozen author increment and speed at the original
            // occurrence. An incompatible scalar never inherits this event.
            return row.basis.allowed && row.basis.owner === cell.owner
                && row.basis.scale === cell.scale && row.basis.binding === cell.binding;
        }
        if (cell.locked || row.boundAtEvent) return false;
        if (row.kind === 'absolute' && signedRelationship(row.field,row.value,row.scale || 'signed') === null) return false;
        if (row.kind === 'author_delta') return cell.owner === 'card' && (!row.binding || !cell.binding || cell.binding === row.binding) && cell.increments.some(i => i.id === row.ruleId);
        return cell.owner === 'generic' && cell.field !== 'custom';
    });
    if (!eligible.length) return null;
    const highest = Math.max(...eligible.map(r => rank[r.kind]));
    const candidates = eligible.filter(r => rank[r.kind] === highest);
    const numeric = row => ['absolute','external'].includes(row.kind) ? [row.kind,row.value,row.scale,row.binding]
        : [row.kind,row.direction,row.grade,row.matter,row.depth,row.ruleId];
    const meanings = new Set(candidates.map(row => JSON.stringify(numeric(row))));
    return meanings.size === 1 ? candidates[0] : null;
}

function orderEvents(rows) {
    // A late authority for the very same effect supersedes its original input
    // at the original position. Distinct facts retain their own position.
    const ordered = [...rows].sort((a,b) => a.order - b.order || a.sequence - b.sequence);
    return [...grouped(ordered,opKey).values()];
}

function currentTags(rows) {
    const tags = new Map();
    for (const [id, entries] of grouped(rows,tagKey)) {
        const order = r => r.turnId ? r.order : -1;
        const latest = Math.max(...entries.map(order));
        const last = entries.filter(r => order(r) === latest);
        const values = new Set(last.map(r => JSON.stringify([r.value,r.initiator,r.recipient])));
        if (values.size === 1) tags.set(id,last.at(-1));
    }
    return tags;
}

export function getRelationshipView(raw, playerKey, options = {}) {
    const p = readRelationship(raw).profiles.find(item => item.playerKey === playerKey) || profile({playerKey});
    const limit = str(options.beforeTurnId);
    const visible = row => !limit || !row.turnId || turnOrder(row.turnId,row.order) < turnOrder(limit);
    const baselines = p.baselines.filter(visible);
    const cells = new Map();
    for (const [field,label] of Object.entries(relationshipFields)) {
        const c = defaultCell({ field,label }); cells.set(slotKey(c),c);
    }
    for (const rows of grouped(baselines,slotKey).values()) cells.set(slotKey(rows[0]),buildCell(rows));
    const facts = currentTags(p.facts.filter(visible)), stages = currentTags(p.stages.filter(visible));
    const opportunityKeys = new Set(p.rules.filter(visible).map(rule => rule.opportunityKey).filter(Boolean));
    function expireSceneFacts(floor, turnId = '') {
        for (const [key, row] of facts) {
            if (row.authority === 'external') continue;
            const temporary = row.lifetime === 'scene' || !row.lifetime && (
                /^(?:场景|当前场合|scene)[:：]/iu.test(row.key) || opportunityKeys.has(row.key));
            if (!temporary) continue;
            const origin = row.turnId || p.cutoffTurnId;
            const order = origin ? turnOrder(origin,row.order) : -1;
            if (order < floor || (order === floor && origin && turnId && origin !== turnId)) facts.delete(key);
        }
    }
    const histories = new Map(), changes = [];
    const eligible = row => {
        if (!visible(row)) return false;
        if (row.kind === 'external' || row.authority === 'external') {
            return p.activeBindings === null || p.activeBindings.includes(row.binding || row.id);
        }
        return !p.cutoffTurnId || row.order > turnOrder(p.cutoffTurnId);
    };
    const events = p.events.filter(eligible);
    const end = limit ? turnOrder(limit) - 1 : Number.MAX_SAFE_INTEGER;
    const stageDefinitions = p.stageDefinitions.filter(row => visible(row) && row.effectiveAfter <= end);
    const context = { actorNames: p.actorNames, playerNames: p.playerNames };
    let stageView;
    function refreshStages(completedFloor) {
        const effective = stageDefinitions.filter(row => row.effectiveAfter <= completedFloor);
        stageView = resolveRelationshipStages({ fields: [...cells.values()], facts: [...facts.values()],
            stages: [...stages.values()], stageDefinitions: effective, stageState: stageView?.stageState },
            evaluateRelationshipCondition,context);
    }
    if (stageDefinitions.length) refreshStages(-1);
    function settle(entries) {
        const first = entries[0];
        if (first.record !== 'effect') {
            const values = new Set(entries.map(r => JSON.stringify([r.value,r.initiator,r.recipient])));
            const target = first.record === 'stage' ? stages : facts;
            if (values.size === 1) target.set(tagKey(first),entries.at(-1));
            else target.delete(tagKey(first));
            return;
        }
        const id = slotKey(first);
        if (!cells.has(id)) {
            const fresh = defaultCell(first);
            const parent = cells.get(slotKey({ ...first, scope: '' }));
            if (parent && first.scope) { fresh.speedUp = parent.speedUp; fresh.speedDown = parent.speedDown; }
            cells.set(id,fresh);
        }
        const c = cells.get(id);
        const row = chooseEffect(c,entries);
        if (!row) return;
        if (row.kind === 'external') {
            c.owner = c.source = c.authority = 'external';
            c.binding = row.binding; c.sourceId = row.source; c.scale = row.scale || 'raw';
        }
        const before = c.value, beforeRaw = c.rawValue, priorDirection = c.direction;
        if (!histories.has(id)) histories.set(id,{ pending: [], matters: new Map() });
        const h = histories.get(id);
        h.novelty = 1; h.used = [row.eventId];
        developRelationship(c,row,h);
        c.pendingCount = h.pending.length;
        c.pendingEvidence = h.pending.map(({eventId,turnId,direction,quote,reason}) => ({eventId,turnId,direction,quote,reason}));
        c.quote = row.quote; c.reason = row.reason;
        c.turnId = row.turnId; c.evidenceSource = row.source;
        if (before !== c.value || beforeRaw !== c.rawValue || priorDirection !== c.direction) {
            changes.push({ field: c.field, label: c.label, scope: c.scope, binding: c.binding,
                before, after: c.value, beforeRaw, afterRaw: c.rawValue, direction: before !== null && c.value !== null && c.value !== before ? Math.sign(c.value - before)
                    : row.direction || Math.sign((c.value ?? 0) - (before ?? 0)),
                route: row.kind, turnId: first.turnId, eventId: row.eventId, quote: row.quote, reason: row.reason,
                speed: ['inferred','weak'].includes(row.kind) ? (row.eventSpeed ?? row.basis?.speed ?? (row.direction > 0 ? c.speedUp : c.speedDown)) : null,
                speedSource: row.speedSource, speedQuote: row.speedQuote,
                novelty: h.novelty, evidenceIds: h.used });
        }
    }
    const opportunities = grouped(orderEvents(events),entries => JSON.stringify([entries[0].turnId,entries[0].eventId]));
    let floor;
    for (const entries of opportunities.values()) {
        const order = entries[0][0].order;
        if (floor !== order) {
            expireSceneFacts(order, entries[0][0].turnId);
            if (stageDefinitions.length) refreshStages(order - 1);
        }
        floor = order;
        for (const records of entries) settle(records);
        if (stageDefinitions.length) refreshStages(order - 1);
    }
    const visibleTurns = p.processedTurns.filter(turnId => visible({turnId}));
    const latestTurn = [...visibleTurns, options.currentTurnId || ''].filter(Boolean)
        .reduce((last, id) => !last || turnOrder(id) >= turnOrder(last) ? id : last, '');
    if (latestTurn) expireSceneFacts(turnOrder(latestTurn),latestTurn);
    if (stageDefinitions.length) refreshStages(end);
    for (const c of cells.values()) c.stage = relationshipStage(c.field,c.value);
    return { playerKey, cardKey: p.cardKey, cutoffTurnId: p.cutoffTurnId,
        fields: [...cells.values()], facts: [...facts.values()], stages: stageView?.stages ?? [...stages.values()], rules: p.rules.filter(visible),
        stageDefinitions, stageState: stageView?.stageState ?? [],
        events, processedTurns: visibleTurns, changes };
}
