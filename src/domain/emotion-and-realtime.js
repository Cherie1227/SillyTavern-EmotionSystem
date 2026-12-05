import { reduceEmotionTurn } from './emotion/index.js';
import { reduceRealtimeTurn } from './realtime/index.js';
import { resolveStoryClock } from './time/index.js';

function observationsFor(section, characterId) {
    return (section?.characters ?? []).filter(row => row.characterId === characterId);
}

/**
 * Apply the accepted emotion and realtime observations to a supplied pre-state.
 * Any second run from the same pre-state yields the same result.
 */
export function reduceEmotionAndRealtime(previous = {}, { participants, sections, timing }) {
    const clock = resolveStoryClock(previous.clock?.end ?? null, timing.absoluteText, {
        elapsedText: timing.elapsedText,
    });
    const deltaMinutes = clock.delta ?? 0;
    const storyMinute = clock.source === 'none' ? null : clock.end;
    const characters = new Map(Object.entries(previous.characters ?? {}));
    const events = [];
    const diagnostics = [];

    for (const { characterId, modules } of participants) {
        const existing = characters.get(characterId);
        const next = { ...existing };
        if (modules.includes('emotion')) {
            const observations = observationsFor(sections.emotion, characterId).flatMap(row => row.roots ?? []);
            if (existing?.emotion || observations.length) {
                const result = reduceEmotionTurn(existing?.emotion, {
                    characterId, observations, storyMinute, deltaMinutes,
                    consumedKeys: existing?.emotionEvidenceKeys,
                });
                next.emotion = result.state;
                next.emotionEvidenceKeys = result.consumedKeys;
                events.push(...result.events);
            }
        }
        if (modules.includes('state')) {
            const observations = observationsFor(sections.state, characterId)
                .filter(row => row.pad || row.motion != null || row.stressDelta || row.fatigueDelta);
            if (observations.length > 1) diagnostics.push({ characterId, code: 'duplicate-realtime-observation' });
            const [observation] = observations.length === 1 ? observations : [];
            if (existing?.realtime || observation) {
                next.realtime = reduceRealtimeTurn(existing?.realtime, { observation, deltaMinutes });
            }
        }
        if (next.emotion || next.realtime) characters.set(characterId, next);
    }

    return { clock, characters: Object.fromEntries(characters), events, diagnostics };
}
