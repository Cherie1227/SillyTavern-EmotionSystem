import test from 'node:test';
import assert from 'node:assert/strict';
import {
    normalizeChatCompletionsUrl,
    readChatContent,
    requestIndependentAppraisal,
    testIndependentConnection,
} from '../core/api.js';

const response = (payload, ok = true, status = 200) => ({
    ok,
    status,
    text: async () => typeof payload === 'string' ? payload : JSON.stringify(payload),
});

test('独立 API 地址自动补全且避免重复路径', () => {
    assert.equal(normalizeChatCompletionsUrl('https://api.example.com/v1/'), 'https://api.example.com/v1/chat/completions');
    assert.equal(normalizeChatCompletionsUrl('https://api.example.com/v1/chat/completions'), 'https://api.example.com/v1/chat/completions');
    assert.equal(normalizeChatCompletionsUrl('http://127.0.0.1:1234/v1'), 'http://127.0.0.1:1234/v1/chat/completions');
    assert.throws(() => normalizeChatCompletionsUrl('http://remote.example.com/v1'), /HTTPS/);
});

test('独立判定复用同一 Schema，并只在有密钥时发送 Authorization', async () => {
    let captured;
    const text = await requestIndependentAppraisal({
        endpoint: 'https://api.example.com/v1',
        model: 'emotion-judge',
        apiKey: 'not-a-real-key',
        messages: [{ role: 'user', content: '剧情数据' }],
        jsonSchema: { value: { type: 'object', required: ['turnId'] } },
        fetchImpl: async (url, options) => {
            captured = { url, options, body: JSON.parse(options.body) };
            return response({ choices: [{ message: { content: '{"turnId":"t1"}' } }] });
        },
    });
    assert.equal(text, '{"turnId":"t1"}');
    assert.equal(captured.url, 'https://api.example.com/v1/chat/completions');
    assert.equal(captured.options.headers.Authorization, 'Bearer not-a-real-key');
    assert.equal(captured.body.model, 'emotion-judge');
    assert.match(captured.body.messages[0].content, /turnId/);
    assert.equal(captured.body.messages[1].content, '剧情数据');
    assert.equal(captured.body.response_format, undefined);
});

test('连接测试使用最小请求且不发送空密钥', async () => {
    let captured;
    const result = await testIndependentConnection({
        endpoint: 'https://api.example.com/v1/chat/completions',
        model: 'judge',
        apiKey: '',
        fetchImpl: async (_url, options) => {
            captured = { options, body: JSON.parse(options.body) };
            return response({ model: 'judge-v2', choices: [{ message: { content: [{ type: 'text', text: 'OK' }] } }] });
        },
    });
    assert.deepEqual(result, { model: 'judge-v2', content: 'OK' });
    assert.equal(Object.hasOwn(captured.body, 'max_tokens'), false);
    assert.equal(captured.body.temperature, 0);
    assert.equal(captured.options.headers.Authorization, undefined);
});

test('API 错误可读且不会回显密钥', async () => {
    await assert.rejects(() => testIndependentConnection({
        endpoint: 'https://api.example.com/v1',
        model: 'judge',
        apiKey: 'secret-never-echo',
        fetchImpl: async () => response({ error: { message: '模型不存在' } }, false, 404),
    }), (error) => {
        assert.match(error.message, /HTTP 404.*模型不存在/);
        assert.doesNotMatch(error.message, /secret-never-echo/);
        return true;
    });
    assert.equal(readChatContent({ choices: [{ message: {} }] }), '');
    await assert.rejects(() => testIndependentConnection({
        endpoint: 'https://api.example.com/v1',
        model: 'judge',
        fetchImpl: async () => response({ choices: [{ message: { content: '' } }] }),
    }), /没有可识别的模型文本/);
});
