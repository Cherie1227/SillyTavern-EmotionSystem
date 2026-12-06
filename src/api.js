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
import { readCompletionBody, StreamFormatError } from './api-stream.js';

const GENERATE_PATH = '/api/backends/chat-completions/generate';
const STATUS_PATH = '/api/backends/chat-completions/status';
const PROBE_TIMEOUT_MS = 60_000;

/** 错误分类，面板和日志要能区分"配置错"和"网络抖" */
export class ApiError extends Error {
    constructor(kind, message, detail) {
        super(message);
        this.name = 'ApiError';
        this.kind = kind; // config | auth | rate | network | server | parse | abort | client-timeout
        this.detail = detail ?? null;
    }
}

function requireBase(rawUrl) {
    const base = normalizeBase(rawUrl);
    if (!base) throw new ApiError('config', '未填写 API 地址');
    let url;
    try { url = new URL(base); } catch { /* Report a configuration error below. */ }
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.search || url.hash) {
        throw new ApiError('config', '请填写 HTTP 或 HTTPS 的 API 基础地址');
    }
    return base;
}

function requireKey(rawKey) {
    const key = String(rawKey ?? '').trim();
    if (!key) throw new ApiError('config', '未填写 API Key');
    if (/[\r\n\u0000]/u.test(key)) throw new ApiError('config', 'API Key 含有无效字符');
    return key;
}

function customConnection(base, key) {
    return {
        chat_completion_source: 'custom',
        custom_url: base,
        // SillyTavern appends its endpoint and merges this YAML-compatible map.
        custom_include_headers: JSON.stringify({ Authorization: `Bearer ${key}` }),
    };
}

function classifyHttp(status) {
    if (status === 401 || status === 403) return 'auth';
    if (status === 429) return 'rate';
    if (status >= 500) return 'server';
    if (status >= 400) return 'config';
    return 'server';
}

/** The deadline and user signal cover the response body as well as headers. */
async function fetchBody(url, init, { signal, timeoutMs, key, stream }) {
    if (signal?.aborted) throw new ApiError('abort', '请求已取消');
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0) throw new ApiError('config', '超时时间必须是非负整数');
    const controller = new AbortController();
    const startedAt = performance.now();
    let expired = false;
    const cancel = () => controller.abort();
    const timer = timeoutMs ? setTimeout(() => { expired = true; cancel(); }, timeoutMs) : null;
    signal?.addEventListener('abort', cancel, { once: true });
    let response;
    try {
        response = await fetch(url, { ...init, signal: controller.signal });
        const isEventStream = response.headers?.get?.('content-type')?.toLowerCase().includes('text/event-stream');
        const body = response.ok && stream !== undefined && (stream || isEventStream)
            ? await readCompletionBody(response, controller.signal) : { text: await response.text() };
        if (controller.signal.aborted) throw new ApiError('abort', '请求已取消');
        return { response, ...body, latencyMs: Math.round(performance.now() - startedAt) };
    } catch (error) {
        if (signal?.aborted) throw new ApiError('abort', '请求已取消');
        if (expired) throw new ApiError('client-timeout', `请求超时（${timeoutMs} 毫秒）`);
        if (error instanceof StreamFormatError) {
            throw new ApiError('parse', error.message, { status: response.status, latencyMs: Math.round(performance.now() - startedAt) });
        }
        // Fetch may reject after the upstream accepted and charged for the request.
        throw new ApiError('network', `网络请求失败：${safeMessage(error?.message ?? error, key)}`, { replaySafe: false });
    } finally {
        if (timer !== null) clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
    }
}

function safeMessage(message, key) {
    const text = String(message ?? '');
    if (!key) return text.slice(0, 300);
    const encodedKey = JSON.stringify(key).slice(1, -1);
    return text.split(encodedKey).join('[已隐藏]').split(key).join('[已隐藏]').slice(0, 300);
}

function readPayload({ response, text, payload, latencyMs }, key) {
    const { status, statusText } = response;
    if (!response.ok) {
        throw new ApiError(
            classifyHttp(status),
            `HTTP ${status}：${safeMessage(text || statusText, key)}`,
            { status, latencyMs },
        );
    }
    if (payload !== undefined) return payload;
    try {
        return JSON.parse(text);
    } catch {
        throw new ApiError('parse', '返回不是 JSON', { status, latencyMs });
    }
}

/** Route OpenAI-compatible calls through the configured SillyTavern CUSTOM connection. */
export async function callDirect(cfg, messages, { signal, timeoutMs = PROBE_TIMEOUT_MS, maxTokens } = {}) {
    const base = requireBase(cfg.apiUrl);
    const key = requireKey(cfg.apiKey);
    const model = String(cfg.model ?? '').trim();
    if (!model) throw new ApiError('config', '未填写模型名');
    const body = {
        ...customConnection(base, key), model, messages,
        temperature: Number(cfg.temperature ?? 0.3),
        max_tokens: Number(maxTokens ?? cfg.maxTokens ?? 1024),
        stream: cfg.stream === true,
    };
    const result = await fetchBody(GENERATE_PATH, {
        method: 'POST', headers: st.getRequestHeaders(), body: JSON.stringify(body),
    }, { signal, timeoutMs, key, stream: body.stream });
    const payload = readPayload(result, key);
    const { response: { status }, latencyMs } = result;
    // SillyTavern can relay provider failures as an error object with HTTP 200.
    if (payload?.error) {
        const kind = payload.quota_error ? 'rate' : 'server';
        const message = safeMessage(typeof payload.error === 'string' ? payload.error : payload.error.message, key);
        throw new ApiError(kind, message || '酒馆转发返回错误', { status, latencyMs });
    }
    const choice = payload?.choices?.[0];
    const rawContent = choice?.message?.content ?? choice?.text;
    const content = typeof rawContent === 'string' ? rawContent : '';
    const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason.trim().toLowerCase() : undefined;
    if (finishReason === 'content_filter') throw new ApiError('server', '供应商过滤了本次输出', { status, latencyMs, finishReason });
    if (!content.trim()) throw new ApiError('parse', '返回 200 但正文为空', { status, latencyMs, finishReason });
    return { content, finishReason, usage: payload?.usage ?? null, latencyMs, status };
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

async function fetchJson(url, init, timeoutMs, key) {
    return readPayload(await fetchBody(url, { ...init, cache: 'no-cache' }, { timeoutMs, key }), key);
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
    if (!rows) throw new ApiError('parse', '返回里没有模型表');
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
        body: JSON.stringify(customConnection(base, key)),
    }, timeoutMs, key);
    return extractModelIds(payload);
}

/** 兜底路径：浏览器直连 {base}/models。有些自建代理不认酒馆的 source 参数 */
async function fetchModelsDirect(base, key, timeoutMs) {
    const payload = await fetchJson(`${base}/models`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}` },
    }, timeoutMs, key);
    return extractModelIds(payload);
}

/**
 * 拉取模型名并按首字母排好。
 * 主路径失败就换兜底，两条都失败才报错——报错里带两条路径各自的原因。
 * @returns {Promise<{ids: string[], source: 'st'|'direct', latencyMs: number, base: string}>}
 */
export async function fetchModels(cfg, { timeoutMs = PROBE_TIMEOUT_MS } = {}) {
    if (cfg?.apiMode === 'quiet') {
        throw new ApiError('config', '沿用酒馆当前连接时不知道该拉哪个端点的模型，先把「判定用 API」切到自己填');
    }
    const base = requireBase(cfg?.apiUrl);
    const key = requireKey(cfg?.apiKey);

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
