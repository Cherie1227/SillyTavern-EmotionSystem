import { reduceEmotionAndRealtime } from './emotion-and-realtime.js';
import { reduceDesireTurn } from './desire/index.js';
import { reducePersonalityTurn } from './personality/index.js';
import { reduceRelationshipTurn } from './relationship/index.js';
import { hasRelationshipContext } from './relationship/context.js';

function matchEventContext(effect, profiles) {
    const matches = new Set();
    for (const { contextId } of profiles) {
        if (hasRelationshipContext(effect.quote, contextId)) {
            matches.add(contextId);
        }
    }
    return matches.size === 1 ? { ...effect, contextId: [...matches][0] } : effect;
}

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
        if (!modules.includes('relationship') || failedSections.includes('relationship')
            || !frame.currentUserId || characterId === frame.currentUserId) continue;
        const rows = (sections.relationship?.characters ?? []).filter(row =>
            row.characterId === characterId && row.targetId === frame.currentUserId);
        if (!rows.length) continue;
        const initialization = rows.find(row => row.initialization)?.initialization;
        const effects = rows.flatMap(row => row.effects ?? []);
        if (!initialization && !effects.length) continue;
        const usePersonality = modules.includes('personality') && !failedSections.includes('personality');
        const anchors = usePersonality ? (sections.personality?.characters ?? [])
            .filter(row => row.characterId === characterId).flatMap(row => row.anchors ?? []) : [];
        // At creation, use the personality baseline before this floor's votes.
        const personality = usePersonality ? reducePersonalityTurn(undefined, { characterId, anchors }).state : null;
        const conditionalProfiles = personality?.relationshipProfiles ?? [];
        const result = reduceRelationshipTurn(undefined, {
            characterId, currentUserId: frame.currentUserId, targetId: frame.currentUserId,
            initialization, effects: effects.map(effect => matchEventContext(effect, conditionalProfiles)),
            facets: personality?.facets, conditionalProfiles, turnId: reply?.turnId ?? reply?.messageRef,
            storyMinute, deltaMinutes: projected.clock.delta, spanTier: projected.clock.tier,
        });
        if (result.fields) {
            characters.set(characterId, { ...characters.get(characterId), relationship: {
                targetId: frame.currentUserId, fields: result.fields, stage: result.state.stage,
                position: result.state.position, changes: result.changes,
            } });
        }
        issues.push(...result.diagnostics.map(issue => ({ ...issue, code: issue.code ?? issue.reason, section: 'relationship' })));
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
                personality: character.personality, relationship: character.relationship,
            })),
        } : undefined,
        issues,
    };
}
