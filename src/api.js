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

const GENERATE_PATH = '/api/backends/chat-completions/generate';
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

/** 统一入口 */
export async function callModel(cfg, messages, options = {}) {
    if (cfg.apiMode === 'quiet') {
        const prompt = messages.map((m) => m.content).join('\n\n');
        return callQuiet(cfg, prompt, options);
    }
    return callDirect(cfg, messages, options);
}
