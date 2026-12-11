import { filterJudgeText } from './filter.js';
import { AUTHOR_NUMBER_VALUE, readPrintedAuthorNumber } from '../domain/author-number.js';

const panelPattern = /<details\b([^>]*)>\s*<summary\b[^>]*>([\s\S]*?)<\/summary\s*>([\s\S]*?)<\/details\s*>/giu;
const cellPattern = /<(span|label|strong|b)\b([^>]*)>([^<>]+)<\/\1\s*>\s*<(span|strong|b|output)\b([^>]*)>([\s\S]*?)<\/\4\s*>/giu;
const flatBlock = /<([\p{L}][\p{L}\d_.:-]*)(?=[\s>])([^<>]*)>([^<>]*)<\/\1\s*>/giu;
const keyValueLine = /^\s*(?:[-*•]\s+)?([^\s:：<>][^:：<>\r\n]*?)\s*[:：]\s*(\S.*?)\s*$/u;
const leadingSlot = /^\s*(?:\[([^\[\]]+)\]|\{\{([^{}]+)\}\}|\{([^{}]+)\})/u;
const annotationLabel = /解释|说明|原因|理由|备注|描写|描述|\b(?:explain\w*|explanation|reason|comment|description|note)s?\b/iu;

function stageAnnotations(tail) {
    while (tail) {
        // A trailing author's note is prose. A mismatched closing bracket
        // there does not change the type of the preceding stage slot.
        if (/^[（(].*[)）\]]$/u.test(tail)) return true;
        const slot = leadingSlot.exec(tail);
        if (!slot || !annotationLabel.test(slot[1] ?? slot[2] ?? slot[3])) return false;
        tail = tail.slice(slot[0].length).trim();
    }
    return true;
}

/** Read the author's declared value slot, keeping its numeric scale separate from its name. */
export function authorValueSlot(value) {
    const match = leadingSlot.exec(value);
    if (!match) return null;
    const label = (match[1] ?? match[2] ?? match[3]).trim();
    const tail = value.slice(match[0].length).trim();
    if (/阶段|\bstage\b/iu.test(label) && !/[与和及、／/]|\band\b/iu.test(label)
        && stageAnnotations(tail)) return { kind: 'stage' };
    const scale = /^(?:([%％])|[/／]\s*(\d+(?:\.\d+)?))?$/u.exec(tail);
    if (!scale) return null;
    // A numeric suffix declares a measure even when the author's slot has an original name.
    if (scale[1]) return { kind: 'number', percent: true };
    if (scale[2]) {
        const denominator = Number(scale[2]);
        return Number.isFinite(denominator) && denominator > 0 ? { kind: 'number', denominator } : null;
    }
    return /数值|读数|数字|分数|点数|当前值|百分比|值$|\b(?:number|value|score|points?)\b/iu.test(label)
        ? { kind: 'number' } : null;
}

const placeholder = /\[([^\[\]]+)\]|\{\{([^{}]+)\}\}|\{([^{}]+)\}/gu;
const separatorMark = /^([%％]|[/／]\s*\d+(?:\.\d+)?)?\s*([/／|｜、，,;；·])$/u;
const escape = value => value.replace(/[.*+?^$\{\}()|[\]\\]/g, '\\$&');

/** Identify separate numeric slots only when the template actually declares them. */
export function authorCompoundSlots(value) {
    const tokens = [...value.matchAll(placeholder)];
    if (tokens.length < 2 || value.slice(0, tokens[0].index).trim()) return null;
    const slots = [], separators = [];
    for (const [index, token] of tokens.entries()) {
        const end = token.index + token[0].length;
        const next = tokens[index + 1];
        const tail = value.slice(end, next?.index).trim();
        const delimiter = next ? separatorMark.exec(tail) : null;
        if (next && !delimiter) return null;
        const slot = authorValueSlot(token[0] + (next ? delimiter[1] ?? '' : tail));
        if (slot?.kind !== 'number') return null;
        slots.push({ ...slot, label: (token[1] ?? token[2] ?? token[3]).trim() });
        if (delimiter) separators.push(delimiter[2]);
    }
    return { slots, separators };
}

export function readAuthorCompoundValues(value, { slots, separators }) {
    const parts = slots.map((slot, index) => {
        const suffix = slot.percent ? '\\s*[%％]' : slot.denominator === undefined ? ''
            : '\\s*[/／]\\s*' + AUTHOR_NUMBER_VALUE;
        const separator = index < separators.length ? '\\s*' + escape(separators[index]) + '\\s*' : '';
        return '(' + AUTHOR_NUMBER_VALUE + suffix + '(?:\\s*[（(][^)）\\r\\n]*[)）])?)' + separator;
    });
    const matched = new RegExp('^\\s*' + parts.join('') + '\\s*$', 'u').exec(value);
    if (!matched) return [];
    return matched.slice(1).map((text, index) => {
        const amount = readPrintedAuthorNumber(text);
        const slot = slots[index];
        return amount && (slot.denominator === undefined || slot.denominator === amount.denominator) ? amount : null;
    });
}

function classes(attributes) {
    const match = /(?:^|\s)class\s*=\s*(?:"([^"]*)"|'([^']*)'|([^"'\s=<>]+))/iu.exec(attributes);
    return (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim().split(/\s+/u).sort().join(' ');
}

function plain(html) {
    if (!/[<>&\t\r\n\u00a0]|\{\{| {2}/u.test(html)) return html.trim();
    return filterJudgeText(html).text;
}

function lineCell(line, includeEvidence) {
    const pair = keyValueLine.exec(line);
    if (!pair) return null;
    return { key: plain(pair[1]), value: plain(pair[2]), structured: true, shape: 'key-value',
        ...(includeEvidence && { plainText: plain(line.trim().replace(/^[-*•]\s+/u, '')) }) };
}

function linePanels(content, includeEvidence) {
    const panels = [];
    let previous = '', cells = [], heading = '', lines = [];
    function finish() {
        if (cells.length) panels.push({ title: heading, classes: 'plain-lines', cells,
            ...(includeEvidence && { plainText: plain(lines.join('\n')) }) });
        cells = [];
        lines = [];
    }
    for (const line of content.split(/\r?\n/u)) {
        const cell = lineCell(line, includeEvidence);
        if (cell) {
            if (!cells.length) {
                const title = /^(?:【(.+)】|\[([^\]]+)\]|#{1,6}\s+(.+)|([^:：]+)[:：])$/u.exec(previous);
                heading = title?.slice(1).find(Boolean)?.trim() ?? '';
                if (heading) lines.push(previous);
            }
            cells.push(cell);
            lines.push(line);
        } else finish();
        previous = line.trim();
    }
    finish();
    return panels;
}

export function authorStatusPanels(markup, includeEvidence = false) {
    const panels = [];
    const outsideDetails = markup.replace(panelPattern, (block, attributes, summary, body) => {
        const cells = [...body.matchAll(cellPattern)].map(([cell, labelTag, labelAttributes, label, valueTag, valueAttributes, value]) => ({
            key: plain(label), value: plain(value),
            ...(includeEvidence && { plainText: plain(cell) }),
            shape: [labelTag.toLowerCase(), classes(labelAttributes), valueTag.toLowerCase(), classes(valueAttributes)].join('|'),
            structured: true,
        }));
        if (!cells.length && !/<[^>]+>/u.test(body)) {
            cells.push(...body.split(/\r?\n/u).map(line => lineCell(line, includeEvidence)).filter(Boolean));
        }
        if (cells.length) panels.push({ title: plain(summary), classes: classes(attributes), cells,
            ...(includeEvidence && { plainText: plain(block) }) });
        return '\n';
    });
    const outsideBlocks = outsideDetails.replace(flatBlock, (block, rawTag, attributes, body) => {
        const tag = rawTag.toLowerCase();
        const cells = body.split(/\r?\n/u).map(line => lineCell(line, includeEvidence)).filter(Boolean);
        if (cells.length && !/^(?:blockquote|q|pre|code|script|style|summary|span|label|strong|b|output)$/u.test(tag)) {
            panels.push({ title: tag, classes: 'tag:' + tag + '|' + classes(attributes), cells,
                ...(includeEvidence && { plainText: plain(block) }) });
        }
        return '\n';
    });
    panels.push(...linePanels(outsideBlocks, includeEvidence));
    return panels;
}
