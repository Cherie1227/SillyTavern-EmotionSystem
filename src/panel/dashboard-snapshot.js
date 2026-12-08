import { currentPlayerRelationships } from '../domain/relationship/index.js';
import { projectTurnCalculation } from '../domain/judgement-preview.js';
import { CURRENT_RELATIONSHIP_INPUT_VERSION } from '../domain/relationship/values.js';

function relationshipSection(input, characters, currentUserId) {
    const original = input?.sections?.relationship;
    const modern = input?.frame?.relationshipInputVersion === CURRENT_RELATIONSHIP_INPUT_VERSION;
    const rows = (original?.characters ?? []).filter(row => row.targetId === currentUserId)
        .map(row => modern ? { ...row, initialization: undefined } : { ...row });
    for (const [characterId, character] of Object.entries(characters)) {
        const saved = character.relationshipState;
        if (!currentUserId || saved?.targetId !== currentUserId) continue;
        const citations = (saved.entries ?? []).filter(entry => entry.kind === 'baseline' && entry.quote)
            .map(({ field, quote, messageRef }) => ({ field, quote, messageRef, label: '建档依据' }));
        if (!citations.length) continue;
        const row = rows.find(item => item.characterId === characterId);
        if (row) row.effects = [...(row.effects ?? []), ...citations];
        else rows.push({ characterId, targetId: currentUserId, effects: citations });
    }
    return original || rows.length ? { relationship: { ...original, characters: rows } } : undefined;
}

function relationshipStatuses(input, characters, currentUserId) {
    const rows = [...(input?.relationshipStatuses ?? [])];
    for (const [characterId, character] of Object.entries(characters)) {
        const ledger = character.authorRelationship?.state;
        if (!currentUserId || ledger?.characterId !== characterId || ledger.targetId !== currentUserId) continue;
        const index = rows.findIndex(row => row.characterId === characterId);
        const status = rows[index] ?? { characterId };
        const current = status.author?.readings ?? [];
        const saved = (ledger.entries ?? []).filter(row => (row.rawText || row.rawStageName) && row.lastEvidenceId && row.lastQuote
            && !current.some(reading => reading.key === row.key))
            .map(row => ({ key: row.key, ...(row.rawText ? { rawText: row.rawText } : { stageName: row.rawStageName }),
                ...(row.denominator !== undefined && { denominator: row.denominator }),
                ...(row.unit && { unit: row.unit }), origin: 'snapshot', evidenceId: row.lastEvidenceId,
                messageRef: row.messageRef, quote: row.lastQuote }));
        if (!saved.length) continue;
        const combined = { ...status, author: { characterId, targetId: currentUserId, ...status.author, readings: [...current,...saved] } };
        if (index < 0) rows.push(combined);
        else rows[index] = combined;
    }
    return rows.length ? rows : input?.relationshipStatuses;
}

export function buildDashboardRoleStore({ view, people, config, currentUserId, currentUserName, importedRoles = [] }) {
    const imported = new Map(importedRoles.map(role => [role.characterId, role]));
    const roles = people.map(person => {
        const source = imported.get(person.key);
        return {
            id: person.key, name: person.name, kind: person.kind, aliases: [...(person.aliases ?? [])],
            status: person.paused ? 'pending' : 'ready',
            source: person.kind === 'user' ? '用户人设' : person.kind === 'char' ? '当前角色卡'
                : source ? `世界书 · ${source.profileSource === 'world' ? '已确认' : '已收录'}` : '正文角色 · 已确认',
            ...(source?.sourceEntryId && { sourceEntryId: source.sourceEntryId }),
            ...(source?.profile && { profileExcerpt: source.profile }),
        };
    });
    const init = view?.init;
    return {
        roles,
        overrides: structuredClone(config?.characterModuleOverrides ?? {}),
        roster: [...(view?.roster?.roleIds ?? view?.init?.roleIds ?? [])],
        moduleSwitches: structuredClone(view?.roster?.moduleSwitches ?? {}),
        globalInjection: Object.fromEntries(['injectEmotion', 'injectDesire', 'injectRelationship', 'injectPersonality', 'injectBodyState', 'authorGameInject']
            .map(key => [key, Boolean(config?.[key])])),
        ...(init && ['quick', 'fromNow', 'full'].includes(init.mode) && {
            initialization: { mode: init.mode, useAnima: init.useAnima === true,
                roleIds: [...(init.roleIds ?? [])],
                ...(init.confirmedBackground?.text && { backgroundFact: init.confirmedBackground.text }) },
        }),
        currentUserId, currentUserName,
    };
}

function recordFromReading(row, namesById, dateFormat, status = 'accepted') {
    const characters = row.summary?.characters ?? [];
    const sections = [];
    if (characters.some(character => character.emotions && Object.keys(character.emotions).length)) sections.push('情绪');
    if (characters.some(character => character.desires?.length)) sections.push('欲望');
    if (characters.some(character => character.realtime)) sections.push('实时状态');
    if (characters.some(character => character.relationship && Object.keys(character.relationship).length)) sections.push('关系');
    if (characters.some(character => character.personality && Object.keys(character.personality).length)) sections.push('人格');
    const names = characters.map(character => namesById.get(character.characterId) ?? character.characterId);
    let excerpt = '', chars = 0;
    for (const message of row.current ?? []) {
        if (typeof message?.text !== 'string') continue;
        const trimmed = message.text.trim();
        if (trimmed) excerpt = trimmed;
        // Count Unicode code points without allocating an array of the whole message.
        for (const _ of message.text) chars++;
    }
    const date = row.sentAt ? new Date(row.sentAt) : null;
    return {
        id: row.turnId ?? row.id, floor: Number.isSafeInteger(row.position) && row.position >= 0 ? row.position + 1 : 0,
        role: names.join('、') || '本楼未写入角色', status,
        time: date ? (Number.isNaN(date.getTime()) ? date.toString() : dateFormat.format(date)) : '存档未记录时间',
        sections, version: 'four-modules-v2-d8.1', chars,
        excerpt: excerpt || (characters.length ? `本楼已保存 ${characters.length} 位角色的状态摘要：${names.join('、')}。` : '本楼没有写入角色状态摘要。'),
    };
}

export async function readDashboardTimeline(view, people) {
    if (!view?.activeReadings) return { records: [], emotionHistory: {}, vitalsProjection: undefined };
    const ids = view.activeReadingIds ?? [];
    const afterId = ids.length > 6 ? ids[ids.length - 7] : undefined;
    const active = await view.activeReadings(afterId);
    const historical = await view.historicalReadings();
    const namesById = new Map(people.map(person => [person.key, person.name]));
    const dateFormat = new Intl.DateTimeFormat('zh-CN', {
        year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hour12: false,
    });
    const records = active.map(row => recordFromReading(row, namesById, dateFormat));
    const latest = records.at(-1) ?? null;
    for (const row of historical) {
        const status = row.status === 'failed' || row.status === 'noncurrent' ? row.status : 'check';
        records.push(recordFromReading(row, namesById, dateFormat, status));
    }
    records.sort((a, b) => b.floor - a.floor || String(b.id).localeCompare(String(a.id)));
    const emotionHistory = {};
    for (const row of active) {
        for (const character of row.summary?.characters ?? []) {
            for (const [rootId, value] of Object.entries(character.emotions ?? {})) {
                if (!Number.isFinite(value)) continue;
                const key = `${character.characterId}/${rootId}`;
                (emotionHistory[key] ??= []).push(value);
            }
        }
    }
    return { records, emotionHistory, latest };
}

/** Build a read-only view for the current chat. Opening a panel never creates a turn. */
export function buildDashboardSnapshot({ view, people, currentUserId, currentUserName, busy, version,
    config, importedRoles = [], timeline = {}, vitals = {} }) {
    const state = currentPlayerRelationships(view?.state, currentUserId) ?? { characters: {} };
    const input = view?.activeHeadInput ?? view?.storedInput;
    const paired = currentUserId && input?.frame?.currentUserId === currentUserId ? input : undefined;
    const roles = people.filter(person => ['char', 'npc'].includes(person.kind));
    const importedModules = new Map(importedRoles.map(role => [role.characterId, role.modules]));
    const projectionRoles = roles.map(person => ({
        characterId: person.key,
        modules: person.paused ? [] : ['emotion', 'desire', 'state', 'relationship', 'personality']
            .filter(key => {
                const moduleKey = key === 'relationship' ? 'relation' : key;
                const override = view?.roster?.moduleSwitches?.[person.key]?.[moduleKey];
                const modules = person.modules ?? importedModules.get(person.key);
                return typeof override === 'boolean' ? override : modules?.[moduleKey]?.analyze !== false;
            }),
    }));
    const calculation = projectTurnCalculation({ ...state, currentUserId }, 'committed', projectionRoles) ?? { characters: [] };
    const projectedById = new Map(calculation.characters.map(character => [character.characterId, character]));
    const characters = Object.create(null);
    for (const { key: id, name, paused } of roles) {
        const saved = state.characters?.[id];
        const projected = projectedById.get(id);
        characters[id] = {
            ...saved, name, initialized: Boolean(saved && !paused),
            emotion: projected?.emotion ?? saved?.emotion, desire: projected?.desire ?? saved?.desire,
            desireProjections: saved?.desireProjections, realtime: projected?.realtime ?? saved?.realtime,
            loadChanges: saved?.loadChanges, personality: projected?.personality ?? saved?.personality,
            relationship: projected?.relationship, relationshipState: saved?.relationshipState, authorRelationship: saved?.authorRelationship,
            vitals: vitals[id],
        };
    }
    const relationship = relationshipSection(paired, characters, currentUserId);
    const sections = paired?.sections || relationship ? { ...(paired?.sections ?? {}), ...relationship } : undefined;
    return {
        version, roles: roles.map(({ key: id, name, kind, paused, aliases }) => ({ id, name, kind, paused, aliases })),
        currentUserId, currentUserName, state: { ...state, currentUserId, characters }, calculation, busy,
        frame: paired && { currentUserId, currentUserName, ledgerEntries: paired.frame.ledgerEntries },
        sections,
        relationshipStatuses: relationshipStatuses(paired, characters, currentUserId),
        records: timeline.records ?? [], emotionHistory: timeline.emotionHistory ?? {}, latest: timeline.latest ?? null,
        injection: view?.activeHeadPresentation?.xml ?? null,
        roleStore: buildDashboardRoleStore({ view, people, config, currentUserId, currentUserName, importedRoles }),
    };
}

export function dashboardWorldbooks(result) {
    const entriesByBook = new Map(result.loadedBooks.map(name => [name, []]));
    for (const entry of result.entries) entriesByBook.get(entry.book)?.push(entry);
    const books = result.loadedBooks.map((name, index) => ({
        id: `book-${index}`, name, scope: '酒馆当前聊天关联', failed: false,
        entries: entriesByBook.get(name).map(entry => ({
            ...entry, id: entry.entryId, uid: (() => { try { return JSON.parse(entry.entryId).at(-1); } catch { return entry.entryId; } })(),
            keyword: entry.matchedKeyword ?? '', keys: entry.matchedKeyword ? [entry.matchedKeyword] : [],
            keysAreRegex: false, disabled: !entry.canImport,
        })),
    }));
    return { books, failedBooks: [...result.failedBooks], totalBooks: result.books.length };
}
