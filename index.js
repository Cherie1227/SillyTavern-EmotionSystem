/*
 * 情绪系统 v2 — 入口
 *
 * 本文件只做装配：挂面板、绑事件、写日志。
 * 业务逻辑一律进 src/，保持这里可以在五分钟内读完。
 *
 * 唯一允许 import 酒馆模块的地方就是这里。src/ 下所有文件通过 src/st.js 拿接口，
 * 因为每多一层子目录相对路径就要多一个 `..`，算错时浏览器只说"加载失败: [object Event]"。
 */

import { extension_settings, getContext } from '../../../extensions.js';
import { saveSettingsDebounced, setExtensionPrompt, getRequestHeaders, generateQuietPrompt } from '../../../../script.js';
import { eventSource, event_types } from '../../../../scripts/events.js';

import { bindSt } from './src/st.js';
import { MODULE_KEY, SCHEMA_VERSION, readSettings, writeSettings, checkApiConfig } from './src/settings.js';
import { callModel, ApiError } from './src/api.js';
import { renderMatrix } from './src/panel/roster.js';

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

/** 面板控件 → 设置字段。checkbox 用 checked，其余用 value。 */
const BINDINGS = [
    ['emov2_enabled', 'enabled', 'bool'],
    ['emov2_api_mode', 'apiMode', 'str'],
    ['emov2_api_url', 'apiUrl', 'str'],
    ['emov2_api_key', 'apiKey', 'str'],
    ['emov2_model', 'model', 'str'],
    ['emov2_temperature', 'temperature', 'num'],
    ['emov2_max_tokens', 'maxTokens', 'num'],
    ['emov2_judge_enabled', 'judgeEnabled', 'bool'],
    ['emov2_trigger_regenerate', 'triggerOnRegenerate', 'bool'],
    ['emov2_max_chars', 'maxCharactersPerCall', 'num'],
    ['emov2_context_window', 'contextWindow', 'num'],
    ['emov2_inject_enabled', 'injectEnabled', 'bool'],
    ['emov2_depth', 'injectionDepth', 'num'],
    ['emov2_inject_emotion', 'injectEmotion', 'bool'],
    ['emov2_inject_desire', 'injectDesire', 'bool'],
    ['emov2_inject_relationship', 'injectRelationship', 'bool'],
    ['emov2_inject_personality', 'injectPersonality', 'bool'],
    ['emov2_inject_body', 'injectBodyState', 'bool'],
    ['emov2_inject_author', 'authorGameInject', 'bool'],
    ['emov2_emotion_topn', 'emotionTopN', 'num'],
    ['emov2_desire_topn', 'desireTopN', 'num'],
    ['emov2_debug_log', 'debugLog', 'bool'],
];

let cfg = null;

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

function paint() {
    for (const [id, key, kind] of BINDINGS) {
        const el = document.getElementById(id);
        if (!el) continue;
        if (kind === 'bool') el.checked = Boolean(cfg[key]);
        else el.value = cfg[key] ?? '';
    }
    const directBox = document.getElementById('emov2_direct_fields');
    if (directBox) directBox.style.display = cfg.apiMode === 'quiet' ? 'none' : '';
    paintApiBadge();
    paintStateBadge();
}

function paintApiBadge() {
    const badge = document.getElementById('emov2_api_badge');
    if (!badge) return;
    const { ok, message } = checkApiConfig(cfg);
    badge.textContent = message;
    badge.className = `emov2-badge ${ok ? 'ok' : 'warn'}`;
}

function paintStateBadge() {
    const badge = document.getElementById('emov2_state_badge');
    if (!badge) return;
    badge.textContent = cfg.enabled ? '已启用' : '已关闭';
    badge.className = `emov2-badge ${cfg.enabled ? 'ok' : ''}`;
}

function persist(patch) {
    cfg = { ...cfg, ...patch };
    writeSettings(extension_settings, patch);
    cfg = readSettings(extension_settings);
    saveSettingsDebounced();
    paint();
}

function bindInputs() {
    for (const [id, key, kind] of BINDINGS) {
        const el = document.getElementById(id);
        if (!el) continue;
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
    document.getElementById('emov2_run_once')?.addEventListener('click', () => void runJudgeOnce());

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

/* ————————————————— 动作 ————————————————— */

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
    });
}

async function testApi() {
    const badge = document.getElementById('emov2_api_badge');
    if (badge) {
        badge.textContent = '测试中…';
        badge.className = 'emov2-badge warn';
    }
    log('info', `测试连接：${cfg.apiMode === 'quiet' ? '酒馆当前连接' : `${cfg.model} @ ${cfg.apiUrl}`}`);
    try {
        const result = await callModel(cfg, [
            { role: 'system', content: 'You are a terse test endpoint. Reply with exactly: OK' },
            { role: 'user', content: 'ping' },
        ], { timeoutMs: 30_000 });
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

/**
 * 跑一次判定的最小闭环。
 * 现在只验证"能拿到结构化返回"这一件事；
 * 提示词拼装与结果落盘在 L2/L6 落地后替换这里。
 */
async function runJudgeOnce() {
    log('info', '手动判定：本轮尚未接入状态层，只验证调用链路');
    try {
        const result = await callModel(cfg, [
            { role: 'system', content: 'Reply with a compact JSON object only, no prose.' },
            { role: 'user', content: 'Return {"ok":true,"note":"pipeline-alive"}' },
        ], { timeoutMs: 45_000 });
        log('ok', `链路通 · ${result.latencyMs}ms · ${result.content.slice(0, 160)}`);
    } catch (error) {
        const kind = error instanceof ApiError ? error.kind : 'unknown';
        log('err', `[${kind}] ${error?.message ?? error}`);
    }
}

/* ————————————————— 挂载 ————————————————— */

async function mount() {
    if (document.getElementById('emov2_panel')) return;

    let html;
    try {
        const response = await fetch(new URL('settings.html', MODULE_DIR));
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
    host.appendChild(wrapper);

    cfg = readSettings(extension_settings);
    writeSettings(extension_settings, {});
    cfg = readSettings(extension_settings);
    saveSettingsDebounced();

    const versionEl = document.getElementById('emov2_version');
    if (versionEl) versionEl.textContent = `schema ${SCHEMA_VERSION}`;

    bindInputs();
    paint();
    redrawMatrix();
    log('info', `面板已加载（${MODULE_KEY}，schema ${SCHEMA_VERSION}）`);
    const status = checkApiConfig(cfg);
    log(status.ok ? 'ok' : 'warn', `判定 API：${status.message}`);
}

jQuery(() => {
    void mount();
});
