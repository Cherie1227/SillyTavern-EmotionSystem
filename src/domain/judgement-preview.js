import { settleTurn } from './turn.js';

export function projectTurnCalculation(state, baseline = 'committed') {
    const characters = Object.entries(state.characters).map(([characterId, character]) => ({
        characterId, emotion: character.emotion, realtime: character.realtime,
        desire: character.desire, pendingEmotionFeedback: character.pendingEmotionFeedback,
        personality: character.personality, relationship: character.relationship,
    }));
    return characters.length ? { baseline, storyMinute: state.storyMinute, characters } : undefined;
}

/** The preview uses the same reducers as a commit but never writes the work copy. */
export function calculateJudgementPreview(input) {
    const state = settleTurn(undefined, input);
    return { calculation: projectTurnCalculation(state, 'initial'), issues: state.diagnostics };
}
