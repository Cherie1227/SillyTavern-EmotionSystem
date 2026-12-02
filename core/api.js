import { normalizeApiTimeout, SHORT_API_TIMEOUT_MS } from './api-profiles.js';

function assertFetch(fetchImpl) {
    if (typeof fetchImpl !== 'function') throw new Error('当前环境不支持独立 API 请求。');
}

export function normalizeChatCompletionsUrl(value) {
    const input = String(value || '').trim().replace(/\/+$/, '');
    if (!input) throw new Error('请填写独立 API 地址。');
    let url;
    try {
        url = new URL(input);
    } catch {
        throw new Error('API 地址格式无效，请输入完整的 http(s) 地址。');
    }
    const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && localHost)) {
        throw new Error('远程 API 必须使用 HTTPS；HTTP 仅允许本机服务。');
    }
    if (!url.pathname.endsWith('/chat/completions')) {
        url.pathname = `${url.pathname.replace(/\/+$/, '')}/chat/completions`;
    }
    return url.toString();
}

export function apiCredentialRedactor({ apiKey, endpoint } = {}) {
    const secrets = new Set([String(apiKey || '').trim()]);
    if (endpoint) {
        try {
            const url = new URL(endpoint);
            secrets.add(url.password);
            if (url.password) secrets.add(decodeURIComponent(url.password));
            for (const [name, value] of url.searchParams) {
                if (/key|token|secret|password|signature|authorization/i.test(name)) {
                    secrets.add(value);
                    secrets.add(encodeURIComponent(value));
                }
            }
        } catch { /* Invalid endpoints are reported by the request validator. */ }
    }
    secrets.delete('');
    return (value) => {
        let text = value;
        for (const secret of secrets) text = text.split(secret).join('[密钥已隐藏]');
        return text;
    };
}

function responseText(payload, raw) {
    if (typeof payload?.error?.message === 'string') return payload.error.message;
    if (typeof payload?.message === 'string') return payload.message;
    return String(raw || '') || '未知错误';
}

export function readChatContent(payload) {
    const content = payload?.choices?.[0]?.message?.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
        return content.map((part) => typeof part === 'string' ? part : String(part?.text || '')).join('');
    }
    return '';
}

const requestLabels = {
    'relationship-baseline': '关系建档', 'relationship-observation': '本轮关系观察',
    'personality-baseline': '人格建档', 'personality-observation': '本轮人格观察',
    emotion: '情绪与欲望判定', 'connection-test': '短请求连接测试', 'model-list': '模型列表',
};

async function fetchJson(options, url, init, kind) {
    const { fetchImpl = globalThis.fetch, signal, capture } = options;
    assertFetch(fetchImpl);
    const configured = normalizeApiTimeout(options.timeoutMs);
    const short = kind === 'connection-test' || kind === 'model-list';
    const timeoutMs = short ? SHORT_API_TIMEOUT_MS : configured;
    const controller = new AbortController();
    let abortedBy = '';
    function abort(reason) {
        if (controller.signal.aborted) return;
        abortedBy = reason;
        controller.abort();
    }
    const onCancel = () => abort('caller');
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    let stage = '等待响应头', headersMs = null, bodyMs = null, httpStatus = null;
    const mark = outcome => capture?.timing?.({ stage, outcome, elapsedMs:elapsed(), timeoutMs, headersMs, bodyMs, httpStatus });
    let timer;
    function scheduleTimeout() {
        const remaining = timeoutMs - elapsed();
        if (remaining <= 0) abort('timeout');
        else timer = setTimeout(scheduleTimeout, Math.min(remaining, 2147483647));
    }
    if (timeoutMs > 0) scheduleTimeout();
    if (signal?.aborted) onCancel();
    else signal?.addEventListener('abort',onCancel,{once:true});
    const label = requestLabels[kind] || '独立 API 判定';
    const redact = apiCredentialRedactor(options);
    let failure = '';
    try {
        mark('pending');
        if (controller.signal.aborted) throw new DOMException('Aborted','AbortError');
        const response = await fetchImpl(url, { ...init, signal:controller.signal });
        headersMs = elapsed();
        httpStatus = response.status;
        stage = '接收响应正文';
        mark('pending');
        const raw = await response.text();
        bodyMs = elapsed() - headersMs;
        capture?.output?.(raw);
        if (controller.signal.aborted) throw new DOMException('Aborted','AbortError');
        stage = '解析响应';
        let payload = null;
        try { payload = JSON.parse(raw); } catch { /* HTTP error pages may contain plain text. */ }
        if (!response.ok || payload?.error) {
            failure = 'http-error';
            const hint = [408,504,524].includes(response.status) ? '服务端或网关报告超时' : '服务端返回错误';
            throw new Error(`${hint}（HTTP ${response.status}）· ${redact(responseText(payload,raw)).slice(0,300)}`);
        }
        if (!payload || typeof payload !== 'object') {
            failure = 'invalid-response';
            throw new Error('接口响应不是有效 JSON。');
        }
        stage = '响应已接收';
        mark('received');
        return payload;
    } catch (error) {
        const duration = (elapsed() / 1000).toFixed(1);
        const context = `${label} · ${stage} · 已用 ${duration} 秒`;
        let message;
        if (abortedBy === 'timeout') {
            failure = 'client-timeout';
            message = `客户端达到本次等待上限 ${timeoutMs / 1000} 秒`;
        } else if (abortedBy === 'caller' || error?.name === 'AbortError') {
            failure = 'cancelled';
            message = abortedBy === 'caller' ? '请求已主动取消' : '请求已被浏览器或调用方中止';
        } else if (failure) {
            message = redact(String(error?.message || error));
        } else {
            failure = 'network-error';
            message = '网络连接未完成，浏览器未能取得完整响应';
        }
        mark(failure);
        const status = httpStatus != null && failure !== 'http-error' ? ` · HTTP ${httpStatus}` : '';
        throw new Error(`${context}。${message}${status}`);
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort',onCancel);
    }
}

async function requestChat(options) {
    const { endpoint, model, apiKey, messages, jsonSchema, capture, temperature = 0.2, requestKind } = options;
    const url = normalizeChatCompletionsUrl(endpoint);
    const normalizedModel = String(model || '').trim();
    if (!normalizedModel) throw new Error('请填写独立 API 模型名称。');
    const requestMessages = jsonSchema
        ? [{ role: 'system', content: `你是结构化数据判定接口。只输出一个 JSON 对象，不要输出 Markdown 或解释。JSON 必须符合以下 Schema：\n${JSON.stringify(jsonSchema)}` }, ...messages]
        : messages;
    const headers = { 'Content-Type': 'application/json' };
    if (String(apiKey || '').trim()) headers.Authorization = `Bearer ${String(apiKey).trim()}`;
    const body = { model: normalizedModel, messages: requestMessages, temperature };
    capture?.input?.(body);
    const payload = await fetchJson(options,url,{method:'POST', headers, body:JSON.stringify(body)},requestKind);
    capture?.modelText?.(readChatContent(payload));
    return payload;
}

export async function requestIndependentAppraisal(options) {
    const payload = await requestChat({
        ...options,
        jsonSchema: options.jsonSchema?.value || options.jsonSchema,
    });
    const content = readChatContent(payload);
    if (!content.trim()) throw new Error('独立 API 的响应中没有判定文本。');
    return content;
}

export async function testIndependentConnection(options) {
    const payload = await requestChat({
        ...options,
        messages: [{ role: 'user', content: 'Reply with exactly OK.' }],
        jsonSchema: null,
        temperature: 0,
        requestKind: 'connection-test',
    });
    const content = readChatContent(payload).trim();
    if (!content) throw new Error('独立 API 已响应，但没有可识别的模型文本。');
    return {
        model: String(payload.model || options.model || ''),
        content,
    };
}

export function normalizeModelsUrl(endpoint) {
    const url = new URL(normalizeChatCompletionsUrl(endpoint));
    url.pathname = url.pathname.replace(/\/chat\/completions$/, '/models');
    url.search = '';
    url.hash = '';
    return url.toString();
}

export function sortModelIds(models) {
    return [...new Set((Array.isArray(models) ? models : [])
        .map((model) => String(typeof model === 'object' ? model?.id || '' : model || '').trim())
        .filter(Boolean))]
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' }));
}

export function filterModelIds(models, query) {
    const keyword = String(query || '').trim().toLocaleLowerCase();
    const sorted = sortModelIds(models);
    if (!keyword) return sorted;
    return sorted.filter((model) => model.toLocaleLowerCase().includes(keyword));
}

export async function fetchIndependentModels(options = {}) {
    const url = normalizeModelsUrl(options.endpoint);
    const headers = { Accept: 'application/json' };
    if (String(options.apiKey || '').trim()) headers.Authorization = `Bearer ${String(options.apiKey).trim()}`;
    options.capture?.input?.({ method:'GET', path:new URL(url).pathname });
    const payload = await fetchJson(options,url,{method:'GET',headers},'model-list');
    const source = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.models) ? payload.models : null;
    if (!source) throw new Error('模型列表响应中没有 data 或 models 数组。');
    const models = sortModelIds(source);
    if (!models.length) throw new Error('服务返回了空的模型列表。');
    return models;
}
