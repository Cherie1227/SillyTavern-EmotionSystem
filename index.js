/*
 * 情绪系统 v2 — 入口
 *
 * 本文件只做装配：挂面板、绑事件、写日志。
 * 业务逻辑一律进 src/，保持这里可以在五分钟内读完。
 *
 * 唯一允许 import 酒馆模块的地方就是这里。src/ 下所有文件通过 src/st.js 拿接口，
 * 因为每多一层子目录相对路径就要多一个 `..`，算错时浏览器只说"加载失败: [object Event]"。
 */

import * as extensions from '../../../extensions.js';
import * as tavern from '../../../../script.js';
import { eventSource, event_types } from '../../../../scripts/events.js';

import { bindSt } from './src/st.js';
import { MODULE_KEY, readSettings, writeSettings, checkApiConfig } from './src/settings.js';
import { confirmSettingsSave, verifySavedSettings } from './src/platform/settings-save.js';
import { callModel, fetchModels, ApiError } from './src/api.js';
import { createMaterialReviewer } from './src/judge/material-semantics.js';
import { normalizeBase, sameModelConnection, withModelCachePatch } from './src/model-list.js';
import { MODEL_FIELDS, SETTING_FIELDS, pickFields, upsertProfile, removeProfile, findProfile } from './src/profiles.js';
import { listParticipants, renderMatrix } from './src/panel/roster.js';
import { renderModelList, describeModelCache, fillProfileSelect } from './src/panel/pickers.js';
import { bindInputPanel } from './src/panel/intake.js';
import { bindWorldbookRolePanel } from './src/panel/worldbook-roles.js';
import { importedProfileMaterials } from './src/domain/roles/worldbook.js';
import { bindPanelViews, mountPanelSurface } from './src/panel/surface.js';
import { buildDashboardRoleStore, buildDashboardSnapshot, readDashboardTimeline } from './src/panel/dashboard-snapshot.js';
import { dashboardConfig, dashboardConfigWithPatch } from './src/panel/dashboard-config.js';
import { createDashboardCommands } from './src/panel/dashboard-commands.js';
import { bindJudgementPanel, participantRows } from './src/panel/judgement.js';
import { mountPersonalityTrial } from './src/panel/personality-trial.js';
import { bindInjectionLimit, bindInjectionSettings } from './src/panel/injection-settings.js';
import { bindJudgePrompt } from './src/panel/judge-prompt.js';
import { bindExtensionUpdate } from './src/panel/extension-update.js';
import { bindDiagnosticCopy, chatDiagnostics } from './src/panel/diagnostics.js';
import { createChatArchive } from './src/platform/chat-archive.js';
import { createExtensionUpdater } from './src/platform/extension-update.js';
import { invalidateAnalysis, makeGuard } from './src/platform/context.js';
import { createRequestInputs } from './src/platform/request-inputs.js';
import { activeSwipeText } from './src/platform/anchor.js';
import { exportFloorLog } from './src/platform/floor-log.js';
import { createTurnRuntime } from './src/platform/turn-runtime.js';
import { createVitalProjection } from './src/platform/turn-vitals.js';
import { publishTurnInjection } from './src/platform/injection.js';
import { settleTurn } from './src/domain/turn.js';
import { installEventHooks, turnEventHandlers } from './src/platform/events.js';
import { waitForVeridisReply } from './src/platform/reply-finalization.js';
import { associatedWorldbookNames, createWorldbookRoleImporter, loadCharacterAuthorSources, loadPersonaMaterial, readWorldbookRoles } from './src/platform/role-import.js';

const { saveSettings, saveSettingsDebounced, setExtensionPrompt, getRequestHeaders, generateQuietPrompt,
    extension_prompt_types, extension_prompt_roles } = tavern;
const { extension_settings, getContext } = extensions;

bindSt({
    getContext,
    saveSettings: saveSettingsDebounced,
    setExtensionPrompt,
    getRequestHeaders,
    generateQuietPrompt,
    eventSource,
    eventTypes: event_types,
});

const MODULE_DIR = new URL('.', import.meta.url);
const LOG_LIMIT = 200;
const readWorldbookHost = () => import('../../../../scripts/world-info.js').catch(() => null);

function waitForInstalledRewrite(target) {
    const id = extensions.extensionNames?.find(name => /^third-party\/veridis-rewrite$/iu.test(name));
    if (!id || extension_settings.disabledExtensions?.includes(id)) return null;
    const root = new URL('../../' + id + '/src/', MODULE_DIR);
    return waitForVeridisReply(async () => {
        try {
            const [generation, rewrite] = await Promise.all([
                import(new URL('host/generationLifecycle.js', root)),
                import(new URL('aiRewrite/state.js', root)),
            ]);
            const lifecycle = generation.generationLifecycle, state = rewrite.aiRewriteState;
            return typeof lifecycle?.getActive === 'function' && typeof lifecycle?.getSession === 'function' && state
                ? { lifecycle, state } : null;
        } catch {
            return null;
        }
    }, target);
}

/** 面板控件 → 设置字段。checkbox 用 checked，其余用 value。 */
const BINDINGS = [
    ['emov2_enabled', 'enabled', 'bool'],
    ['emov2_api_mode', 'apiMode', 'str'],
    ['emov2_api_url', 'apiUrl', 'str'],
    ['emov2_api_key', 'apiKey', 'str'],
    ['emov2_model', 'model', 'str'],
    ['emov2_temperature', 'temperature', 'num'],
    ['emov2_max_tokens', 'maxTokens', 'num'],
    ['emov2_api_stream', 'stream', 'bool'],
    ['emov2_judge_enabled', 'judgeEnabled', 'bool'],
    ['emov2_trigger_regenerate', 'triggerOnRegenerate', 'bool'],
    ['emov2_max_chars', 'maxCharactersPerCall', 'num'],
    ['emov2_context_window', 'contextWindow', 'num'],
    ['emov2_exclude_updates', 'excludeVariableUpdates', 'bool'],
    ['emov2_inject_enabled', 'injectEnabled', 'bool'],
    ['emov2_depth', 'injectionDepth', 'num'],
    ['emov2_inject_emotion', 'injectEmotion', 'bool'],
    ['emov2_inject_desire', 'injectDesire', 'bool'],
    ['emov2_inject_relationship', 'injectRelationship', 'bool'],
    ['emov2_inject_personality', 'injectPersonality', 'bool'],
    ['emov2_inject_body', 'injectBodyState', 'bool'],
    ['emov2_inject_author', 'authorGameInject', 'bool'],
    ['emov2_emotion_topn', 'emotionTopN', 'num'],
    ['emov2_desire_topn', 'desireTopN', 'limit'],
    ['emov2_injection_role_limit', 'injectionRoleLimit', 'limit'],
    ['emov2_injection_total_chars', 'injectionTotalChars', 'limit'],
    ['emov2_injection_role_chars', 'injectionRoleChars', 'limit'],
    ['emov2_injection_guide_chars', 'injectionGuideChars', 'limit'],
    ['emov2_injection_author_chars', 'injectionAuthorGameChars', 'limit'],
    ['emov2_debug_log', 'debugLog', 'bool'],
];

let cfg = null;
let liveRuntime = null;
let closeTrial;
let personaModule;
let notifyRequestInputs;
const requestInputs = createRequestInputs();

function currentAvatar(context) {
    return context.userAvatar || context.user_avatar || personaModule?.user_avatar;
}

function requestInputOwner() {
    const context = getContext();
    const actor = context.characters?.[context.characterId]?.avatar ?? context.characterId;
    return JSON.stringify([context.groupId, actor, context.chatId, currentAvatar(context) ?? context.name1]);
}

function observeRequest() {
    const owner = requestInputOwner();
    return payload => {
        const m = payload.runId && owner === requestInputOwner() && getContext().chat?.[payload.floor];
        const update = requestInputs.record(owner, payload, m ? {
            text: activeSwipeText(m), name: m.name || (m.is_user ? '用户' : '角色'), isUser: Boolean(m.is_user),
            swipeId: Number.isSafeInteger(m.swipe_id) ? m.swipe_id : Math.max(0, (m.swipes?.length ?? 1) - 1),
        } : undefined);
        if (owner === requestInputOwner()) notifyRequestInputs?.();
        return update;
    };
}

function callObserved(config, messages, options) {
    return callModel(config, messages, { ...options, onRequest:observeRequest() });
}

/** 模型搜索词。不落盘——它只是当下的过滤器，下次进来重新开始 */
let modelQuery = '';
let activeModelFetch = null;
let draftModelList = null;
let dashboardWrites = Promise.resolve();
const lastFieldWrite = new Map();

/* ————————————————— 日志 ————————————————— */

export function log(level, message) {
    const box = document.getElementById('emov2_log');
    if (!box) return;
    const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    const line = document.createElement('div');
    line.className = `t-${level}`;
    line.textContent = `[${stamp}] ${level.toUpperCase()} ${message}`;
    box.appendChild(line);
    while (box.childElementCount > LOG_LIMIT) box.firstElementChild.remove();
    box.scrollTop = box.scrollHeight;
}

/* ————————————————— 设置读写 ————————————————— */

function paint(changed) {
    for (const [id, key, kind] of BINDINGS) {
        const el = document.getElementById(id);
        if (!el) continue;
        if (changed && !changed.has(key)) continue;
        if (kind === 'bool') el.checked = Boolean(cfg[key]);
        else if (el.value !== String(cfg[key] ?? '')) el.value = cfg[key] ?? '';
    }
    const directBox = document.getElementById('emov2_direct_fields');
    if (directBox) directBox.style.display = cfg.apiMode === 'quiet' ? 'none' : '';
    if (!changed || changed.has('modelCache') || changed.has('model')) redrawModelPicker();
    if (!changed || ['modelProfiles', 'settingProfiles', 'activeModelProfile', 'activeSettingProfile'].some(key => changed.has(key))) redrawProfiles();
    paintApiBadge();
}

function paintApiBadge() {
    const badge = document.getElementById('emov2_api_badge');
    if (!badge) return;
    const { ok, message } = checkApiConfig(cfg);
    badge.textContent = message;
    badge.className = `emov2-badge ${ok ? 'ok' : 'warn'}`;
}

function writePatch(patch) {
    patch = withModelCachePatch(cfg, patch, draftModelList);
    const keys = Object.keys(patch);
    const previous = cfg;
    const token = Symbol();
    writeSettings(extension_settings, patch);
    cfg = readSettings(extension_settings);
    for (const key of keys) lastFieldWrite.set(key, token);
    if (activeModelFetch && !sameModelConnection(previous, cfg) && !sameModelConnection(activeModelFetch, cfg)) {
        activeModelFetch = null;
        showModelFetchBusy(false);
    }
    return { keys, previous, token };
}

function applySettings(keys) {
    paint(new Set(keys));
    if (liveRuntime && keys.some(key => !['modelCache', 'modelProfiles', 'settingProfiles', 'debugLog'].includes(key))) {
        closeTrial?.();
        liveRuntime.cancel();
        if (!cfg.enabled || !cfg.injectEnabled) liveRuntime.clearInjection();
        if (keys.some(key => /^(?:enabled|inject|author|readingGuide|characterModuleOverrides|emotionTopN|desireTopN)/u.test(key))) {
            void liveRuntime.refresh().catch(error => log('warn', error.message));
        }
    }
}

function persist(patch) {
    const change = writePatch(patch);
    saveSettingsDebounced();
    applySettings(change.keys);
}

function persistDashboard(patch) {
    const write = dashboardWrites.then(async () => {
        if (!Object.keys(patch).length) return;
        const { keys, previous, token } = writePatch(patch);
        const expected = Object.fromEntries(keys.map(key => [key, cfg[key]]));
        try {
            await confirmSettingsSave({ save: saveSettings, events: eventSource, updated: event_types.SETTINGS_UPDATED,
                verify: signal => verifySavedSettings(expected, { headers: getRequestHeaders, signal }) });
        } catch (error) {
            // A newer edit from another control owns its field, even if this request failed.
            const stored = extension_settings[MODULE_KEY];
            for (const key of keys) if (lastFieldWrite.get(key) === token) stored[key] = previous[key];
            cfg = readSettings(extension_settings);
            throw error;
        }
        applySettings(keys);
        if (draftModelList && sameModelConnection(cfg, draftModelList)) draftModelList = null;
    });
    dashboardWrites = write.catch(() => {});
    return write;
}

function bindInputs() {
    for (const [id, key, kind] of BINDINGS) {
        const el = document.getElementById(id);
        if (!el) continue;
        if (kind === 'limit') {
            bindInjectionLimit(el, () => cfg[key], value => persist({ [key]: value }));
            continue;
        }
        const eventName = kind === 'bool' || el.tagName === 'SELECT' ? 'change' : 'input';
        el.addEventListener(eventName, () => {
            const raw = kind === 'bool' ? el.checked : kind === 'num' ? Number(el.value) : el.value;
            persist({ [key]: raw });
        });
    }

    document.getElementById('emov2_clear_log')?.addEventListener('click', () => {
        const box = document.getElementById('emov2_log');
        if (box) box.innerHTML = '';
    });

    document.getElementById('emov2_test_api')?.addEventListener('click', () => void testApi());

    document.getElementById('emov2_model_search')?.addEventListener('input', (event) => {
        modelQuery = event.target.value;
        redrawModelPicker();
    });
    document.getElementById('emov2_model_fetch')?.addEventListener('click', () => void fetchModelList());

    bindProfileBlock('emov2_model_profile', modelProfileActions);
    bindProfileBlock('emov2_setting_profile', settingProfileActions);

    document.getElementById('emov2_matrix_reset')?.addEventListener('click', () => {
        persist({ characterModuleOverrides: {} });
        redrawMatrix();
        log('info', '已清除所有角色的单独设置，全部跟随全局');
    });

    document.getElementById('emov2_matrix_refresh')?.addEventListener('click', () => {
        redrawMatrix();
        log('info', '角色列表已刷新');
    });
}

/** 下拉 + 三个按钮：存到当前 / 另存为 / 删除 */
function bindProfileBlock(id, actions) {
    document.getElementById(id)?.addEventListener('change', (event) => actions.load(event.target.value));
    document.getElementById(`${id}_save`)?.addEventListener('click', () => actions.saveToCurrent());
    document.getElementById(`${id}_saveas`)?.addEventListener('click', () => actions.saveAsNew());
    document.getElementById(`${id}_remove`)?.addEventListener('click', () => actions.remove());
}

/* ————————————————— 动作 ————————————————— */

/* ————————————————— 模型列表 ————————————————— */

function modelIds() {
    return Array.isArray(cfg.modelCache?.ids) ? cfg.modelCache.ids : [];
}

function redrawModelPicker() {
    const list = document.getElementById('emov2_model_list');
    if (!list) return;
    renderModelList(list, modelIds(), modelQuery, cfg.model, (id) => {
        persist({ model: id });
        log('info', `模型已选：${id}`);
    });
    const status = document.getElementById('emov2_model_status');
    if (status) status.textContent = describeModelCache(cfg.modelCache, modelQuery);
}

function showModelFetchBusy(busy) {
    const button = document.getElementById('emov2_model_fetch');
    if (!button) return;
    const label = button?.querySelector('span');
    if (label) label.textContent = busy ? '拉取中…' : '拉取';
    button.disabled = busy;
    button.classList.toggle('emov2-busy', busy);
}

async function fetchModelList(now = Date.now, config = cfg, rethrow = false) {
    if (activeModelFetch) {
        if (rethrow) throw new Error('模型列表正在拉取，请稍候。');
        return;
    }
    const request = config;
    activeModelFetch = request;
    showModelFetchBusy(true);
    log('info', `拉取模型表：${normalizeBase(request.apiUrl) || '(未填地址)'}`);
    try {
        const result = await fetchModels(request, { onRequest:observeRequest() });
        if (activeModelFetch !== request) return;
        const cache = { endpoint: result.base, fetchedAt: now(), ids: result.ids };
        const cacheSaved = sameModelConnection(request, cfg);
        if (cacheSaved) {
            persist({ modelCache: cache, ...(!cfg.model && result.ids[0] && { model: result.ids[0] }) });
            draftModelList = null;
        } else {
            draftModelList = { apiUrl: request.apiUrl, apiKey: request.apiKey, apiMode: request.apiMode, cache };
        }
        log('ok', `拉到 ${result.ids.length} 个模型 · ${result.source === 'st' ? '酒馆转发' : '直连'} · ${result.latencyMs}ms`);
        return { ...result, cacheSaved, config: dashboardConfig(cacheSaved ? cfg
            : { ...request, model: request.model || result.ids[0] || '', modelCache: cache }) };
    } catch (error) {
        if (activeModelFetch !== request) return;
        const kind = error instanceof ApiError ? error.kind : 'unknown';
        log('err', `[${kind}] ${error?.message ?? error}`);
        if (rethrow) throw error;
    } finally {
        if (activeModelFetch === request) {
            activeModelFetch = null;
            showModelFetchBusy(false);
        }
    }
}

/* ————————————————— 方案 ————————————————— */

function redrawProfiles() {
    fillProfileSelect(document.getElementById('emov2_model_profile'), cfg.modelProfiles, cfg.activeModelProfile, '（未保存任何模型方案）');
    fillProfileSelect(document.getElementById('emov2_setting_profile'), cfg.settingProfiles, cfg.activeSettingProfile, '（未保存任何设定方案）');
}

/**
 * 两套方案的六个动作长得一样，只差字段表和键名，所以只写一份。
 * spec = { listKey, activeKey, fields, label }
 */
function makeProfileActions(spec) {
    const current = () => findProfile(cfg[spec.listKey], cfg[spec.activeKey]);

    function saveToCurrent() {
        const profile = current();
        if (!profile) return saveAsNew();
        persist({ [spec.listKey]: upsertProfile(cfg[spec.listKey], profile.name, pickFields(cfg, spec.fields)) });
        log('ok', `${spec.label}「${profile.name}」已更新`);
    }

    function saveAsNew() {
        const suggested = cfg[spec.activeKey] || '';
        const input = window.prompt(`给这套${spec.label}起个名字`, suggested);
        if (input === null) return;
        const name = input.trim();
        if (!name) {
            log('warn', '名字空着，没有保存');
            return;
        }
        persist({
            [spec.listKey]: upsertProfile(cfg[spec.listKey], name, pickFields(cfg, spec.fields)),
            [spec.activeKey]: name,
        });
        log('ok', `${spec.label}「${name}」已保存`);
    }

    function load(name) {
        const profile = findProfile(cfg[spec.listKey], name);
        if (!profile) {
            persist({ [spec.activeKey]: '' });
            return;
        }
        // 只覆盖该方案管的字段，另一套原样保留——这就是"两套独立"的落地
        persist({ ...pickFields(profile, spec.fields), [spec.activeKey]: profile.name });
        log('info', `已切到${spec.label}「${profile.name}」`);
    }

    function remove() {
        const name = cfg[spec.activeKey];
        if (!name) {
            log('warn', `没有选中${spec.label}`);
            return;
        }
        if (!window.confirm(`删除${spec.label}「${name}」？当前的填写内容不会变。`)) return;
        persist({ [spec.listKey]: removeProfile(cfg[spec.listKey], name), [spec.activeKey]: '' });
        log('info', `${spec.label}「${name}」已删除，当前设定原样保留`);
    }

    return { saveToCurrent, saveAsNew, load, remove };
}

const modelProfileActions = makeProfileActions({ listKey: 'modelProfiles', activeKey: 'activeModelProfile', fields: MODEL_FIELDS, label: '模型方案' });
const settingProfileActions = makeProfileActions({ listKey: 'settingProfiles', activeKey: 'activeSettingProfile', fields: SETTING_FIELDS, label: '设定方案' });

/* ————————————————— 角色矩阵 ————————————————— */

function redrawMatrix() {
    renderMatrix(document.getElementById('emov2_matrix'), cfg, {
        onToggle(characterKey, moduleKey, next) {
            const overrides = { ...(cfg.characterModuleOverrides ?? {}) };
            overrides[characterKey] = { ...(overrides[characterKey] ?? {}), [moduleKey]: next };
            persist({ characterModuleOverrides: overrides });
            redrawMatrix();
        },
        onReset(characterKey) {
            const overrides = { ...(cfg.characterModuleOverrides ?? {}) };
            delete overrides[characterKey];
            persist({ characterModuleOverrides: overrides });
            redrawMatrix();
        },
    }, { importedRoles: readWorldbookRoles() });
}

function listJudgementParticipants(importedRoles = readWorldbookRoles()) {
    const cards = new Map((getContext().characters ?? []).filter(Boolean).map(card => [card.avatar, card]));
    return listParticipants({ importedRoles }).map(person => {
        const card = cards.get(person.key);
        const materials = person.kind === 'npc' ? importedProfileMaterials(person.key, importedRoles)
            : [card?.data?.description ?? card?.description, card?.data?.personality ?? card?.personality];
        const scenario = person.kind === 'char' && (card?.data?.scenario ?? card?.scenario);
        return { ...person, modules: importedRoles.find(role => role.characterId === person.key)?.modules,
            ...(typeof scenario === 'string' && scenario.trim() && { relationshipMaterials: [scenario] }),
            materials: materials.filter(value => typeof value === 'string' && value.trim()) };
    });
}

async function testApiConnection(config) {
    return callObserved(config, [
        { role: 'system', content: 'You are a terse test endpoint. Reply with exactly: OK' },
        { role: 'user', content: 'ping' },
    ], { timeoutMs: 60_000, stage:'connection-test' });
}

async function testApi() {
    const badge = document.getElementById('emov2_api_badge');
    if (badge) {
        badge.textContent = '测试中…';
        badge.className = 'emov2-badge warn';
    }
    log('info', `测试连接：${cfg.apiMode === 'quiet' ? '酒馆当前连接' : `${cfg.model} @ ${cfg.apiUrl}`}`);
    try {
        const result = await testApiConnection(cfg);
        log('ok', `连接正常 · ${result.latencyMs}ms · 返回「${result.content.slice(0, 60)}」`);
        if (result.usage) log('info', `用量 ${JSON.stringify(result.usage)}`);
        if (badge) {
            badge.textContent = `正常 · ${result.latencyMs}ms`;
            badge.className = 'emov2-badge ok';
        }
    } catch (error) {
        const kind = error instanceof ApiError ? error.kind : 'unknown';
        log('err', `[${kind}] ${error?.message ?? error}`);
        if (badge) {
            badge.textContent = `失败·${kind}`;
            badge.className = 'emov2-badge err';
        }
    }
}

/* ————————————————— 挂载 ————————————————— */

async function mount() {
    if (document.getElementById('emov2_panel')) return;

    let html;
    try {
        const response = await fetch(new URL('settings.html', MODULE_DIR), { cache: 'no-cache' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        html = await response.text();
    } catch (error) {
        console.error('[情绪系统 v2] 面板模板加载失败', error);
        return;
    }

    const host = document.getElementById('extensions_settings2') ?? document.getElementById('extensions_settings');
    if (!host) {
        console.error('[情绪系统 v2] 找不到扩展设置容器');
        return;
    }

    const wrapper = document.createElement('div');
    wrapper.id = 'emov2_panel';
    wrapper.innerHTML = html;
    const views = bindPanelViews(wrapper);
    const version = fetch(new URL('manifest.json', MODULE_DIR), { cache: 'no-store' })
        .then(response => response.ok ? response.json() : null)
        .then(manifest => typeof manifest?.version === 'string' ? manifest.version.trim() : undefined)
        .catch(() => undefined);
    const updater = createExtensionUpdater({ moduleDir: MODULE_DIR, getRequestHeaders });
    bindExtensionUpdate(wrapper, {
        version,
        updater,
        reload: () => window.location.reload(),
    });

    writeSettings(extension_settings, {});
    cfg = readSettings(extension_settings);
    saveSettingsDebounced();

    const inputPanel = bindInputPanel(wrapper, {
        getConfig: () => cfg,
        getContext,
        saveRules: rules => persist({ preprocessRules: rules }),
    });
    bindJudgePrompt(wrapper, { getConfig: () => cfg, patchConfig: persist });
    const personas = import('../../../../scripts/personas.js').then(module => { personaModule = module; }).catch(() => {});
    const getCurrentUserId = async () => {
        await personas;
        const avatar = currentAvatar(getContext());
        return avatar ? 'persona:' + avatar : null;
    };
    const archive = createChatArchive({ getContext, getGuard: makeGuard, rulesVersion: 'four-modules-v2-d8.1', reduce: settleTurn,
        isHostSaving: () => tavern.isChatSaving === true });
    bindDiagnosticCopy(wrapper, async () => {
        const guard = makeGuard();
        const view = await archive.open({ currentUserId: await getCurrentUserId() });
        const report = await chatDiagnostics(view);
        if (!guard.isValid()) throw new Error('archive-stale');
        return report;
    });
    bindInjectionSettings(wrapper, { getConfig: () => cfg, patchConfig: persist, getParticipants: listJudgementParticipants, getCurrentUserId });
    async function loadWorldbook(name, context) {
        if (typeof context.loadWorldInfo === 'function') return context.loadWorldInfo(name);
        return (await readWorldbookHost())?.loadWorldInfo?.(name);
    }
    async function getWorldbookSources(context, roles, signal, isCurrent) {
        if (!roles.length) return [];
        const host = await readWorldbookHost();
        if (signal.aborted || !isCurrent()) return [];
        return loadCharacterAuthorSources(getContext(), roles, {
            settings: { charLore: host?.world_info?.charLore ?? context.worldInfoSettings?.charLore },
            loadBook: name => loadWorldbook(name, context),
            getContext, isCurrent, signal, includeMaterials:true, includeProfiles:true,
        });
    }
    const judgementPanel = bindJudgementPanel(wrapper, {
        ...views,
        getConfig: () => cfg,
        getContext,
        getParticipants: listJudgementParticipants,
        getAuthorSources: getWorldbookSources,
        makeRuntime(options) {
            liveRuntime = createTurnRuntime({ archive, getContext, getGuard: makeGuard, getConfig: () => cfg, getCurrentUserId,
                getRoles: () => participantRows(listJudgementParticipants()),
                call:callObserved, personalityAnchorValueVersion:4, personalityEvidenceVersion:1, personalityConditionVersion:1, personalityAdmissionVersion:1,
                getWorldbookSources,
                getPlayerProfile: (context, id) => loadPersonaMaterial(context, id, name => loadWorldbook(name, context)),
                publish: (xml, depth) => publishTurnInjection({ context: { setExtensionPrompt, extension_prompt_types, extension_prompt_roles }, xml, depth }),
                ...options,
                onActivityChange() { dashboard?.syncJudging(); },
                onView(view, vitals) { try { options.onView?.(view, vitals); } finally { void dashboard?.refresh(); } },
                onResult(result, turn, payload, trigger) { try { options.onResult?.(result, turn, payload, trigger); } finally { void dashboard?.refresh(); } } });
            return liveRuntime;
        },
    });
    const vitalProjection = createVitalProjection();
    const importer = createWorldbookRoleImporter({
        review: createMaterialReviewer(() => cfg, callObserved),
        async getAssociatedBooks(context) {
            const worldbook = await readWorldbookHost();
            return associatedWorldbookNames(context, {
                globalSelect: worldbook?.selected_world_info ?? context.worldInfoSettings?.globalSelect,
                charLore: worldbook?.world_info?.charLore ?? context.worldInfoSettings?.charLore,
            });
        },
        loadBook: loadWorldbook,
    });
    async function getSnapshot() {
        const currentUserId = await getCurrentUserId();
        const context = getContext();
        const view = context.chatId ? await archive.open({ currentUserId }) : null;
        const importedRoles = readWorldbookRoles();
        const people = listParticipants({ importedRoles });
        const [timeline, vitals] = view ? await Promise.all([readDashboardTimeline(view, people), vitalProjection.forView(view)]) : [{}, {}];
        return buildDashboardSnapshot({ view, people, currentUserId, config: cfg, importedRoles,
            currentUserName: context.name1, busy: Boolean(liveRuntime?.pending()), version: await version, timeline, vitals });
    }
    async function getRoleStore() {
        const currentUserId = await getCurrentUserId();
        const context = getContext();
        const view = context.chatId ? await archive.readRoleSetup({ currentUserId, includeSetup: true }) : null;
        const importedRoles = readWorldbookRoles();
        return buildDashboardRoleStore({ view, people: listParticipants({ importedRoles }), currentUserId, config: cfg,
            importedRoles, currentUserName: context.name1 });
    }
    const commands = createDashboardCommands({
        getConfig: () => cfg, persist: persistDashboard, getPeople: listJudgementParticipants, getRoleStore,
        inspectArchive: archive.inspectReset,
        async changeArchive(action, token) {
            const metadata = getContext().chatMetadata;
            let started = false;
            try {
                await archive.changeReset(action, token, () => {
                    started = true;
                    closeTrial?.();
                    invalidateAnalysis();
                    cancelPendingRewrite();
                    judgementPanel.resetChat();
                    dashboard.releaseCancelledJudgement();
                    liveRuntime.clearInjection({ forgetGeneration: true });
                });
            } finally {
                if (started && getContext().chatMetadata === metadata) {
                    void liveRuntime.refresh().catch(error => log('warn', error.message));
                }
            }
        },
        // Manual judgement includes the panel's initialization and result flow;
        // the low-level turn runtime deliberately does not expose runManual.
        importer, runtime: judgementPanel.runtime, runManual: judgementPanel.runManual, updater,
        async readFloorLog({ recentCount, format, includeInputs }) {
            const owner = requestInputOwner(), guard = makeGuard();
            const isCurrent = () => guard.isValid() && owner === requestInputOwner();
            const currentUserId = await getCurrentUserId();
            if (!isCurrent()) throw new Error('archive-stale');
            const view = await archive.open({ currentUserId });
            return exportFloorLog({ view, owner, isCurrent, requestInputs, config:cfg, version:await version,
                preview:v => liveRuntime?.previewInjection(v), recentCount, format, includeInputs });
        },
        listRequestInputs: () => requestInputs.list(requestInputOwner()),
        readRequestInput: id => requestInputs.read(requestInputOwner(), id),
        readRequestOutput: (id, revision) => requestInputs.readOutput(requestInputOwner(), id, revision),
        fetchModelList: patch => fetchModelList(Date.now, dashboardConfigWithPatch(cfg, patch), true),
        testConnection: async patch => {
            const result = await testApiConnection(dashboardConfigWithPatch(cfg, patch));
            return { latencyMs: result.latencyMs };
        },
    });
    const dashboard = mountPanelSurface(wrapper, host, {
        moduleDir: MODULE_DIR, version, getSnapshot,
        getBusy: () => Boolean(liveRuntime?.pending()),
        onRequest: commands.handle,
        onJudge: characterId => judgementPanel.runLatest(characterId),
        onCancel: judgementPanel.cancelJudgement,
    });
    notifyRequestInputs = dashboard.requestInputsChanged;
    closeTrial = mountPersonalityTrial(host, {
        archive, getContext, getCurrentUserId, makeGuard, getConfig: () => cfg,
        getRoles: () => participantRows(listJudgementParticipants()),
        call:callObserved, busy: () => Boolean(liveRuntime?.pending()),
    });
    // The settings dialog and the separate master toggle are now in the document.
    bindInputs();
    const rolePanel = bindWorldbookRolePanel(wrapper, {
        importer,
        getKnownCharacters: () => listParticipants(),
        onImported() {
            redrawMatrix();
            judgementPanel.refreshRoles();
        },
    });
    const resetChatViews = () => {
        closeTrial?.();
        notifyRequestInputs(true);
        inputPanel.clearPreview();
        rolePanel.reset();
        judgementPanel.resetChat();
        liveRuntime.clearInjection();
        redrawMatrix();
        return liveRuntime.refresh();
    };
    const invalidatePreviews = () => {
        closeTrial?.();
        inputPanel.clearPreview();
        judgementPanel.invalidate();
        liveRuntime.clearInjection();
        return liveRuntime.refresh();
    };
    const { cancelPendingRewrite, ...turnHooks } = turnEventHandlers({
        runtime: liveRuntime, getContext, getCurrentUserId, getConfig: () => cfg, resetChat: resetChatViews,
        onHistoryChanged: invalidatePreviews, report: error => log('warn', error.message),
        waitForRewrite: waitForInstalledRewrite,
        onGeneration() {
            closeTrial?.();
            judgementPanel.invalidate();
            return liveRuntime.refresh({ forGeneration: true });
        },
    });
    installEventHooks({ ...turnHooks, PERSONA_CHANGED: () => { closeTrial?.(); notifyRequestInputs(true); } });
    void liveRuntime.refresh().catch(error => log('warn', error.message));
    paint();
    redrawMatrix();
    const status = checkApiConfig(cfg);
    log(status.ok ? 'ok' : 'warn', `判定 API：${status.message}`);
}

jQuery(() => {
    void mount();
});
