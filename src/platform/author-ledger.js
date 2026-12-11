import { authorCompoundSlots, authorStatusPanels, authorValueSlot } from '../input/author-template.js';
import { containsQuote, provedExclusion, validText } from '../judge/material-semantics.js';
import { RELATIONSHIP_FIELDS } from '../domain/relationship/values.js';
import { AUTHOR_NUMBER_TOKEN, parseAuthorNumber, parseAuthorRange } from '../domain/author-number.js';

const stageHeading = /(?:关系.*(?:阶段|进展|发展|进程)|(?:感情|情感|恋爱).*(?:发展|阶段|进阶)|阶段.*(?:感情|情感|恋爱))/u;
const stageOrdinal = '[一二三四五六七八九十\\d]+';
const numberedStage = new RegExp('^[ \\t]*(?:[-*]\\s+)?(?:[【\\[]\\s*)?(?:阶段\\s*(' + stageOrdinal + ')|第\\s*(' + stageOrdinal
    + ')\\s*阶段)\\s*[：:]\\s*([^】\\]\\r\\n]+?)(?:[】\\]]|[ \\t]*$)', 'gmu');
const chineseOrdinals = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const orderedNames = /^\s*【([^】\n]+(?:期|阶段))】\s*$/gmu;
const initialStageWords = /(?:起始|初始)(?:关系|感情|情感)?(?:阶段)?(?:设)?(?:为|是|[：:])\s*[「『“"【]?/gu;
const namedRelationTitle = /(?:对|与|和|跟|面向)\s*[^\n，。；：]+?\s*的\s*(?:关系|态度|感情|情感|恋爱)/u;
// These words identify relationship context in older untitled boards. Author-declared
// metrics in an explicitly scoped board or rule can use entirely original names.
const relationshipContext = /关系|情感|感情|攻略|好感|试探|亲密|信任|依恋|友情|爱情|羁绊|心动|恋爱|relationship|affection/iu;
// An unscoped board may list several people's meters. An embedded term in a
// label such as “林安爱情” does not establish that the card owner is 林安.
const startsWithRelationship = new RegExp('^(?:当前|目前|累计)?(?:' + relationshipContext.source + ')', 'iu');
const simpleKey = /^[^<>:{}\[\]\r\n\p{Cc}]+$/u;
const escapeRegex = value => value.replace(/[.*+?^$${}()|[\]\\]/g, '\\$&');

function validEntry(entry) {
    return entry && entry.enabled !== false && entry.disable !== true && entry.disabled !== true
        && typeof entry.content === 'string' && entry.content.trim();
}

export function isRecallMaterial(title, text, type) {
    return type === 'anima-history' || type === 'anima-knowledge'
        || /(?:ANIMA_(?:Chat_History|Knowledge)_Container|<\/?(?:recalledMemories|immediateHistory)\b)/iu.test(title + '\n' + text);
}

function collectEntries(card, linkedBooks) {
    const sources = [];
    function add(book, rows, embedded = false) {
        if (!rows || typeof rows !== 'object') return;
        for (const [index, entry] of Object.entries(rows)) {
            if (!validEntry(entry)) continue;
            const sourceId = JSON.stringify([embedded ? 'card' : 'worldbook', book, String(entry.id ?? entry.uid ?? index)]);
            const title = [entry.comment, entry.title, entry.name]
                .find(value => typeof value === 'string' && value.trim()) ?? '';
            if (isRecallMaterial(title, entry.content, entry.sourceType)) continue;
            sources.push({ sourceId, title, text: entry.content });
        }
    }
    const data = card.data ?? card;
    const embedded = data.character_book;
    add(card.avatar, embedded?.entries, true);
    for (const book of Array.isArray(linkedBooks) ? linkedBooks : []) {
        if (typeof book?.name === 'string' && book.name.trim()) add(book.name, book.entries);
    }
    for (const key of ['description', 'personality', 'scenario']) {
        if (typeof data[key] === 'string' && data[key].trim()) {
            sources.push({ sourceId: JSON.stringify(['card-field', card.avatar, key]), title: '', text: data[key] });
        }
    }
    return sources;
}

/** Share the exact source identity and boundaries used for deterministic verification. */
export function authorReviewMaterials(card, linkedBooks) {
    return collectEntries(card, linkedBooks).map(({ sourceId:id, title, text }) => ({ id, title, text }));
}

function interpretedPlan(source, row) {
    const proof = row?.plan;
    const material = [source.title, source.text].join('\n');
    if (provedExclusion(proof, material)) return null;
    if (!proof || !validText(proof.reason) || !containsQuote(material, proof.scopeQuote)
        || !containsQuote(source.text, proof.orderQuote) || !Array.isArray(proof.names) || !proof.names.length
        || !proof.names.every(name => validText(name) && name.trim() === name && containsQuote(proof.orderQuote, name))
        || new Set(proof.names).size !== proof.names.length) return undefined;
    let offset = 0;
    for (const name of proof.names) {
        const index = proof.orderQuote.indexOf(name, offset);
        if (index < 0) return undefined;
        offset = index + name.length;
    }
    return { stages:proof.names };
}

function interpretedOpening(source, stages, row) {
    const proof = row?.opening;
    const material = [source.title, source.text].join('\n');
    if (provedExclusion(proof, material)) return [];
    if (!proof || !validText(proof.reason) || !containsQuote(material, proof.scopeQuote)
        || !containsQuote(source.text, proof.quote) || !stages.includes(proof.name)
        || !containsQuote(proof.quote, proof.name)) return undefined;
    return [{ stage:proof.name, quote:proof.quote }];
}

function playerReference(currentUserName) {
    const names = ['\\{\\{\\s*user\\s*\\}\\}', 'user(?![a-z\\d_])', '当前玩家', '玩家', '当前用户', '用户'];
    if (typeof currentUserName === 'string' && currentUserName.trim()) names.push(escapeRegex(currentUserName.trim()));
    const target = '(?:' + names.join('|') + ')';
    return new RegExp('(?:对|与|和|跟|面向)\\s*' + target
        + '\\s*(?:的\\s*)?(?:(?:真实|当前|初始|相互|' + stageOrdinal + '阶段)\\s*)?(?:关系|态度|感情|情感|恋爱阶段)', 'iu');
}

/** An author rule must specify that its ordered stages concern the current player. */
function declarationOf(source, directedAtPlayer, scopedElsewhere) {
    if (!stageHeading.test(source.title)) return null;
    const titleNamesTarget = namedRelationTitle.test(source.title);
    if (scopedElsewhere(source.title) || (titleNamesTarget && !directedAtPlayer.test(source.title))) return null;
    const numbered = [...source.text.matchAll(numberedStage)];
    if (numbered.length) {
        const stages = [];
        for (const [, after, before, rawName] of numbered) {
            const rawOrdinal = after ?? before;
            const ordinal = /^\d+$/u.test(rawOrdinal) ? Number(rawOrdinal) : 1 + chineseOrdinals.indexOf(rawOrdinal);
            const name = rawName.trim();
            if (stages[ordinal - 1] === name) continue;
            if (!name || ordinal !== stages.length + 1 || stages.includes(name)) return { conflict: true };
            stages.push(name);
        }
        return { stages };
    }
    const names = [...new Set(Array.from(source.text.matchAll(orderedNames), ([, name]) => name.trim()))];
    return names.length ? { stages: names } : null;
}

/** Preserve the author's key and original declaration. A name by itself cannot own a native field. */
function interpretedMetrics(source, row) {
    const material = source.title + '\n' + source.text;
    return (row?.metrics ?? []).flatMap(metric => {
        if (!metric || !validText(metric.key) || metric.key.trim() !== metric.key || !simpleKey.test(metric.key)
            || !containsQuote(material, metric.definitionQuote) || !containsQuote(metric.definitionQuote, metric.key)
            || !validText(metric.reason)) return [];
        const { key, definitionQuote, reason, meaningQuote } = metric;
        const interpretable = containsQuote(definitionQuote, meaningQuote) && meaningQuote !== key
            && /\p{L}/u.test(meaningQuote.replaceAll(key,''));
        const field = interpretable && RELATIONSHIP_FIELDS.includes(metric.field) && metric.field !== 'resentment' ? metric.field : undefined;
        const range = metric.range;
        const interval = parseAuthorRange(range?.quote);
        const values = !interval && typeof range?.quote === 'string'
            ? [...range.quote.matchAll(/[+−-]?\d+(?:\.\d+)?/gu)].map(match => Number(match[0].replace('−','-'))) : [];
        const rangeMatches = interval ? interval.min === range.min && interval.max === range.max
            : values.length === 2 && values[0] === range?.min && values[1] === range?.max;
        const initial = metric.initial;
        const initialValue = parseAuthorNumber(initial?.rawText);
        const exactInitial = initialValue && containsQuote(material, initial.quote)
            && containsQuote(initial.quote, key) && [...initial.quote.matchAll(new RegExp(AUTHOR_NUMBER_TOKEN,'gu'))]
                .some(match => match[0].trim() === initial.rawText);
        return [{ key, definitionQuote, reason, sourceId: source.sourceId, ...(field && { field, meaningQuote }),
            ...(exactInitial && { initial: { rawText: initial.rawText, quote: initial.quote } }),
            ...(Number.isFinite(range?.min) && Number.isFinite(range?.max) && range.min < range.max
                && containsQuote(material, range.quote) && rangeMatches
                && { range: [range.min, range.max], rangeQuote: range.quote }) }];
    });
}

function initialsOf(text, stages) {
    return Array.from(text.matchAll(initialStageWords), match => {
        const prefix = text.slice(0, match.index).split(/[。？！；;\n]/u).at(-1);
        if (/假如|假设|如果|例如|举例|示例|并非|不以/u.test(prefix)) return null;
        const tail = text.slice(match.index + match[0].length);
        const names = stages.filter(name => tail.startsWith(name)
            && /^(?:$|[\s，,。；;、）)】\]」』”"!！?？])/u.test(tail.slice(name.length)));
        return names.length === 1 ? { stage: names[0], quote: match[0] + names[0] } : null;
    }).filter(Boolean);
}

function ownershipTest(playerName) {
    const target = ['\\{\\{\\s*user\\s*\\}\\}', '\\buser\\b', '玩家', '用户'];
    if (typeof playerName === 'string' && playerName.trim()) target.push(escapeRegex(playerName.trim()));
    const player = '(?:' + target.join('|') + ')';
    const playerIsSubject = new RegExp(player + '\\s*(?:对于?|看待)', 'iu');
    const namesPlayer = new RegExp('(?:对|与|和|跟|面向)\\s*' + player + '\\s*(?:的|之|关系|态度|感情|情感|好感)', 'iu');
    return title => playerIsSubject.test(title) || (!namesPlayer.test(title)
        && (namedRelationTitle.test(title) || /(?:^|[\s【(（])(?:对|面向)[^\s，。；：]+的/u.test(title)));
}

function declaredMetricNames(sources, scopedElsewhere) {
    const names = new Set();
    for (const { title, text } of sources) {
        if (scopedElsewhere(title) || !relationshipContext.test(title)) continue;
        for (const match of text.matchAll(/^[ \t-]*(?:name|key|字段名|指标名|键名|指标名称)\s*[:：]\s*([^\r\n]+)$/gimu)) {
            const name = match[1].trim().replace(/^['“"]|['”"]$/gu, '');
            if (simpleKey.test(name)) names.add(name);
        }
    }
    return names;
}

function declaredIntervals(source) {
    if (!relationshipContext.test(source.title)) return [];
    return source.text.split(/\r?\n/u).flatMap(line => {
        const heading = /^\s*(?:(?:#{1,6}|[-*])\s+)?([^（(：:\n]+?)\s*[（(]([^）)\n]+)[）)]\s*[:：]?\s*$/u.exec(line);
        if (!heading) return [];
        const [, key, rangeQuote] = heading;
        const range = parseAuthorRange(rangeQuote);
        return range && simpleKey.test(key) ? [{ key, sourceId:source.sourceId, definitionQuote:line.trim(),
            range:[range.min, range.max], rangeQuote }] : [];
    });
}

function compoundFields(cell, metrics) {
    const layout = authorCompoundSlots(cell.value);
    if (!layout) return [];
    const labels = cell.key.split(/[/／|｜、，,;；·]/u).map(label => label.trim());
    if (labels.length > 1 && labels.length !== layout.slots.length) return [];
    const bindings = layout.slots.map(({ label }, slotIndex) => {
        const name = labels.length === 1 ? '' : labels[slotIndex];
        const candidates = metrics.filter(metric => name
            ? label.includes(name) && metric.key.startsWith(name)
            : label.includes(metric.key));
        const metric = candidates.length === 1 ? candidates[0] : candidates.find(row => row.key === name);
        return metric && { key:metric.key, kind:'number', cellKey:cell.key, slotIndex };
    });
    return bindings.every(Boolean) && new Set(bindings.map(item => item.key)).size === bindings.length ? bindings : [];
}

function fieldsOf(source, stages, registered, scopedElsewhere, metrics) {
    const unique = new Map(), conflicts = new Set();
    const panels = authorStatusPanels(source.text);
    const panelFields = panels.map(panel => {
        const keys = [];
        if (scopedElsewhere(source.title) || scopedElsewhere(panel.title)) return keys;
        const scoped = relationshipContext.test(panel.title) || relationshipContext.test(source.title);
        for (const cell of panel.cells) {
            const { key } = cell;
            const slot = cell.structured && authorValueSlot(cell.value);
            if (!cell.structured || !simpleKey.test(key) || scopedElsewhere(key)) continue;
            if (!slot) {
                for (const field of compoundFields(cell, metrics)) {
                    if (unique.has(field.key)) conflicts.add(field.key);
                    else unique.set(field.key, field);
                    keys.push(field.key);
                }
                continue;
            }
            if (slot.kind === 'stage') {
                if (!stages?.length) continue;
            } else if (!(scoped || registered.has(key) || startsWithRelationship.test(key))) continue;
            if (unique.has(key)) conflicts.add(key);
            else unique.set(key, { key, kind: slot.kind });
            keys.push(key);
        }
        return keys;
    });
    const fields = [...unique.values()].filter(item => !conflicts.has(item.key));
    const needsPanelScope = panels.some((panel, i) => panel.cells.some(cell =>
        fields.some(field => (field.cellKey ?? field.key) === cell.key && !panelFields[i].includes(field.key))));
    // Keep the original registration and archive fingerprint when there is no
    // same-named cell in a different scope.
    return { fields, ...(needsPanelScope && { panelFields: panelFields.map(keys => keys.filter(key => !conflicts.has(key))) }) };
}

/**
 * Collect only sources bound to the owning character. Status markup and rules
 * are treated as data. Values come from the active reply, never the templates.
 */
export function collectAuthorLedgerSources(card, { linkedBooks = [], currentUserName, interpretations } = {}) {
    if (typeof card?.avatar !== 'string' || !card.avatar.trim()) return null;
    return registerAuthorMaterials(card.avatar, collectEntries(card, linkedBooks), currentUserName, interpretations);
}

export function registerAuthorMaterials(characterId, sources, currentUserName, interpretations) {
    const directedAtPlayer = playerReference(currentUserName);
    const scopedElsewhere = ownershipTest(currentUserName);
    const declarations = sources.flatMap(source => {
        if (scopedElsewhere(source.title)) return [];
        const semantic = interpretedPlan(source, interpretations?.get(source.sourceId));
        const declaration = semantic === undefined ? declarationOf(source, directedAtPlayer, scopedElsewhere) : semantic;
        return declaration ? [{ ...declaration, sourceId: source.sourceId, text: source.text }] : [];
    });
    const stageSets = new Map(declarations.filter(item => item.stages)
        .map(({ stages }) => [JSON.stringify(stages), stages]));
    const stageConflict = declarations.some(item => item.conflict) || stageSets.size > 1;
    const stages = stageConflict ? undefined : [...stageSets.values()][0];
    const templates = [];
    const seen = new Set();
    const registered = declaredMetricNames(sources, scopedElsewhere);
    const ownedSources = sources.filter(source => !scopedElsewhere(source.title));
    const interpreted = ownedSources.flatMap(source => interpretedMetrics(source, interpretations?.get(source.sourceId)));
    const declared = ownedSources.flatMap(declaredIntervals);
    const metricCandidates = [...interpreted, ...declared.filter(row => !interpreted.some(metric => metric.key === row.key))];
    const metrics = [...new Set(metricCandidates.map(row => row.key))].flatMap(key => {
        const matches = metricCandidates.filter(row => row.key === key);
        const definitions = new Set(matches.map(({ field, range, initial, definitionQuote }) =>
            JSON.stringify([field, range, initial, definitionQuote])));
        return definitions.size === 1 ? [matches[0]] : [];
    });
    for (const metric of metrics) registered.add(metric.key);
    for (const source of sources) {
        const { sourceId, text } = source;
        if (seen.has(text) || !(text.includes('[') || text.includes('{'))) continue;
        const registration = fieldsOf(source, stages, registered, scopedElsewhere, metrics);
        if (registration.fields.length) {
            seen.add(text);
            templates.push({ sourceId, text, ...registration });
        }
    }
    if (!templates.length && !stages && !stageConflict && !metrics.length) return null;

    const relevant = new Set([...declarations, ...templates.filter(template =>
        template.fields.some(field => field.kind === 'stage'))].map(source => source.sourceId));
    const initialSources = !stages ? [] : sources.flatMap(source => {
        const semantic = interpretedOpening(source, stages, interpretations?.get(source.sourceId));
        const rows = semantic ?? (relevant.has(source.sourceId) ? initialsOf(source.text, stages) : []);
        return rows.map(row => ({ ...row, sourceId:source.sourceId }));
    });
    const initials = new Set(initialSources.map(row => row.stage));
    return {
        characterId, templates, ...(stages && { stages,
            stageSources: declarations.filter(row => row.stages).map(row => row.sourceId) }),
        ...(metrics.length && { metrics }),
        ...(stageConflict && { stageConflict: true }),
        ...(initials.size === 1 && { initialStage: initialSources[0].stage, initialStageSource: initialSources[0] }),
    };
}
