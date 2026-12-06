import test from 'node:test';
import assert from 'node:assert/strict';
import { callDirect, fetchModels } from '../src/api.js';
import { st } from '../src/st.js';

const config = { apiUrl: ' https://provider.example/v1/chat/completions/ ', apiKey: 'fake-key', model: 'test', maxTokens: 1024 };
const messages = [{ role: 'user', content: '测试' }];
const generationPath = '/api/backends/chat-completions/generate';
const statusPath = '/api/backends/chat-completions/status';

function mockHost(t, fetch) {
    const previous = st.getRequestHeaders;
    st.getRequestHeaders = () => ({ 'Content-Type': 'application/json', 'X-CSRF-Token': 'mock-csrf' });
    t.after(() => { st.getRequestHeaders = previous; });
    return t.mock.method(globalThis, 'fetch', fetch);
}

function completion(text, finishReason) {
    return new Response(JSON.stringify({ choices: [{ message: { content: text }, finish_reason: finishReason }], usage: { total_tokens: 3 } }));
}

test('CUSTOM 判定使用基础地址、应用专用鉴权与每次实际输出限额（R-CALL-04）', async t => {
    const stubKey = 'fake"key: # brace }';
    const fetch = mockHost(t, async (url, init) => {
        assert.equal(url, generationPath);
        assert.equal(init.headers['X-CSRF-Token'], 'mock-csrf');
        assert.equal(init.headers.Authorization, undefined);
        const body = JSON.parse(init.body);
        assert.equal(body.chat_completion_source, 'custom');
        assert.equal(body.custom_url, 'https://provider.example/v1');
        assert.deepEqual(JSON.parse(body.custom_include_headers), { Authorization: `Bearer ${stubKey}` });
        assert.equal(Object.hasOwn(body, 'proxy_password'), false);
        assert.equal(body.max_tokens, 200);
        assert.deepEqual(body.messages, messages);
        return completion('{"emotion":{},"personality":', 'length');
    });
    const result = await callDirect({ ...config, apiKey: stubKey }, messages, { maxTokens: 200, timeoutMs: 0 });
    assert.equal(fetch.mock.callCount(), 1);
    assert.equal(result.content, '{"emotion":{},"personality":');
    assert.equal(result.finishReason, 'length');
    assert.deepEqual(result.usage, { total_tokens: 3 });
});

test('模型列表复用同一 CUSTOM 地址和鉴权，宿主成功时直连兜底不运行（判定调用契约 §5.5 连接，自包含用例 R-TST-05）', async t => {
    const fetch = mockHost(t, async (url, init) => {
        assert.equal(url, statusPath);
        assert.deepEqual(JSON.parse(init.body), {
            chat_completion_source: 'custom', custom_url: 'https://provider.example/v1',
            custom_include_headers: JSON.stringify({ Authorization: 'Bearer fake-key' }),
        });
        return new Response(JSON.stringify({ data: [{ id: 'z-1' }, { id: 'A-3' }] }));
    });
    const result = await fetchModels(config);
    assert.equal(result.source, 'st');
    assert.deepEqual(result.ids, ['A-3', 'z-1']);
    assert.equal(fetch.mock.callCount(), 1);
});

test('timeoutMs=0 不设计时器，并保留旧端点未给出结束原因的情况（R-CALL-05）', async t => {
    const fetch = mockHost(t, async (_url, { signal }) => {
        await new Promise(resolve => setTimeout(resolve, 12));
        assert.equal(signal.aborted, false);
        return completion('{}');
    });
    const result = await callDirect(config, messages, { timeoutMs: 0 });
    assert.equal(result.finishReason, undefined);
    assert.equal(result.content, '{}');
    assert.equal(fetch.mock.callCount(), 1);
});

test('收到响应头后读正文时，超时与主动取消仍然能中止（R-CALL-05）', async t => {
    let reading = () => {};
    mockHost(t, async (_url, { signal }) => ({
        ok: true, status: 200,
        text: () => new Promise((_resolve, reject) => {
            reading();
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
    }));
    await assert.rejects(callDirect(config, messages, { timeoutMs: 12 }), { kind: 'client-timeout' });
    const readStarted = new Promise(resolve => { reading = resolve; });
    const controller = new AbortController();
    const request = callDirect(config, messages, { signal: controller.signal, timeoutMs: 0 });
    await readStarted;
    controller.abort();
    await assert.rejects(request, { kind: 'abort' });
});

test('预先取消的请求不触发网络发送（R-CALL-05）', async t => {
    const fetch = mockHost(t, async () => completion('{}'));
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(callDirect(config, messages, { signal: controller.signal }), { kind: 'abort' });
    assert.equal(fetch.mock.callCount(), 0);
});

test('无法确认是否发送成功的网络错误禁止自动重发，面板错误隐去密钥（R-CALL-05）', async t => {
    const fetch = mockHost(t, async () => { throw new TypeError('连接关闭 fake-key'); });
    await assert.rejects(callDirect(config, messages), error => {
        assert.equal(error.kind, 'network');
        assert.equal(error.detail.replaySafe, false);
        assert.doesNotMatch(error.message, /fake-key/u);
        return true;
    });
    assert.equal(fetch.mock.callCount(), 1);
});

test('供应商安全过滤与酒馆转发的错误对象不会进入证据解析（R-CALL-05）', async t => {
    const queue = [completion('{}', 'content_filter'), new Response(JSON.stringify({ error: { message: 'quota fake-key' }, quota_error: true }))];
    mockHost(t, async () => queue.shift());
    await assert.rejects(callDirect(config, messages), error => error.detail.finishReason === 'content_filter');
    await assert.rejects(callDirect(config, messages), error => error.kind === 'rate' && !error.message.includes('fake-key'));
});

test('HTTP 错误响应中的 JSON 转义密钥也会被隐去（判定调用契约 §5.5 连接，自包含用例 R-TST-05）', async t => {
    const stubKey = 'fake"key';
    mockHost(t, async () => new Response(JSON.stringify({ error: `无效密钥 ${stubKey}` }), { status: 401 }));
    await assert.rejects(callDirect({ ...config, apiKey: stubKey }, messages), error => error.kind === 'auth'
        && !error.message.includes(JSON.stringify(stubKey).slice(1, -1)));
});
