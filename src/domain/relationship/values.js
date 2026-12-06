import { bandOf, UNIPOLAR_FIELDS } from '../bands/index.js';
import { p } from '../params/index.js';
import { relationshipPersonalityAnchor } from '../personality/index.js';
import { approach, atStrict, clamp, decay, EPS } from '../primitives/index.js';

export const RELATIONSHIP_FIELDS = Object.freeze(['liking', 'trust', 'respect', ...UNIPOLAR_FIELDS]);
export const CURRENT_RELATIONSHIP_INPUT_VERSION = 2;
export const NEUTRAL_RELATIONSHIP_FIELDS = Object.freeze(Object.fromEntries(RELATIONSHIP_FIELDS.map(field => [field, 0])));

export const validRelationshipValue = (field, value) => RELATIONSHIP_FIELDS.includes(field)
    && Number.isFinite(value) && value <= 100 && value >= (UNIPOLAR_FIELDS.includes(field) ? 0 : -100);

function stageBands(field) {
    if (!RELATIONSHIP_FIELDS.includes(field)) throw new RangeError('未知的关系字段');
    return p(UNIPOLAR_FIELDS.includes(field) ? 'P-REL-01b' : 'P-REL-01a');
}

export function validRelationshipStage(stage, position) {
    return Number.isInteger(stage) && stage >= 0 && stage <= 4
        && Number.isFinite(position) && position >= 0 && position <= 1;
}

export function initialRelationshipFields(stage, position) {
    if (!validRelationshipStage(stage, position)) throw new RangeError('关系建档需要有效的阶段与组内位置');
    return Object.fromEntries(RELATIONSHIP_FIELDS.map(field => [
        field, field === 'resentment' ? 0 : atStrict(stageBands(field)[stage], position),
    ]));
}

// Native field strength (0–4) and injection bands (1–5) have different boundaries.
export function relationshipStrengthBand(field, value) {
    return stageBands(field).slice(1).filter(([lower]) => value >= lower).length;
}

export function relationshipInjectionBand(field, value) {
    stageBands(field);
    return bandOf(UNIPOLAR_FIELDS.includes(field) ? 'unipolar' : 'bipolar', value, field);
}

export function limitRelationshipCrossing(field, before, after) {
    const start = relationshipStrengthBand(field, before);
    const end = relationshipStrengthBand(field, after);
    if (Math.abs(start - end) <= 1) return after;
    const bands = stageBands(field);
    if (end > start) return bands[start + 1][0];
    // The first crossed lower bound is a positive value included in the higher band.
    // The adjacent lower band starts immediately below it (one double-precision ULP).
    const boundary = bands[start][0];
    return boundary - 2 ** (Math.ceil(Math.log2(boundary)) - 53);
}

export function relationshipDecay({ field, value, stage, position, spanTier, deltaMinutes }) {
    if (spanTier !== 'epoch' || !Number.isFinite(deltaMinutes) || deltaMinutes <= 0) return value;
    const halfLifeMinutes = atStrict(p('P-REL-07')[stage], position) * 1440;
    const separation = atStrict(p('P-REL-09')[stage], position);
    const minimum = UNIPOLAR_FIELDS.includes(field) ? 0 : -100;
    const floor = field === 'resentment' ? 0 : clamp(separation, minimum, 100);
    return decay(value, floor, halfLifeMinutes, deltaMinutes, p('P-REL-08'));
}

export function relationshipNovelty({ hasPrevious, elapsedMinutes, strength }) {
    if (!hasPrevious) return 1;
    const bands = p('P-REL-06');
    if (!Number.isFinite(elapsedMinutes) || elapsedMinutes <= 180) return atStrict(bands.le180m, strength / 100);
    if (elapsedMinutes <= 4320) return atStrict(bands.le3d, strength / 100);
    if (elapsedMinutes <= 10080) return atStrict(bands.le7d, strength / 100);
    return bands.gt7d;
}

export function relationshipDelta({ field, grade, direction, value, novelty, speed, strength }) {
    const goal = direction > 0 ? 100 : UNIPOLAR_FIELDS.includes(field) ? 0 : -100;
    const room = Math.max(0, (goal - value) * direction);
    const k = strength / 100;
    const daily = grade === 'daily';
    const step = atStrict(daily ? p('P-REL-04').step : p('P-REL-02')[grade], k);
    const cap = atStrict(daily ? p('P-REL-04').maxDelta : p('P-REL-03')[grade], k);
    // Use the common approach primitive. With room as its cap the return is the uncapped event.
    const rawDelta = daily ? direction * Math.min(room, step)
        : approach(value, goal, step, speed, novelty, room, direction) - value;
    const magnitude = Math.min(cap, Math.abs(rawDelta));
    const noNoveltyDelta = daily || novelty === 1 ? magnitude
        : Math.abs(approach(value, goal, step, speed, 1, cap, direction) - value);
    return {
        delta: magnitude === 0 ? 0 : direction * magnitude, rawDelta, cap,
        suppressedByCap: Math.abs(rawDelta) > cap + EPS, suppressedByNovelty: noNoveltyDelta > magnitude + EPS,
    };
}

// Closed v2 B.10 whitelist. The sign in each column is for an increasing field.
const fieldFacets = {
    liking: [['11', '13', '14', '15', '25'], ['28']],
    trust: [['01', '02', '07', '13', '36', '42', '57', '59'], ['27', '43']],
    respect: [['04'], ['28']],
    attachment: [['07', '08', '39', '41', '42'], ['31', '43']],
    tension: [['43', '45'], []],
    resentment: [['45', '51'], ['13', '16']],
};
const globalFacets = [['10', '22', '24'], ['20', '26']];
const baselineWeight = atStrict(p('P-REL-05a'), 0.5);
const offsetWeight = atStrict(p('P-REL-05b'), 0.5);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;

function matchingProfiles(profiles, code, targetId, contextId) {
    const eligible = profiles.filter(profile => profile?.code === code && profile.baselineSource === 'card'
        && Number.isFinite(profile.baseline) && profile.baseline >= 0 && profile.baseline <= 100
        && nonempty(profile.evidenceId) && nonempty(profile.quote));
    const forTarget = eligible.filter(profile => nonempty(targetId) && profile.targetId === targetId);
    if (forTarget.length) return forTarget;
    return eligible.filter(profile => !nonempty(profile.targetId) && nonempty(contextId) && profile.contextId === contextId);
}

// Only the projection crosses the personality/relationship boundary (R-PER-09).
export function relationshipSpeedAnchors(facets = {}) {
    const anchors = {};
    for (const [code, facet] of Object.entries(facets)) {
        if (facet?.code !== code) continue;
        const anchor = relationshipPersonalityAnchor(facet);
        if (anchor) anchors[code] = anchor;
    }
    return anchors;
}

export function relationshipSpeed({ field, direction, anchors = {}, conditionalProfiles = [], targetId, contextId }) {
    const matchedProfiles = [];
    const contributingCodes = [];
    let total = 1;
    for (const [column, sign] of [[0, 1], [1, -1]]) {
        for (const code of [...fieldFacets[field][column], ...globalFacets[column]]) {
            const matches = matchingProfiles(conditionalProfiles, code, targetId, contextId);
            let anchor;
            if (matches.length) {
                if (matches.some(profile => profile.baseline !== matches[0].baseline)) continue;
                anchor = { baseline: matches[0].baseline, offset: 0 };
                for (const profile of matches) {
                    const { baseline, evidenceId, quote } = profile;
                    matchedProfiles.push({ code, baseline, evidenceId, quote,
                        ...(nonempty(profile.targetId) ? { targetId } : { contextId }) });
                }
            } else {
                anchor = anchors[code];
                if (!['core', 'general'].includes(anchor?.stability)) continue;
            }
            if (!anchor) continue;
            if (!Number.isFinite(anchor.baseline) || anchor.baseline < 0 || anchor.baseline > 100) continue;
            const bias = (anchor.baseline - 50) / 40;
            const limit = anchor.stability === 'general' ? p('P-PER-03a').general : 0;
            if (limit > 0 && !Number.isFinite(anchor.offset)) continue;
            const drift = limit > 0 ? clamp(anchor.offset / limit, -1, 1) : 0;
            const contribution = sign * direction * (baselineWeight * bias + offsetWeight * drift);
            if (contribution !== 0) contributingCodes.push(code);
            total += contribution;
        }
    }
    return { speed: clamp(total, ...p('P-REL-11')), matchedProfiles, contributingCodes };
}
