import { suggestRoleImport } from '../src/domain/roles/index.js';
import { normalizeCharacterName } from './schema.js';

const nameKey = value => normalizeCharacterName(value).normalize('NFKC').toLowerCase();

export function worldbookImportCandidates(entries, characters) {
    const known = characters.filter(character => character.characterKind !== 'user');
    const { otherEntries } = suggestRoleImport({
        cards: known,
        worldEntries: entries.map(entry => ({
            ...entry,
            isCharacter: false,
            isRegex: entry.keysAreRegex === true,
        })),
        limit: 0,
    });
    return otherEntries.map(entry => {
        const hint = entry.sourceMatch;
        const declaredName = entry.declaredName || '';
        const matched = hint.status === 'matched' && known.find(character => character.characterId === hint.characterId);
        const declaredMatches = declaredName ? characters.filter(character => nameKey(character.characterName) === nameKey(declaredName)) : [];
        const conflicting = Boolean(hint.status === 'ambiguous' || declaredMatches.length > 1
            || (declaredName && matched && nameKey(matched.characterName) !== nameKey(declaredName)));
        const existing = conflicting ? null : declaredMatches[0] || matched;
        const suggestedName = conflicting ? '' : declaredName || existing?.characterName || '';
        const imported = characters.some(character => character.sourceEntryId === entry.entryId);
        return {
            entryId: entry.entryId,
            book: entry.book,
            fromActiveSnapshot: entry.fromActiveSnapshot === true,
            title: entry.title,
            content: entry.content,
            suggestedName,
            matchedKeyword: hint.matchedKeyword,
            existingName: existing?.characterName,
            conflicting,
            imported,
            canImport: entry.sourceType === 'world' && Boolean(entry.content?.trim()) && !entry.disabled,
        };
    });
}
