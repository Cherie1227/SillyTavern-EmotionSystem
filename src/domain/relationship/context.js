/** Match an explicitly named setting in an attested card or event sentence. */
export function hasRelationshipContext(sentence, name) {
    if (typeof sentence !== 'string' || typeof name !== 'string' || !name.trim() || name !== name.trim()) return false;
    const parts = sentence.split('在' + name);
    return parts.length === 2 && !/(?:不|没|并非|如果|假如)$/u.test(parts[0])
        && /^(?:时|中|里|期间|现场|[，,])/u.test(parts[1]);
}
