const MAX_REQUESTS = 30;
const MAX_CHARACTERS = 2_000_000;
const CREDENTIAL_FIELD = /^(?:api[-_]?key|authorization|cookie|credentials|password|token|access[-_]?token|refresh[-_]?token|client[-_]?secret|custom_include_headers)$/iu;

function redact(value, secret, escaped) {
    if (!secret || typeof value !== 'string') return value;
    return value.replaceAll(secret, '[已隐藏]').replaceAll(escaped, '[已隐藏]');
}

const isRecord = value => value && typeof value === 'object' && !Array.isArray(value);
const hasData = value => value !== undefined && value !== null && (!Array.isArray(value) || value.length > 0)
    && (!isRecord(value) || Object.keys(value).length > 0);
const pick = (source, keys) => Object.fromEntries(keys.flatMap(key => Object.hasOwn(source, key) ? [[key, source[key]]] : []));

function inputGroups(input) {
    const groups = [];
    const add = (label, data) => {
        if (hasData(data)) groups.push({ label, text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) });
    };
    const { messages, quietPrompt, ...parameters } = input;
    add('请求参数', parameters);
    add('送交酒馆的生成提示词', quietPrompt);
    let systems = 0;
    for (const { role, content } of messages ?? []) {
        if (role === 'system') {
            add('系统提示词 ' + (++systems), content);
            continue;
        }
        let part;
        try { part = JSON.parse(content); } catch { /* A plain message is shown as sent. */ }
        if (!isRecord(part)) {
            add(role === 'user' ? '用户消息' : role, content);
            continue;
        }
        const { current, context, animaRecall, bootstrapHistory, roles, playerProfile, player, sources, authorMaterials,
            worldbookBaselineSources, relationshipMaterials: relationshipSources, ...other } = part;
        const roleRows = Array.isArray(roles) ? roles.filter(isRecord) : [];
        const bookIndexes = new Map(Array.isArray(worldbookBaselineSources)
            ? worldbookBaselineSources.filter(row => Array.isArray(row?.materialIndexes))
                .map(row => [row.characterId, new Set(row.materialIndexes)]) : []);
        add('角色名单与模块', roleRows.map(({ materials, relationshipMaterials, ...roleRow }) => roleRow));
        const materials = roleRows.flatMap(row => (Array.isArray(row.materials) ? row.materials : [])
            .map((text, materialIndex) => ({ characterId: row.characterId, materialIndex, text })));
        const fromBook = row => bookIndexes.get(row.characterId)?.has(row.materialIndex);
        add('角色卡与手动收录资料', materials.filter(row => !fromBook(row)));
        add('角色绑定世界书', materials.filter(fromBook));
        add('关系专用资料', relationshipSources);
        add('玩家人设与绑定资料', playerProfile ?? player);
        add('作者玩法资料', authorMaterials);
        add('本楼正文', current);
        add('最近楼层语境', context);
        if (isRecord(animaRecall)) {
            add('Anima 召回记忆', animaRecall.recalledMemories);
            add('Anima 近期语境', animaRecall.immediateHistory);
        }
        if (Array.isArray(bootstrapHistory)) {
            add('Anima 建档切片', bootstrapHistory.filter(row => row.sourceKind === 'animaSlice'));
            add('建档回看的历史依据', bootstrapHistory.filter(row => row.sourceKind !== 'animaSlice'));
        }
        add('本批读取的来源', sources);
        add(roles ? '判定范围与运行指令' : '消息字段', other);
    }
    return groups;
}

/** Request content is kept only in this page session, outside of the chat archive and settings. */
export function createRequestInputs({ now = Date.now, limit = MAX_REQUESTS, budget = MAX_CHARACTERS } = {}) {
    let sequence = 0;
    let size = 0;
    const rows = [];

    function record(owner, { stage, mode, floor, trigger, input, secret }) {
        const escaped = secret && JSON.stringify(secret).slice(1, -1);
        const raw = JSON.stringify(input, (key, value) => CREDENTIAL_FIELD.test(key) ? undefined : redact(value, secret, escaped));
        const entry = {
            id: String(++sequence), time: now(), stage, mode,
            ...(Number.isSafeInteger(floor) && { floor }), ...(trigger && { trigger }),
            ...(input.model && { model:redact(input.model, secret, escaped) }),
            ...(typeof input.stream === 'boolean' && { stream:input.stream }),
        };
        rows.push({ owner, entry, raw });
        size += raw.length;
        while (rows.length > 1 && (rows.length > limit || size > budget)) size -= rows.shift().raw.length;
    }

    return {
        record,
        list: owner => rows.filter(row => row.owner === owner).map(row => row.entry).reverse(),
        read(owner, id) {
            const row = rows.find(row => row.owner === owner && row.entry.id === id);
            if (!row) return null;
            return { entry: row.entry, groups: inputGroups(JSON.parse(row.raw)), raw: row.raw };
        },
    };
}
