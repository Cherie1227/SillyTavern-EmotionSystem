const MAX_REQUESTS = 30;
const MAX_CHARACTERS = 2_000_000;
const MAX_OUTPUT_CHARACTERS = 262_144;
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

    function trim() {
        while (rows.length > 1 && (rows.length > limit || size > budget)) {
            const old = rows.shift();
            size -= old.raw.length + (old.output?.text.length ?? 0);
        }
    }

    function record(owner, { stage, mode, floor, trigger, runId, preparationMs, sinceStartMs, canEndSupplement, input, secret, trackOutput = false }, variant) {
        const escaped = secret && JSON.stringify(secret).slice(1, -1);
        const raw = JSON.stringify(input, (key, value) => CREDENTIAL_FIELD.test(key) ? undefined : redact(value, secret, escaped));
        const entry = {
            id: String(++sequence), time: now(), stage, mode, ...(runId && { runId, preparationMs, sinceStartMs }),
            ...(Number.isSafeInteger(floor) && { floor }), ...(trigger && { trigger }),
            ...(input.model && { model:redact(input.model, secret, escaped) }),
            ...(typeof input.stream === 'boolean' && { stream:input.stream }),
        };
        const output = trackOutput ? { state:'waiting', revision:0, text:'' } : null;
        const row = { owner, entry, raw, output, secret, escaped, canEndSupplement, variant };
        rows.push(row);
        size += raw.length;
        trim();
        if (!output) return;

        return update => {
            if (!rows.includes(row)) return;
            const previous = output.text.length;
            if (update.type === 'delta' || update.type === 'response') {
                if (update.text) output.firstTextMs ??= now() - entry.time;
                const cap = Math.max(0, Math.min(MAX_OUTPUT_CHARACTERS, budget - raw.length));
                const total = update.type === 'response' ? update.text.length : previous + update.text.length;
                output.text = update.type === 'response' ? update.text.slice(0, cap)
                    : output.text + update.text.slice(0, Math.max(0, cap - previous));
                output.truncated = total > cap || (update.type === 'delta' && Boolean(output.truncated));
                output.revision++;
                output.state = update.type === 'response' ? 'received' : 'streaming';
            } else if (update.type === 'error') {
                output.state = update.kind === 'abort' ? 'cancelled' : 'failed';
                output.message = redact(update.message, secret, escaped);
                output.kind = update.kind;
            } else if (update.type === 'judgement') {
                output.judgement = update.state;
                Object.assign(output, pick(update, ['recovered','expected','nominated','admitted']));
                output.reason = redact(update.reason, secret, escaped);
            } else if (update.type === 'save') {
                output.save = update.state;
                output.saveReason = redact(update.reason, secret, escaped);
                Object.assign(output, pick(update, ['archiveRevision','recordId','turnMs','writeMs']));
            }
            Object.assign(output, pick(update, ['status', 'latencyMs', 'finishReason']));
            size += output.text.length - previous;
            trim();
        };
    }

    return {
        record,
        list: owner => rows.filter(row => row.owner === owner).map(row => row.entry).reverse(),
        forFloor(owner, { message, recordId }, includeInputs) {
            return rows.flatMap(({ owner: chat, entry, variant, raw }) => {
                if (chat !== owner || entry.floor !== message.index || !entry.runId) return [];
                const output = this.readOutput(owner,entry.id);
                // A saved receipt belongs only to the active record. A failed/pending
                // run lacks that identity, so check the live message and swipe instead.
                if (output?.recordId ? output.recordId !== recordId
                    : !variant || variant.swipeId !== message.swipeId || variant.text !== message.text
                        || variant.name !== message.name || variant.isUser !== message.isUser) return [];
                return [{ ...entry, output, ...(includeInputs && { input: JSON.parse(raw) }) }];
            });
        },
        read(owner, id) {
            const row = rows.find(row => row.owner === owner && row.entry.id === id);
            if (!row) return null;
            return { entry: row.entry, groups: inputGroups(JSON.parse(row.raw)), raw: row.raw };
        },
        readOutput(owner, id, revision) {
            const row = rows.find(item => item.owner === owner && item.entry.id === id);
            if (!row?.output) return null;
            const { output, entry, secret, escaped } = row;
            const { text, ...status } = output;
            let displayText = redact(text, secret, escaped);
            // Withhold an incomplete credential while its remaining characters may be in the next chunk.
            if (secret && output.state === 'streaming') for (const value of new Set([secret, escaped])) {
                for (let n = Math.min(value.length - 1, displayText.length); n > 0; n--) {
                    if (displayText.endsWith(value.slice(0, n))) { displayText = displayText.slice(0, -n); break; }
                }
            }
            // A received response belongs to one stage. Follow the latest request
            // of that run even while the user is reading an earlier stage's text.
            const current = entry.runId && !status.save && rows.findLast(item =>
                item.owner === owner && item.entry.runId === entry.runId && item.output);
            const progress = current && {
                id:current.entry.id, runId:entry.runId, stage:current.entry.stage,
                state:current.output.state, elapsedMs:now() - current.entry.time,
                canEnd:current.canEndSupplement === true && ['waiting','streaming'].includes(current.output.state),
            };
            return { ...status, ...(progress && { progress }), ...(revision !== status.revision && { text:displayText }),
                elapsedMs:now() - entry.time };
        },
    };
}
