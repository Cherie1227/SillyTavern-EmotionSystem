const text = value => typeof value === 'string' && value.length > 0;
const quoteBody = quote => quote.trim().replace(/[。！.!\s]+$/u, '');

/** Compare verified occurrences on the same axis, including a projected motion/attitude
 * with a shorter citation inside the original passage. */
export function sharesRelationshipEvidence(a, b) {
    if (!a || !b || a.field !== b.field) return false;
    if ((Array.isArray(a.sameValueEvidence) && a.sameValueEvidence.some(row => sharesRelationshipEvidence(row, b)))
        || (Array.isArray(b.sameValueEvidence) && b.sameValueEvidence.some(row => sharesRelationshipEvidence(a, row)))) return true;
    if ((Array.isArray(a.supportingEvidence) && a.supportingEvidence.some(row => sharesRelationshipEvidence(row, b)))
        || (Array.isArray(b.supportingEvidence) && b.supportingEvidence.some(row => sharesRelationshipEvidence(a, row)))) return true;
    if (text(a.evidenceId) && a.evidenceId === b.evidenceId) return true;
    if (text(a.messageRef) && a.messageRef === b.messageRef && Number.isSafeInteger(a.passageStart) && Number.isSafeInteger(a.passageEnd)
        && Number.isSafeInteger(b.passageStart) && Number.isSafeInteger(b.passageEnd)) {
        return a.passageStart < b.passageEnd && b.passageStart < a.passageEnd;
    }
    return text(a.quote) && text(b.quote) && (a.source === 'card' || b.source === 'card' || a.messageRef === b.messageRef)
        && quoteBody(a.quote) === quoteBody(b.quote)
        && (a.passageStart === undefined || b.passageStart === undefined || a.passageStart === b.passageStart);
}

export function isRelationshipChangeEvidence(effect) {
    return effect.explicitShift === true || Boolean(effect.proof?.reaction) || (text(effect.factKind) && !effect.factKind.startsWith('attitude:'));
}

// Each claim must still pass verification on its own. Corroboration within one
// claim is kept together so deleting its source cannot promote a dependent fact.
export function baselineClaims({ sameValueEvidence, ...first }) {
    return [first, ...(Array.isArray(sameValueEvidence) ? sameValueEvidence.filter(row =>
        row?.field === first.field && row.value === first.value) : [])];
}

export function combineBaselineClaims(claims) {
    const distinct = new Map();
    for (const row of claims) {
        const key = JSON.stringify([row.evidenceId, ...(row.supportingEvidence ?? []).map(f => f.evidenceId).sort()]);
        if (!distinct.has(key)) distinct.set(key, row);
    }
    const [first, ...rest] = distinct.values();
    return rest.length ? { ...first, sameValueEvidence: rest } : first;
}

export function baselineCitations(entry) {
    const citations = [];
    for (const { supportingEvidence, ...first } of baselineClaims(entry)) {
        for (const fact of [first, ...(supportingEvidence ?? [])]) {
            if (!citations.some(row => sharesRelationshipEvidence(row, fact))) citations.push(fact);
        }
    }
    return citations;
}
