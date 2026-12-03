import { createPersonalityEvidenceGate } from './evidence.js';
import { collectCommitmentEvents, normalizeCommitmentEvent, projectCommitments } from './commitments.js';
import { authoredRelationshipSubject, groundedRelationshipMetric, groundRelationshipFieldConditions, relationshipBindingIdentity, relationshipSubject, relationshipSubjectFields } from './relationship-direction.js';
import { groundRelationshipReading } from './relationship-reading.js';
import { groundRelationshipContext, relationshipContextKey } from './relationship-summary.js';
import { authorRulePassage, cardEvidenceContext, cardEvidenceKey, reconcileFloorEventIds, sameCardEvidence, sameFloorEvidence, supersededCardEvidence } from './card-evidence.js';
import { readRelationshipRule, relationshipConditions, evaluateRelationshipCondition } from './relationship-decision.js';
import { bindingRelationshipScale, developRelationship, relationshipFields, relationshipStage, relationshipStageKind, signedRelationship, resolveRelationshipStages } from './relationship-development.js';

const str = value => typeof value === 'string' ? value.trim() : '';
const array = value => Array.isArray(value) ? value : [];
const finite = value => Number.isFinite(value) ? value : null;
const speed = value => [0.65,1,1.35].includes(value) ? value : 1;
const sign = value => value === -1 || value === 1 ? value : 0;
const rank = { weak: 1, inferred: 2, relative: 3, absolute: 4, author_delta: 5, external: 6 };
const slotKey = row => JSON.stringify([row.field, row.scope, row.field === 'custom' ? row.binding : '', relationshipSubject(row)]);
const tagKey = row => JSON.stringify([row.id, row.scope, row.authority === 'external' ? row.source : '', relationshipSubject(row)]);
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
        sourceType: str(raw.sourceType) || 'present', reason: str(raw.reason), phase: str(raw.phase),
        ...(str(raw.locator) ? { locator: str(raw.locator) } : {}),
        ...(raw.sourceContext ? { sourceContext: str(raw.sourceContext) } : {}),
        ...sourcePassage(raw) };
}

function sourcePassage(raw) {
    return raw.sourcePassage ? { sourcePassage: str(raw.sourcePassage), sourceOffset: finite(raw.sourceOffset) } : {};
}

function slot(raw) {
    if (raw?.subjectSide && !['actor', 'user'].includes(raw.subjectSide)) return null;
    const field = raw?.field === 'concern' ? 'care' : str(raw?.field);
    const binding = str(raw?.binding || raw?.key);
    if (!Object.hasOwn(relationshipFields,field) && !(field === 'custom' && binding)) return null;
    return { field, binding, scope: str(raw.scope), label: field === 'custom' ? (str(raw.label) || binding) : relationshipFields[field], ...relationshipSubjectFields(raw) };
}

function baseline(raw) {
    const ref = slot(raw);
    if (!ref) return null;
    const owner = ['card','external'].includes(raw.owner) ? raw.owner : 'generic';
    const increments = array(raw.increments).filter(row => str(row?.id) && Number.isFinite(row.delta) && str(row.quote))
        .map(row => ({ id: str(row.id), delta: row.delta, quote: str(row.quote), source: str(row.source) }));
    return { ...ref, ...stamp(raw), owner, authority: str(raw.authority) || owner, sourceId: str(raw.sourceId),
        scale: scaleOf(raw.scale,ref.field === 'custom' ? 'raw' : 'signed'), value: finite(raw.value),
        ...(raw.worldArchived === true && str(raw.source).startsWith('world:') ? { worldArchived: true } : {}),
        ...(owner === 'generic' && relationshipSubject(ref) === 'actor' && raw.estimated === true ? { estimated: true } : {}),
        ...(ref.field === 'romance' && ['aware', 'unaware'].includes(raw.awareness) ? { awareness: raw.awareness } : {}),
        min: finite(raw.min), max: finite(raw.max), direction: sign(raw.direction),
        speedUp: speed(raw.speedUp), speedDown: speed(raw.speedDown), speedQuote: str(raw.speedQuote), speedSource: str(raw.speedSource),
        rangeMin: finite(raw.rangeMin), rangeMax: finite(raw.rangeMax), locked: raw.locked === true, increments };
}

function tag(raw) {
    if (!raw || !str(raw.id || raw.key) || !primitive(raw.value)) return null;
    return { ...stamp(raw), id: str(raw.id || raw.key), key: str(raw.key || raw.id), label: str(raw.label || raw.id || raw.key),
        value: raw.value, scope: str(raw.scope), lifetime: ['persistent','scene'].includes(raw.lifetime) ? raw.lifetime : '', initiator: str(raw.initiator), recipient: str(raw.recipient),
        opportunityId: str(raw.opportunityId), authority: str(raw.authority), sourceId: str(raw.sourceId), ...relationshipSubjectFields(raw),
        ...(['relationship', 'author'].includes(raw.stageKind) ? { stageKind: raw.stageKind } : {}),
        ...((raw.key || raw.id) === relationshipContextKey ? { basisSource: str(raw.basisSource), basisQuote: str(raw.basisQuote) } : {}) };
}

function contextualTag(report, source) {
    const context = groundRelationshipContext(report.relationshipContext, source);
    if (!context) return null;
    const settledTurn = source.turnId || (/^m\d+-s/u.test(context.source) ? context.source : '');
    return tag({ ...context, key: relationshipContextKey, label: '剧情判断', authority: 'context',
        lifetime: 'persistent', turnId: settledTurn, order: source.order, eventId: 'relationship-context',
        ...(source.turnId ? { currentQuote: context.quote } : {}) });
}

function stageTag(raw) {
    const row = tag(raw);
    return row && { ...row, stageKind: row.stageKind || (row.authority === 'card' ? relationshipStageKind(row) : 'author'),
        ...(str(raw.declarationSource).startsWith('world:') ? { declarationSource: str(raw.declarationSource) } : {}) };
}

const relationshipIdentityKeys = new Set(['身份', '关系身份', 'relationship_identity', 'identity']);
const unformedIdentity = /^(?:(?:双方|两人|他们)?(?:尚|暂|仍|并)?未(?:正式|开始|建立)?(?:交往(?:中|关系)?|恋爱(?:中|关系)?|确定关系|建立关系|成为恋人)|(?:没有|并非|不是)(?:正在)?(?:交往|恋爱|恋人|情侣|伴侣)|(?:关系)?(?:未确认|未建立|未知|待确认)|not[_ -]?(?:dating|in[_ -]?a[_ -]?relationship)|no[_ -]?relationship|unknown|unconfirmed)$/iu;
const romanceIdentity = /恋人|交往中|恋爱中|男女朋友|男朋友|女朋友|情侣|爱侣|伴侣|在交往|交往关系/u;
const tentativeOrDenied = /如果|倘若|假如|是否|能否|可否|尚未|并未|没(?:有)?(?:在)?(?:交往|恋爱|确定关系)|并非(?:恋人|情侣|伴侣)|不是(?:恋人|情侣|伴侣)|(?:希望|打算|考虑|以后|将来|想)(?:要|正式|开始|试着|成为|确定)*\s*(?:交往|恋爱|成为恋人)|单方面|明确否认|拒绝(?:交往|恋爱)|还没有(?:确认|确定|进入|交往)/u;
const presentRomance = /(?:正式|正在|已经|开始|从现在开始)(?:正式)?(?:交往|恋爱|确立恋爱关系)|(?:两人|双方|我们|彼此|他们)[^。！？]{0,18}(?:是|成了|成为|确认是)(?:恋人|情侣|伴侣)|(?:双方|两人|彼此|互相)[^。！？]{0,18}(?:确认|同意)[^。！？]{0,12}(?:交往|恋爱)|(?:已|已经|现在)是(?:恋人|情侣|伴侣)/u;

function currentStageEvidence(row) {
    return Boolean(row?.quote) && !tentativeOrDenied.test(row.quote);
}

function groundedRelationshipFact(row) {
    if (!relationshipIdentityKeys.has(str(row.key || row.id))) return true;
    if (unformedIdentity.test(str(row.value))) return false;
    if (!romanceIdentity.test(str(row.value))) return true;
    // An explicit current relationship can be stated by the narrator or
    // confirmed in the scene. Attraction or a proposal alone is insufficient.
    const clauses = str(row.quote).split(/[。！？!?；;\n]/u);
    const lastAffirmed = clauses.reduce((index, clause, i) => presentRomance.test(clause) && !tentativeOrDenied.test(clause)
        && !/[吗么][”」』"]?\s*$/u.test(clause) ? i : index, -1);
    return lastAffirmed >= 0 && !clauses.slice(lastAffirmed + 1).some(clause => tentativeOrDenied.test(clause));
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
        scale: scaleOf(raw.scale,''), ruleId: str(raw.ruleId), estimated: raw.estimated !== false,
        ...(ref.field === 'romance' && ['aware', 'unaware'].includes(raw.awareness) ? { awareness: raw.awareness } : {}) };
}

function rule(raw) {
    const normalized = readRelationshipRule(raw);
    return normalized && { ...normalized, turnId: str(raw.turnId), sourceId: str(raw.sourceId),
        ...(raw.sourceContext ? { sourceContext: str(raw.sourceContext) } : {}), ...sourcePassage(raw) };
}

function stageDefinition(raw) {
    if (!str(raw?.id) || !str(raw.slot) || !str(raw.quote) || !str(raw.source)) return null;
    const label = str(raw.label) || str(raw.value);
    if (!label) return null;
    return { id: str(raw.id), slot: str(raw.slot), label, value: str(raw.value) || label, scope: str(raw.scope),
        source: str(raw.source), quote: str(raw.quote), turnId: str(raw.turnId), effectiveAfter: finite(raw.effectiveAfter) ?? -1, overrides: str(raw.overrides),
        stageKind: ['relationship', 'author'].includes(raw.stageKind) ? raw.stageKind : relationshipStageKind(raw),
        conditions: relationshipConditions(raw.conditions), exitConditions: relationshipConditions(raw.exitConditions),
        initialActive: raw.initialActive === true && Boolean(str(raw.initialQuote)), initialQuote: str(raw.initialQuote), latched: raw.latched === true,
        ...(raw.sourceContext ? { sourceContext: str(raw.sourceContext) } : {}), ...sourcePassage(raw) };
}

function event(raw) {
    if (!raw || !str(raw.turnId) || !str(raw.eventId)) return null;
    if (raw.record === 'commitment') return normalizeCommitmentEvent(raw, stamp(raw));
    let row;
    if (raw.record === 'effect') row = effect(raw);
    if (raw.record === 'fact') row = tag(raw);
    if (raw.record === 'stage') row = stageTag(raw);
    return row && { ...row, record: raw.record };
}

function cleanRows(list, clean) {
    return array(list).filter(r => r && typeof r === 'object').map(clean).filter(Boolean);
}

function profile(raw) {
    const actorNames = array(raw.actorNames).map(str).filter(Boolean), playerNames = array(raw.playerNames).map(str).filter(Boolean);
    const legacyMetric = row => {
        if (!row.subjectSide && row.authority !== 'external'
            && authoredRelationshipSubject(row.quote, '', { actorNames, playerNames }) === 'user') {
            return groundedRelationshipMetric(row, row.quote, { actorNames, playerNames }, { story: row.record === 'effect' });
        }
        return row;
    };
    const identityFact = row => !relationshipIdentityKeys.has(str(row.key || row.id)) || !unformedIdentity.test(str(row.value));
    const legacyEffect = row => row.record === 'effect' ? event(legacyMetric(row)) : row.record !== 'fact' || identityFact(row) ? event(row) : null;
    return { playerKey: str(raw.playerKey), cardKey: str(raw.cardKey), worldKey: str(raw.worldKey), cutoffTurnId: str(raw.cutoffTurnId),
        baselines: cleanRows(raw.baselines, row => baseline(legacyMetric(row))), facts: cleanRows(raw.facts, row => identityFact(row) ? tag(row) : null),
        stages: cleanRows(raw.stages,stageTag), rules: cleanRows(raw.rules,rule), stageDefinitions: cleanRows(raw.stageDefinitions,stageDefinition),
        actorNames, playerNames, events: cleanRows(raw.events, legacyEffect),
        activeWorldSources: Array.isArray(raw.activeWorldSources) ? raw.activeWorldSources.map(str).filter(key => key.startsWith('world:')) : null,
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

function retainContextEvidence(row, source) {
    if (row.key !== relationshipContextKey) return true;
    const valid = (key, quote) => {
        // Chat evidence is tied to the visible branch by remapRelationship.
        if (key === 'story' || /^m\d+-s/u.test(key)) return true;
        if (array(source.revokedWorldSources).includes(key)) return false;
        if (Object.hasOwn(source.profileFields || {}, key)) return hasQuote(source.profileFields[key], quote);
        if (Object.hasOwn(source.knownWorldSources || {}, key)) return hasQuote(source.knownWorldSources[key], quote);
        // A dormant worldbook entry is not evidence of a source change.
        return key.startsWith('world:') || !source.profileFields;
    };
    return valid(row.source, row.quote) && valid(row.basisSource, row.basisQuote);
}

function cardEvidence(raw, source) {
    if (!raw || !str(raw.quote)) return null;
    const key = str(raw.source);
    if (array(source.revokedWorldSources).includes(key)) return null;
    if (source.profileFields && Object.hasOwn(source.profileFields,key) && hasQuote(source.profileFields[key],raw.quote)) {
        const context = cardEvidenceContext(source.profileFields[key], raw.quote);
        if (supersededCardEvidence(context)) return null;
        return { ...raw, stageKind: undefined, sourcePassage: '', sourceOffset: null,
            ...authorRulePassage(source.profileFields[key], raw.quote), turnId: '', sourceContext: cardEvidenceKey(context) };
    }
    const historic = array(source.historyRows).find(row => row.turnId === key && hasQuote(row.text,raw.quote));
    return historic ? { ...raw, turnId: historic.turnId } : null;
}

function retainCardEvidence(row, source, sameCard) {
    const checked = cardEvidence(row, source);
    if (!checked || checked.turnId !== row.turnId) return null;
    if (row.turnId) return checked;
    return sameCardEvidence(source.profileFields?.[row.source], row.quote, row.sourceContext, sameCard) ? checked : null;
}

function mergeCardRows(previous, incoming, key, retain) {
    const updated = new Set(incoming.map(key));
    return [...previous.filter(row => !updated.has(key(row))).map(retain).filter(Boolean), ...incoming];
}

function hasBaselineReading(row) {
    return Number.isFinite(row.value) || Number.isFinite(row.rangeMin) && Number.isFinite(row.rangeMax) && row.rangeMin <= row.rangeMax;
}

function mergeBaselines(previous, incoming, retain) {
    const key = row => JSON.stringify([slotKey(row), row.owner, row.source]);
    const updated = new Set(incoming.map(key));
    const newReadings = new Set(incoming.filter(hasBaselineReading).map(key));
    // An accepted finite reading is still the baseline when a later partial
    // response supplies only a direction or separately grounded speed metadata.
    const kept = previous.map(retain).filter(row => row && (!updated.has(key(row))
        || hasBaselineReading(row) && !newReadings.has(key(row))));
    return [...kept, ...incoming];
}

function groundedBaseline(raw, source) {
    const proven = cardEvidence(raw, source);
    const original = source.profileFields?.[raw?.source] || array(source.historyRows).find(row => row.turnId === raw?.source)?.text;
    const directed = groundedRelationshipMetric(proven, original, source, {
        authored: source.requireMetricSubject === true && Object.hasOwn(source.profileFields || {}, raw?.source), bindings: source.bindings,
    });
    const row = groundRelationshipReading(directed);
    if (!row) return null;
    const speedSource = str(row.speedSource) || row.source;
    const speedEvidence = cardEvidence({ source: speedSource, quote: str(row.speedQuote) },source);
    return baseline({ ...row, worldArchived: false, value: authoredAccumulatorValue(row, original, source.historyRows),
        speedSource: speedEvidence ? speedSource : '', speedQuote: speedEvidence ? row.speedQuote : '',
        speedUp: speedEvidence ? row.speedUp : 1, speedDown: speedEvidence ? row.speedDown : 1, increments: array(row.increments).filter(item =>
        cardEvidence({ ...item, source: item?.source || row.source },source)) });
}

function retainBaseline(row, source, sameCard) {
    if (array(source.revokedWorldSources).includes(row.source)) return null;
    if (!row.source.startsWith('world:') || Object.hasOwn(source.profileFields || {}, row.source)) {
        return retainCardEvidence(row, source, sameCard) && groundedBaseline(row, source);
    }
    if (!hasBaselineReading(row) || row.turnId) return null;
    const catalog = source.knownWorldSources || {};
    if (Object.hasOwn(catalog, row.source)) {
        if (typeof catalog[row.source] !== 'string') return null;
        const checked = { ...source, profileFields: { ...source.profileFields, [row.source]: catalog[row.source] } };
        if (!retainCardEvidence(row, checked, sameCard)) return null;
        const valid = groundedBaseline(row, checked);
        return valid && { ...valid, worldArchived: true };
    }
    // Absent from this turn's activation conveys no information about whether
    // a known past reading was false or the author removed its evidence.
    return { ...row, worldArchived: true };
}

function authoredAccumulatorValue(row, original, history) {
    if (row.value != null || row.owner !== 'card' || row.field !== 'custom' || row.binding !== '攻略值'
        || typeof original !== 'string' || !/攻略值/u.test(original)
        || !/读取用户输入的\s*\(好感\+x\)\s*(?:或|和|、)\s*\(好感-x\)/u.test(original)
        || !Array.isArray(history)) return row.value;
    const seed = original.match(/攻略值\s*(?:的)?\s*(?:初始值|初始为)\s*(?:为|[:：])?\s*([+-]?\d+(?:\.\d+)?)/u);
    let total = seed ? Number(seed[1]) : 0;
    for (const message of history) {
        if (!message.isUser || typeof message.text !== 'string') continue;
        for (const command of message.text.normalize('NFKC').matchAll(/\(好感\s*([+-])\s*(\d+(?:\.\d+)?)\)/gu)) {
            total += Number(command[1] + command[2]);
        }
    }
    return Number.isFinite(total) ? total : row.value;
}

function groundedAuthorConditions(raw, source) {
    const quote = source.profileFields?.[raw?.source];
    return groundRelationshipFieldConditions(raw, quote, source, source.bindings, source.requireMetricSubject === true);
}

function storyGate(source) {
    return createPersonalityEvidenceGate({ targetText: source.bodyText,
        backgroundTexts: source.backgroundTexts || [], reservedEvidenceIds: source.reservedEvidenceIds || [] });
}

function storyEntries(report, source, player) {
    const incoming = [];
    const gate = storyGate(source);
    const collect = (items, record, clean) => {
        for (const data of array(items)) {
            if (!data || data.current === false || (record === 'effect' && data.kind === 'external')) continue;
            const raw = record === 'effect' ? groundRelationshipReading(
                groundedRelationshipMetric(data, source.bodyText, source, { story: true }), { story: true }) : data;
            if (!raw) continue;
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
    collect(report.facts,'fact',row => (row.key || row.id) !== relationshipContextKey && groundedRelationshipFact(row) ? tag(row) : null);
    collect(report.stages,'stage',row => {
        // A narrative observation may report a configured milestone. It cannot
        // declare a new author stage or turn a private feeling into a phase.
        const key = str(row.key || row.id), scope = str(row.scope);
        if (player.stageDefinitions.some(stage => stage.slot === key && stage.scope === scope
            && stage.effectiveAfter < turnOrder(source.turnId) && (stage.conditions.length || stage.exitConditions.length))) return null;
        const declared = [...player.stages, ...player.stageDefinitions]
            .find(stage => (stage.key || stage.slot) === key && stage.scope === scope && stage.value === row.value);
        return declared && currentStageEvidence(row) ? stageTag({ ...row, stageKind: declared.stageKind,
            declarationSource: declared.source }) : null;
    });
    const floor = turnOrder(source.turnId);
    const prior = projectCommitments(player.events.filter(row => row.record === 'commitment'
        && (row.order < floor || row.turnId === source.turnId)));
    const commitmentContext = { ...source, gate };
    incoming.push(...collectCommitmentEvents(report.commitments, commitmentContext, prior, raw => stamp({
        ...raw, source: 'story', sourceType: 'present', currentQuote: raw.currentQuote || raw.quote,
        turnId: source.turnId, order: source.order,
    })));
    return incoming;
}

function retainedStoryEntries(previous, incoming, source) {
    const gate = storyGate(source);
    function eventSlot(row) {
        if (row.record === 'effect') return slotKey(row);
        if (row.record !== 'commitment') return tagKey(row);
        const kind = ['progress', 'fulfill'].includes(row.kind) ? 'result' : row.kind;
        return JSON.stringify([row.commitmentId, row.promisor, row.recipient, kind]);
    }
    const sameProof = (row, next) => row.record === 'commitment'
        ? row.quote === next.quote && row.currentQuote === next.currentQuote : sameFloorEvidence(row, next);
    return previous.filter(row => {
        if (row.turnId !== source.turnId || row.authority === 'external') return true;
        return gate({ ...row, current: true }) && !incoming.some(next =>
            next.record === row.record && eventSlot(next) === eventSlot(row) && sameProof(row, next));
    });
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
        const sameCard = Boolean(player.cardKey && player.cardKey === str(source.cardKey));
        const retain = row => retainCardEvidence(row, source, sameCard);
        player.events = player.events.filter(row => retainContextEvidence(row, source));
        player.cardKey = str(source.cardKey);
        player.worldKey = str(source.worldKey);
        player.activeWorldSources = Object.keys(source.profileFields || {}).filter(key => key.startsWith('world:')
            && !array(source.revokedWorldSources).includes(key));
        player.actorNames = array(source.actorNames).map(str).filter(Boolean);
        player.playerNames = [...new Set([key,...array(source.playerNames).map(str).filter(Boolean)])];
        const previousStages = player.stageDefinitions;
        const stageKey = row => JSON.stringify([row.id, row.slot, row.scope]);
        const comparable = ({ effectiveAfter, sourceContext, stageKind, sourcePassage, sourceOffset, ...data }) => JSON.stringify(data);
        const stages = cleanRows(report.stageDefinitions, raw => {
            const proven = cardEvidence(raw,source);
            if (!proven || proven.turnId) return null;
            const qualified = groundedAuthorConditions(proven, source);
            if (!qualified) return null;
            const initial = cardEvidence({ source: raw.source, quote: str(raw.initialQuote) }, source);
            const def = stageDefinition({ ...qualified, stageKind: relationshipStageKind(qualified, source.profileFields?.[qualified.source]), effectiveAfter: -1,
                initialActive: raw.initialActive === true && currentStageEvidence(initial) });
            if (!def) return null;
            const same = previousStages.find(old => comparable(old) === comparable(def));
            def.effectiveAfter = same?.effectiveAfter ?? finite(source.order) ?? -1;
            return def;
        });
        player.stageDefinitions = mergeCardRows(previousStages, stages, stageKey, row => {
            const proof = retain(row);
            const initial = cardEvidence({ source: row.source, quote: row.initialQuote }, source);
            return proof && stageDefinition({ ...proof, stageKind: relationshipStageKind(proof, source.profileFields?.[proof.source]),
                initialActive: row.initialActive && currentStageEvidence(initial) });
        });
        player.cutoffTurnId = str(source.cutoffTurnId);
        player.activeBindings = Array.isArray(source.bindings) ? source.bindings.filter(item => str(item?.key)).map(relationshipBindingIdentity) : null;
        player.initializationHistory = array(source.historyRows).map(r => str(r?.turnId)).filter(Boolean);
        player.baselines = mergeBaselines(player.baselines.filter(row => row.owner !== 'external'),
            cleanRows(report.baselines, row => groundedBaseline(row,source)),
            row => retainBaseline(row, source, sameCard));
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
        for (const [name, clean] of [['facts',tag],['stages',stageTag],['rules',rule]]) {
            const key = name === 'rules' ? row => JSON.stringify([row.id,row.slot]) : tagKey;
            const incoming = cleanRows(report[name], raw => {
                if (name === 'facts' && (raw.key || raw.id) === relationshipContextKey) return null;
                const checked = cardEvidence(raw,source);
                const qualified = checked && (name === 'rules' ? groundedAuthorConditions(checked, source) : checked);
                if (!qualified || name === 'stages' && (checked.turnId || !currentStageEvidence(checked))
                    || name === 'facts' && !groundedRelationshipFact(checked)) return null;
                return clean({ ...qualified, authority: checked.turnId ? 'history' : 'card', phase: '', sourceId: checked.source,
                    ...(name === 'stages' ? { stageKind: relationshipStageKind(qualified, source.profileFields?.[qualified.source]) } : {}) });
            });
            player[name] = mergeCardRows(player[name], incoming, key, row => {
                if (row.key === relationshipContextKey) return retainContextEvidence(row, source) ? row : null;
                const checked = retain(row);
                return checked && (name !== 'stages' || !checked.turnId && currentStageEvidence(checked))
                    && (name !== 'facts' || groundedRelationshipFact(checked)) && clean(checked);
            });
        }
        const context = contextualTag(report, source);
        if (context) player.facts = [...player.facts.filter(row => row.key !== relationshipContextKey), context];
        return model;
    }
    let incoming = storyEntries(report, source, player);
    const context = contextualTag(report, source);
    if (context) incoming.push({ ...context, record: 'fact' });
    if (source.replaceObservation) {
        const oldEffects = player.events.filter(row => row.record === 'effect' && row.turnId === source.turnId && row.authority !== 'external');
        const newEffects = incoming.filter(row => row.record === 'effect');
        const merged = reconcileFloorEventIds(oldEffects, newEffects, slotKey);
        let effectIndex = 0;
        incoming = incoming.map(row => row.record === 'effect' ? merged[effectIndex++] : row);
        player.events = retainedStoryEntries(player.events, incoming, source);
    }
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
                if (row.key === relationshipContextKey && /^m\d+-s/u.test(row.basisSource)) {
                    const basis = mapTurn(row.basisSource);
                    if (!basis) return [];
                    row = { ...row, basisSource: basis };
                }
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

function hasGenericStart(ref) {
    return ref.field !== 'custom' && relationshipSubject(ref) === 'actor' && !ref.binding;
}

function defaultCell(ref, initialDefault = hasGenericStart(ref)) {
    const initial = initialDefault ? 0 : null;
    return { field: ref.field, scope: ref.scope || '', label: ref.label, binding: ref.binding || '',
        ...relationshipSubjectFields(ref),
        owner: 'generic', source: 'generic', sourceId: '', authority: 'generic', evidenceSource: '',
        value: initial, rawValue: initial, unanchoredChange: null, baseline: initial,
        openingValue: initial, openingRawValue: initial, initialDefault,
        rangeMin: null, rangeMax: null, scale: ref.field === 'custom' ? 'raw' : 'signed',
        direction: 0, speedUp: 1, speedDown: 1, trend: 0, pendingCount: 0, pendingEvidence: [], locked: false,
        min: null, max: null, increments: [], quote: '', reason: '', turnId: '', stage: '未知' };
}

function buildCell(rows) {
    // Independent annotations can provide speed and initial standing separately.
    // Two incompatible declarations of equal authority cannot decide a value.
    const authored = rows.filter(r => r.owner !== 'generic');
    const selected = authored.length ? authored : rows;
    const owners = new Set(selected.map(r => JSON.stringify([r.owner,r.scale,r.binding])));
    const hasReading = r => r.value !== null || r.rangeMin !== null && r.rangeMax !== null;
    const relevant = selected.filter(hasReading);
    const c = defaultCell(rows[0], owners.size === 1 && !authored.length && !relevant.length
        && hasGenericStart(rows[0]) && !selected.some(row => row.locked || row.scale !== 'signed'));
    if (owners.size > 1) return { ...c, owner: 'conflict', source: 'conflict', authority: 'conflict' };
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
    if (row.worldArchived) c.worldArchived = true;
    c.scale = row.scale; c.binding = row.binding; c.min = row.min; c.max = row.max;
    if (!c.initialDefault) {
        c.rawValue = known ? initial : null;
        c.baseline = c.value = signedRelationship(row.field,c.rawValue,c.scale);
        if (c.value !== null && valued.every(item => item.estimated)) c.estimated = true;
    }
    const dirs = new Set(selected.map(r => r.direction).filter(Boolean));
    c.direction = (c.initialDefault || c.value === null) && dirs.size === 1 ? [...dirs][0] : 0;
    for (const prop of ['speedUp','speedDown']) {
        const rates = new Set(rows.map(r => r[prop]).filter(k => k !== 1));
        c[prop] = rates.size === 1 ? [...rates][0] : 1;
    }
    c.locked = selected.some(r => r.locked);
    c.increments = selected.flatMap(r => r.worldArchived ? [] : r.increments).filter((inc, i, all) =>
        !all.some(other => other.id === inc.id && other.delta !== inc.delta) && all.findIndex(other => other.id === inc.id) === i);
    c.quote = row.quote; c.turnId = row.turnId;
    if (row.awareness) c.awareness = row.awareness;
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
    const declarations = p.baselines.filter(row => row.owner === 'external');
    const eligible = row => {
        if (!visible(row)) return false;
        if (row.declarationSource && p.activeWorldSources && !p.activeWorldSources.includes(row.declarationSource)) return false;
        if (row.kind === 'external' || row.authority === 'external') {
            const id = relationshipBindingIdentity(row);
            return p.activeBindings === null || p.activeBindings.includes(id) && declarations.some(binding =>
                relationshipBindingIdentity(binding) === id && binding.scope === row.scope
                && (!row.locator || row.locator === binding.locator)
                && (row.record !== 'effect' || binding.field === row.field && binding.scale === row.scale));
        }
        return !p.cutoffTurnId || row.order > turnOrder(p.cutoffTurnId);
    };
    const commitments = projectCommitments(p.events.filter(row => row.record === 'commitment' && visible(row)));
    const events = p.events.filter(row => row.record !== 'commitment' && eligible(row));
    const end = limit ? turnOrder(limit) - 1 : Number.MAX_SAFE_INTEGER;
    const stageDefinitions = p.stageDefinitions.filter(row => visible(row) && row.effectiveAfter <= end);
    const context = { actorNames: p.actorNames, playerNames: p.playerNames };
    let stageView;
    function refreshStages(completedFloor, stageEvaluationTurnId = '') {
        const effective = stageDefinitions.filter(row => row.effectiveAfter <= completedFloor);
        stageView = resolveRelationshipStages({ fields: [...cells.values()], facts: [...facts.values()].filter(row => row.key !== relationshipContextKey),
            stages: [...stages.values()], stageDefinitions: effective, stageState: stageView?.stageState, stageEvaluationTurnId },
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
            if (c.initialDefault) c.value = c.rawValue = c.baseline = c.openingValue = c.openingRawValue = null;
            c.owner = c.source = c.authority = 'external';
            c.binding = row.binding; c.sourceId = row.source; c.scale = row.scale || 'raw';
            c.initialDefault = false;
        }
        const before = c.value, beforeRaw = c.rawValue, priorDirection = c.direction, unanchoredBefore = c.unanchoredChange;
        if (!histories.has(id)) histories.set(id,{ pending: [], matters: new Map() });
        const h = histories.get(id);
        h.novelty = 1; h.used = [row.eventId];
        developRelationship(c,row,h);
        if (row.awareness) c.awareness = row.awareness;
        if (c.value !== before || row.kind === 'absolute' && Number.isFinite(c.value)) c.initialDefault = false;
        if (Number.isFinite(c.value) && (c.value !== before
            || row.kind === 'external' || row.kind === 'absolute' && row.estimated === false)) {
            c.estimated = c.owner === 'generic' && (row.kind !== 'absolute' || row.estimated);
        }
        c.pendingCount = h.pending.length;
        c.pendingEvidence = h.pending.map(({eventId,turnId,direction,quote,reason}) => ({eventId,turnId,direction,quote,reason}));
        c.quote = row.quote; c.reason = row.reason;
        c.turnId = row.turnId; c.evidenceSource = row.source;
        if (before !== c.value || beforeRaw !== c.rawValue || priorDirection !== c.direction || unanchoredBefore !== c.unanchoredChange) {
            changes.push({ field: c.field, label: c.label, scope: c.scope, binding: c.binding, ...relationshipSubjectFields(c),
                before, after: c.value, beforeRaw, afterRaw: c.rawValue, direction: before !== null && c.value !== null && c.value !== before ? Math.sign(c.value - before)
                    : row.direction || Math.sign((c.value ?? 0) - (before ?? 0)),
                unanchoredBefore, unanchoredAfter: c.unanchoredChange,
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
        if (stageDefinitions.length) refreshStages(order - 1, entries[0][0].turnId);
    }
    const visibleTurns = p.processedTurns.filter(turnId => visible({turnId}));
    const latestTurn = [...visibleTurns, options.currentTurnId || ''].filter(Boolean)
        .reduce((last, id) => !last || turnOrder(id) >= turnOrder(last) ? id : last, '');
    if (latestTurn) expireSceneFacts(turnOrder(latestTurn),latestTurn);
    if (stageDefinitions.length) refreshStages(end, latestTurn);
    for (const c of cells.values()) c.stage = c.initialDefault ? '未知' : relationshipStage(c.field,c.value);
    const relationshipContext = [...facts.values()].find(row => row.key === relationshipContextKey);
    return { playerKey, cardKey: p.cardKey, worldKey: p.worldKey, cutoffTurnId: p.cutoffTurnId, relationshipContext,
        fields: [...cells.values()], facts: [...facts.values()].filter(row => row.key !== relationshipContextKey),
        stages: stageView?.stages ?? [...stages.values()], rules: p.rules.filter(visible),
        stageDefinitions, stageState: stageView?.stageState ?? [],
        events, processedTurns: visibleTurns, changes, commitments };
}
