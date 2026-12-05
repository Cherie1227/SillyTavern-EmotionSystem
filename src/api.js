/*
 * 独立 API 调用层
 *
 * 为什么不用 generateQuietPrompt 当主路径：
 *   插件的判定请求和角色生成是两件事，用户可能想用便宜的模型跑判定。
 *   所以面板自己配一套（url / key / model），跟酒馆当前连接解耦。
 *
 * 主路径 direct：直连酒馆后端的 /api/backends/chat-completions/generate，
 *   chat_completion_source = 'custom'（OpenAI 兼容）。DeepSeek / Kimi / GLM /
 *   one-api 之类全部走这一条，不需要为每家在代码里加分支。
 * 兜底 quiet：沿用酒馆当前连接，零配置，面板上一键切换。
 */

import { st } from './st.js';
import { normalizeBase, sortModelIds } from './model-list.js';

const GENERATE_PATH = '/api/backends/chat-completions/generate';
const STATUS_PATH = '/api/backends/chat-completions/status';
const DEFAULT_TIMEOUT_MS = 90_000;

/** 错误分类，面板和日志要能区分"配置错"和"网络抖" */
export class ApiError extends Error {
    constructor(kind, message, detail) {
        super(message);
        this.name = 'ApiError';
        this.kind = kind; // config | auth | rate | network | server | parse | abort
        this.detail = detail ?? null;
    }
}

/**
 * 把用户填的 base 规范成 chat/completions 端点。
 * 允许三种填法：.../v1、.../v1/、.../v1/chat/completions
 */
function normalizeEndpoint(rawUrl) {
    const url = String(rawUrl ?? '').trim();
    if (!url) throw new ApiError('config', '未填写 API 地址');
    const trimmed = url.replace(/\/+$/, '');
    if (/\/chat\/completions$/.test(trimmed)) return trimmed;
    return `${trimmed}/chat/completions`;
}

function classifyHttp(status) {
    if (status === 401 || status === 403) return 'auth';
    if (status === 429) return 'rate';
    if (status >= 500) return 'server';
    if (status >= 400) return 'config';
    return 'server';
}

/**
 * 直连调用。返回结构化结果，绝不抛非 ApiError。
 * @returns {Promise<{content: string, usage: object|null, latencyMs: number, status: number}>}
 */
export async function callDirect(cfg, messages, { signal, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    const endpoint = normalizeEndpoint(cfg.apiUrl);
    const key = String(cfg.apiKey ?? '').trim();
    if (!key) throw new ApiError('config', '未填写 API Key');
    if (!cfg.model) throw new ApiError('config', '未填写模型名');

    const body = {
        chat_completion_source: 'custom',
        custom_url: endpoint,
        proxy_password: key,
        model: cfg.model,
        messages,
        temperature: Number(cfg.temperature ?? 0.3),
        max_tokens: Number(cfg.maxTokens ?? 1024),
        stream: false,
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (signal) signal.addEventListener('abort', () => controller.abort(), { once: true });

    const startedAt = performance.now();
    let response;
    try {
        response = await fetch(GENERATE_PATH, {
            method: 'POST',
            headers: st.getRequestHeaders(),
            body: JSON.stringify(body),
            signal: controller.signal,
        });
    } catch (error) {
        clearTimeout(timer);
        if (error?.name === 'AbortError') throw new ApiError('abort', `请求超时（${Math.round(timeoutMs / 1000)}s）或已取消`);
        throw new ApiError('network', `请求发不出去：${error?.message ?? error}`);
    } finally {
        clearTimeout(timer);
    }

    const latencyMs = Math.round(performance.now() - startedAt);
    const text = await response.text();

    if (!response.ok) {
        throw new ApiError(
            classifyHttp(response.status),
            `HTTP ${response.status}：${text.slice(0, 300) || response.statusText}`,
            { status: response.status, latencyMs },
        );
    }

    let payload;
    try {
        payload = JSON.parse(text);
    } catch {
        throw new ApiError('parse', `返回不是 JSON：${text.slice(0, 200)}`, { latencyMs });
    }

    const content = payload?.choices?.[0]?.message?.content ?? payload?.choices?.[0]?.text ?? '';
    if (!content.trim()) {
        throw new ApiError('parse', '返回 200 但正文为空', { payload: payload?.error ?? null, latencyMs });
    }

    return { content, usage: payload?.usage ?? null, latencyMs, status: response.status };
}

/**
 * 兜底路径：沿用酒馆当前连接（零配置）。
 * 动态 import，这样 quiet 用不到时不引入一大坨。
 */
export async function callQuiet(cfg, prompt, { quietName = 'emotion-v2' } = {}) {
    const generateQuietPrompt = st.generateQuietPrompt;
    if (typeof generateQuietPrompt !== 'function') {
        throw new ApiError('config', '酒馆接口 generateQuietPrompt 不可用');
    }
    const startedAt = performance.now();
    let content;
    try {
        content = await generateQuietPrompt({ quietPrompt: prompt, quietName, responseLength: Number(cfg.maxTokens ?? 1024) });
    } catch (error) {
        throw new ApiError('server', `酒馆当前连接调用失败：${error?.message ?? error}`);
    }
    if (!content || !String(content).trim()) throw new ApiError('parse', '酒馆当前连接返回为空');
    return { content: String(content), usage: null, latencyMs: Math.round(performance.now() - startedAt), status: 200 };
}

/* ————————————————— 模型列表 ————————————————— */

/** 一次带超时的取 JSON。失败一律转成 ApiError，调用方只管分类。 */
async function fetchJson(url, init, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
        response = await fetch(url, { ...init, signal: controller.signal, cache: 'no-cache' });
    } catch (error) {
        if (error?.name === 'AbortError') {
            throw new ApiError('abort', `超时（${Math.round(timeoutMs / 1000)}s）`);
        }
        throw new ApiError('network', `请求发不出去：${error?.message ?? error}`);
    } finally {
        clearTimeout(timer);
    }
    const text = await response.text();
    if (!response.ok) {
        throw new ApiError(
            classifyHttp(response.status),
            `HTTP ${response.status}：${text.slice(0, 200) || response.statusText}`,
            { status: response.status },
        );
    }
    try {
        return JSON.parse(text);
    } catch {
        throw new ApiError('parse', `返回不是 JSON：${text.slice(0, 200)}`);
    }
}

/**
 * 从各家五花八门的返回里挖出模型名。
 * OpenAI 兼容：{ data: [{ id }] }；Ollama：{ models: [{ name }] }；也有直接给数组的。
 */
function extractModelIds(payload) {
    const rows = Array.isArray(payload) ? payload
        : Array.isArray(payload?.data) ? payload.data
            : Array.isArray(payload?.models) ? payload.models
                : null;
    if (!rows) {
        throw new ApiError('parse', `返回里没有模型表：${JSON.stringify(payload).slice(0, 200)}`);
    }
    const ids = rows
        .map((row) => (typeof row === 'string' ? row : row?.id ?? row?.name ?? row?.model ?? ''))
        .filter((id) => typeof id === 'string' && id.trim());
    if (!ids.length) throw new ApiError('parse', '模型表是空的');
    return ids;
}

/** 主路径：走酒馆后端转发，手机上没有 CORS 问题 */
async function fetchModelsViaSt(base, key, timeoutMs) {
    const payload = await fetchJson(STATUS_PATH, {
        method: 'POST',
        headers: st.getRequestHeaders(),
        body: JSON.stringify({
            reverse_proxy: '',
            proxy_password: key,
            chat_completion_source: 'custom',
            custom_url: base,
            custom_include_headers: '',
        }),
    }, timeoutMs);
    return extractModelIds(payload);
}

/** 兜底路径：浏览器直连 {base}/models。有些自建代理不认酒馆的 source 参数 */
async function fetchModelsDirect(base, key, timeoutMs) {
    const payload = await fetchJson(`${base}/models`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}` },
    }, timeoutMs);
    return extractModelIds(payload);
}

/**
 * 拉取模型名并按首字母排好。
 * 主路径失败就换兜底，两条都失败才报错——报错里带两条路径各自的原因。
 * @returns {Promise<{ids: string[], source: 'st'|'direct', latencyMs: number, base: string}>}
 */
export async function fetchModels(cfg, { timeoutMs = 15_000 } = {}) {
    if (cfg?.apiMode === 'quiet') {
        throw new ApiError('config', '沿用酒馆当前连接时不知道该拉哪个端点的模型，先把「判定用 API」切到自己填');
    }
    const base = normalizeBase(cfg?.apiUrl);
    if (!base) throw new ApiError('config', '未填写 API 地址');
    const key = String(cfg?.apiKey ?? '').trim();
    if (!key) throw new ApiError('config', '未填写 API Key');

    const attempts = [
        ['st', () => fetchModelsViaSt(base, key, timeoutMs)],
        ['direct', () => fetchModelsDirect(base, key, timeoutMs)],
    ];
    const startedAt = performance.now();
    const failures = [];
    for (const [source, run] of attempts) {
        try {
            const ids = await run();
            return {
                ids: sortModelIds(ids),
                source,
                base,
                latencyMs: Math.round(performance.now() - startedAt),
            };
        } catch (error) {
            failures.push(`${source}${error instanceof ApiError ? `[${error.kind}]` : ''}: ${error?.message ?? error}`);
        }
    }
    throw new ApiError('network', `拉取失败 —— ${failures.join(' ｜ ')}`, { base });
}

/** 统一入口 */
export async function callModel(cfg, messages, options = {}) {
    if (cfg.apiMode === 'quiet') {
        const prompt = messages.map((m) => m.content).join('\n\n');
        return callQuiet(cfg, prompt, options);
    }
    return callDirect(cfg, messages, options);
}
