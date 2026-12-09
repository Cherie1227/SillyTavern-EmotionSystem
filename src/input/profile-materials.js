const sharedHeading = /^(?:共同背景|公共背景|共同设定|公共设定|世界设定|世界背景|共享背景|shared (?:background|setting)|world setting)$/iu;

function profileHeading(line, next, known, authorRules = false) {
    const clean = line.trim().replace(/^(?:[-*]\s+)?/u, '').replaceAll('**', '');
    const field = /^(?:姓名|名字|角色名|人物名|name)\s*[:：]\s*["']?([^"'，,。;；<>]+?)["']?\s*$/iu.exec(clean)
        ?? /^<name>\s*([^<>]+?)\s*<\/name>$/iu.exec(clean)
        ?? /^<(?:character|role|人物|角色)\s+(?:name|姓名)=["']([^"']+)["']\s*>$/iu.exec(clean);
    if (field) {
        const name = field[1].trim();
        // A name nested in a rule's data object may label a metric. It
        // provides no new actor unless it identifies an enrolled person.
        if (authorRules && /^[ \t]+name\s*[:：]/iu.test(line) && !known.has(name)) return null;
        return name;
    }
    const styledOwner = /^(?:#{1,6}\s+)?(?:人物|角色)(?:档案|资料|信息)\s*[:：]\s*([\p{L}\p{M}\p{N} .·・'’_-]+)$/iu.exec(clean);
    if (styledOwner) return styledOwner[1].trim();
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

function profileOwnerNames(people, actor) {
    const owners = new Map([['{{char}}', actor.characterId], ['{{user}}', null]]);
    for (const role of [...people, actor]) {
        for (const name of [role.characterName ?? role.name, ...(role.aliases ?? [])]) {
            if (typeof name !== 'string' || !name.trim()) continue;
            const label = name.trim();
            if (owners.has(label) && owners.get(label) !== role.characterId) owners.set(label, null);
            else owners.set(label, role.characterId);
        }
    }
    return owners;
}

/** Split only explicitly owned profiles. Each returned passage is verbatim and
 * contiguous, so evidence cannot bridge the gap left by a different owner. */
export function roleProfileMaterials(materials, actor, people, { authorRules = false } = {}) {
    const known = profileOwnerNames(people, actor);
    return (Array.isArray(materials) ? materials : [materials]).flatMap(material => {
        const { text, title = '', sharedBook = false } = typeof material === 'string' ? { text:material } : material ?? {};
        if (typeof text !== 'string' || !text.trim()) return [];
        const lines = [...text.matchAll(/[^\r\n]+/gu)].filter(match => match[0].trim());
        const headings = lines.map((match,i) => profileHeading(match[0], lines[i+1]?.[0].trim() ?? '', known, authorRules));
        const titleOwner = profileHeading(title, '', known);
        const effectiveOwners = new Map(known);
        // A full, single-owner profile can declare an alias of the displayed
        // name. The declaration must bind it explicitly, inside this profile.
        const labels = [...new Set([titleOwner, ...headings].filter(name => name && !sharedHeading.test(name)))];
        if (labels.length === 1 && !known.has(labels[0])) {
            const aliases = lines.flatMap(([line]) => {
                const literal = /^[ \t]*(?:[-*]\s+)?(?:别名|又名|昵称|alias|nickname)\s*[:：]\s*(.*)$/iu.exec(line)?.[1];
                return literal?.split(/[、，,／/]/u).map(name => name.trim()) ?? [];
            });
            const owners = new Set(aliases.filter(alias => known.has(alias)).map(alias => known.get(alias)));
            if (owners.size === 1 && owners.has(actor.characterId)) effectiveOwners.set(labels[0], actor.characterId);
        }
        const excluded = name => name
            ? !sharedHeading.test(name) && effectiveOwners.get(name) !== actor.characterId
            : sharedBook;
        if (!excluded(titleOwner) && !headings.some(name => name && excluded(name))) return [text];
        const result = [], owners = [];
        let start = excluded(titleOwner) ? null : 0;
        for (const [i,line] of lines.entries()) {
            const indent = line[0].search(/\S/u);
            while (owners.length && owners.at(-1).indent > indent) owners.pop();
            if (headings[i]) {
                if (owners.at(-1)?.indent === indent) owners.pop();
                owners.push({ name:headings[i],indent });
            }
            if (excluded(owners.at(-1)?.name ?? titleOwner)) {
                if (start !== null && text.slice(start,line.index).trim()) result.push(text.slice(start,line.index));
                start = null;
            } else if (start === null) start = line.index;
        }
        if (start !== null && text.slice(start).trim()) result.push(text.slice(start));
        return result;
    });
}
