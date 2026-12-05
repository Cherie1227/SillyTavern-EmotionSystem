import { reduceEmotionAndRealtime } from './emotion-and-realtime.js';
import { reduceDesireTurn } from './desire/index.js';
import { reducePersonalityTurn } from './personality/index.js';

/** Preview one frame without submitting a chat snapshot or consuming the next-turn queue. */
export function calculateJudgementPreview({ frame, timing, sections, failedSections = [] }) {
    const projected = reduceEmotionAndRealtime(undefined, { participants: frame.roles, sections, timing });
    const characters = new Map(Object.entries(projected.characters));
    const storyMinute = projected.clock.source === 'none' ? null : projected.clock.end;
    const reply = frame.current?.at(-1);
    const issues = [...projected.diagnostics];
    for (const { characterId, modules } of frame.roles) {
        if (!modules.includes('desire') || failedSections.includes('desire')) continue;
        const rows = sections.desire?.characters?.filter(row => row.characterId === characterId) ?? [];
        if (!rows.length) continue;
        const character = characters.get(characterId) ?? {};
        const result = reduceDesireTurn(undefined, {
            characterId, current: frame.current, currentUserId: frame.currentUserId,
            desires: rows.flatMap(row => row.desires),
            inferredCandidates: rows.flatMap(row => row.inferredCandidates),
            emotionRoots: character.emotion?.roots,
            emotionEvents: projected.events,
        });
        if (result.state.desires.length) characters.set(characterId, {
            ...character, desire: result.state, pendingEmotionFeedback: result.queuedFeedback,
        });
    }
    for (const { characterId, modules } of frame.roles) {
        if (!modules.includes('personality') || failedSections.includes('personality')) continue;
        const rows = sections.personality?.characters?.filter(row => row.characterId === characterId) ?? [];
        const anchors = rows.flatMap(row => row.anchors ?? []);
        const observations = rows.flatMap(row => row.observations ?? []);
        if (!anchors.length && !observations.length) continue;
        const result = reducePersonalityTurn(undefined, {
            characterId, anchors, observations, storyMinute, deltaMinutes: projected.clock.delta,
            turnId: reply?.turnId ?? reply?.messageRef,
        });
        characters.set(characterId, { ...characters.get(characterId), personality: result.state });
        issues.push(...result.diagnostics);
    }
    return {
        calculation: characters.size ? {
            baseline: 'initial',
            storyMinute,
            characters: [...characters].map(([characterId, character]) => ({
                characterId, emotion: character.emotion, realtime: character.realtime,
                desire: character.desire, pendingEmotionFeedback: character.pendingEmotionFeedback,
                personality: character.personality,
            })),
        } : undefined,
        issues,
    };
}
