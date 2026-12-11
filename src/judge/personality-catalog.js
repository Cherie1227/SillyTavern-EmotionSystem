import { PERSONALITY_LABELS } from '../domain/personality-labels.js';
import { PERSONALITY_CRITERIA } from './personality-criteria.js';

// Supplemental reading and the ordinary judge must use exactly the same criterion.
export const PERSONALITY_CATALOG = Object.freeze(Object.fromEntries(
    Object.entries(PERSONALITY_CRITERIA).map(([code, criterion]) => [code, PERSONALITY_LABELS[code] + ' · ' + criterion])
));
