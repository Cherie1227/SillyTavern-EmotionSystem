import { p } from '../params/index.js';

const descriptive = new Set(['54', '55']);
export const isDescriptiveFacet = code => descriptive.has(code);
export const isPersonalityLevel = value => Number.isInteger(value) && Math.abs(value) <= 5;

const positiveBands = [[50, 50], [51, 61], [62, 69], [70, 77], [78, 85], [86, 90]];

export function personalityScoreRange(level) {
    if (!isPersonalityLevel(level)) return null;
    const [lo, hi] = positiveBands[Math.abs(level)];
    return level < 0 ? [100 - hi, 100 - lo] : [lo, hi];
}

// Keep old nominal levels available to callers that use direction or descriptive
// levels. An exact observed baseline is never rounded before downstream use.
export function levelForPersonalityValue(value) {
    if (!Number.isInteger(value) || value < 0 || value > 100) return null;
    const distance = Math.min(5, Math.round(Math.abs(value - 50) / p('P-PER-14')));
    return distance === 0 ? 0 : Math.sign(value - 50) * distance;
}

export function readAnchorValue(row, version) {
    if ((version === 3 || version === 4) && row) {
        const level = row.level;
        if (isDescriptiveFacet(row.code)) {
            return row.value === undefined && (level == null || isPersonalityLevel(level))
                ? { level: level ?? null, readingVersion: version, precision: 'descriptive' } : null;
        }
        if (level == null && [-1, 1].includes(row.direction) && row.value === undefined) {
            return { level: null, direction: row.direction, readingVersion: version, precision: 'direction' };
        }
        const range = personalityScoreRange(level);
        if (!range || (row.direction !== undefined && row.direction !== Math.sign(level))) return null;
        if (row.value === undefined) return { level, range, readingVersion: version, precision: 'band' };
        const scoreQuote = typeof row.scoreQuote === 'string' ? row.scoreQuote.trim() : '';
        if (version !== 4 || !Number.isInteger(row.value) || row.value < range[0] || row.value > range[1]
            || typeof row.scoreReason !== 'string' || !row.scoreReason.trim() || !scoreQuote
            || typeof row.quote !== 'string' || !row.quote.includes(scoreQuote)) return null;
        return { level, range, value: row.value, scoreReason: row.scoreReason.trim(), scoreQuote, readingVersion: version, precision: 'estimate' };
    }
    if (version === 2 && row) {
        if (row.value !== undefined) {
            if (isDescriptiveFacet(row.code) || !Number.isInteger(row.value)) return null;
            const level = (row.value - 50) / p('P-PER-14');
            return isPersonalityLevel(level) && (row.level === undefined || row.level === level) ? { level } : null;
        }
        if (isPersonalityLevel(row.level)) return { level: row.level };
        if (row.level == null && row.code >= '01' && row.code <= '29' && [-1, 1].includes(row.direction)) {
            return { level: null, direction: row.direction };
        }
        return null;
    }
    if (isDescriptiveFacet(row?.code) || version !== 1) {
        if (version === 1 && row?.value !== undefined) return null;
        return isPersonalityLevel(row?.level) ? { level: row.level } : null;
    }
    const level = levelForPersonalityValue(row?.value);
    if (level === null || (row.level !== undefined && row.level !== level)) return null;
    return { level, value: row.value };
}

export function baselineForAnchor(code, level, value) {
    if (isDescriptiveFacet(code)) return null;
    if (value !== undefined) return value;
    return level === null ? 50 : 50 + p('P-PER-14') * level;
}
