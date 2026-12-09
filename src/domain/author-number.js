const digits = '[0-9０-９]';
const decimal = '(?:' + digits + '+(?:[.．]' + digits + '+)?|[.．]' + digits + '+)';

// The scanner uses this unanchored pattern directly after a verified, registered key.
// Keep spacing horizontal so a missing value cannot consume the next row's number.
export const AUTHOR_NUMBER_TOKEN = '[+＋\\-－]?' + decimal
    + '(?:[^\\S\\r\\n]*[/／][^\\S\\r\\n]*' + decimal + '|[^\\S\\r\\n]*[%％])?';

const whole = new RegExp('^' + AUTHOR_NUMBER_TOKEN + '$', 'u');
const printed = new RegExp('^(' + AUTHOR_NUMBER_TOKEN + ')(?=$|[ \t（()），,】\\]。；;])', 'u');
const signedChange = new RegExp('^[ \t]*[（(][ \t]*([+＋\\-－]' + decimal + ')(?=$|[ \t，,、)）%％])', 'u');

export function parseAuthorNumber(text) {
    if (typeof text !== 'string') return null;
    const token = text.trim();
    if (!whole.test(token)) return null;
    const normalized = token.normalize('NFKC');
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
    return { ...amount, rawText: token, reportedDelta: Number(change[1].normalize('NFKC')),
        changeQuote: change[0] };
}
