import { p } from '../params/index.js';
import { findPresentRoleIds, selectRoleQuota } from '../roles/index.js';
import { fromAbsMinutes } from '../time/index.js';
import { characterNodes, compareNodes } from './characters.js';
import { buildGuides } from './guides.js';
import { lengthOf, node, printable, xmlText } from './xml.js';

const moduleSettings = { emotion: 'injectEmotion', desire: 'injectDesire', state: 'injectBodyState',
    relation: 'injectRelationship', personality: 'injectPersonality' };
const stateKeys = { emotion: 'emotion', desire: 'desire', state: 'realtime', relation: 'relationship', personality: 'personality' };
const parts = ['emotions', 'desires', 'mood', 'load', 'relationship', 'personality'];
const groups = new Set(['emotions', 'desires', 'personality']);

function indexCharacters(characters) {
    return Array.isArray(characters) ? new Map(characters.map(row => [row.characterId, row]))
        : new Map(Object.entries(characters ?? {}).map(([id, row]) => [id, { ...row, characterId: id }]));
}

function authorGame(ledger, settings, diagnostics) {
    if (!settings.authorGameInject || !ledger) return '';
    if (ledger.enabled !== true) throw new RangeError('开启作者注入前须启用该账本的记账');
    const clean = (value, limit, label) => {
        if (typeof value !== 'string' || !value.length) return false;
        if (printable(value, limit) && !/\p{Decimal_Number}/u.test(value)) return true;
        diagnostics.push({ code: 'invalid-author-game-text', label });
        return false;
    };
    const rows = [];
    for (const entry of (ledger.entries ?? []).slice(0, p('P-LED-01'))) {
        if (entry.stageAmbiguous || !clean(entry.key, Infinity, 'key') || !clean(entry.stageName, Infinity, 'stage')) continue;
        const stage = entry.stages?.find(s => s.name === entry.stageName);
        const behavior = stage?.behavior ?? entry.behavior;
        rows.push(node('ledger', { key: entry.key, stage: entry.stageName },
            clean(behavior, p('P-LED-02'), 'behavior') ? node('behavior', {}, xmlText(behavior)) : ''));
    }
    const hints = Array.isArray(ledger.hint) ? ledger.hint : [ledger.hint];
    if (hints.length > 1) diagnostics.push({ code: 'duplicate-author-game-hint' });
    if (clean(hints[0], p('P-LED-04'), 'hint')) rows.push(node('ledger_hint', {}, xmlText(hints[0])));
    const xml = rows.length ? node('author_game', {}, rows.join('')) : '';
    if (lengthOf(xml) <= p('P-INJ-18')) return xml;
    diagnostics.push({ code: 'author-game-over-budget', budget: p('P-INJ-18'), actual: lengthOf(xml) });
    return '';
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
    const render = () => {
        const content = blocks.map(renderBlock).join('');
        return wholeTree ? node('characters', {}, content) : content;
    };
    const removals = blocks.flatMap(block => block.items.filter(item => !item.protected)
        .map(item => ({ block, item }))).sort((a, b) => compareNodes(a.item, b.item));
    let xml = render();
    while (lengthOf(xml) > limit && removals.length) {
        const { block, item } = removals.pop();
        block.items.splice(block.items.indexOf(item), 1);
        xml = render();
    }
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
    const names = new Map(roles.map(role => [role.characterId, role.characterName ?? role.name]));
    if (currentUserId) names.set(currentUserId, currentUserName);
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
        roles, direction: 'inject', limit: settings.injectionRoleLimit ?? p('P-INJ-01'), currentUserId, getRelationship,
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
            settings, names, currentUserId, currentUserName, refs, evidenceById });
        const block = { id: characterId, role, name, items };
        fit([block], p('P-INJ-24'), false, diagnostics);
        if (block.items.length) blocks.push(block);
    }
    const characterXml = fit(blocks, p('P-INJ-09'), true, diagnostics);
    // The host may re-render a committed turn with current display switches. Its observed author stages
    // and literal behaviors are already in that turn; rendering never reads today's card as past evidence.
    const committedLedger = { enabled: settings.authorLedgerEnabled === true, entries: [] };
    for (const [characterId, row] of known) {
        const state = row.authorRelationship?.state;
        if (state?.targetId === currentUserId && state.characterId === characterId && characterId !== currentUserId
            && settings.characterModuleOverrides?.[characterId]?.authorGameInject !== false) {
            committedLedger.entries.push(...state.entries);
        }
    }
    committedLedger.hint = roles.filter(role => role.role === 'char' && role.characterId !== currentUserId
        && settings.characterModuleOverrides?.[role.characterId]?.authorGameInject !== false)
        .map(role => settings.authorHintsByCard?.[role.characterId]).filter(hint => typeof hint === 'string' && hint);
    const author = authorGame(authorLedger ?? (committedLedger.entries.length || committedLedger.hint.length ? committedLedger : null), settings, diagnostics);
    const guides = buildGuides(settings, Boolean(author));
    const xml = node('emotion_system', {}, guides.reading + node('current_time', {}, formatTime(storyMinute)) + characterXml + author + guides.decision);
    const forcedDesires = blocks.flatMap(({ id: characterId, items }) => items.filter(item => item.forced)
        .map(item => ({ characterId, desireId: item.id })));
    return { xml, diagnostics, forcedDesires };
}
