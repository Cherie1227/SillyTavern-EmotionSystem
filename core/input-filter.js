import { findLastIndex } from './array-search.js';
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
export function stripMachineBlocks(input) {
    const raw = String(input || '').replace(/&lt;(\/?(?:角色状态集|ANIMA_(?:Chat_History|Knowledge)_Container)(?:\s[^<>]*?)?)&gt;/giu, '<$1>');
    const tokens = /<(\/?)(角色状态集|ANIMA_(?:Chat_History|Knowledge)_Container)(?=[\s/>])[^>]*>|\[(\/|END_)?(ANIMA_(?:Chat_History|Knowledge)_Container)(_END)?\]|<\/?content(?=[\s/>])[^>]*>/giu;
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
            const at = findLastIndex(stack, open => open.tag === tag);
            if (at >= 0) stack.length = at;
        } else if (!match[0].endsWith('/>')) {
            stack.push({ tag, bracket: Boolean(match[4]) });
        }
        cursor = match.index + match[0].length;
    }
    return result + (stack.length ? '' : raw.slice(cursor));
}

export function filterJudgeText(rawText, { preprocessRules = [] } = {}) {
    const original = String(rawText || '').replace(/\r\n?/gu, '\n');
    const rules = normalizePreprocessRules(preprocessRules);
    let text = stripMachineBlocks(original)
        .replace(/<!--[\s\S]*?-->/gu, ' ')
        .replace(/<script(?:\s[^>]*)?>[\s\S]*?<\/script\s*>/giu, ' ')
        .replace(/<style(?:\s[^>]*)?>[\s\S]*?<\/style\s*>/giu, ' ');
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
        const regex = compileRule(rule, index);
        if (rule.mode === 'extract') {
            enabledExtractCount += 1;
            const matches = [...text.matchAll(regex)];
            report.matchCount = matches.length;
            report.matched = matches.length > 0;
            if (!matches.length) return;
            extractMatched = true;
            text = matches.map((match) => rule.format === 'tag'
                ? match.groups?.content ?? ''
                : match[1] ?? match[0]).join('\n\n');
        } else {
            const matches = [...text.matchAll(regex)];
            report.matchCount = matches.length;
            report.matched = matches.length > 0;
            if (matches.length) text = text.replace(regex, ' ');
        }
    });

    const filtered = normalizePlainText(text);
    return {
        text: filtered,
        report: {
            rules: ruleReports,
            extractMatched,
            enabledExtractCount,
            fallback: enabledExtractCount > 0 && !extractMatched,
            originalLength: original.length,
            filteredLength: filtered.length,
        },
    };
}
