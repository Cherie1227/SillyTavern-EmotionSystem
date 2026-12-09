const BASIC_ENTITIES = Object.freeze({
    amp: '&',
    apos: "'",
    gt: '>',
    hellip: '…',
    ldquo: '“',
    lsquo: '‘',
    lt: '<',
    mdash: '—',
    nbsp: ' ',
    ndash: '–',
    quot: '"',
    rdquo: '”',
    rsquo: '’',
});

export function normalizePreprocessRules(value) {
    if (!Array.isArray(value)) return [];
    return value.map((rule, index) => ({
        id: String(rule?.id || `rule-${index + 1}`).slice(0, 120),
        mode: rule?.mode === 'extract' ? 'extract' : 'exclude',
        // Missing format means a rule saved by an earlier build: keep it as regex.
        format: rule?.format === 'tag' ? 'tag' : 'regex',
        pattern: String(rule?.pattern || '').trim(),
        enabled: rule?.enabled !== false,
    }));
}

function splitPattern(pattern) {
    if (!pattern.startsWith('/')) return { source: pattern, flags: 'gs' };
    const delimiter = pattern.lastIndexOf('/');
    if (delimiter <= 0) throw new Error('应写成 /正则/flags，或直接填写不带斜杠的正则。');
    return {
        source: pattern.slice(1, delimiter),
        flags: pattern.slice(delimiter + 1),
    };
}

function tagPattern(pattern) {
    const names = pattern.split(/[\s,，、]+/u).map((name) => name.trim()).filter(Boolean);
    if (!names.length) throw new Error('标签名不能为空。');
    if (names.length > 20) throw new Error('每条规则最多填写 20 个标签名。');
    for (const name of names) {
        if (name.length > 80 || !/^[\p{L}\p{N}_.:-]+$/u.test(name)) {
            throw new Error(`“${name.slice(0, 80)}”不是有效标签名；只保留名称，不要填写尖括号。`);
        }
    }
    const alternatives = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('|');
    return `<(?<tag>${alternatives})(?:\\s[^>]*)?>(?<content>[\\s\\S]*?)<\\/\\k<tag>\\s*>`;
}

function compileRule(rule, index) {
    const label = `第 ${index + 1} 条规则（${rule.id}）`;
    const kind = rule.format === 'tag' ? '标签名' : '正则';
    if (!rule.pattern) throw new Error(`${label}还没有填写${kind}。`);
    if (rule.pattern.length > 2000) throw new Error(`${label}超过 2000 字符，请缩短后再使用。`);
    try {
        if (rule.format === 'tag') return new RegExp(tagPattern(rule.pattern), 'gius');
        const { source, flags } = splitPattern(rule.pattern);
        if (!source) throw new Error('正则内容不能为空。');
        return new RegExp(source, flags.includes('g') ? flags : `${flags}g`);
    } catch (error) {
        throw new Error(`${label}${kind}无效：${error.message}`);
    }
}

export function validatePreprocessRules(value) {
    const rules = normalizePreprocessRules(value);
    rules.forEach((rule, index) => {
        if (rule.enabled) compileRule(rule, index);
    });
    return rules;
}

function decodeEntities(value) {
    return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/giu, (entity, code) => {
        const normalized = String(code).toLowerCase();
        if (normalized.startsWith('#x')) {
            const point = Number.parseInt(normalized.slice(2), 16);
            return Number.isFinite(point) && point >= 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
        }
        if (normalized.startsWith('#')) {
            const point = Number.parseInt(normalized.slice(1), 10);
            return Number.isFinite(point) && point >= 0 && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
        }
        return BASIC_ENTITIES[normalized] ?? entity;
    });
}

function normalizePlainText(value) {
    return decodeEntities(value)
        .replace(/<br\s*\/?\s*>/giu, '\n')
        .replace(/<\/(?:p|div|section|article|li|h[1-6])\s*>/giu, '\n')
        .replace(/<[^>]+>/gu, ' ')
        .replace(/[\t \u00a0]+/gu, ' ')
        .replace(/ *\n */gu, '\n')
        .replace(/\n{3,}/gu, '\n\n')
        .trim();
}

// Machine envelopes are excluded before user extraction rules can strip their origin.
export function stripMachineBlocks(input, { excludeVariableUpdates = false } = {}) {
    const names = '角色状态集|recalledMemories|immediateHistory|ANIMA_(?:Chat_History|Knowledge)_Container' + (excludeVariableUpdates ? '|updatevariable' : '');
    const encoded = new RegExp(`&lt;(/?(?:${names})(?:\\s[^<>]*?)?)&gt;`, 'giu');
    const raw = String(input || '').replace(encoded, '<$1>');
    const tokens = new RegExp(
        `<(/?)(${names})(?=[\\s/>])[^>]*>|\\[(/|END_)?(ANIMA_(?:Chat_History|Knowledge)_Container)(_END)?\\]|</?content(?=[\\s/>])[^>]*>`,
        'giu',
    );
    const stack = [];
    let result = '', cursor = 0;
    for (const match of raw.matchAll(tokens)) {
        const tag = (match[2] || match[4] || '').toLowerCase();
        if (!tag) {
            // An unclosed Anima dump inside a content envelope ends at that envelope.
            if (stack[0]?.bracket && /^<\/content/i.test(match[0])) {
                stack.length = 0;
                cursor = match.index;
            }
            continue;
        }
        if (!stack.length) result += raw.slice(cursor, match.index) + ' ';
        if (match[1] || match[3] || match[5]) {
            for (let at = stack.length - 1; at >= 0; at--) {
                if (stack[at].tag !== tag) continue;
                stack.length = at;
                break;
            }
        } else if (!match[0].endsWith('/>')) {
            stack.push({ tag, bracket: Boolean(match[4]) });
        }
        cursor = match.index + match[0].length;
    }
    return result + (stack.length ? '' : raw.slice(cursor));
}

const NON_PROSE = /<!--[\s\S]*?(?:-->|$)|<(script|style)(?=[\s>])[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/giu;
const CLOCK_COMMENT = /^<!--\s*SDC-start\s*\|[\s\S]*?-->$/u;
const READ_MACRO_HEAD = /^\s*get(?:global)?var\s*::/iu;
const UNRESOLVED_READ = /^\s*\{\{\s*get(?:global)?var\s*::/iu;
const WRITE_MACRO_HEAD = /^\s*(?:(?:set|add|inc|dec|delete|flush)(?:global)?var|set(?:global)?var(?:key|index))(?=\s|::|$)/iu;
const WRITE_SHORT_MACRO_HEAD = /^\s*[.$][\p{L}\p{N}_.-]+\s*(?:\+\+|--|\+=|-=|\|\|=|\?\?=|=(?!=))/u;

function* macroExpressions(text) {
    const macros = [];
    for (const token of text.matchAll(/<!--[\s\S]*?-->|\{\{|\}\}/gu)) {
        if (token[0].startsWith('<!--')) {
            const parent = macros.at(-1);
            if (parent) parent.pureChildren = false;
            continue;
        }
        if (token[0] === '{{') {
            const parent = macros.at(-1);
            if (parent) parent.headEnd ??= token.index;
            macros.push({ start: token.index, pureChildren: true, containsWrite: false });
            continue;
        }
        const macro = macros.pop();
        if (!macro) continue;
        const head = text.slice(macro.start + 2, macro.headEnd ?? token.index);
        const reading = READ_MACRO_HEAD.test(head);
        const pure = reading && macro.pureChildren;
        const writing = macro.containsWrite || WRITE_MACRO_HEAD.test(head) || WRITE_SHORT_MACRO_HEAD.test(head);
        const parent = macros.at(-1);
        if (parent) {
            parent.pureChildren &&= pure;
            parent.containsWrite ||= writing;
            continue;
        }
        yield { start: macro.start, end: token.index + token[0].length, reading, pure, writing };
    }
}

function replaceMacros(text, replacement) {
    const pieces = [];
    let cursor = 0;
    for (const macro of macroExpressions(text)) {
        const value = replacement(macro);
        if (value === undefined) continue;
        pieces.push(text.slice(cursor, macro.start), value);
        cursor = macro.end;
    }
    pieces.push(text.slice(cursor));
    return pieces.join('');
}

function processMacros(text, expandReadMacro) {
    let unresolvedReadMacros = 0;
    const prose = replaceMacros(text, ({ start, end, reading, pure, writing }) => {
        if (!writing && !reading) return undefined;
        let expanded;
        if (pure && !writing && typeof expandReadMacro === 'function') {
            const expression = text.slice(start, end);
            try {
                // Hand the complete expression to the existing read-only resolver once.
                // Nested macros have only been checked for read-only syntax here.
                const value = expandReadMacro(expression);
                if (typeof value === 'string' && value !== expression && !UNRESOLVED_READ.test(value)) {
                    expanded = value;
                } else if (typeof value === 'boolean' || Number.isFinite(value)) {
                    expanded = String(value);
                }
            } catch {
                // Failed or unavailable reads use the same empty input.
            }
        }
        if (reading && expanded === undefined) unresolvedReadMacros++;
        if (expanded?.includes('{{')) {
            // A variable value may itself contain macro-like text. Never evaluate it.
            return replaceMacros(expanded, macro => macro.writing ? '' : undefined);
        }
        return expanded ?? '';
    });
    return { text: prose, unresolvedReadMacros };
}

function stripNonProse(text, includeClockBody) {
    const markers = [];
    let removed = 0;
    const prose = text.replace(NON_PROSE, (markup, _tag, offset) => {
        if (includeClockBody && CLOCK_COMMENT.test(markup)) {
            markers.push({ index: offset - removed, markup });
        }
        removed += markup.length - 1;
        return ' ';
    });
    return { text: prose, markers };
}

function projectRanges(text, markers, ranges, separator = '') {
    const projected = [];
    let length = 0;
    const parts = ranges.map(([start, end], i) => {
        if (i) length += separator.length;
        for (const marker of markers) {
            if (marker.index >= start && marker.index < end) {
                projected.push({ ...marker, index: length + marker.index - start });
            }
        }
        length += end - start;
        return text.slice(start, end);
    });
    return { text: parts.join(separator), markers: projected };
}

function normalizeClockText(text, markers) {
    // Protect retained markers while normalizing the same formatting as the model text.
    const decoded = decodeEntities(text);
    let prefix = '\uE000clock';
    while (decoded.includes(prefix)) prefix += '\uE000';
    let cursor = 0;
    const parts = markers.map((marker, i) => {
        const piece = text.slice(cursor, marker.index) + ` ${prefix}${i}\uE001 `;
        cursor = marker.index + 1;
        return piece;
    });
    parts.push(text.slice(cursor));
    return normalizePlainText(parts.join('')).replace(new RegExp(prefix + '(\\d+)\uE001', 'gu'),
        (_, index) => markers[Number(index)].markup);
}

export function filterJudgeText(rawText, {
    preprocessRules = [],
    expandReadMacro,
    excludeVariableUpdates = true,
    includeClockBody = false,
    includeAuthorMarkup = false,
} = {}) {
    const original = String(rawText || '').replace(/\r\n?/gu, '\n');
    const rules = normalizePreprocessRules(preprocessRules);
    const machineOptions = { excludeVariableUpdates };
    let text = stripMachineBlocks(original, machineOptions);
    // Script and comment contents never reach the resolver. Preserve original
    // clock markers until the final shared preprocessing projection below.
    text = text.replace(NON_PROSE, markup => includeClockBody && CLOCK_COMMENT.test(markup) ? markup : ' ');
    const expanded = processMacros(text, expandReadMacro);
    let markers;
    ({ text, markers } = stripNonProse(stripMachineBlocks(expanded.text, machineOptions), includeClockBody));
    const ruleReports = [];
    let extractMatched = false;
    let enabledExtractCount = 0;

    rules.forEach((rule, index) => {
        const report = {
            id: rule.id,
            mode: rule.mode,
            format: rule.format,
            pattern: rule.pattern,
            enabled: rule.enabled,
            matched: false,
            matchCount: 0,
        };
        ruleReports.push(report);
        if (!rule.enabled) return;
        let regex = compileRule(rule, index);
        if (rule.mode === 'extract' && markers.length && !regex.hasIndices) {
            regex = new RegExp(regex.source, regex.flags + 'd');
        }
        if (rule.mode === 'extract') {
            enabledExtractCount += 1;
            const matches = [...text.matchAll(regex)];
            report.matchCount = matches.length;
            report.matched = matches.length > 0;
            if (!matches.length) return;
            extractMatched = true;
            if (markers.length) {
                const ranges = matches.map(match => rule.format === 'tag'
                    ? match.indices.groups.content
                    : match.indices[1] ?? match.indices[0]);
                ({ text, markers } = projectRanges(text, markers, ranges, '\n\n'));
            } else {
                text = matches.map((match) => rule.format === 'tag'
                    ? match.groups?.content ?? ''
                    : match[1] ?? match[0]).join('\n\n');
            }
        } else {
            const matches = [...text.matchAll(regex)];
            report.matchCount = matches.length;
            report.matched = matches.length > 0;
            if (!matches.length) return;
            if (markers.length) {
                let cursor = 0;
                const ranges = matches.map(match => {
                    const range = [cursor, match.index];
                    cursor = match.index + match[0].length;
                    return range;
                });
                ranges.push([cursor, text.length]);
                ({ text, markers } = projectRanges(text, markers, ranges, ' '));
            } else {
                text = text.replace(regex, ' ');
            }
        }
    });

    const filtered = normalizePlainText(text);
    const privateSpans = [];
    for (const match of text.matchAll(/<(private_inner|inner_thought|inner|内心独白|心声)\s*>([\s\S]*?)<\/\1>/giu)) {
        const inner = normalizePlainText(match[2]);
        if (!inner) continue;
        const end = normalizePlainText(text.slice(0, match.index + match[0].length)).length;
        const start = end - inner.length;
        if (filtered.slice(start,end) === inner) privateSpans.push({ start,end });
    }
    return {
        text: filtered,
        ...(privateSpans.length && { privateSpans }),
        ...(includeAuthorMarkup ? { authorMarkup: text } : {}),
        ...(includeClockBody ? { clockBody: markers.length ? normalizeClockText(text, markers) : filtered } : {}),
        report: {
            unresolvedReadMacros: expanded.unresolvedReadMacros,
            rules: ruleReports,
            extractMatched,
            enabledExtractCount,
            fallback: enabledExtractCount > 0 && !extractMatched,
            originalLength: original.length,
            filteredLength: filtered.length,
        },
    };
}
