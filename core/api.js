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
    return String(raw || '').slice(0, 300) || '未知错误';
}

export function readChatContent(payload) {
    const content = payload?.choices?.[0]?.message?.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
        return content.map((part) => typeof part === 'string' ? part : String(part?.text || '')).join('');
    }
    return '';
}

async function requestChat({
    endpoint,
    model,
    apiKey,
    messages,
    jsonSchema,
    fetchImpl = globalThis.fetch,
    timeoutMs = 60000,
    capture,
    temperature = 0.2,
}) {
    assertFetch(fetchImpl);
    const url = normalizeChatCompletionsUrl(endpoint);
    const normalizedModel = String(model || '').trim();
    if (!normalizedModel) throw new Error('请填写独立 API 模型名称。');
    const requestMessages = jsonSchema
        ? [{
            role: 'system',
            content: `你是结构化数据判定接口。只输出一个 JSON 对象，不要输出 Markdown 或解释。JSON 必须符合以下 Schema：\n${JSON.stringify(jsonSchema)}`,
        }, ...messages]
        : messages;
    const headers = { 'Content-Type': 'application/json' };
    if (String(apiKey || '').trim()) headers.Authorization = `Bearer ${String(apiKey).trim()}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1000, Number(timeoutMs) || 60000));
    try {
        const body = { model: normalizedModel, messages: requestMessages, temperature };
        capture?.input(body);
        const response = await fetchImpl(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            signal: controller.signal,
        });
        const raw = await response.text();
        capture?.output(raw);
        let payload = null;
        if (raw) {
            try { payload = JSON.parse(raw); } catch { /* Handled below. */ }
        }
        if (!response.ok) {
            throw new Error(`独立 API 请求失败（HTTP ${response.status}）：${responseText(payload, raw)}`);
        }
        if (!payload || typeof payload !== 'object') throw new Error('独立 API 没有返回有效 JSON 响应。');
        capture?.modelText(readChatContent(payload));
        return payload;
    } catch (error) {
        if (error?.name === 'AbortError') throw new Error('独立 API 请求超时，请检查地址、网络或模型服务。');
        const message = String(error?.message || error);
        const safe = apiCredentialRedactor({ apiKey, endpoint })(message);
        if (safe !== message) throw new Error(safe);
        throw error;
    } finally {
        clearTimeout(timer);
    }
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

export async function fetchIndependentModels({ endpoint, apiKey, fetchImpl = globalThis.fetch, timeoutMs = 60000, capture } = {}) {
    assertFetch(fetchImpl);
    const headers = { Accept: 'application/json' };
    if (String(apiKey || '').trim()) headers.Authorization = `Bearer ${String(apiKey).trim()}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1000, Number(timeoutMs) || 60000));
    try {
        const url = normalizeModelsUrl(endpoint);
        capture?.input({ method: 'GET', path: new URL(url).pathname });
        const response = await fetchImpl(url, { method: 'GET', headers, signal: controller.signal });
        const raw = await response.text();
        capture?.output(raw);
        let payload = null;
        if (raw) {
            try { payload = JSON.parse(raw); } catch { /* Handled below. */ }
        }
        if (!response.ok) {
            throw new Error(`模型列表请求失败（HTTP ${response.status}）：${responseText(payload, raw)}`);
        }
        const source = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.models) ? payload.models : null;
        if (!source) throw new Error('模型列表响应中没有 data 或 models 数组。');
        const models = sortModelIds(source);
        if (!models.length) throw new Error('服务返回了空的模型列表。');
        return models;
    } catch (error) {
        if (error?.name === 'AbortError') throw new Error('模型列表请求超时，请检查地址、网络或服务。');
        const message = String(error?.message || error);
        const safe = apiCredentialRedactor({ apiKey, endpoint })(message);
        if (safe !== message) throw new Error(safe);
        throw error;
    } finally {
        clearTimeout(timer);
    }
}
