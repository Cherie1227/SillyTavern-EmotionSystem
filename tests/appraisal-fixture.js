import { APPRAISAL_FIELDS } from '../core/constants.js';

// Existing scenarios override only the fields their original assertions exercise.
export function appraisalJson(response) {
    const characters = response.characters.map(row => ({
        characterKind: 'card', stateEvidenceId: '', stateEvidenceQuote: '',
        padDelta: { P: 0, A: 0, D: 0 }, stressDelta: 0, fatigueDelta: 0,
        immediateEmotionUpdates: [], releaseUpdates: [], desireUpdates: [], driveUpdates: [], motivationUpdates: [],
        ...row,
        facts: (row.facts || []).map(fact => ({ subjectId: row.characterId, awareness: 'self', ...fact })),
        appraisal: { ...Object.fromEntries(APPRAISAL_FIELDS.map(field => [field, ''])), ...row.appraisal },
        emotionUpdates: (row.emotionUpdates || []).map((item, index) => ({ sequence: index + 1, elapsedMinutes: null, ...item })),
    }));
    return JSON.stringify({ ...response, characters });
}
