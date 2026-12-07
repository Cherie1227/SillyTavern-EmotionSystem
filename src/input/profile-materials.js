const sharedHeading = /^(?:共同背景|公共背景|共同设定|公共设定|世界设定|世界背景|共享背景|shared (?:background|setting)|world setting)$/iu;

function profileHeading(line, next, known) {
    const clean = line.trim().replace(/^(?:[-*]\s+)?/u, '').replaceAll('**', '');
    const field = /^(?:姓名|名字|角色名|人物名|name)\s*[:：]\s*["']?([^"'，,。;；<>]+?)["']?\s*$/iu.exec(clean)
        ?? /^<name>\s*([^<>]+?)\s*<\/name>$/iu.exec(clean)
        ?? /^<(?:character|role|人物|角色)\s+(?:name|姓名)=["']([^"']+)["']\s*>$/iu.exec(clean);
    if (field) return field[1].trim();
    const numbered = /^#{1,6}\s*\d+[.、]\s*[^·\r\n]+·([^·，。\s]+)\s*$/u.exec(clean);
    if (numbered) return numbered[1];
    const heading = /^#{1,6}\s+(.+?)\s*#*$/u.exec(clean)?.[1]
        ?? /^【([^【】]+)】[:：]?$/u.exec(clean)?.[1] ?? clean.replace(/[:：]$/u, '');
    const owner = heading.replace(/^(?:角色|人物|档案|character)\s*[:：]\s*/iu, '').trim();
    if (sharedHeading.test(owner) || known.has(owner)) return owner;
    // A roster can use bare bullet names with indented identity fields. The
    // following field distinguishes a profile from an incidental list item.
    if (/^[-*]\s+/u.test(line.trim()) && /^[\p{L}·]{2,20}$/u.test(owner)
        && !/身份|角色|人物|资料|档案|背景|设定|外貌|性格/u.test(owner)
        && /^(?:身份|姓名|性别|年龄|职业|name|age|gender|identity)\s*[:：]/iu.test(next)) return owner;
    return null;
}

/** Split only explicitly owned profiles. Each returned passage is verbatim and
 * contiguous, so evidence cannot bridge the gap left by a different owner. */
export function roleProfileMaterials(materials, actor, people) {
    const known = new Map([['{{char}}', actor.characterId], ['{{user}}', null]]);
    for (const role of people) {
        for (const name of [role.characterName ?? role.name, ...(role.aliases ?? [])]) {
            if (typeof name !== 'string' || !name.trim()) continue;
            const label = name.trim();
            if (known.has(label) && known.get(label) !== role.characterId) known.set(label, null);
            else known.set(label, role.characterId);
        }
    }
    return (Array.isArray(materials) ? materials : [materials]).filter(text => typeof text === 'string' && text.trim()).flatMap(text => {
        const lines = [...text.matchAll(/[^\r\n]+/gu)].filter(match => match[0].trim());
        const headings = lines.map((match,i) => profileHeading(match[0], lines[i+1]?.[0].trim() ?? '', known));
        const distinct = new Set(headings.filter(name => name && !sharedHeading.test(name)));
        const excluded = name => name && !sharedHeading.test(name) && (known.has(name)
            ? known.get(name) !== actor.characterId : distinct.size > 1);
        if (!headings.some(excluded)) return [text];
        const result = [], owners = [];
        let start = 0;
        for (const [i,line] of lines.entries()) {
            const indent = line[0].search(/\S/u);
            while (owners.length && owners.at(-1).indent > indent) owners.pop();
            if (headings[i]) {
                if (owners.at(-1)?.indent === indent) owners.pop();
                owners.push({ name:headings[i],indent });
            }
            if (excluded(owners.at(-1)?.name)) {
                if (start !== null && text.slice(start,line.index).trim()) result.push(text.slice(start,line.index));
                start = null;
            } else if (start === null) start = line.index;
        }
        if (start !== null && text.slice(start).trim()) result.push(text.slice(start));
        return result;
    });
}
