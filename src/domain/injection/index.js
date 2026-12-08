import { p } from '../params/index.js';
import { findPresentRoleIds, selectRoleQuota } from '../roles/index.js';
import { fromAbsMinutes } from '../time/index.js';
import { characterNodes, compareNodes } from './characters.js';
import { buildGuides } from './guides.js';
import { injectionLimit } from './limits.js';
import { lengthOf, node, printable, xmlText } from './xml.js';

const moduleSettings = { emotion: 'injectEmotion', desire: 'injectDesire', state: 'injectBodyState',
    relation: 'injectRelationship', personality: 'injectPersonality' };
const stateKeys = { emotion: 'emotion', desire: 'desire', state: 'realtime', relation: 'relationship', personality: 'personality' };
const parts = ['emotions', 'desires', 'mood', 'load', 'relationship', 'personality'];
const groups = new Set(['emotions', 'desires', 'personality']);
const roleOrdinal = new Intl.NumberFormat('zh-CN-u-nu-hanidec', {useGrouping:false});

function indexCharacters(characters) {
    return Array.isArray(characters) ? new Map(characters.map(row => [row.characterId, row]))
        : new Map(Object.entries(characters ?? {}).map(([id, row]) => [id, { ...row, characterId: id }]));
}

function authorGame(ledger, settings, diagnostics, owners, soleOwner, currentUserId) {
    if (!settings.authorGameInject || !ledger) return '';
    if (ledger.enabled !== true) throw new RangeError('开启作者注入前须启用该账本的记账');
    if (ledger.targetId && ledger.targetId !== currentUserId) return '';
    const defaultOwner = ledger.characterId ?? soleOwner;
    const clean = (value, limit, label) => {
        if (typeof value !== 'string' || !value.length) return false;
        if (printable(value, limit) && !/\p{Decimal_Number}/u.test(value)) return true;
        diagnostics.push({ code: 'invalid-author-game-text', label });
        return false;
    };
    const byOwner = new Map();
    const add = (owner, xml) => byOwner.set(owner, (byOwner.get(owner) ?? '') + xml);
    const ownedEntries = (ledger.entries ?? []).filter(entry => owners.has(entry.characterId ?? defaultOwner)
        && (!entry.targetId || entry.targetId === currentUserId));
    for (const entry of ownedEntries.slice(0, p('P-LED-01'))) {
        if (entry.stageAmbiguous || !clean(entry.key, Infinity, 'key') || !clean(entry.stageName, Infinity, 'stage')) continue;
        const stage = entry.stages?.find(s => s.name === entry.stageName);
        const behavior = stage?.behavior ?? entry.behavior;
        add(owners.get(entry.characterId ?? defaultOwner), node('ledger', { key: entry.key, stage: entry.stageName },
            clean(behavior, p('P-LED-02'), 'behavior') ? node('behavior', {}, xmlText(behavior)) : ''));
    }
    const hints = Array.isArray(ledger.hint) ? ledger.hint : [ledger.hint];
    const seenHints = new Set();
    for (const hint of hints) {
        const owner = owners.get(hint?.characterId ?? defaultOwner);
        if (!owner || !hint) continue;
        if (seenHints.has(owner)) {
            diagnostics.push({ code: 'duplicate-author-game-hint' });
            continue;
        }
        seenHints.add(owner);
        const value = typeof hint === 'string' ? hint : hint.text;
        if (clean(value, p('P-LED-04'), 'hint')) add(owner, node('ledger_hint', {}, xmlText(value)));
    }
    const groups = [...byOwner].map(([name, children]) => node('owner', {name}, children));
    const xml = groups.length ? node('author_game', {}, groups.join('')) : '';
    const budget = injectionLimit(settings, 'injectionAuthorGameChars');
    const actual = lengthOf(xml);
    if (actual <= budget) return xml;
    diagnostics.push({ code: 'author-game-over-budget', budget, actual });
    return '';
}

// Numeric IDs and avatar paths are for storage; use registered spoken names in the prompt.
function injectionNames(roles, currentUserId, currentUserName) {
    const normalized = text => typeof text === 'string' ? text.normalize('NFKC').trim().toLowerCase() : '';
    const names = new Map(roles.map(role => [role.characterId, role.characterName ?? role.name]));
    if (currentUserId) names.set(currentUserId, currentUserName);
    const aliases = new Map(roles.map(role => [role.characterId, (Array.isArray(role.aliases) ? role.aliases : [])
        .filter(alias => printable(alias) && !names.has(alias) && /^[\p{L}][\p{L}\p{M} ·・'’-]*$/u.test(alias))]));
    const owners = new Map();
    for (const [id, name] of names) {
        for (const word of [name, ...(aliases.get(id) ?? [])]) {
            const key = normalized(word);
            if (!owners.has(key)) owners.set(key, new Set());
            owners.get(key).add(id);
        }
    }
    const used = new Set(owners.keys());
    for (const [id, name] of [...names].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
        // Current desire targets can use registered names containing story numbers.
        // Disambiguate these names alongside the others before each field applies its own output policy.
        if (!normalized(name) || owners.get(normalized(name)).size === 1) continue;
        const alias = (aliases.get(id) ?? []).find(word => owners.get(normalized(word)).size === 1);
        let label = alias ? name + '（' + alias + '）' : id === currentUserId ? name + '（玩家）' : null;
        if (!label || used.has(normalized(label))) {
            let ordinal = 1;
            do { label = name + '（同名·' + roleOrdinal.format(ordinal) + '）'; ordinal++; }
            while (used.has(normalized(label)));
        }
        names.set(id, label);
        used.add(normalized(label));
    }
    return names;
}

function renderBlock(block) {
    if (!block.items.length) return '';
    const sections = parts.map(part => {
        const content = block.items.filter(item => item.part === part).map(item => item.xml).join('');
        return content && groups.has(part) ? node(part, {}, content) : content;
    });
    return node('character', { name: block.name, role: block.role }, sections.join(''));
}

function fit(blocks, limit, wholeTree, diagnostics) {
    if (limit === 0) {
        for (const block of blocks) block.items.length = 0;
        return '';
    }
    const render = selected => {
        const content = selected.map(renderBlock).join('');
        if (wholeTree && !content && lengthOf('<characters/>') > limit) return '';
        return wholeTree ? node('characters', {}, content) : content;
    };
    let xml = render(blocks);
    if (lengthOf(xml) <= limit) return xml;
    // A longer priority prefix can only add XML. Find the largest fitting prefix
    // without serializing the entire tree once per discarded item.
    const ordinary = blocks.flatMap(block => block.items).filter(item => !item.protected).sort(compareNodes);
    const select = count => {
        const keep = new Set(ordinary.slice(0, count));
        return blocks.map(block => ({ ...block, items: block.items.filter(item => item.protected || keep.has(item)) }));
    };
    let low = 0;
    let high = ordinary.length;
    while (low < high) {
        const count = Math.ceil((low + high) / 2);
        if (lengthOf(render(select(count))) <= limit) low = count;
        else high = count - 1;
    }
    const selected = select(low);
    for (const [index, block] of blocks.entries()) block.items = selected[index].items;
    xml = render(blocks);
    if (lengthOf(xml) > limit) diagnostics.push({ code: wholeTree ? 'forced-characters-over-budget' : 'forced-character-over-budget',
        ...(!wholeTree && { characterId: blocks[0].id }), budget: limit, actual: lengthOf(xml),
        protected: blocks.flatMap(block => block.items).filter(item => item.protected).length,
        forced: blocks.flatMap(block => block.items).filter(item => item.forced).length });
    return xml;
}

function formatTime(storyMinute) {
    const t = fromAbsMinutes(storyMinute);
    if (!t) return '时间未知';
    return t.year + '年' + t.month + '月' + t.day + '日 ' + String(t.hour).padStart(2, '0') + ':' + String(t.minute).padStart(2, '0');
}

/** Serialize one accepted state projection. No input state, evidence, host variable or setting is mutated. */
export function buildTurnInjection({ characters, previousCharacters, roles = [], current = [], currentUserId, currentUserName,
    settings = {}, storyMinute, authorLedger, evidenceById = {} }) {
    const diagnostics = [];
    if (settings.enabled === false || settings.injectEnabled === false) return { xml: '', diagnostics, forcedDesires: [] };
    const known = indexCharacters(characters);
    const before = indexCharacters(previousCharacters);
    const names = injectionNames(roles, currentUserId, currentUserName);
    const participants = roles.filter(role => !role.paused && role.trackingEnabled !== false);
    const refs = new Set(current.map(msg => msg.messageRef).filter(Boolean));
    const getRelationship = (id, target) => {
        const who = known.get(id);
        const relation = who?.relationship;
        const author = who?.authorRelationship;
        const values = { ...(relation?.targetId === target && (relation.characterId === undefined || relation.characterId === id) ? relation.fields : {}) };
        if (author?.state?.targetId === target && author.state.characterId === id) {
            for (const field of author.mappedFields) delete values[field];
            Object.assign(values, author.fields);
        }
        return { characterId: id, targetId: target, values };
    };
    const quota = selectRoleQuota({
        roles: participants, direction: 'inject', limit: settings.injectionRoleLimit ?? p('P-INJ-01'), currentUserId, getRelationship,
        presentIds: findPresentRoleIds({ roles, currentMessages: current }),
        hasModuleState(id, module) {
            const override = settings.characterModuleOverrides?.[id] ?? (id === currentUserId ? settings.characterModuleOverrides?.__user__ : undefined);
            const flag = moduleSettings[module];
            if (settings[flag] === false || override?.[flag] === false) return false;
            const row = known.get(id);
            if (module !== 'relation') return Boolean(row?.[stateKeys[module]]);
            if (id === currentUserId || !currentUserId) return false;
            const pair = row?.relationship;
            const author = row?.authorRelationship?.state;
            return (pair?.targetId === currentUserId && (pair.characterId === undefined || pair.characterId === id)
                && Object.entries(pair.fields ?? {}).some(([field, value]) => Number.isFinite(value) && !pair.unobservedFields?.includes(field)))
                || (author?.targetId === currentUserId && author.characterId === id
                    && author.entries?.some(entry => entry.field && entry.stageName && !entry.stageAmbiguous));
        },
    });
    for (const code of ['skippedNotPresent', 'truncatedByQuota']) {
        for (const characterId of quota[code]) diagnostics.push({ code, characterId });
    }
    const blocks = [];
    const roleBudget = injectionLimit(settings, 'injectionRoleChars');
    for (const { characterId, modules } of quota.selected) {
        const person = roles.find(r => r.characterId === characterId);
        const name = names.get(characterId);
        if (!printable(name)) {
            diagnostics.push({ code: 'invalid-injection-role-name', characterId });
            continue;
        }
        let role = person.role;
        if (!['char', 'npc', 'user', 'improvised'].includes(role)) {
            diagnostics.push({ code: 'unknown-injection-role', characterId });
            role = 'npc';
        }
        const items = characterNodes({ character: known.get(characterId), previous: before.get(characterId), modules,
            settings, names, currentUserId, currentUserName: names.get(currentUserId), refs, evidenceById });
        const block = { id: characterId, role, name, items };
        fit([block], roleBudget, false, diagnostics);
        if (block.items.length) blocks.push(block);
    }
    const characterXml = fit(blocks, injectionLimit(settings, 'injectionTotalChars'), true, diagnostics);
    // The host may re-render a committed turn with current display switches. Its observed author stages
    // and literal behaviors are already in that turn; rendering never reads today's card as past evidence.
    const committedLedger = { enabled: settings.authorLedgerEnabled === true, entries: [] };
    const owners = new Map();
    committedLedger.hint = [];
    for (const {characterId, role} of participants) {
        const owner = names.get(characterId);
        if (characterId === currentUserId || role === 'user' || !printable(owner)
            || settings.characterModuleOverrides?.[characterId]?.authorGameInject === false) continue;
        owners.set(characterId, owner);
        const state = known.get(characterId)?.authorRelationship?.state;
        if (state?.targetId === currentUserId && state.characterId === characterId) {
            committedLedger.entries.push(...state.entries.map(entry => ({ ...entry, characterId })));
        }
        const hint = role === 'char' && settings.authorHintsByCard?.[characterId];
        if (typeof hint === 'string' && hint) committedLedger.hint.push({characterId, text:hint});
    }
    const actors = roles.filter(row => row.characterId !== currentUserId && row.role !== 'user');
    const soleOwner = actors.length === 1 ? actors[0].characterId : undefined;
    const author = authorGame(authorLedger ?? (committedLedger.entries.length || committedLedger.hint.length ? committedLedger : null),
        settings, diagnostics, owners, soleOwner, currentUserId);
    const guides = buildGuides(settings, Boolean(author), blocks.some(block => block.items.length), diagnostics);
    const xml = node('emotion_system', {}, guides.reading + node('current_time', {}, formatTime(storyMinute)) + characterXml + author + guides.decision);
    const forcedDesires = blocks.flatMap(({ id: characterId, items }) => items.filter(item => item.forced)
        .map(item => ({ characterId, desireId: item.id })));
    return { xml, diagnostics, forcedDesires };
}
