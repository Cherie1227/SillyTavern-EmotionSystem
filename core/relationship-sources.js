// External values keep their original units. A binding grants access to one
// named scalar for one actor/player pair, never to a preset or variable dump.
import { relationshipSubject, relationshipSubjectFields } from './relationship-direction.js';
const kinds = new Set(['status', 'local', 'global']);
const scales = new Set(['native', 'signed', 'legacy_50_neutral', 'intensity100', 'negative100']);
const fields = new Set(['liking', 'trust', 'care', 'romance', 'resentment']);
const builtins = new Set(['main', 'nsfw', 'jailbreak', 'worldInfoBefore', 'worldInfoAfter', 'charDescription',
    'charPersonality', 'scenario', 'personaDescription', 'dialogueExamples', 'chatHistory', 'enhanceDefinitions']);
const privateName = /(?:api[_ .-]?key|access[_ .-]?token|refresh[_ .-]?token|password|credential|authorization|client[_ .-]?secret|私钥|密钥|密码)/iu;
const reserved = new Set(['__proto__', 'constructor', 'prototype']);
const trim = value => typeof value === 'string' ? value.trim() : '';
const unique = items => [...new Set(items)];
const literal = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function validKey(key) {
    return key && !reserved.has(key) && !privateName.test(key) && !/[\u0000-\u001f<>]/u.test(key);
}

export function readRelationshipBindings(value = []) {
    if (typeof value === 'string') value = value.trim() ? JSON.parse(value) : [];
    if (!Array.isArray(value)) throw new Error('关系读数绑定须为 JSON 数组。');
    const keys = new Set();
    return value.map((raw, index) => {
        const bad = message => { throw new Error(`第 ${index + 1} 个关系读数绑定：${message}`); };
        const key = trim(raw?.key), kind = trim(raw?.kind), actor = trim(raw?.actor), playerKey = trim(raw?.playerKey);
        if (!validKey(key) || !kinds.has(kind) || !actor || !playerKey || actor === '*' || playerKey === '*') {
            bad('请指定有效标识、读取类型、角色 ID 与当前玩家人设 ID。');
        }
        if (raw.subjectSide && !['actor', 'user'].includes(raw.subjectSide)) bad('关系数值方向无效。');
        const identity = JSON.stringify([actor, playerKey, key, relationshipSubject(raw)]);
        if (keys.has(identity)) bad('同一角色与玩家的绑定标识重复。');
        keys.add(identity);
        const field = trim(raw.field), scope = trim(raw.scope), scale = trim(raw.scale) || 'native';
        if ((field && !fields.has(field)) || !scales.has(scale)) bad('关系字段或量表无法识别。');
        if (['negative100', 'intensity100'].includes(scale) && field !== 'resentment') bad('此强度刻度仅适用于怨恨。');
        if (scale === 'legacy_50_neutral' && !['liking', 'trust'].includes(field)) bad('50 中立的原量表仅映射到好感或信任。');
        const row = { key, kind, actor, playerKey, field, scope, scale, ...relationshipSubjectFields(raw) };
        const byTag = kind === 'status';
        if (byTag) {
            row.tag = trim(raw.tag);
            if (!/^[\p{L}_][\p{L}\p{N}_.:-]*$/u.test(row.tag)) bad('状态栏标签名无效。');
        }
        const suffix = byTag ? 'Label' : 'Name', base = byTag ? 'label' : 'name';
        for (const prop of [base, 'opportunity' + suffix, 'initiator' + suffix, 'recipient' + suffix]) {
            const name = trim(raw[prop]);
            if ((prop === base || name) && !validKey(name)) bad('请指定有效、非敏感的字段或变量名。');
            if (name) row[prop] = name;
        }
        return row;
    });
}

export function normalizeRelationshipSettings(config = {}) {
    let bindings = [];
    try { bindings = readRelationshipBindings(config?.relationshipBindings); } catch { /* malformed imports grant no access */ }
    return {
        relationshipRuleText: trim(config?.relationshipRuleText),
        relationshipAutoRules: config?.relationshipAutoRules !== false,
        relationshipPromptIds: unique((Array.isArray(config?.relationshipPromptIds) ? config.relationshipPromptIds : []).map(trim).filter(Boolean)),
        relationshipBindings: bindings,
    };
}

// The stock Chat Completion prompt manager uses the enabled global order,
// dummy character id 100001. Unselected or trigger-limited entries may still
// be present in chatCompletionSettings.prompts, so that list alone is insufficient.
function activeEntries(context, generationType) {
    if (context?.mainApi !== 'openai') return [];
    const settings = context.chatCompletionSettings;
    if (!Array.isArray(settings?.prompts) || !Array.isArray(settings.prompt_order)) return [];
    const order = settings.prompt_order.find(row => String(row?.character_id) === '100001')?.order;
    if (!Array.isArray(order)) return [];
    const entries = new Map(settings.prompts.filter(row => row && typeof row === 'object')
        .map(row => [row.identifier, row]));
    const ids = unique(order.filter(row => row?.enabled === true).map(row => row.identifier));
    return ids.map(id => entries.get(id)).filter(row => {
        if (!row || !trim(row.identifier) || !trim(row.content) || builtins.has(row.identifier) || row.marker || row.system_prompt
            || row.hidden || row.enabled === false) return false;
        const triggers = row.injection_trigger;
        if (triggers == null) return true;
        return Array.isArray(triggers) && (!triggers.length || triggers.includes(generationType));
    });
}

export function listRelationshipPrompts(context, { generationType = 'normal' } = {}) {
    return activeEntries(context, generationType).map(row => ({
        id: row.identifier, name: trim(row.name) || row.identifier, active: true,
    }));
}

const ruleTitle = /^(?:[\s\p{P}\p{S}]*)(?:角色)?(?:关系(?:规则|阶段|状态)|好感(?:度|规则|阶段|系统)|恋爱阶段|行动规则|决策规则|relationship[ _-]*(?:rules?|stages?)|affection[ _-]*(?:rules?|stages?)|decision[ _-]*rules?)(?:[\s\p{P}\p{S}0-9]*)$/iu;
const ruleBlock = /<(relationship_rules|relationship_stages|decision_rules|关系规则|关系阶段|好感规则|决策规则)\s*>([\s\S]*?)<\/\1\s*>/giu;
const executable = /<\/?(?:script|iframe|style)\b|<%|\{\{\s*(?:setvar|setglobalvar|addvar|addglobalvar|run|input|pipe)(?=::|\s*\}\})|^\s*\/(?:run|setvar|setglobalvar|send)\b/im;
const dynamicTemplate = /\{\{\s*(?:if|switch|elseif|else|random|pick|roll)(?:\s|::|\}\})/i;
const secretContent = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[\w.+/=-]{15,}|\bsk-[\w-]{20,}|(?:api[_-]?key|password|access[_-]?token)\s*["']?\s*[:=]\s*["']?[\w+/.-]{8,}/iu;

function staticDefinition(value) {
    const text = trim(value);
    return text && !executable.test(text) && !dynamicTemplate.test(text) && !secretContent.test(text) ? text : '';
}

function definitions(context, settings, generationType) {
    const result = {};
    const manual = staticDefinition(settings.relationshipRuleText);
    if (manual) result['preset:manual'] = manual;
    const selected = new Set(settings.relationshipPromptIds);
    for (const entry of activeEntries(context, generationType)) {
        let text = '';
        if (selected.has(entry.identifier) || (settings.relationshipAutoRules && ruleTitle.test(entry.name))) {
            text = staticDefinition(entry.content);
        } else if (settings.relationshipAutoRules && !executable.test(entry.content) && !dynamicTemplate.test(entry.content)) {
            text = [...entry.content.matchAll(ruleBlock)].map(match => staticDefinition(match[2])).filter(Boolean).join('\n');
        }
        if (text) result['preset:' + entry.identifier] = text;
    }
    return result;
}

function scalar(input) {
    if (typeof input === 'number') return Number.isFinite(input) ? input : null;
    if (typeof input === 'boolean') return input;
    const text = trim(input);
    if (!text || /[\r\n<>{}]/u.test(text) || secretContent.test(text)) return null;
    if (/^(?:true|false)$/i.test(text)) return text.toLowerCase() === 'true';
    const numeric = text.replace(/^−/u, '-').match(/^([+-]?(?:\d+\.?\d*|\.\d+))(?:\s*\/\s*100|\s*[%％])?$/u);
    return numeric ? (Number.isFinite(Number(numeric[1])) ? Number(numeric[1]) : null) : text;
}

function getVariable(context, kind, name) {
    const api = context.variables?.[kind];
    const store = kind === 'local' ? context.chatMetadata?.variables : context.extensionSettings?.variables?.global;
    try {
        if (typeof api?.has === 'function' && typeof api?.get === 'function') {
            return api.has(name) ? scalar(api.get(name)) : null;
        }
        return store && Object.hasOwn(store, name) ? scalar(store[name]) : null;
    } catch { return null; }
}

function namedAttribute(attrs, names) {
    const match = attrs.match(new RegExp('(?:^|\\s)(?:' + names + ')\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')', 'iu'));
    return match ? (match[1] ?? match[2]) : '';
}

function explicitStatusIdentity(body, keys) {
    // A message may describe another NPC's panel. Honor authorship inside
    // JSON and plain status blocks as well as attributes on the outer tag.
    const text = body.trim();
    if (text.startsWith('{')) {
        try {
            const obj = JSON.parse(text);
            return keys.filter(key => Object.hasOwn(obj || {}, key)).map(key => String(obj[key]).trim()).filter(Boolean);
        } catch { return []; }
    }
    return keys.map(key => statusValue(body, key)).filter(value => value != null).map(String);
}

function findStatusRow(context, binding, options) {
    const tag = literal(binding.tag);
    const nodes = String(options.rawMessage || '').matchAll(new RegExp('<' + tag + '(?=[\\s>])([^>]*)>([\\s\\S]*?)<\\/' + tag + '\\s*>', 'giu'));
    const matches = [];
    for (const [, attrs, body] of nodes) {
        const id = namedAttribute(attrs, 'actor|character|角色');
        const player = namedAttribute(attrs, 'player|user|玩家');
        const actors = [id, ...explicitStatusIdentity(body, ['actor', 'character', '角色'])].filter(Boolean);
        const players = [player, ...explicitStatusIdentity(body, ['player', 'user', '玩家'])].filter(Boolean);
        if ((options.requireStatusPlayer && !players.length) || (options.requireStatusActor && !actors.length)) continue;
        if (actors.some(value => value !== binding.actor && value !== options.characterName)) continue;
        if (players.some(value => value !== binding.playerKey && value !== options.playerName)) continue;
        // An unlabelled status block belongs only to a verified message author.
        // In a single-character chat its active character can establish authorship.
        const current = context.characters?.[context.characterId];
        const author = options.messageActorId || (context.groupId == null ? current?.avatar : '');
        if (!actors.length && author !== binding.actor) continue;
        matches.push(body);
    }
    return matches.length === 1 ? matches[0] : null;
}

function statusValue(body, label) {
    if (!body) return null;
    // Structured JSON, or one exact key per line, optionally separated by basic HTML layout tags.
    const text = body.trim();
    if (text.startsWith('{')) {
        try {
            const row = JSON.parse(text);
            return row && Object.hasOwn(row, label) ? scalar(row[label]) : null;
        } catch { return null; }
    }
    const lines = text.replace(/<br\s*\/?\s*>|<\/(?:div|p|li|tr)>/giu, '\n').replace(/<[^>]*>/gu, ' ').split(/\r?\n/u);
    const rule = new RegExp('^\\s*' + literal(label) + '\\s*[:：=]\\s*(.*?)\\s*$', 'u');
    const matches = lines.map(line => line.match(rule)).filter(Boolean);
    return matches.length === 1 ? scalar(matches[0][1]) : null;
}

export function captureRelationshipSources(context = {}, config = {}, options = {}) {
    const settings = normalizeRelationshipSettings(config);
    const actor = trim(options.characterId), playerKey = trim(options.playerKey), turnId = trim(options.turnId);
    const phase = options.phase === 'end' ? 'end' : 'pre';
    const named = settings.relationshipBindings.filter(row => row.actor === actor && row.playerKey === playerKey);
    const readings = [];
    for (const row of named) {
        const byTag = row.kind === 'status';
        if (byTag && phase !== 'end') continue;
        const body = byTag ? findStatusRow(context, row, options) : null;
        const read = name => byTag ? statusValue(body, name) : getVariable(context, row.kind, name);
        const value = read(byTag ? row.label : row.name);
        if (value == null) continue;
        const result = { key: row.key, source: row.key, actor, playerKey, scope: row.scope, field: row.field, ...relationshipSubjectFields(row),
            value, scale: row.scale, phase, turnId };
        const suffix = byTag ? 'Label' : 'Name';
        for (const [key, dest] of [['opportunity', 'opportunityId'], ['initiator', 'initiator'], ['recipient', 'recipient']]) {
            if (!row[key + suffix]) continue;
            const datum = read(row[key + suffix]);
            if (datum != null) result[dest] = String(datum);
        }
        readings.push(result);
    }
    const bindings = named.map(row => {
        // Reusing a display key for a different source invalidates yesterday's
        // reading, even when the old and new values have the same scale.
        const locator = JSON.stringify([row.kind, row.tag, row.name, row.label, row.opportunityName, row.opportunityLabel,
            row.initiatorName, row.initiatorLabel, row.recipientName, row.recipientLabel]);
        return { key: row.key, source: row.key, kind: row.kind, field: row.field, scope: row.scope, scale: row.scale, locator, ...relationshipSubjectFields(row) };
    });
    return { definitions: definitions(context, settings, options.generationType), readings, phase, turnId, actor, playerKey, bindings };
}
