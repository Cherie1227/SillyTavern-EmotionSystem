import { p } from '../params/index.js';

export const INJECTION_LIMIT_DEFAULTS = Object.freeze({
    desireTopN: p('P-INJ-04').value,
    injectionTotalChars: p('P-INJ-09'),
    injectionRoleChars: p('P-INJ-24'),
    injectionGuideChars: p('P-INJ-19'),
    injectionAuthorGameChars: p('P-INJ-18'),
});

export function injectionLimit(settings, key) {
    const value = settings?.[key];
    return Number.isSafeInteger(value) && value >= 0 ? value : INJECTION_LIMIT_DEFAULTS[key];
}
