export const ROLE_MODULES = Object.freeze(['personality', 'relation', 'emotion', 'desire', 'state']);

const roleKinds = ['user', 'char', 'npc', 'improvised'];

const relationshipFields = [
    ['liking', -100], ['trust', -100], ['respect', -100],
    ['attachment', 0], ['tension', 0], ['resentment', 0],
];

function validRoleId(id) {
    return typeof id === 'string' && id.trim().length > 0;
}

function registeredNames(role) {
    return [role.characterName, ...(Array.isArray(role.aliases) ? role.aliases : [])];
}

function addNameOwner(index, name, id) {
    const previous = index.get(name);
    if (previous === undefined) index.set(name, id);
    else if (previous !== id) index.set(name, null);
}

/**
 * Fill a participating character's missing switches. Pass hasModuleState when
 * loading saved switches to turn off invalid injection settings and report them.
 */
export function createRoleSwitch(entry, { hasModuleState } = {}) {
    const characterId = entry?.characterId;
    if (!validRoleId(characterId)) {
        return { characterSwitch: null, diagnostics: [{ reason: 'invalidCharacterId' }] };
    }
    const role = roleKinds.includes(entry.role) ? entry.role : 'improvised';
    const enabledByDefault = role === 'char' || role === 'npc';
    const modules = {};
    const diagnostics = [];
    for (const module of ROLE_MODULES) {
        const saved = entry.modules?.[module];
        const analyze = typeof saved?.analyze === 'boolean' ? saved.analyze : enabledByDefault;
        let inject = typeof saved?.inject === 'boolean' ? saved.inject : enabledByDefault;
        if (inject && hasModuleState && !hasModuleState(characterId, module)) {
            inject = false;
            diagnostics.push({ reason: 'missingModuleState', characterId, module });
        }
        modules[module] = { analyze, inject };
    }
    return { characterSwitch: { characterId, role, modules }, diagnostics };
}

function buildPresenceMatcher(roles) {
    const knownIds = new Set();
    const idByName = new Map();
    for (const role of roles) {
        const id = role?.characterId;
        if (!validRoleId(id)) continue;
        knownIds.add(id);
        for (const name of registeredNames(role)) {
            if (typeof name === 'string' && name.trim()) addNameOwner(idByName, name.trim(), id);
        }
    }

    const uniqueNames = [...idByName].filter(([, id]) => id !== null);
    return message => {
        const matches = new Set();
        if (knownIds.has(message?.speakerId)) matches.add(message.speakerId);
        const text = message?.text;
        if (typeof text === 'string' && text) {
            for (const [name, id] of uniqueNames) {
                if (text.includes(name)) matches.add(id);
            }
        }
        return matches;
    };
}

/**
 * Match known speakers and registered names/aliases in this turn's cleaned,
 * readable messages. Pass the entire known roster so shared names stay ambiguous.
 */
export function findPresentRoleIds({ roles = [], currentMessages = [] }) {
    const match = buildPresenceMatcher(roles);
    const present = new Set();
    for (const message of currentMessages) {
        for (const id of match(message)) present.add(id);
    }
    return present;
}

function normalizedSourceName(name) {
    return typeof name === 'string' ? name.normalize('NFKC').trim().toLowerCase() : '';
}

function buildWorldSourceMatcher(knownRoles, historyMessages) {
    const knownIds = new Set();
    const idByName = new Map();
    const add = (name, id) => {
        const normalized = normalizedSourceName(name);
        if (normalized) addNameOwner(idByName, normalized, id);
    };
    for (const role of knownRoles) {
        const id = role?.characterId;
        if (!validRoleId(id)) continue;
        knownIds.add(id);
        for (const name of registeredNames(role)) add(name, id);
    }
    for (const message of historyMessages) {
        if (knownIds.has(message?.speakerId)) add(message.speakerName, message.speakerId);
    }

    return entry => {
        if (entry?.isRegex === true || !Array.isArray(entry?.keys)) return { status: 'unmatched' };
        let matched;
        for (const key of entry.keys) {
            if (key?.isRegex === true) continue;
            const keyword = typeof key === 'string' ? key : key?.text;
            if (typeof keyword !== 'string') continue;
            const trimmed = keyword.trim();
            const closingSlash = trimmed.lastIndexOf('/');
            if (trimmed.startsWith('/') && closingSlash > 0 && /^[a-z]*$/iu.test(trimmed.slice(closingSlash + 1))) continue;
            const id = idByName.get(normalizedSourceName(keyword));
            if (id === null || (id !== undefined && matched && matched.characterId !== id)) {
                return { status: 'ambiguous' };
            }
            if (id !== undefined && !matched) matched = { status: 'matched', characterId: id, matchedKeyword: keyword };
        }
        return matched ?? { status: 'unmatched' };
    };
}

/**
 * Propose defaults for first-time role import (R-ROLE-06/07). The caller supplies
 * listed card roles, classified worldbook entries and all cleaned readable history.
 * Each character appears at most once per message for ranking; a speaker ID and
 * a name or multiple aliases on the same floor count as one appearance.
 * A source match on an unconfirmed worldbook row is evidence for the import form.
 */
export function suggestRoleImport({ cards = [], worldEntries = [], manualRoles = [], historyMessages = [], limit }) {
    if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('角色导入配额必须是非负整数。');
    const cardRows = cards.map(card => ({ ...card, role: 'char' }));
    const matchWorldSource = buildWorldSourceMatcher([...cardRows, ...manualRoles], historyMessages);
    const npcs = [];
    const otherEntries = [];
    for (const entry of worldEntries) {
        if (entry?.isCharacter === true && validRoleId(entry.characterId)) npcs.push({ ...entry, role: 'npc' });
        else otherEntries.push({ ...entry, suggested: false, sourceMatch: matchWorldSource(entry) });
    }

    const match = buildPresenceMatcher([...cardRows, ...npcs, ...manualRoles]);
    const appearances = new Map();
    for (const [position, message] of historyMessages.entries()) {
        const floor = Number.isSafeInteger(message?.messageIndex) && message.messageIndex >= 0
            ? message.messageIndex
            : position;
        for (const id of match(message)) {
            const counts = appearances.get(id) ?? { firstAppearance: floor, appearanceCount: 0 };
            counts.firstAppearance = Math.min(counts.firstAppearance, floor);
            counts.appearanceCount++;
            appearances.set(id, counts);
        }
    }

    const savedIds = new Set();
    const alreadySelected = new Set();
    for (const entry of manualRoles) {
        if (!validRoleId(entry?.characterId)) continue;
        savedIds.add(entry.characterId);
        if (ROLE_MODULES.some(module => entry.modules?.[module]?.analyze === true)) {
            alreadySelected.add(entry.characterId);
        }
    }
    const openSlots = Math.max(0, limit - alreadySelected.size);
    const eligibleCards = cardRows.filter(row => validRoleId(row.characterId) && !savedIds.has(row.characterId));
    const eligibleNpcs = npcs.filter(row => !savedIds.has(row.characterId) && appearances.has(row.characterId));
    const compareAppearance = (left, right) => {
        const a = appearances.get(left.characterId);
        const b = appearances.get(right.characterId);
        if (!a || !b) return Number(Boolean(b)) - Number(Boolean(a));
        return a.firstAppearance - b.firstAppearance || b.appearanceCount - a.appearanceCount;
    };
    if (new Set(eligibleCards.map(row => row.characterId)).size > openSlots) eligibleCards.sort(compareAppearance);
    eligibleNpcs.sort(compareAppearance);
    const suggestedRows = new Map();
    for (const row of [...eligibleCards, ...eligibleNpcs]) {
        if (suggestedRows.size >= openSlots) break;
        if (!suggestedRows.has(row.characterId)) suggestedRows.set(row.characterId, row);
    }

    const annotate = row => ({
        ...row,
        ...(appearances.get(row.characterId) ?? { firstAppearance: null, appearanceCount: 0 }),
        suggested: suggestedRows.get(row.characterId) === row,
    });
    return {
        cards: cardRows.map(annotate),
        npcs: npcs.map(annotate),
        otherEntries,
        manualRoles: [...manualRoles],
        suggestedIds: [...suggestedRows.keys()],
    };
}

function relationshipStrength(record, characterId, currentUserId) {
    if (typeof currentUserId !== 'string' || !currentUserId || characterId === currentUserId
        || record?.characterId !== characterId || record?.targetId !== currentUserId || !record.values) {
        return 0;
    }
    let strength = 0;
    for (const [field, min] of relationshipFields) {
        if (!Object.hasOwn(record.values, field)) continue;
        const value = record.values[field];
        if (Number.isFinite(value) && value >= min && value <= 100) {
            strength = Math.max(strength, Math.abs(value));
        }
    }
    return strength;
}

/**
 * Select one direction from the same frozen turn inputs. Set selectedIds (including
 * an empty set) for explicit manual analysis. For automatic overflow, presentIds
 * comes from the new-message speaker IDs and name/alias matches in cleaned text.
 * Roles carry resolved per-module switches. getRelationship supplies standard-scale
 * values from the committed snapshot, with valid ledger mappings already projected.
 */
export function selectRoleQuota({
    roles,
    direction,
    limit,
    presentIds,
    selectedIds,
    currentUserId,
    getRelationship = () => null,
    hasModuleState = () => false,
}) {
    if (direction !== 'analyze' && direction !== 'inject') throw new TypeError('角色配额方向必须为 analyze 或 inject。');
    if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('角色配额必须是非负整数。');
    const manual = selectedIds !== undefined;
    if (manual && direction !== 'analyze') throw new TypeError('手动点名仅用于判定。');

    const seen = new Set();
    const eligible = [];
    for (const role of roles) {
        const id = role?.characterId;
        if (!validRoleId(id) || seen.has(id)) continue;
        seen.add(id);
        if (manual && !selectedIds.has(id)) continue;
        const modules = ROLE_MODULES.filter(module => role.modules?.[module]?.[direction] === true
            && (direction === 'analyze' || hasModuleState(id, module)));
        if (modules.length) eligible.push({ characterId: id, modules });
    }

    const skippedNotPresent = [];
    if (eligible.length <= limit) return { selected: eligible, skippedNotPresent, truncatedByQuota: [] };
    if (!manual && !presentIds) throw new TypeError('自动角色超额需要本轮在场角色 ID。');

    const inScope = manual ? eligible : eligible.filter(({ characterId }) => {
        if (presentIds.has(characterId)) return true;
        skippedNotPresent.push(characterId);
        return false;
    });
    if (inScope.length <= limit) return { selected: inScope, skippedNotPresent, truncatedByQuota: [] };

    const ranked = inScope.map(entry => {
        const { characterId } = entry;
        const relationship = currentUserId && characterId !== currentUserId
            ? getRelationship(characterId, currentUserId)
            : null;
        return { entry, strength: relationshipStrength(relationship, characterId, currentUserId) };
    });
    ranked.sort((left, right) => {
        if (left.strength !== right.strength) return right.strength - left.strength;
        const leftId = left.entry.characterId;
        const rightId = right.entry.characterId;
        return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
    });
    const selected = ranked.slice(0, limit).map(({ entry }) => entry);
    const truncatedByQuota = ranked.slice(limit).map(({ entry }) => entry.characterId);
    return { selected, skippedNotPresent, truncatedByQuota };
}
