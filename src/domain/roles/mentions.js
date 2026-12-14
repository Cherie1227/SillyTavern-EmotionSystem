// A name nested inside another registered name is not a second participant.
// Ambiguous aliases block sole ownership but never grant either actor a claim.
export function indexMentions({ roles = [], knownTargets = [], currentUserId, currentUserName }) {
    const owners = new Map();
    for (const role of [...roles, ...knownTargets, {characterId:currentUserId, name:currentUserName}]) {
        if (!role.characterId) continue;
        for (const raw of [role.name, role.characterName, role.displayName, ...(Array.isArray(role.aliases) ? role.aliases : [])]) {
            if (typeof raw !== 'string' || !raw.trim()) continue;
            const name = raw.trim();
            if (!owners.has(name)) owners.set(name, role.characterId);
            else if (owners.get(name) !== role.characterId) owners.set(name, null);
        }
    }
    const entries = [...owners].sort(([a],[b]) => b.length - a.length);
    return (text, start = 0, stop = text.length) => {
        const found = new Set();
        const hits = [];
        for (const [name, id] of entries) {
            for (let at=text.indexOf(name); at>=0; at=text.indexOf(name, at+1)) {
                const end = at + name.length;
                if ((/^[a-z0-9]/iu.test(name) && /[a-z0-9]/iu.test(text[at-1] ?? ''))
                    || (/[a-z0-9]$/iu.test(name) && /[a-z0-9]/iu.test(text[end] ?? ''))) continue;
                hits.push({ at, end, id });
            }
        }
        hits.sort((a,b)=>a.at-b.at || b.end-a.end);
        let last = -1;
        for (const hit of hits) {
            if (hit.end <= last) continue;
            if (hit.at < last) found.add(null);
            if (hit.at >= start && hit.end <= stop) found.add(hit.id);
            last = hit.end;
        }
        return found;
    };
}

// A quotation can start or end in the middle of a longer registered name.
// Test against the original passage, including both sides of the quoted range.
export function wholeNameAt(text, name, at, names) {
    if (at < 0 || !text.startsWith(name, at)) return false;
    if ((/^[a-z0-9]/iu.test(name) && /[a-z0-9]/iu.test(text[at-1] ?? ''))
        || (/[a-z0-9]$/iu.test(name) && /[a-z0-9]/iu.test(text[at+name.length] ?? ''))) return false;
    for (const longer of names) {
        if (longer.length <= name.length) continue;
        for (let i = longer.indexOf(name); i >= 0; i = longer.indexOf(name, i+1)) {
            if (at >= i && text.startsWith(longer,at-i)) return false;
        }
    }
    return true;
}

export function quotedName(text, quote, start, name, names) {
    if (!name || !Number.isSafeInteger(start) || start < 0 || !text.startsWith(quote,start)) return false;
    for (let i=quote.indexOf(name); i>=0; i=quote.indexOf(name,i+1)) {
        if (wholeNameAt(text,name,start+i,names)) return true;
    }
    return false;
}
