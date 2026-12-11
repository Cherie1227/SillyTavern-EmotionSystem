import { readPrintedAuthorNumber } from '../domain/author-number.js';
import { authorCompoundSlots, authorStatusPanels, authorValueSlot, readAuthorCompoundValues } from '../input/author-template.js';
import { filterJudgeText } from '../input/filter.js';
import { exactEvidence, nonempty, uniqueSourceQuote } from './response-evidence.js';

const progressPattern = /(?:^|[｜|；;，,])\s*([\p{Script=Han}]{1,36}进度)\s*[:：]\s*((?:第\s*)?(\d+)\s*([天日轮次])\s*[/／]\s*(\d+)\s*\4)(?=$|[｜|；;，,])/gu;
const chineseOrdinals = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];

function resolveTitle(title, frame, role) {
    if (/\{\{\s*user\s*\}\}/iu.test(title) && !nonempty(frame.currentUserName)) return null;
    if (/\{\{\s*char\s*\}\}/iu.test(title) && !nonempty(role.name ?? role.characterName)) return null;
    return title.replace(/\{\{\s*(user|char)\s*\}\}/giu, (_, token) =>
        token.toLowerCase() === 'user' ? frame.currentUserName : role.name ?? role.characterName);
}

const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function stageReading(value, stages) {
    if (!stages.length) return null;
    const stageNames = [...stages].sort((a, b) => b.length - a.length).map(escapeRegex).join('|');
    const ending = '(?=$|[\\s（(｜|])';
    const stageWords = '(?:阶段\\s*([0-9一二三四五六七八九十]+)\\s*[:：]\\s*)?(' + stageNames + ')';
    const match = new RegExp('^【\\s*' + stageWords + '\\s*】' + ending, 'u').exec(value)
        ?? new RegExp('^' + stageWords + ending, 'u').exec(value);
    if (!match) return null;
    const stageNumber = stages.indexOf(match[2]) + 1;
    if (match[1] && Number(match[1]) !== stageNumber && chineseOrdinals[stageNumber - 1] !== match[1]) return null;
    return { name: match[2], number: stageNumber, literal: match[0] };
}

function evidenceFor(message, quote, sourceId, passageStart) {
    const start = message.text.indexOf(quote);
    if (passageStart === undefined && (start < 0 || message.text.indexOf(quote, start + 1) >= 0)) return null;
    const evidence = exactEvidence({ messageRef: message.messageRef, quote, passageStart }, {
        current: new Map([[message.messageRef, message]]),
        characterId: message.speakerId,
        report: () => null,
    });
    return evidence && { ...evidence, sourceId };
}

function cellEvidence(message, cell, value, sourceId, panel) {
    const format = new RegExp('^' + escapeRegex(cell.key) + '\\s*[:：]?\\s*' + escapeRegex(value), 'u');
    const printed = format.exec(cell.plainText)?.[0];
    if (!printed) return null;
    const unique = evidenceFor(message,printed,sourceId);
    if (unique) return unique;
    const pattern = new RegExp(escapeRegex(printed), 'gu');
    const block = panel?.plainText;
    const at = block ? message.text.indexOf(block) : -1;
    if (at >= 0 && message.text.indexOf(block,at + 1) < 0) {
        const inside = [...block.matchAll(pattern)];
        if (inside.length !== 1) return null;
        const [hit] = inside;
        const evidence = exactEvidence({ messageRef:message.messageRef, quote:hit[0], passageStart:at + hit.index }, {
            current:new Map([[message.messageRef,message]]), characterId:message.speakerId, report:() => null,
        });
        return evidence && { ...evidence,sourceId };
    }
    return null;
}

function readProgress(cell, tail, proposals, message, sourceId) {
    const matches = (proposals ?? []).filter(row => row?.parentKey === cell.key);
    const item = matches.length === 1 ? matches[0] : null;
    if (!item || !Array.isArray(item.children)) return null;
    if (item.exclusion && nonempty(item.exclusion.reason) && nonempty(item.exclusion.quote)
        && cell.value.includes(item.exclusion.quote) && !item.children.length) return [];
    const children = [];
    for (const child of item.children) {
        if (!child || ![child.key,child.rawText,child.quote,child.reason].every(nonempty)
            || child.key === cell.key || !tail.includes(child.quote) || !child.quote.includes(child.key)
            || item.children.filter(other => other?.key === child.key).length !== 1) continue;
        const offset = child.quote.indexOf(child.rawText, child.quote.indexOf(child.key) + child.key.length);
        if (offset < 0) continue;
        // Do not turn 12%, 12/20, or 120 into a different printed quantity.
        const at = tail.indexOf(child.quote) + offset;
        const next = tail[at + child.rawText.length];
        if (/[\d.％%/／]/u.test(tail[at - 1] ?? '') ||
            (next && (/[%％/／.]/u.test(next) || !/[\s\p{P}]/u.test(next)))) continue;
        const evidence = evidenceFor(message, child.quote, sourceId);
        if (evidence) children.push({ key:child.key, rawText:child.rawText, parentKey:cell.key, ...evidence });
    }
    return children.length ? children : null;
}

function stageRows(cell, stage, sourceId, message, panel, progress) {
    const evidence = cellEvidence(message, cell, stage.literal, sourceId, panel);
    if (!evidence) return [];
    const rows = [{ key: cell.key, stageName: stage.name, stageNumber: stage.number, ...evidence }];
    const rest = cell.value.slice(stage.literal.length);
    const children = readProgress(cell, rest, progress, message, sourceId);
    if (children?.length === 0) return rows;
    if (children) rows.push(...children);
    const annotation = /^\s*[（(]([^）)]*)[）)]/u.exec(rest);
    for (const reading of annotation?.[1].matchAll(progressPattern) ?? []) {
        const [, key, rawText, current, , target] = reading;
        if (!Number.isSafeInteger(Number(current)) || !Number.isSafeInteger(Number(target)) || Number(target) === 0) continue;
        const quote = reading[0].replace(/^[｜|；;，,]\s*/u, '');
        const basis = evidenceFor(message, quote, sourceId);
        if (basis && !rows.some(row => row.key === key)) rows.push({ key, rawText, parentKey: cell.key, ...basis });
    }
    return rows;
}

function resolvedRows(rendered, template, stages, sourceId, fields, message, progress) {
    const rows = [];
    for (const field of template.cells) {
        if (!field.structured) continue;
        const occurrences = rendered.cells.filter(cell => cell.key === field.key && cell.shape === field.shape);
        if (occurrences.length !== 1) continue;
        const [cell] = occurrences;
        const compound = fields.filter(item => item.cellKey === field.key);
        if (compound.length) {
            const layout = authorCompoundSlots(field.value);
            const evidence = layout && cellEvidence(message, cell, cell.value, sourceId, rendered);
            if (!evidence) continue;
            const values = readAuthorCompoundValues(cell.value, layout);
            for (const { key, slotIndex } of compound) {
                const amount = values[slotIndex];
                if (amount) rows.push({ key, rawText: amount.rawText, ...evidence,
                    ...(amount.changeQuote && { reportedDelta: amount.reportedDelta }) });
            }
            continue;
        }
        const definition = fields.find(item => item.key === field.key);
        const slot = authorValueSlot(field.value);
        if (!definition || slot?.kind !== definition.kind) continue;
        if (definition.kind === 'stage') {
            const stage = stageReading(cell.value, stages);
            if (stage) rows.push(...stageRows(cell, stage, sourceId, message, rendered, progress));
            continue;
        }
        if (definition.kind !== 'number') continue;
        const amount = readPrintedAuthorNumber(cell.value);
        if (!amount) continue;
        if (amount.denominator !== undefined && slot.denominator !== undefined && amount.denominator !== slot.denominator) continue;
        const evidence = cellEvidence(message, cell, amount.rawText + (amount.changeQuote ?? ''), sourceId, rendered);
        if (evidence) rows.push({ key: cell.key, rawText: amount.rawText,
            ...(amount.changeQuote && { reportedDelta: amount.reportedDelta }),
            ...(slot.percent && amount.denominator === undefined && { unit:'%' }), ...evidence });
    }
    return rows;
}

function liveStatusMarkup(markup) {
    const unquoted = markup
        .replace(/^ {0,3}(\x60{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[ \t]*$|(?![\s\S]))/gmu, '')
        .replace(/^[ \t]*>[^\n]*(?:\n|$)/gmu, '');
    const wrappers = /<(\/?)(blockquote|q|pre|code)\b[^>]*>/giu;
    const stack = [];
    const pieces = [];
    let cursor = 0;
    for (const match of unquoted.matchAll(wrappers)) {
        if (!stack.length) pieces.push(unquoted.slice(cursor, match.index));
        const tag = match[2].toLowerCase();
        if (match[1]) {
            const matching = stack.lastIndexOf(tag);
            if (matching >= 0) stack.length = matching;
        } else if (!match[0].endsWith('/>')) stack.push(tag);
        cursor = match.index + match[0].length;
    }
    if (!stack.length) pieces.push(unquoted.slice(cursor));
    return pieces.join('');
}

function currentOwner(quote, keyStart, ownerQuote, frame, role, message) {
    const name = role.name ?? role.characterName ?? message.speaker;
    const owner = nonempty(ownerQuote) && nonempty(name) && quote.includes(ownerQuote) && ownerQuote.includes(name);
    if (nonempty(ownerQuote) && !owner) return false;
    const prefix = quote.slice(0,keyStart).split(/[\n。；;\[【]/u).at(-1).trimEnd();
    const others = [frame.currentUserName, ...[...(frame.roles ?? []), ...(frame.knownTargets ?? [])]
        .filter(person => person.characterId !== role.characterId).map(person => person.name ?? person.characterName)].filter(nonempty);
    if (others.some(other => new RegExp(escapeRegex(other) + '(?:的)?$', 'u').test(prefix)
        && !new RegExp('(?:对|面向|towards?)\\s*' + escapeRegex(other) + '(?:的)?$', 'iu').test(prefix))) return false;
    return owner || frame.roles.length === 1;
}

/** Use semantic nominations for unfamiliar formats, with the same active
 * reply and rule authority as the template path. Only the printed value enters. */
function additionalReadings(frame, message, role, registration, activeText, nominations) {
    if (!Array.isArray(nominations) || !nominations.length) return [];
    const visible = filterJudgeText(activeText).text;
    const { stages = [], stageSources = [], metrics = [], templates = [] } = registration;
    return nominations.flatMap(item => {
        if (!item || ![item.key, item.rawText, item.quote, item.reason].every(nonempty)) return [];
        const sourceId = item.kind === 'stage' && stages.length ? stageSources[0]
            ?? templates.find(template => template.fields?.some(field => field.kind === 'stage'))?.sourceId
            : item.kind === 'number' ? metrics.find(metric => metric.key === item.key)?.sourceId
            ?? templates.find(template => template.fields?.some(field => field.kind === 'number' && field.key === item.key))?.sourceId : undefined;
        if (!sourceId) return [];
        const quote = uniqueSourceQuote(visible, item.quote);
        const at = quote?.indexOf(item.key) ?? -1;
        if (at < 0 || quote.lastIndexOf(item.key) !== at || !currentOwner(quote, at, item.ownerQuote, frame, role, message)) return [];
        const proofStart = message.text.indexOf(quote);
        if (proofStart < 0 || message.text.lastIndexOf(quote) !== proofStart) return [];
        const tail = quote.slice(at + item.key.length).replace(/^[ \t]*[:：=]?[ \t]*/u, '');
        const valueAt = quote.length - tail.length;
        const readEvidence = printed => evidenceFor(message, quote.slice(at, valueAt + printed.length), sourceId, proofStart + at);
        const complete = visible.slice(visible.indexOf(quote) + at + item.key.length).split('\n')[0]
            .replace(/^[ \t]*[:：=]?[ \t]*/u, '');
        if (item.kind === 'stage') {
            const stage = stageReading(complete.split(/[】\]]/u)[0], stages);
            if (!stage || stage.name !== item.rawText || !tail.startsWith(stage.literal)) return [];
            const evidence = readEvidence(stage.literal);
            return evidence ? [{ key: item.key, stageName: stage.name, stageNumber: stage.number, ...evidence }] : [];
        }
        const amount = readPrintedAuthorNumber(complete);
        const token = (amount?.rawText ?? '') + (amount?.changeQuote ?? '');
        if (!amount || amount.rawText !== item.rawText || !tail.startsWith(token)) return [];
        const evidence = readEvidence(token);
        return evidence ? [{ key: item.key, rawText: amount.rawText,
            ...(amount.changeQuote && { reportedDelta: amount.reportedDelta }), ...evidence }] : [];
    });
}

/** Read author-owned cells only from retained markup of the active role reply. */
export function readAuthorStatus(frame, { sources = [], activeText, seenFields, requirePlayerTitle = false, progress, readouts } = {}) {
    const message = frame.current?.at(-1);
    const characterId = message?.speakerId;
    if (!nonempty(activeText) || !nonempty(characterId) || message.isUser !== false
        || !nonempty(frame.currentUserId) || characterId === frame.currentUserId
        || !nonempty(message.messageRef) || !nonempty(message.text)) return [];
    const role = frame.roles?.find(row => row.characterId === characterId);
    const records = sources.filter(source => source?.characterId === characterId);
    if (!role || records.length !== 1) return [];
    const [registration] = records;
    const { templates = [], stages = [] } = registration;
    const visible = liveStatusMarkup(activeText);
    const renderedPanels = authorStatusPanels(visible,true);
    const byKey = new Map();
    for (const { sourceId, text, fields = [], panelFields } of templates) {
        if (!nonempty(sourceId) || !nonempty(text)) continue;
        for (const [index, panel] of authorStatusPanels(text).entries()) {
            const declared = panelFields === undefined ? fields : fields.filter(field => panelFields[index]?.includes(field.key));
            if (!declared.length) continue;
            const title = resolveTitle(panel.title, frame, role);
            if (requirePlayerTitle && (!nonempty(frame.currentUserName) || !title?.includes(frame.currentUserName))) continue;
            const candidates = renderedPanels.filter(rendered => rendered.title === title && rendered.classes === panel.classes);
            if (seenFields) for (const field of declared) {
                if (candidates.some(rendered => rendered.cells.some(cell => cell.key === (field.cellKey ?? field.key)))) seenFields.add(field.key);
            }
            if (candidates.length !== 1) continue;
            for (const row of resolvedRows(candidates[0], panel, stages, sourceId, declared, message, progress)) {
                if (!byKey.has(row.key)) byKey.set(row.key, new Map());
                byKey.get(row.key).set(row.evidenceId, row);
            }
        }
    }
    const alreadyReadStage = [...byKey.values()].some(values => [...values.values()].some(row => row.stageName));
    for (const row of requirePlayerTitle ? [] : additionalReadings(frame, message, role, registration, visible, readouts)) {
        if (byKey.has(row.key) || (row.stageName && alreadyReadStage)) continue;
        const candidates = readouts.filter(item => item?.key === row.key);
        seenFields?.add(row.key);
        if (candidates.length === 1) byKey.set(row.key, new Map([[row.evidenceId, row]]));
    }
    const readings = [...byKey.values()].filter(values => values.size === 1).map(values => [...values.values()][0]);
    if (!readings.length) return [];
    const stage = readings.filter(reading => reading.stageName);
    return [{
        characterId,
        ...(stage.length === 1 && { stageName: stage[0].stageName, stageNumber: stage[0].stageNumber }),
        readings,
    }];
}
