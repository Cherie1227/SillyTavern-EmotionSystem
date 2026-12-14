import { reduceEmotionTurn } from './emotion/index.js';
import { reduceRealtimeTurn } from './realtime/index.js';
import { resolveStoryClock } from './time/index.js';
import { profileForEffects } from './personality/effect-profile.js';
import { emotionBaselines } from './emotion/baselines.js';

function observationsFor(section, characterId) {
    return (section?.characters ?? []).filter(row => row.characterId === characterId);
}

/**
 * Apply the accepted emotion and realtime observations to a supplied pre-state.
 * Any second run from the same pre-state yields the same result.
 */
export function reduceEmotionAndRealtime(previous = {}, { participants, sections, timing, currentUserId, separatedActors = [],
    restored = new Map(), messageOrder = [], emotionVersion = () => 0, profileVersion = () => 0, loadEnabled }) {
    const clock = resolveStoryClock(previous.clock?.end ?? null, timing.absoluteText, timing);
    const deltaMinutes = clock.delta ?? 0;
    const storyMinute = clock.source === 'none' ? null : clock.end;
    const characters = new Map(Object.entries(previous.characters ?? {}));
    const events = [];
    const diagnostics = [];

    for (const { characterId, modules } of participants) {
        const existing = characters.get(characterId);
        const next = { ...existing };
        if (modules.includes('emotion') || existing?.emotion) {
            const observations = modules.includes('emotion') ? observationsFor(sections.emotion, characterId).flatMap(row => row.roots ?? []) : [];
            const queuedFeedback = (modules.includes('emotion') ? existing?.pendingEmotionFeedback ?? [] : []).map(item => ({
                rootId: item.rootId, [item.operation]: [item],
            }));
            const version = emotionVersion(characterId);
            const personality = profileForEffects(existing?.personality, profileVersion(characterId));
            const result = reduceEmotionTurn(existing?.emotion, {
                characterId, observations, storyMinute, deltaMinutes: restored.get(characterId)?.has('emotion') ? 0 : deltaMinutes,
                queuedFeedback, personality,
                emotionCalculationVersion: version, messageOrder,
                ...emotionBaselines({ ...existing, personality }, currentUserId, separatedActors.includes(characterId), version, characterId),
                consumedKeys: existing?.emotionEvidenceKeys,
            });
            next.emotion = result.state;
            next.emotionEvidenceKeys = result.consumedKeys;
            if (queuedFeedback.length) next.pendingEmotionFeedback = [];
            events.push(...result.events);
        }
        if (modules.includes('state') || existing?.realtime) {
            const observations = modules.includes('state') ? observationsFor(sections.state, characterId)
                .filter(row => row.pad || row.motion != null || row.stressDelta || row.fatigueDelta || row.recovery) : [];
            if (observations.length > 1) diagnostics.push({ characterId, code: 'duplicate-realtime-observation' });
            const [observation] = observations.length === 1 ? observations : [];
            next.realtime = reduceRealtimeTurn(existing?.realtime, { observation, recovery: observation?.recovery, loadEnabled,
                deltaMinutes: restored.get(characterId)?.has('state') ? 0 : deltaMinutes });
        }
        if (next.emotion || next.realtime) characters.set(characterId, next);
    }

    return { clock, characters: Object.fromEntries(characters), events, diagnostics };
}
