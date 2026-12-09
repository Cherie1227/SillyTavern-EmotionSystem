import { EMOTION_ROOT_IDS, emotionWeight, noisyOr } from '../emotion/index.js';
import { p } from '../params/index.js';
import { at, EPS } from '../primitives/index.js';

const emotionFamilies = {
    reward: ['joy', 'relief', 'pride', 'hope', 'attraction'],
    loss: ['sadness', 'disappointment', 'loneliness', 'resignation'],
    fear: ['fear', 'anxiety'],
    threat: ['anger', 'disgust', 'contempt', 'envy'],
    selfBlame: ['shame', 'guilt'],
};

const desireFamilies = {
    approach: ['亲近／融合', '情欲', '被认可', '被需要', '好奇／探知', 'giveTake'],
    power: ['支配／控制', '占有／排他', '保护'],
    conflict: ['报复／惩罚', '自我惩罚'],
    avoidance: ['逃避', '求证'],
    dark: ['施虐／以痛为乐'],
};

// E-LINK, v2 §5.6.1 and B.13.
const familyEffects = {
    reward: { approach: 1, power: 0, conflict: -1, avoidance: -1, dark: 0 },
    loss: { approach: -1, power: -1, conflict: -1, avoidance: 0, dark: 0 },
    fear: { approach: -1, power: 1, conflict: 0, avoidance: 1, dark: 0 },
    threat: { approach: -1, power: 1, conflict: 1, avoidance: 0, dark: 0 },
    selfBlame: { approach: -1, power: -1, conflict: -1, avoidance: 1, dark: 0 },
};

const overrides = [
    { rootId: 'attraction', desireFamily: 'conflict', effect: 0 },
    { rootId: 'pride', desireFamily: 'power', effect: 1 },
    { rootId: 'envy', desireFamily: 'avoidance', effect: 1 },
    { rootId: 'resignation', desireFamily: 'conflict', effect: -1 },
    { emotionFamily: 'loss', rootCategory: '逃避', effect: 1 },
    { emotionFamily: 'selfBlame', rootCategory: '求证', effect: -1 },
];

export const DESIRE_ROOT_CATEGORIES = Object.freeze(Object.values(desireFamilies).flat());

const familyByCategory = new Map(Object.entries(desireFamilies).flatMap(([family, categories]) => (
    categories.map(category => [category, family])
)));
const assignedRoots = Object.values(emotionFamilies).flat();
if (assignedRoots.length !== EMOTION_ROOT_IDS.length || !EMOTION_ROOT_IDS.every(rootId => assignedRoots.includes(rootId))) {
    throw new Error('E-LINK 情绪族必须覆盖全部情绪根且各根只能归入一族');
}
if (DESIRE_ROOT_CATEGORIES.length !== 14 || familyByCategory.size !== DESIRE_ROOT_CATEGORIES.length) {
    throw new Error('E-LINK 欲望族必须覆盖 14 个不同的欲望槽');
}
if (overrides.length > 15) throw new Error('E-LINK 最多允许 15 条例外');

const unfilled = [];
const linksByRoot = new Map(EMOTION_ROOT_IDS.map(rootId => [rootId, new Map()]));
for (const [emotionFamily, roots] of Object.entries(emotionFamilies)) {
    for (const [desireFamily, categories] of Object.entries(desireFamilies)) {
        const familyEffect = familyEffects[emotionFamily]?.[desireFamily];
        if (familyEffect == null) unfilled.push(`${emotionFamily} × ${desireFamily}`);
        for (const rootId of roots) {
            for (const rootCategory of categories) {
                const matches = overrides.filter(rule => (
                    (rule.rootId === rootId && rule.desireFamily === desireFamily)
                    || (rule.emotionFamily === emotionFamily && rule.rootCategory === rootCategory)
                ));
                const effect = matches[0]?.effect ?? familyEffect ?? 0;
                if (matches.some(rule => rule.effect !== effect)) {
                    throw new Error(`E-LINK ${rootId} × ${rootCategory} 例外冲突 ${JSON.stringify(matches)}`);
                }
                if (![-1, 0, 1].includes(effect) || (desireFamily === 'dark' && effect !== 0)) {
                    throw new Error(`E-LINK ${rootId} × ${rootCategory} 符号无效 ${effect}`);
                }
                linksByRoot.get(rootId).set(rootCategory, effect);
            }
        }
    }
}

export const UNFILLED_LINK_CELLS = Object.freeze(unfilled);
if (UNFILLED_LINK_CELLS.length) {
    console.warn('E-LINK 未填格按 0 处理', UNFILLED_LINK_CELLS);
}

const resistanceBand = p('P-DES-09');
const resistanceFactor = at(resistanceBand, 0.5);
if (!(0 < resistanceBand[0] && resistanceBand[0] < resistanceBand[1] && resistanceBand[1] < 1)
    || Math.abs(resistanceFactor - 0.5) > EPS) {
    throw new RangeError('P-DES-09 必须是 (0,1) 内以 0.5 为中点的非退化区间');
}

export function effectiveLink(rootId, rootCategory) {
    return linksByRoot.get(rootId)?.get(rootCategory) ?? 0;
}

export function desireFamilyFor(rootCategory) {
    return familyByCategory.get(rootCategory);
}

/** §7.5. Strength is the settled root value, with optional relevance specific to the pairing. */
export function activationFor(rootCategory, roots) {
    let push = 0;
    let strongestNegative = 0;
    for (const { rootId, strength, relevance, direction } of roots) {
        const effect = desireFamilyFor(rootCategory) === 'dark' ? 0 : direction ?? effectiveLink(rootId, rootCategory);
        if (effect === 0) continue;
        const weight = emotionWeight(strength, relevance ?? 1);
        if (effect > 0) push = Math.max(push, weight);
        else strongestNegative = Math.max(strongestNegative, weight);
    }
    const resist = resistanceFactor * strongestNegative;
    return { push, resist, activation: Math.max(0, push - resist) };
}

/** A named inference uses the portions of the settled roots attributable to its target. */
export function inferredActivationFor(desire, emotionRoots = {}, pairedEvents = []) {
    const roots = [];
    if (desire.target) {
        for (const { rootId, sources } of Object.values(emotionRoots)) {
            const matched = sources?.filter(source => source.targetId === desire.target
                || (desire.id && source.sourceId === desire.id && pairedEvents.some(event =>
                    event.phase === 'queuedFeedback' && event.rootId === rootId && event.sourceId === desire.id
                    && event.evidenceId === source.evidenceId)));
            if (matched?.length) roots.push({ rootId, strength: noisyOr(matched) });
        }
    }
    return activationFor(desire.rootCategory, roots);
}
