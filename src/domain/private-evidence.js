const escape = name => name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const thought = '(?:独自在心里(?:想|念)|在心里(?:默念|想道|想)|暗自(?:想道|想|盘算)|心想|暗想|默想|的(?:内心独白|私密想法)[：:])';
const closing = new Map([['“','”'],['「','」'],['『','』'],['"','"']]);

function endOfThought(text, from) {
    const content = text.slice(from);
    const opening = /^[\s：:，,]*([“「『"])/u.exec(content);
    if (opening) {
        const end = text.indexOf(closing.get(opening[1]), from + opening[0].length);
        if (end >= 0) return end + 1;
    }
    const end = /[。！？.!?；;\r\n]/u.exec(content);
    return end ? from + end.index + 1 : text.length;
}

/** Check explicit narrative ownership before accepting an observation. This is
 * a veto for a cited private passage; a public disclosure gets its own span. */
export function createPrivateEvidenceRanges(frame) {
    const owners = new Map();
    const people = [...(frame.roles ?? []), ...(frame.knownTargets ?? [])];
    const principalIds = new Set(people.map(person => person.characterId).filter(Boolean));
    for (const person of [...people, {characterId:frame.currentUserId, name:frame.currentUserName}]) {
        const id = person.characterId;
        if (!id) continue;
        const names = [id,person.name,person.characterName,...(person.aliases ?? [])];
        for (const name of names) {
            if (typeof name !== 'string' || !name.trim()) continue;
            owners.set(name, owners.has(name) && owners.get(name) !== id ? null : id);
        }
    }
    const names = [...owners.keys()].sort((a,b) => b.length - a.length).map(escape).join('|');
    if (!names) return message => (message.privateSpans ?? []).map(span => ({ ...span, visible:span.visible ?? [] }));
    const named = '(?:' + names + ')';
    const thoughts = new RegExp('(' + named + '|他|她)\\s*' + thought, 'gu');
    const whispers = new RegExp('(' + named + ')\\s*(?:私下(?:只)?|单独|悄悄地?|只私下)(?:告诉|告知)\\s*(' + named + ')', 'gu');
    const headings = /(?:^|\n)[\t ]*(?:【([^【】\r\n]+)】|(?:姓名|角色|人物|name)\s*[：:]\s*([^\r\n，,。]+))/giu;
    const recipient = new RegExp('(?:^|[。！？.!?；;，,\\n])\\s*(' + named + ')\\s*(?:(?:用|以|借助|通过)读心术)?(?:亲耳|亲眼|清楚地)?(?:听见|听到|读到|读出了?)\\s*$','u');
    const memo = new WeakMap();
    function ranges(message) {
        if (memo.has(message)) return memo.get(message);
        const text = message.text;
        const headers = [...text.matchAll(headings)];
        function ownerAt(start) {
            const header = headers.filter(h => h.index < start).at(-1);
            if (header) return owners.get((header[1] ?? header[2]).trim());
            return principalIds.size === 1 && principalIds.has(message.speakerId) ? message.speakerId : null;
        }
        const found = (message.privateSpans ?? []).map(({start,end,visible}) =>
            ({start,end,visible:Array.isArray(visible) ? visible : [ownerAt(start)]}));
        const attributed = (message.privateSpans ?? []).filter(span => Array.isArray(span.visible));
        function add(start, end, visible) {
            if (!attributed.some(span => span.start <= start && span.end >= end)) {
                found.push({ start,end,visible:[...new Set(visible.filter(Boolean))] });
            }
        }
        for (const hit of text.matchAll(thoughts)) {
            const owner = owners.has(hit[1]) ? owners.get(hit[1]) : ownerAt(hit.index);
            const heard = recipient.exec(text.slice(0,hit.index))?.[1];
            add(hit.index,endOfThought(text, hit.index + hit[0].length),[owner, owners.get(heard)]);
        }
        for (const hit of text.matchAll(whispers)) {
            add(hit.index,endOfThought(text, hit.index + hit[0].length),[owners.get(hit[1]),owners.get(hit[2])]);
        }
        // A private field in a multi-person message needs its own explicit
        // heading; the avatar of the outer chat message does not identify it.
        for (const pattern of [/<(private_inner|inner_thought|inner|内心独白|心声)\s*>[\s\S]*?<\/\1>/giu,
            /"(?:private_inner|inner_thought|inner|内心独白|心声)"\s*:\s*"(?:\\.|[^"\\])*"/gu]) {
            for (const hit of text.matchAll(pattern)) {
                let owner = ownerAt(hit.index);
                if (hit[0].startsWith('"')) {
                    const start = text.lastIndexOf('{',hit.index), end = text.indexOf('}',hit.index + hit[0].length);
                    if (start >= 0 && end >= 0) {
                        try {
                            const object = JSON.parse(text.slice(start,end+1));
                            const name = object.characterId ?? object.characterName ?? object.name ?? object.姓名;
                            if (typeof name === 'string') owner = owners.get(name);
                        } catch { /* Free-form card output may have an enclosing character heading. */ }
                    }
                }
                add(hit.index,hit.index + hit[0].length,[owner]);
            }
        }
        memo.set(message,found);
        return found;
    }
    return ranges;
}

export function createPrivateEvidenceCheck(frame) {
    const ranges = createPrivateEvidenceRanges(frame);
    return (id, message, start, end) => !id || !ranges(message).some(range =>
        start < range.end && end > range.start && !range.visible.includes(id));
}
