import { checkFinish, completionText, CompletionError, readStreamOrJson } from './chat-stream.js';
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
    return completionText(payload?.choices?.[0]?.message?.content);
}

const requestLabels = {
    'relationship-baseline': '关系建档', 'relationship-observation': '本轮关系观察',
    'personality-baseline': '人格建档', 'personality-observation': '本轮人格观察',
    emotion: '情绪与欲望判定', 'emotion-only': '情绪判定', desire: '欲望判定',
    'connection-test': '短请求连接测试', 'model-list': '模型列表',
};

const serverTimeoutStatuses = new Set([408, 504, 524]);

function rejectsStreaming(status, payload, raw) {
    if (status !== 400 && status !== 422) return false;
    const issue = payload?.error;
    if (issue?.param === 'stream' && ['unsupported_parameter', 'unsupported_value', 'unknown_parameter'].includes(issue.code)) return true;
    const message = responseText(payload, raw);
    const option = /(?:\bstream(?:ing)?\b|流式)/i;
    const unsupported = /(?:unsupported|not supported|does(?:n't| not) support|unknown parameter|unrecognized (?:parameter|argument)|must be (?:set to )?false|不支持)/i;
    if (!option.test(message) || !unsupported.test(message)) return false;
    // Don't try a second generation for general model or transport failures.
    const onlyStream = /(?:parameter|argument|field)\s*[:='"` ]+stream['"` ]*(?:$|[.:, ])/i;
    const subject = /(?:\bstream(?:ing)?\b|流式(?:输出|响应|传输)?)(?: (?:mode|parameter))?['"` :：]*(?:(?:is |are )?(?:not supported|unsupported|disabled)|must be (?:set to )?false|不支持)/i;
    const object = /(?:not support|doesn't support|does not accept|unsupported|不支持)\s*(?:(?:the )?stream(?:ing)?\b|流式)/i;
    return onlyStream.test(message) || subject.test(message) || object.test(message);
}

async function fetchJson(options, url, init, kind, streamBody) {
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
        let request = init;
        let streaming = Boolean(streamBody);
        for (;;) {
            mark('pending');
            if (controller.signal.aborted) throw new DOMException('Aborted','AbortError');
            const response = await fetchImpl(url, { ...request, signal:controller.signal });
            headersMs = elapsed();
            httpStatus = response.status;
            stage = '接收响应正文';
            mark('pending');
            let payload, raw;
            if (response.ok && streaming) {
                let lastProgress = -Infinity, hasText = false;
                payload = await readStreamOrJson(response, {
                    onOutput: capture?.output ? text => capture.output(text) : undefined,
                    progress(length) {
                        const now = elapsed();
                        if (now - lastProgress < 1000 && (hasText || !length)) return;
                        lastProgress = now;
                        hasText = length > 0;
                        stage = length ? `接收流式判定 · 已收 ${length} 字符` : '流式连接已建立，等待判定文本';
                        mark('pending');
                    },
                });
            } else {
                raw = await response.text();
                capture?.output?.(raw);
                try { payload = JSON.parse(raw); } catch { /* HTTP error pages can be plain text. */ }
            }
            bodyMs = elapsed() - headersMs;
            if (controller.signal.aborted) throw new DOMException('Aborted','AbortError');
            if (!response.ok && streaming && rejectsStreaming(response.status, payload, raw)) {
                // Retry only an explicit parameter rejection, before any completion.
                // Both attempts share the caller's cancellation and total deadline.
                const { stream, ...plain } = streamBody;
                request = { ...init, body: JSON.stringify(plain) };
                capture?.input?.(plain);
                streaming = false;
                stage = '服务端不支持流式，等待普通响应头';
                headersMs = bodyMs = httpStatus = null;
                continue;
            }
            stage = '解析响应';
            if (!response.ok || payload?.error) {
                failure = 'http-error';
                const hint = serverTimeoutStatuses.has(response.status) ? '服务端或网关报告超时' : '服务端返回错误';
                throw new Error(`${hint}（HTTP ${response.status}）· ${redact(responseText(payload,raw)).slice(0,300)}`);
            }
            if (!payload || typeof payload !== 'object') throw new CompletionError('接口响应不是有效 JSON。');
            checkFinish(payload.choices?.[0]?.finish_reason);
            stage = '响应已接收';
            mark('received');
            return payload;
        }
    } catch (error) {
        const duration = (elapsed() / 1000).toFixed(1);
        const context = `${label} · ${stage} · 已用 ${duration} 秒`;
        let message;
        if (abortedBy !== 'caller' && stage === '接收响应正文' && serverTimeoutStatuses.has(httpStatus)) {
            failure = 'http-error';
            message = `服务端或网关报告超时（HTTP ${httpStatus}），错误详情未完整接收`;
        } else if (abortedBy === 'timeout') {
            failure = 'client-timeout';
            message = `客户端达到本次等待上限 ${timeoutMs / 1000} 秒`;
        } else if (abortedBy === 'caller' || error?.name === 'AbortError') {
            failure = 'cancelled';
            message = abortedBy === 'caller' ? '请求已主动取消' : '请求已被浏览器或调用方中止';
        } else if (error instanceof CompletionError) {
            failure = error.outcome;
            message = redact(error.message).slice(0, 300);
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
    const body = { model: normalizedModel, messages: requestMessages, temperature, stream: true };
    capture?.input?.(body);
    const payload = await fetchJson(options,url,{method:'POST', headers, body:JSON.stringify(body)},requestKind,body);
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
