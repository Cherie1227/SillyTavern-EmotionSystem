// The archive owns message identifiers. Short labels live only for the calls
// made against one immutable frame and never become evidence identifiers.
export function createWireMessageRefs(rows, reservedInputs) {
    const originals = new Set(rows.map(row => row?.messageRef).filter(ref => typeof ref === 'string' && ref));
    const aliases = new Map();
    const reserved = new Set(originals);
    // A delimited label cannot be a prefix of another label. Reserve literal
    // occurrences in the user's prose, prefix, metadata and existing identifiers.
    const visited = new WeakSet();
    function reserve(value) {
        if (typeof value === 'string') {
            for (const hit of value.matchAll(/(?=(@[1-9]\d*@))/gu)) reserved.add(hit[1]);
        } else if (value && typeof value === 'object' && !visited.has(value)) {
            visited.add(value);
            for (const item of Object.values(value)) reserve(item);
        }
    }
    const longRefs = [...originals].filter(ref => ref.length > 16);
    if (longRefs.length) reserve(reservedInputs);
    let next = 1;
    for (const original of longRefs) {
        let alias;
        do { alias = '@' + next++ + '@'; } while (reserved.has(alias));
        aliases.set(original, alias);
    }

    return function encode(messages) {
        const sent = new Map();
        const projected = messages.map(message => {
            if (message.role !== 'user') return message;
            const section = JSON.parse(message.content);
            let changed = false;
            for (const name of ['current', 'bootstrapHistory', 'sources']) {
                if (!Array.isArray(section[name])) continue;
                for (const row of section[name]) {
                    const original = row?.messageRef;
                    if (!originals.has(original)) continue;
                    sent.set(original, original); // exact responses from previous clients remain valid
                    const alias = aliases.get(original);
                    if (!alias) continue;
                    sent.set(alias, original);
                    row.messageRef = alias;
                    changed = true;
                }
            }
            return changed ? Object.freeze({ ...message, content: JSON.stringify(section) }) : message;
        });
        return {
            messages: Object.freeze(projected),
            resolveRef: ref => sent.get(ref) ?? null,
        };
    };
}
