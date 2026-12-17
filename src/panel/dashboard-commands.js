import { dashboardConfig, dashboardPatch } from './dashboard-config.js';
import { dashboardWorldbooks } from './dashboard-snapshot.js';
import { MODEL_FIELDS, SETTING_FIELDS, pickFields, upsertProfile, removeProfile, findProfile } from '../profiles.js';

const commands = new Set(['config-load', 'config-save', 'config-models', 'config-test', 'config-profile',
    'roles-load', 'role-save-overrides', 'role-save-roster', 'worldbook-list', 'worldbook-import',
    'role-init', 'role-anima', 'role-judge', 'extension-check', 'extension-update',
    'request-input-list', 'request-input-detail', 'request-output-detail', 'request-end-supplement', 'floor-log-export',
    'archive-inspect', 'archive-change']);
const injectionKeys = ['injectEmotion', 'injectDesire', 'injectRelationship', 'injectPersonality', 'injectBodyState', 'authorGameInject'];
const judgeKeys = ['emotion', 'desire', 'relation', 'personality', 'state'];
const archiveErrors = {
    'archive-chat-unavailable': '请先打开一个聊天。',
    'archive-stale': '聊天或存档已变化，请重新确认。',
    'archive-host-save-busy': '酒馆仍在保存当前聊天，请稍后重试。',
    'archive-host-write-unconfirmed': '未能从酒馆核实写入，请重新打开聊天查看存档状态。',
    'archive-host-identity-unconfirmed': '酒馆返回的楼层与存档不一致，请重新打开聊天核对。',
    'archive-host-readback-failed': '读取酒馆存档失败，请重新打开聊天核对。',
    'archive-host-readback-unavailable': '当前聊天无法从酒馆读回，请重新打开聊天核对。',
};
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : null;
const string = (value, label, max = 100000) => {
    if (typeof value !== 'string' || value.length > max) throw new TypeError(`${label}格式无效`);
    return value;
};
function roleIds(value, people) {
    if (!Array.isArray(value) || value.some(id => typeof id !== 'string' || !id.trim())) throw new TypeError('角色名单格式无效');
    const known = new Set(people.filter(person => person.kind !== 'user').map(person => person.key));
    if (value.some(id => !known.has(id))) throw new Error('判定名单中有不属于当前聊天的角色，请刷新。');
    return [...new Set(value)];
}
function judgeSwitches(value) {
    const input = object(value) ?? {};
    return Object.fromEntries(Object.entries(input).map(([id, flags]) => {
        if (!object(flags)) throw new TypeError('角色判定模块格式无效');
        return [id, Object.fromEntries(Object.entries(flags).map(([key, enabled]) => {
            if (!judgeKeys.includes(key) || typeof enabled !== 'boolean') throw new TypeError('角色判定模块格式无效');
            return [key, enabled];
        }))];
    }));
}

export function createDashboardCommands({
    getConfig, persist, getPeople, getRoleStore, importer, runtime, runManual, updater, fetchModelList, testConnection,
    listRequestInputs, readRequestInput, readRequestOutput, readFloorLog, inspectArchive, changeArchive,
}) {
    const configResult = message => ({ config: dashboardConfig(getConfig()), message });
    async function handle(type, payload = {}) {
        if (!commands.has(type)) throw new Error('看板不支持这个操作。');
        if (!object(payload)) throw new TypeError('操作参数格式无效');
        if (type === 'archive-inspect' || type === 'archive-change') {
            try {
                if (type === 'archive-inspect') return { archive: await inspectArchive() };
                const { action, token } = payload;
                if (!['reset', 'restore'].includes(action)) throw new TypeError('存档操作无效。');
                await changeArchive(action, string(token, '存档确认编号', 64));
                return { message: action === 'reset' ? '已重置。可以在角色管理中重新选择建档来源。' : '已恢复重置前的插件存档。' };
            } catch (error) {
                if (Object.hasOwn(archiveErrors, error.message)) throw new Error(archiveErrors[error.message], { cause: error });
                throw error;
            }
        }
        if (type === 'request-end-supplement') {
            const id = string(payload.id, '请求编号', 24);
            const current = readRequestOutput(id)?.progress;
            if (!current?.canEnd || current.id !== id || current.runId !== payload.runId
                || !runtime.stopSupplement(current.runId, current.stage)) throw new Error('补判阶段已变化，请查看最新进度。');
            return { message:'已停止补判，正在核对存档。' };
        }
        if (type === 'floor-log-export') {
            try { return { file:await readFloorLog(payload) }; }
            catch (error) {
                throw new Error(archiveErrors[error.message] ?? (error.message === '当前聊天没有可导出的正文。'
                    ? error.message : '楼层日志读取失败，请确认聊天仍在当前回复。'), { cause:error });
            }
        }
        if (type === 'request-input-list') return { entries: listRequestInputs() };
        if (type === 'request-input-detail') {
            const detail = readRequestInput(string(payload.id, '请求编号', 24));
            if (!detail) throw new Error('这条请求已不在当前聊天的记录中。');
            return { detail };
        }
        if (type === 'request-output-detail') return { output: readRequestOutput(
            string(payload.id, '请求编号', 24), Number.isSafeInteger(payload.revision) ? payload.revision : undefined) };
        if (type === 'config-load') return configResult('已读取插件配置。');
        if (type === 'config-save') {
            const patch = dashboardPatch(payload.patch);
            await persist(patch);
            return configResult('设置已保存到插件。');
        }
        if (type === 'config-models') return fetchModelList(dashboardPatch(payload.patch ?? {}));
        if (type === 'config-test') return testConnection(dashboardPatch(payload.patch ?? {}));
        if (type === 'config-profile') {
            const kind = payload.kind === 'model' ? 'model' : payload.kind === 'setting' ? 'setting' : null;
            if (!kind || !['save', 'load', 'remove'].includes(payload.action)) throw new TypeError('方案操作无效');
            const listKey = kind === 'model' ? 'modelProfiles' : 'settingProfiles';
            const activeKey = kind === 'model' ? 'activeModelProfile' : 'activeSettingProfile';
            const fields = kind === 'model' ? MODEL_FIELDS : SETTING_FIELDS;
            const cfg = getConfig();
            const name = string(payload.name ?? '', '方案名称', 120).trim();
            if (!name && payload.action !== 'remove') {
                await persist({ [activeKey]: '' });
                return configResult('已取消方案关联。');
            }
            if (!name) throw new Error('请先选择方案。');
            if (payload.action === 'save') {
                const values = dashboardPatch(payload.values ?? {});
                if (Object.keys(values).some(key => !fields.includes(key))) throw new TypeError('方案包含其他分组的字段');
                await persist({ [listKey]: upsertProfile(cfg[listKey], name, values), [activeKey]: name });
                return configResult(`方案“${name}”已保存到插件。`);
            }
            if (payload.action === 'load') {
                const profile = findProfile(cfg[listKey], name);
                if (!profile) throw new Error('方案不存在，请刷新后重试。');
                await persist({ ...pickFields(profile, fields), [activeKey]: name });
                return configResult(`已载入方案“${name}”。`);
            }
            await persist({ [listKey]: removeProfile(cfg[listKey], name), [activeKey]: cfg[activeKey] === name ? '' : cfg[activeKey] });
            return configResult(`方案“${name}”已删除。`);
        }
        if (type === 'roles-load') return { roleStore: await getRoleStore() };
        if (type === 'role-save-overrides') {
            const patch = dashboardPatch({ characterModuleOverrides: payload.overrides ?? {} });
            await persist(patch);
            return { roleStore: await getRoleStore(), message: '角色模块覆盖已保存到插件。' };
        }
        if (type === 'role-save-roster') {
            const ids = roleIds(payload.roster, getPeople());
            await runtime.setRoster(ids, judgeSwitches(payload.moduleSwitches));
            return { roleStore: await getRoleStore(), message: '本聊天的自动判定名单已保存。' };
        }
        if (type === 'worldbook-list') return dashboardWorldbooks(await importer.list({ knownCharacters: getPeople(), analyze:payload.analyze === true }));
        if (type === 'worldbook-import') {
            if (!Array.isArray(payload.requests) || !payload.requests.length || payload.requests.length > 100) throw new TypeError('收录清单格式无效');
            const results = [];
            for (const item of payload.requests) {
                const candidate = object(item?.candidate);
                if (!candidate) throw new TypeError('世界书条目格式无效');
                const request = {
                    book: string(candidate.book, '世界书名称', 500), entryId: string(candidate.entryId, '条目标识', 2000),
                    characterName: string(item.name, '角色名', 80), expectedContent: string(candidate.content, '条目原文'),
                    expectedSourceSignature: string(candidate.sourceSignature, '条目版本标识', 100000),
                    profileExcerpt: string(item.excerpt ?? '', '角色资料', 200000),
                };
                try {
                    const role = await importer.confirm(request, { knownCharacters: getPeople() });
                    results.push({ id: candidate.id, ok: true, name: role.characterName, characterId: role.characterId });
                } catch (error) {
                    results.push({ id: candidate.id, ok: false, name: request.characterName, message: error.message });
                }
            }
            const succeeded = results.filter(result => result.ok).length;
            return { results, roleStore: await getRoleStore(),
                message: `已收录 ${succeeded} 条${succeeded < results.length ? `，${results.length - succeeded} 条未收录，请核对失败原因。` : '。'}` };
        }
        if (type === 'role-init') {
            const { setup, initialization } = await getRoleStore();
            const replaceChoice = payload.replaceChoice === true;
            if (setup?.locked) throw new Error('本聊天已有判定记录，不能直接更改建档范围。');
            if (setup && payload.setupToken !== setup.token) throw new Error('聊天或建档选择已变化，请刷新后重试。');
            if (replaceChoice ? !setup?.canReplace : initialization) throw new Error('建档选择已变化，请在角色管理中重新确认范围。');
            const ids = roleIds(payload.roleIds, getPeople());
            if (!ids.length) throw new Error('首次建档请至少选择一位非玩家角色。');
            if (!['quick', 'fromNow', 'full'].includes(payload.mode)) throw new TypeError('建档范围无效');
            const backgroundFact = string(payload.backgroundFact ?? '', '关系背景', 2000).trim();
            const animaFact = payload.animaFact === undefined ? undefined : object(payload.animaFact);
            if (payload.animaFact !== undefined && !animaFact) throw new TypeError('记忆背景格式无效');
            await runtime.initialize(payload.mode, ids, {
                ...(setup && { setupToken: setup.token, replaceChoice }),
                useAnima: payload.useAnima === true, backgroundFact, animaFact, animaSliceRefs: payload.animaSliceRefs,
            });
            return { roleStore: await getRoleStore(), message: '本聊天的首次建档选择已保存。' };
        }
        if (type === 'role-anima') {
            const [id] = roleIds([payload.characterId], getPeople());
            return { offers: await runtime.listAnimaBackgrounds(id) };
        }
        if (type === 'role-judge') {
            const ids = roleIds(payload.roster, getPeople());
            if (!ids.length) throw new Error('请至少选择一位角色。');
            if (typeof runManual !== 'function') throw new Error('手动判定面板尚未就绪，请重新打开看板。');
            const result = await runManual({ roleIds: ids, modules: judgeSwitches(payload.moduleSwitches),
                includeAuthor: payload.includeAuthor !== false });
            if (!result) throw new Error('已有判定正在进行，请等待完成或先取消。');
            return { result, message: result?.message ?? (result?.status === 'accepted' ? '判定已保存到本聊天。' : '判定流程已结束，请查看结果。') };
        }
        if (type === 'extension-check') return { status: await updater.check() };
        if (type === 'extension-update') return { status: await updater.update() };
        throw new Error('看板不支持这个操作。');
    }
    return { handle };
}

export { injectionKeys };
