import test from 'node:test';
import assert from 'node:assert/strict';
import { callDirect, fetchModels } from '../src/api.js';
import { st } from '../src/st.js';
import { runJudgement } from '../src/judge/run.js';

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
        assert.equal(body.stream, false);
        assert.deepEqual(body.messages, messages);
        return completion('{"emotion":{},"personality":', 'length');
    });
    const result = await callDirect({ ...config, apiKey: stubKey }, messages, { maxTokens: 200, timeoutMs: 0 });
    assert.equal(fetch.mock.callCount(), 1);
    assert.equal(result.content, '{"emotion":{},"personality":');
    assert.equal(result.finishReason, 'length');
    assert.deepEqual(result.usage, { total_tokens: 3 });
});

test('OpenAI 官方连接使用实际输出限额，转发 GPT-6.2 推理参数且保留其他端点参数', async t => {
    const posted = [];
    const inspected = [];
    mockHost(t, async (_url, init) => {
        posted.push(JSON.parse(init.body));
        return completion('{}', 'stop');
    });
    const official = { ...config, apiUrl:'https://api.openai.com/v1' };
    for (const cfg of [{ ...official, model:'gpt-6.2-sol' }, { ...official, model:'gpt-4.1' },
        { ...config, model:'gpt-6.2-sol', apiUrl:'https://api.openai.com.proxy.example/v1', stream:true }]) {
        await callDirect(cfg, messages, { maxTokens:1600, onRequest: row => inspected.push(row.input) });
    }
    assert.equal(posted.length, 3);
    assert.deepEqual(JSON.parse(posted[0].custom_include_body), { max_completion_tokens:1600, reasoning_effort:'low' });
    assert.equal(posted[0].max_tokens, undefined);
    assert.equal(posted[0].temperature, undefined);
    assert.equal(inspected[0].reasoning_effort, 'low');
    assert.equal(inspected[0].max_completion_tokens, 1600);
    assert.equal(posted[1].max_completion_tokens, 1600);
    assert.equal(posted[1].temperature, 0.3);
    assert.equal(posted[2].max_tokens, 1600);
    assert.equal(posted[2].custom_include_body, undefined);
    assert.equal(posted[2].stream, true);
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

const streamConfig = { ...config, stream: true };
const pack = (object, newline = '\n') => 'data: ' + JSON.stringify(object) + newline + newline;
const delta = (content, finish_reason = null) => ({ choices: [{ index: 0, delta: { content }, finish_reason }] });

function byteResponse(text, { chunkSize = 1, close = true, onCancel, contentType } = {}) {
    const bytes = new TextEncoder().encode(text);
    let offset = 0;
    return new Response(new ReadableStream({
        pull(controller) {
            if (offset < bytes.length) {
                controller.enqueue(bytes.subarray(offset, offset + chunkSize));
                offset += chunkSize;
            } else if (close) {
                controller.close();
            }
        },
        cancel: onCancel,
    }), { headers: contentType ? { 'content-type': contentType } : {} });
}

test('分段正文按次序组装，流式和非流都只使用正文分段', async t => {
    const content = [{ type:'text', text:'{"state":' }, { type:'thinking', text:'仅推理' },
        { type:'text', text:'{}}' }];
    const replies = [completion(content, 'stop'), byteResponse(pack(delta(content, 'stop')) + 'data: [DONE]\n\n'),
        completion([{ type:'thinking', text:'仅推理' }], 'stop')];
    mockHost(t, async () => replies.shift());
    assert.equal((await callDirect(config, messages)).content, '{"state":{}}');
    assert.equal((await callDirect({ ...config, stream:true }, messages)).content, '{"state":{}}');
    await assert.rejects(callDirect(config, messages), { kind:'parse' });
});

test('流式回包按 UTF-8、CR/LF/CRLF、跨行数据和候选序号复原，保留终止帧后的用量', async t => {
    const events = '\uFEFF: heartbeat\r\nid: 2\r\n\r\n'
        + 'event: message\r\ndata: {"choices":\r\ndata: [{"delta":{"role":"assistant","reasoning_content":"不可见"}}]}\r\n\r\n'
        + pack({ choices: [{ index: 1, delta: { content: '另一个候选' } }, { index: 0, delta: { content: '角' } }] }, '\r')
        + pack(delta('色🙂'), '\r\n') + pack(delta(null, 'stop'))
        + pack({ choices: [], usage: { total_tokens: 46 } }) + 'data: [DONE]\n\n';
    const fetch = mockHost(t, async (_url, init) => {
        assert.equal(JSON.parse(init.body).stream, true);
        return byteResponse(events);
    });
    const result = await callDirect(streamConfig, messages);
    assert.equal(result.content, '角色🙂');
    assert.equal(result.finishReason, 'stop');
    assert.deepEqual(result.usage, { total_tokens: 46 });
    assert.equal(result.status, 200);
    assert.equal(fetch.mock.callCount(), 1);
});

test('显式 DONE 可以在 HTTP 仍开着时结束；有结束原因且干净 EOF 也可用', async t => {
    let cancelled = 0;
    const queue = [
        byteResponse(pack(delta('完成')) + 'data: [DONE]\n\n', { close: false, onCancel: () => cancelled++ }),
        byteResponse(pack(delta('{"emotion":{},"state":', 'length'), '\r').trimEnd(), { contentType: 'text/event-stream' }),
        byteResponse(pack(delta('保留')) + 'data: [DONE]'),
    ];
    mockHost(t, async () => queue.shift());
    const done = await callDirect(streamConfig, messages, { timeoutMs: 1000 });
    assert.equal(done.content, '完成');
    assert.equal(cancelled, 1);
    const length = await callDirect(streamConfig, messages);
    assert.equal(length.content, '{"emotion":{},"state":');
    assert.equal(length.finishReason, 'length');
    assert.equal((await callDirect(streamConfig, messages)).content, '保留');
});

test('重判收到合法结束原因后，保持连接的流仍可完成并保留尾部用量', { timeout: 3000 }, async t => {
    const text = '她终于坐下来，闭上眼睛深吸一口气，缓缓把门口的背包放下。';
    const frame = { roles: [{ characterId: 'a', modules: ['state'] }], current: [{ messageRef: 'floor', text }] };
    const valid = '{"state":{"characters":[]}}';
    let cancelled = 0;
    const response = byteResponse(pack(delta(valid, 'stop')) + pack({ choices: [], usage: { total_tokens: 28 } }),
        { close: false, onCancel: () => cancelled++ });
    const fetch = mockHost(t, async () => response);
    let completion;
    const judgement = await runJudgement(frame, {
        mode: 'single', trigger: 'manual', timeoutMs: 0, isCurrent: () => true,
        call: async (messages, options) => {
            completion = await callDirect(streamConfig, messages, options);
            return completion;
        },
    });
    assert.equal(judgement.status, 'accepted');
    assert.deepEqual(completion.usage, { total_tokens: 28 });
    assert.equal(fetch.mock.callCount(), 1);
    assert.equal(cancelled, 1);
    assert.equal(response.body.locked, false);
});

test('供应商忽略 stream 时沿用 JSON 响应；非流式请求也能识别实际的 SSE 类型', async t => {
    const queue = [
        byteResponse(' \n' + JSON.stringify({ choices: [{ message: { content: '照常返回🍃', reasoning_content: '私有' }, finish_reason: 'stop' }] }), { contentType: 'application/json' }),
        byteResponse(pack(delta('普通请求收到 SSE', 'stop')), { contentType: 'text/event-stream;charset=utf-8' }),
    ];
    mockHost(t, async () => queue.shift());
    assert.equal((await callDirect(streamConfig, messages)).content, '照常返回🍃');
    assert.equal((await callDirect(config, messages)).content, '普通请求收到 SSE');
});

test('无终止、残帧、矛盾的结束原因和仅有思考正文的流均被拒绝', async t => {
    const queue = [
        pack(delta('{}')), pack(delta('{"有效":')) + 'data: {"choices":[', pack(delta('x', 'stop')) + 'data: {"usage":',
        pack(delta('x', 'unknown')), pack(delta('x', 'stop')) + pack(delta('y')),
        pack({ choices: [{ delta: { reasoning_content: '应当隐藏' }, finish_reason: 'stop' }] }),
    ];
    mockHost(t, async () => byteResponse(queue.shift()));
    while (queue.length) await assert.rejects(callDirect(streamConfig, messages), { kind: 'parse' });
});

test('流式 HTTP、内嵌供应商错误与内容过滤均不会把已接收文本作为结果返回', async t => {
    const queue = [
        new Response('fake-key 限流', { status: 429 }),
        byteResponse(pack(delta('半截')) + pack({ error: { message: '余额不足 fake-key' }, quota_error: true })),
        byteResponse(pack(delta('半截', 'stop')) + 'event: error\ndata: {"message":"fake-key"}\n\n'),
        byteResponse(pack(delta('半截', 'content_filter'))),
    ];
    mockHost(t, async () => queue.shift());
    for (const expected of ['rate', 'rate', 'server', 'server']) {
        await assert.rejects(callDirect(streamConfig, messages), error => error.kind === expected
            && !error.message.includes('fake-key') && !error.message.includes('半截'));
    }
});

test('挂起的 SSE 正文仍受主动取消与整次请求超时限制，取消后释放 reader', async t => {
    let cancelled = 0;
    let started;
    mockHost(t, async () => {
        const response = byteResponse(pack(delta('半截')), { close: false, onCancel: () => cancelled++ });
        setTimeout(() => started?.(), 0);
        return response;
    });
    await assert.rejects(callDirect(streamConfig, messages, { timeoutMs: 30 }), { kind: 'client-timeout' });
    const ready = new Promise(resolve => { started = resolve; });
    const controller = new AbortController();
    const next = callDirect(streamConfig, messages, { timeoutMs: 0, signal: controller.signal });
    await ready;
    controller.abort();
    await assert.rejects(next, { kind: 'abort' });
    assert.equal(cancelled, 2);
});

test('流式传输失败不会调用判定解析；重判只接收新请求的正文', async t => {
    const frame = { roles: [{ characterId: 'a', modules: ['state'] }], current: [
        { messageRef: 'floor', speaker: '甲', text: '她终于坐下来，闭上眼睛深吸一口气，缓缓把门口的背包放下。' },
    ] };
    const valid = '{"state":{"characters":[]}}';
    const queue = [pack(delta(valid)), pack(delta('本不应混入第二轮')) + 'data: {bad}\n\n', pack(delta(valid, 'stop'))];
    const fetch = mockHost(t, async () => byteResponse(queue.shift()));
    const run = () => runJudgement(frame, {
        mode: 'single', trigger: 'manual', isCurrent: () => true,
        call: (messages, options) => callDirect(streamConfig, messages, options),
    });
    for (const _ of [0, 1]) {
        const failed = await run();
        assert.equal(failed.status, 'failed');
        assert.equal(failed.parsed, undefined);
    }
    const clean = await run();
    assert.equal(clean.status, 'accepted');
    assert.equal(fetch.mock.callCount(), 3);
});

test('超时触发的正式重试用全新缓冲重收整份结果', async t => {
    const text = '她终于坐下来，闭上眼睛深吸一口气，缓缓把门口的背包放下。';
    const frame = { roles: [{ characterId: 'a', modules: ['state'] }], current: [{ messageRef: 'floor', text }] };
    const requests = [
        byteResponse(pack(delta('{"前一请求绝不能拼入":')), { close: false }),
        byteResponse(pack(delta('{"state":{"characters":[]}}', 'stop'))),
    ];
    const fetch = mockHost(t, async () => requests.shift());
    const judgement = await runJudgement(frame, {
        mode: 'single', trigger: 'automatic', timeoutMs: 70,
        call: (messages, options) => callDirect(streamConfig, messages, options),
    });
    assert.equal(judgement.status, 'accepted');
    assert.equal(judgement.calls, 2);
    assert.equal(fetch.mock.callCount(), 2);
    assert.ok(judgement.diagnostics.some(item => item.code === 'network-retry' && item.kind === 'client-timeout'));
});

test('取得响应头时已取消的流仍关闭底层 body 并解锁', async t => {
    const controller = new AbortController();
    let cancelled = 0;
    const response = byteResponse('', { close: false, onCancel: () => cancelled++ });
    mockHost(t, async () => {
        controller.abort();
        return response;
    });
    await assert.rejects(callDirect(streamConfig, messages, { signal: controller.signal }), { kind: 'abort' });
    assert.equal(response.body.locked, false);
    assert.equal(cancelled, 1);
});

test('收到 finish 后底层 reader 报错不等于正常 EOF，既不提交也不重发', async t => {
    let reads = 0;
    const response = new Response(new ReadableStream({
        pull(controller) {
            if (++reads === 1) controller.enqueue(new TextEncoder().encode(pack(delta('{}', 'stop'))));
            else controller.error(new TypeError('stream interrupted'));
        },
    }));
    const fetch = mockHost(t, async () => response);
    await assert.rejects(callDirect(streamConfig, messages), error => error.kind === 'network'
        && error.detail.replaySafe === false);
    assert.equal(response.body.locked, false);
    assert.equal(fetch.mock.callCount(), 1);
});

test('失败封包已到但上游保持连接，立刻释放请求且不把残留当作正文', async t => {
    const cases = [
        [streamConfig, 'data: {"error":{"message":"offline"}}'],
        [streamConfig, pack(delta('半截')) + 'data: {"error":"offline"}\n'],
        [streamConfig, 'event: error\ndata: {"message":"offline"}'],
        [streamConfig, ': ping\n\n{"error":"offline"}'],
        [streamConfig, '{"error":"offline"}'],
        [config, '{"error":"offline"}'],
        [streamConfig, 'data: {"type":"error","message":"offline"}\n\n'],
    ];
    const next = [];
    mockHost(t, async () => next.shift());
    for (const [cfg, text] of cases) {
        let closed = false;
        next.push(byteResponse(text, { close:false, onCancel:()=>{ closed = true; } }));
        await assert.rejects(callDirect(cfg, messages, { timeoutMs:500 }), { kind:'server' });
        assert.equal(closed, true);
    }
    let closed = false;
    next.push(new Response(new ReadableStream({ cancel(){ closed=true; } }), { status:502 }));
    await assert.rejects(callDirect(streamConfig,messages,{timeoutMs:500}), { kind:'server' });
    assert.ok(closed);
});

test('200 空结束、仅有推理、空候选分别说明，正常正文提及 error 不误停', async t => {
    const queue = [
        byteResponse('data: [DONE]\n\n', { close:false }),
        byteResponse(pack({choices:[{delta:{reasoning_content:'private thought'},finish_reason:'stop'}]})),
        completion('   '), byteResponse(pack(delta('{"error":"正文里的字样"}','stop')) + 'data: [DONE]\n\n'),
    ];
    mockHost(t,async()=>queue.shift());
    for (const pattern of [/未收到首个候选/, /推理字段/, /只有空白/]) {
        await assert.rejects(callDirect(streamConfig,messages,{timeoutMs:500}), error =>
            error.kind==='parse' && error.detail.status===200 && pattern.test(error.message) && !error.message.includes('private thought'));
    }
    assert.equal((await callDirect(streamConfig,messages)).content,'{"error":"正文里的字样"}');
});

test('流的结束标志无尾空行也能结束，正文里的同名内容不会截断', async t=>{
    const queue=[
        byteResponse('data: [DONE]',{close:false}), byteResponse('data: [DONE]\n',{close:false}),
        byteResponse(pack(delta('[DONE]')) + pack(delta('正文','stop')) + 'data: [DONE]\n',{close:false}),
    ];
    mockHost(t,async()=>queue.shift());
    for (let i=0;i<2;i++) await assert.rejects(callDirect(streamConfig,messages,{timeoutMs:500}),
        err=>err.kind==='parse' && /未收到首个候选/.test(err.message));
    assert.equal((await callDirect(streamConfig,messages,{timeoutMs:500})).content,'[DONE]正文');
});
