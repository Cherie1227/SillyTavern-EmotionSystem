const whitespace = /[\t\n\r ]/;

function skipWhitespace(source, cursor) {
    while (cursor < source.length && whitespace.test(source[cursor])) cursor++;
    return cursor;
}

function endOfString(source, start) {
    for (let cursor = start + 1; cursor < source.length; cursor++) {
        if (source[cursor] === '\\') cursor++;
        else if (source[cursor] === '"') return cursor + 1;
    }
    return -1;
}

function endOfValue(source, start) {
    const first = source[start];
    if (first === '"') return endOfString(source, start);
    if (first === '[' || first === '{') {
        const closers = [first === '[' ? ']' : '}'];
        for (let cursor = start + 1; cursor < source.length; cursor++) {
            const token = source[cursor];
            if (token === '"') {
                const end = endOfString(source, cursor);
                if (end < 0) return -1;
                cursor = end - 1;
            } else if (token === '[' || token === '{') {
                closers.push(token === '[' ? ']' : '}');
            } else if (token === ']' || token === '}') {
                if (closers.pop() !== token) return -1;
                if (!closers.length) return cursor + 1;
            }
        }
        return -1;
    }
    const primitive = /(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/y;
    primitive.lastIndex = start;
    return primitive.test(source) ? primitive.lastIndex : -1;
}

// Walk contiguous root members. JSON.parse still checks every captured value.
// This never fabricates a closing token or searches after the first broken member.
function readRootMembers(source, resolveRef) {
    const members = new Map();
    const duplicateKeys = new Set();
    const revive = resolveRef && ((field, value) => field === 'messageRef' ? resolveRef(value) : value);
    let cursor = skipWhitespace(source, 0);
    if (source[cursor++] !== '{') return { members, duplicateKeys };
    while (cursor < source.length) {
        cursor = skipWhitespace(source, cursor);
        if (source[cursor] !== '"') break;
        const keyEnd = endOfString(source, cursor);
        if (keyEnd < 0) break;
        let key;
        try {
            key = JSON.parse(source.slice(cursor, keyEnd));
        } catch {
            break;
        }
        if (members.has(key)) duplicateKeys.add(key);
        cursor = skipWhitespace(source, keyEnd);
        if (source[cursor++] !== ':') break;
        const valueStart = skipWhitespace(source, cursor);
        const valueEnd = endOfValue(source, valueStart);
        if (valueEnd < 0) break;
        cursor = skipWhitespace(source, valueEnd);
        const next = source[cursor];
        if (next !== ',' && next !== '}' && next !== undefined) break;
        // A length boundary immediately after a number could have removed digits.
        if (next === undefined && /^[-\d]/.test(source[valueStart])) break;
        try {
            members.set(key, JSON.parse(source.slice(valueStart, valueEnd), revive));
        } catch {
            break;
        }
        if (next !== ',') break;
        cursor++;
    }
    return { members, duplicateKeys };
}

export function stripJudgeResponseEnvelope(content, { truncated = false } = {}) {
    if (typeof content !== 'string') return { body: '', changed: false };
    const trimmed = content.trim();
    const prefix = /^以下是结果[：:]\s*/;
    let source = trimmed.replace(prefix, '');
    const fence = /^\x60{3}(?:json)?[\t \r\n]*([\s\S]*?)\s*\x60{3}$/i;
    const fenced = fence.exec(source);
    if (fenced) source = fenced[1].replace(prefix, '');
    else if (truncated) source = source.replace(/^\x60{3}(?:json)?[\t \r\n]*(?=\{)/i, '');
    const removedBlankLines = /^\s*\r?\n|\r?\n\s*$/.test(content);
    return { body: source, changed: source !== trimmed || removedBlankLines };
}

export function readJudgeJson(content, truncated, resolveRef) {
    if (typeof content !== 'string') return null;
    const { body: source, changed } = stripJudgeResponseEnvelope(content, { truncated });
    let complete = false;
    try {
        const parsed = JSON.parse(source);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
        complete = true;
    } catch {
        if (!truncated) return null;
    }
    if (!source.trimStart().startsWith('{')) return null;
    return { complete, changed, ...readRootMembers(source, resolveRef) };
}
