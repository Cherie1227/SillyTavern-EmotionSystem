import test from 'node:test';
import assert from 'node:assert/strict';
import {
    fetchIndependentModels,
    filterModelIds,
    normalizeChatCompletionsUrl,
    normalizeModelsUrl,
    sortModelIds,
} from '../core/api.js';

const response = (payload, ok = true, status = 200) => ({
    ok,
    status,
    text: async () => typeof payload === 'string' ? payload : JSON.stringify(payload),
});

test('模型地址由聊天地址转换，查询参数不会破坏路径拼接', () => {
    assert.equal(normalizeModelsUrl('https://api.example.com/v1'), 'https://api.example.com/v1/models');
    assert.equal(normalizeModelsUrl('https://api.example.com/v1/chat/completions?api_key=private#hash'), 'https://api.example.com/v1/models');
    assert.equal(normalizeChatCompletionsUrl('https://api.example.com/v1?api-version=1'), 'https://api.example.com/v1/chat/completions?api-version=1');
});

test('模型 ID 去重后按首字母和自然数字顺序排序并可搜索', () => {
    const models = ['beta-2', 'Alpha-10', 'alpha-2', 'beta-2', 'Alpha-1'];
    assert.deepEqual(sortModelIds(models), ['Alpha-1', 'alpha-2', 'Alpha-10', 'beta-2']);
    assert.deepEqual(filterModelIds(models, 'ALPHA'), ['Alpha-1', 'alpha-2', 'Alpha-10']);
    assert.deepEqual(filterModelIds(models, 'a-10'), ['Alpha-10']);
});

test('模型拉取使用 GET 和当前方案密钥，并接受 data 数组', async () => {
    let captured;
    const models = await fetchIndependentModels({
        endpoint: 'https://api.example.com/v1',
        apiKey: 'mock-model-key',
        fetchImpl: async (url, options) => {
            captured = { url, options };
            return response({ data: [{ id: 'zeta' }, { id: 'Alpha-2' }, { id: 'Alpha-1' }] });
        },
    });
    assert.equal(captured.url, 'https://api.example.com/v1/models');
    assert.equal(captured.options.method, 'GET');
    assert.equal(captured.options.headers.Authorization, 'Bearer mock-model-key');
    assert.equal(captured.options.body, undefined);
    assert.deepEqual(models, ['Alpha-1', 'Alpha-2', 'zeta']);
});

test('models 数组可省略密钥，空列表和响应错误均可读', async () => {
    let authorization = 'not-sent';
    const models = await fetchIndependentModels({
        endpoint: 'http://127.0.0.1:1234/v1',
        fetchImpl: async (_url, options) => {
            authorization = options.headers.Authorization;
            return response({ models: [{ id: 'local-judge' }] });
        },
    });
    assert.deepEqual(models, ['local-judge']);
    assert.equal(authorization, undefined);
    await assert.rejects(() => fetchIndependentModels({
        endpoint: 'https://api.example.com/v1',
        fetchImpl: async () => response({ data: [] }),
    }), /空的模型列表/);
    await assert.rejects(() => fetchIndependentModels({
        endpoint: 'https://api.example.com/v1',
        apiKey: 'secret-never-echo',
        fetchImpl: async () => response({ error: { message: '无权限' } }, false, 401),
    }), (error) => {
        assert.match(error.message, /HTTP 401.*无权限/);
        assert.doesNotMatch(error.message, /secret-never-echo/);
        return true;
    });
});
