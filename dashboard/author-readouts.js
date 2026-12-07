import { parseAuthorNumber } from '../src/domain/author-number.js';

// Imported by the relationship adapter and its heading in the published dashboard.
// The scene's primary ledger still supplies its stage rail and mapping details.
export function primaryRelationshipLedger(readings, savedEntries, definitions, stageName) {
    const withStages = definitions.filter(entry => entry.stages?.length);
    const primary = stageName && withStages.find(entry => entry.stages.some(stage => stage.name === stageName));
    return primary?.key ?? withStages[0]?.key ?? readings[0]?.key ?? savedEntries[0]?.key ?? definitions[0]?.key;
}

export function relationshipReadouts(author, savedEntries, definitions, characterId, currentUserId) {
    if (!currentUserId) return [];
    const samePair = (!author?.characterId || author.characterId === characterId)
        && (!author?.targetId || author.targetId === currentUserId);
    const readings = samePair && Array.isArray(author?.readings) ? author.readings : [];
    const saved = new Map(savedEntries.map(entry => [entry.key, entry]));
    const defined = new Map(definitions.map(entry => [entry.key, entry]));
    const current = new Map(readings.map(entry => [entry.key, entry]));
    const rows = [];
    for (const key of new Set([...current.keys(), ...saved.keys()])) {
        if (typeof key !== 'string' || !key.trim()) continue;
        const reading = current.get(key);
        const entry = saved.get(key);
        const definition = defined.get(key);
        const storedAmount = Number.isFinite(entry?.value) ? entry.value : null;
        const parsed = parseAuthorNumber(reading?.rawText);
        const stored = parseAuthorNumber(entry?.rawText);
        const matchesSaved = storedAmount === null || parsed?.value === storedAmount;
        const usableReading = matchesSaved ? reading : undefined;
        // A registered rule may freeze or limit a score. The accepted value
        // and its own unit take precedence over a conflicting new observation.
        const number = storedAmount ?? stored?.value ?? parsed?.value;
        const amount = number ?? entry?.rawStageName ?? entry?.rawText ?? usableReading?.rawText
            ?? entry?.stageName ?? usableReading?.stageName;
        if (amount === undefined || amount === null || amount === '') continue;
        const denom = entry?.denominator ?? stored?.denominator ?? usableReading?.denominator
            ?? (matchesSaved ? parsed?.denominator : undefined);
        const unit = entry?.unit ?? stored?.unit ?? usableReading?.unit ?? (matchesSaved ? parsed?.unit : undefined);
        const rangeMax = definition?.range?.[1];
        let suffix = '';
        if (number !== undefined && number !== null) {
            if (Number.isFinite(denom)) suffix = ' / ' + denom;
            else if (unit === '%') suffix = '%';
            else if (storedAmount !== null && Number.isFinite(rangeMax)) suffix = ' / ' + rangeMax;
        }
        const fromCurrent = Boolean(usableReading && (!usableReading.origin || usableReading.origin === 'current'));
        rows.push({ key, amount: String(amount), suffix, fromCurrent });
    }
    return rows;
}

export function renderRelationshipReadouts(jsx, rows) {
    if (!rows.length) return null;
    const items = rows.map(row => jsx.jsxs('div', { className: 'relation-ledger-value', children: [
        jsx.jsx('span', { children: row.key }),
        jsx.jsxs('strong', { children: [row.amount, row.suffix && jsx.jsx('small', { children: row.suffix })] }),
        jsx.jsx('span', { className: 'relation-change steady', children: row.fromCurrent ? '本轮读取' : '当前保存值' }),
    ] }, row.key));
    return jsx.jsx('div', { className: 'relation-author-readouts', children: items });
}
