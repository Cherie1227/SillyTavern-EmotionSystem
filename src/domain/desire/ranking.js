import { p } from '../params/index.js';
import { atStrict, clamp } from '../primitives/index.js';
import { desireFamilyFor } from './emotion-links.js';

const rankedFacets = {
    approach: [['41', 'P-X-13'], ['32', 'P-X-14'], ['39', 'P-X-15']],
    power: [['35', 'P-X-16'], ['36', 'P-X-17'], ['31', 'P-X-18']],
    conflict: [],
    avoidance: [['36', 'P-X-19'], ['38', 'P-X-20']],
    dark: [['29', 'P-X-21']],
};
const allowed = new Set(['29', '31', '32', '35', '36', '38', '39', '41']);
const cap = p('P-X-12')[1];
for (const [family, rows] of Object.entries(rankedFacets)) {
    const codes = rows.map(([code]) => code);
    const total = rows.reduce((sum, [, parameter]) => sum + atStrict(p(parameter), 0.5), 0);
    if (total > cap || codes.some(code => !allowed.has(code)) || new Set(codes).size !== codes.length
        || (family === 'conflict' && codes.length) || (family === 'dark' && (codes.length !== 1 || codes[0] !== '29'))
        || (family !== 'dark' && codes.includes('29'))) throw new Error('B.16 人格排序权重表无效');
}

/** B.16 uses the previous committed current values solely for the next projection's order. */
export function rankWeightFor(personality, rootCategory) {
    let adjustment = 0;
    for (const [code, parameter] of rankedFacets[desireFamilyFor(rootCategory)] ?? []) {
        const facet = personality?.facets?.[code];
        if (!Number.isFinite(facet?.current) || facet.enabled === false || facet.scope === 'conditional') continue;
        adjustment += clamp((facet.current - 50) / 40, -1, 1) * atStrict(p(parameter), 0.5);
    }
    return 1 + clamp(adjustment, -cap, cap);
}
