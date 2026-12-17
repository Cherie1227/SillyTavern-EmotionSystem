import { baselineForAnchor } from './anchor-values.js';

// A missing anchor is an internal reference point for collecting observations.
// An evidenced reading at exactly the same value is a different input.
export function isDefaultReference(facet) {
    if (facet?.referenceOnly === true && facet.level === null) return true;
    const code = facet?.code;
    if (!/^(?:0[1-9]|[12]\d)$/u.test(code) || facet.baselineSource !== 'unknown'
        || facet.anchorEvidence || facet.precision === 'direction' || facet.scope === 'conditional') return false;
    const level = code === '13' ? 0 : 1;
    return facet.level === level && facet.baseline === baselineForAnchor(code,level);
}

// Never change stored state. Version 0 is also the behaviour of unmarked archive frames.
export function profileForEffects(profile, version) {
    if (version !== 1 || !profile?.facets) return profile;
    const facets = {};
    for (const [code, facet] of Object.entries(profile.facets)) {
        if (!isDefaultReference(facet)) { facets[code] = facet; continue; }
        // A genuine, settled change survives without the arbitrary starting bias.
        const delta = facet.current - facet.baseline;
        if (Number.isFinite(facet.current) && delta !== 0) {
            facets[code] = { ...facet, baseline:50, current:50+delta };
        }
    }
    return { ...profile, facets };
}
