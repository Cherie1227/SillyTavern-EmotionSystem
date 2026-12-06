import { p } from '../params/index.js';
import { atStrict, clamp } from '../primitives/index.js';

const personalityRows = [
    ['05', 'fear'], ['06', 'anxiety'], ['08', 'attraction'], ['13', 'anger', true],
    ['42', 'loneliness'], ['60', 'shame', true],
];

export function emotionBaselines(character, currentUserId, separated = false) {
    const relationBaselines = {};
    const personalityBaselines = {};
    const pair = character?.relationship;
    const relationshipRows = [['trust', 'fear'], ['resentment', 'anger'], ['tension', 'anger']];
    if (separated) relationshipRows.push(['attachment', 'loneliness']);
    for (const [field, root] of relationshipRows) {
        const value = pair?.fields?.[field];
        if (!currentUserId || pair?.targetId !== currentUserId || pair.unobservedFields?.includes(field)
            || !Number.isFinite(value)) continue;
        const k = field === 'trust' ? (100 - value) / 200 : value / 100;
        relationBaselines[root] = Math.max(relationBaselines[root] ?? 0, atStrict(p('P-X-10'), clamp(k, 0, 1)));
    }
    for (const [code, root, reverse] of personalityRows) {
        const facet = character?.personality?.facets?.[code];
        if (!facet || facet.level === null || facet.scope === 'conditional' || facet.enabled === false || !Number.isFinite(facet.current)) continue;
        const k = clamp(facet.current / 100, 0, 1);
        personalityBaselines[root] = atStrict(p('P-X-11'), reverse ? 1 - k : k);
    }
    return { relationBaselines, personalityBaselines };
}
