/** Match an explicitly named setting in an attested card or event sentence. */
export function hasRelationshipContext(sentence, name) {
    if (typeof sentence !== 'string' || typeof name !== 'string' || !name.trim() || name !== name.trim()) return false;
    const parts = sentence.split('在' + name);
    return parts.length === 2 && !/(?:不|没|并非|如果|假如)$/u.test(parts[0])
        && /^(?:时|中|里|期间|现场|方面|[，,])/u.test(parts[1]);
}

// Keep the entire object phrase, including exclusions. A missing mention of an
// activity in an event is never proof that the event took place outside it.
export function statedPersonalityDomain(clause) {
    const limited = /^(?:\s*[-•]\s*)?((?:只有|唯有|只在|仅在)[^，,。！？；;：:\n]+)[，,][^。！？；;\n]*才[^。！？；;\n]+/u.exec(clause);
    if (limited && !/[？?]/u.test(clause)) return { name: limited[1], restricted: true, exclusive: true };
    // A fronted exception defines the scope of the following assertion.
    const except = /^(?:\s*[-•]\s*)?(除(?:了)?[^，,。！？；;：:\n]+?(?:以外|之外|外))[，,]\s*(.+)/u.exec(clause);
    if (except && !/[？?]/u.test(clause)) return { name: except[1], restricted: true };
    const match = /(?:对于|面对|对)([^，,。！？；;：:\n]+?)(?=缺乏|缺少|毫无|格外|特别|更加|极其|十分|非常|总是|一向|通常|往往|表现出|显得|容易|感到|充满|很有|很少|没有|持有|有耐心|没耐心|不耐烦|会表现|会显得|[，,])/u.exec(clause);
    if (!match || !clause.slice(match.index + match[0].length).replace(/[，,。！？.!?\s]/gu, '')) return null;
    const before = clause.slice(0, match.index);
    if (/(?:假如|如果|假设|要是|听说|据说|是否)/u.test(before)
        || /(?:并非|并不是|并不|不是|并未|没有|从不|不仅|不只|不光|未必|不)(?:只|仅|唯独)?$/u.test(before)
        || /[？?]/u.test(clause)) return null;
    const name = match[1].trim();
    return name ? { name, restricted: /(?:以外|之外)/u.test(name) || /(?:只|仅|唯独)$/u.test(before) } : null;
}

export function matchesPersonalityContext(sentence, name) {
    if (hasRelationshipContext(sentence, name)) return true;
    if (typeof sentence !== 'string' || typeof name !== 'string' || !name) return false;
    return sentence.match(/[^。！？.!?；;\n]+[。！？.!?；;]?/gu)?.some(clause => statedPersonalityDomain(clause)?.name === name) ?? false;
}
