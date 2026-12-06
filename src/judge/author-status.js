import { authorStatusPanels } from '../input/author-template.js';
import { exactEvidence, nonempty } from './response-evidence.js';

const rawNumber = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))(?:\s*[%％])?$/u;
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

function evidenceFor(message, quote, sourceId) {
    const start = message.text.indexOf(quote);
    if (start < 0 || message.text.indexOf(quote, start + 1) >= 0) return null;
    const evidence = exactEvidence({ messageRef: message.messageRef, quote }, {
        current: new Map([[message.messageRef, message]]),
        characterId: message.speakerId,
        report: () => null,
    });
    return evidence && { ...evidence, sourceId };
}

function stageRows(cell, stage, sourceId, message) {
    const evidence = evidenceFor(message, cell.key + ' ' + stage.literal, sourceId);
    if (!evidence) return [];
    const rows = [{ key: cell.key, stageName: stage.name, stageNumber: stage.number, ...evidence }];
    const rest = cell.value.slice(stage.literal.length);
    const annotation = /^\s*[（(]([^）)]*)[）)]/u.exec(rest);
    for (const reading of annotation?.[1].matchAll(progressPattern) ?? []) {
        const [, key, rawText, current, , target] = reading;
        if (!Number.isSafeInteger(Number(current)) || !Number.isSafeInteger(Number(target)) || Number(target) === 0) continue;
        const quote = reading[0].replace(/^[｜|；;，,]\s*/u, '');
        const basis = evidenceFor(message, quote, sourceId);
        if (basis) rows.push({ key, rawText, ...basis });
    }
    return rows;
}

function resolvedRows(rendered, template, stages, sourceId, fields, message) {
    const rows = [];
    for (const field of template.cells) {
        // The author provided a value slot for this label; fixed headings and examples are not readouts.
        if (!field.structured || !/\[[^\]]+\]|\{\{[^}]+\}\}/u.test(field.value)) continue;
        const definition = fields.find(item => item.key === field.key);
        if (!definition) continue;
        const occurrences = rendered.cells.filter(cell => cell.key === field.key && cell.shape === field.shape);
        if (occurrences.length !== 1) continue;
        const [cell] = occurrences;
        if (definition.kind === 'stage') {
            const stage = stageReading(cell.value, stages);
            if (stage) rows.push(...stageRows(cell, stage, sourceId, message));
            continue;
        }
        if (definition.kind !== 'number') continue;
        const amount = rawNumber.exec(cell.value);
        if (!amount || !Number.isFinite(Number(amount[1]))) continue;
        const evidence = evidenceFor(message, cell.key + ' ' + cell.value, sourceId);
        if (evidence) rows.push({ key: cell.key, rawText: cell.value, ...evidence });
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

/** Read author-owned cells only from retained markup of the active role reply. */
export function readAuthorStatus(frame, { sources = [], activeText } = {}) {
    const message = frame.current?.at(-1);
    const characterId = message?.speakerId;
    if (!nonempty(activeText) || !nonempty(characterId) || message.isUser !== false
        || !nonempty(frame.currentUserId) || characterId === frame.currentUserId
        || !nonempty(message.messageRef) || !nonempty(message.text)) return [];
    const role = frame.roles?.find(row => row.characterId === characterId);
    const records = sources.filter(source => source?.characterId === characterId);
    if (!role || records.length !== 1) return [];
    const [{ templates = [], stages = [] }] = records;
    const renderedPanels = authorStatusPanels(liveStatusMarkup(activeText));
    const byKey = new Map();
    for (const { sourceId, text, fields = [] } of templates) {
        if (!nonempty(sourceId) || !nonempty(text)) continue;
        for (const panel of authorStatusPanels(text)) {
            const title = resolveTitle(panel.title, frame, role);
            const candidates = renderedPanels.filter(rendered => rendered.title === title && rendered.classes === panel.classes);
            if (candidates.length !== 1) continue;
            for (const row of resolvedRows(candidates[0], panel, stages, sourceId, fields, message)) {
                if (!byKey.has(row.key)) byKey.set(row.key, new Map());
                byKey.get(row.key).set(row.evidenceId, row);
            }
        }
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
