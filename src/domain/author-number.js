const digits = '[0-9０-９]';
const decimal = '(?:' + digits + '+(?:[.．]' + digits + '+)?|[.．]' + digits + '+)';
export const AUTHOR_NUMBER_VALUE = '[+＋\\-－−]?' + decimal;

// The scanner uses this unanchored pattern directly after a verified, registered key.
// Keep spacing horizontal so a missing value cannot consume the next row's number.
export const AUTHOR_NUMBER_TOKEN = AUTHOR_NUMBER_VALUE
    + '(?:[^\\S\\r\\n]*[/／][^\\S\\r\\n]*' + decimal + '|[^\\S\\r\\n]*[%％])?';

const whole = new RegExp('^' + AUTHOR_NUMBER_TOKEN + '$', 'u');
const bound = '(' + AUTHOR_NUMBER_VALUE + ')[^\\S\\r\\n]*[%％]?';
const interval = new RegExp('(?<![\\d０-９.．])' + bound + '[^\\S\\r\\n]*(?:[-－–—−~～]|至|到|\\.\\.)'
    + '[^\\S\\r\\n]*' + bound + '(?![\\d０-９.．])', 'gu');
const brackets = new RegExp('[\\[［][^\\S\\r\\n]*' + bound + '[^\\S\\r\\n]*[,，][^\\S\\r\\n]*'
    + bound + '[^\\S\\r\\n]*[\\]］]', 'gu');
const normalizeNumber = token => token.normalize('NFKC').replaceAll('−', '-');
const printed = new RegExp('^(' + AUTHOR_NUMBER_TOKEN + ')(?=$|[ \t（()），,】\\]。；;])', 'u');
const signedChange = new RegExp('^[ \t]*[（(][ \t]*([+＋\\-－−]' + decimal + ')(?=$|[ \t，,、)）%％])', 'u');

export function parseAuthorNumber(text) {
    if (typeof text !== 'string') return null;
    const token = text.trim();
    if (!whole.test(token)) return null;
    const normalized = normalizeNumber(token);
    const [amount, maximum] = normalized.split('/');
    const percent = amount.endsWith('%');
    const value = Number(percent ? amount.slice(0,-1) : amount);
    if (!Number.isFinite(value)) return null;
    if (maximum !== undefined) {
        const denominator = Number(maximum);
        return Number.isFinite(denominator) && denominator > 0 ? { value, denominator } : null;
    }
    return percent ? { value, unit:'%' } : { value };
}

/** In an interval, a delimiter and the sign of a bound have different roles. */
export function parseAuthorRange(text) {
    if (typeof text !== 'string') return null;
    const ranges = new Map();
    for (const match of [...text.matchAll(interval), ...text.matchAll(brackets)]) {
        const min = Number(normalizeNumber(match[1])), max = Number(normalizeNumber(match[2]));
        if (Number.isFinite(min) && Number.isFinite(max) && min < max) ranges.set(JSON.stringify([min, max]), { min, max });
    }
    return ranges.size === 1 ? ranges.values().next().value : null;
}

/** An annotation after a value can state the change on the same scale. */
export function readPrintedAuthorNumber(text) {
    if (typeof text !== 'string') return null;
    const value = text.trimStart();
    const [token] = printed.exec(value) ?? [];
    const amount = parseAuthorNumber(token);
    if (!amount) return null;
    const rest = value.slice(token.length);
    if (!rest.trim() || rest.trimStart().startsWith(']') || rest.trimStart().startsWith('】') || rest.trimStart().startsWith('。')) {
        return { ...amount, rawText: token };
    }
    const change = signedChange.exec(rest);
    if (!change) return null;
    return { ...amount, rawText: token, reportedDelta: Number(normalizeNumber(change[1])),
        changeQuote: change[0] };
}
