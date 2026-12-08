/*
 * 模型列表的纯逻辑测试：端点规范化、排序、过滤、去重。
 * 这些函数不碰网络、不碰 DOM，所以能直接在 node 里跑。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeBase, sortModelIds, filterModelIds, withModelCachePatch } from '../src/model-list.js';

test('切为独立 API 并保存时采用刚拉取的列表，未拉取或显式清空时保留对应选择', () => {
    const apiUrl = 'https://models.invalid/v1';
    const old = { endpoint: apiUrl, fetchedAt: 10, ids: ['old'] };
    const fresh = { endpoint: apiUrl, fetchedAt: 20, ids: ['fresh'] };
    const empty = { endpoint: '', fetchedAt: 0, ids: [] };
    const current = { apiUrl, apiKey: 'fixture-A', apiMode: 'quiet', modelCache: old };
    const draft = { apiUrl: apiUrl + '/', apiKey: 'fixture-A', apiMode: 'direct', cache: fresh };
    const change = { apiMode: 'direct' };
    const saved = (patch, pending) => ({ ...current, ...withModelCachePatch(current, patch, pending) }).modelCache;
    assert.deepEqual(saved(change, draft), fresh);
    assert.deepEqual(saved(change, null), old);
    assert.deepEqual(saved({ ...change, modelCache: empty }, draft), empty);
    assert.deepEqual(saved({ ...change, apiKey: 'fixture-B' }, draft), empty);
    assert.deepEqual(saved({ ...change, apiUrl: 'https://other.invalid' }, draft), empty);
    assert.deepEqual(saved({ temperature: 1 }, draft), old);
});

/* ————————————— normalizeBase ————————————— */

test('normalizeBase：去掉末尾斜杠（模型列表专项，自包含用例 R-TST-05）', () => {
    assert.equal(normalizeBase('https://api.x.com/v1/'), 'https://api.x.com/v1');
    assert.equal(normalizeBase('https://api.x.com/v1///'), 'https://api.x.com/v1');
});

test('normalizeBase：从 chat/completions 端点退回 base（模型列表专项，自包含用例 R-TST-05）', () => {
    assert.equal(normalizeBase('https://api.x.com/v1/chat/completions'), 'https://api.x.com/v1');
    assert.equal(normalizeBase('https://api.x.com/v1/chat/completions/'), 'https://api.x.com/v1');
});

test('normalizeBase：路径里出现 completions 但不是结尾时不误伤（模型列表专项，自包含用例 R-TST-05）', () => {
    assert.equal(normalizeBase('https://api.x.com/v1/completions-proxy'), 'https://api.x.com/v1/completions-proxy');
});

test('normalizeBase：前后空白清掉（模型列表专项，自包含用例 R-TST-05）', () => {
    assert.equal(normalizeBase('   https://api.x.com/v1   '), 'https://api.x.com/v1');
});

test('normalizeBase：空值返回空串，不抛错（模型列表专项，自包含用例 R-TST-05）', () => {
    assert.equal(normalizeBase(''), '');
    assert.equal(normalizeBase('   '), '');
    assert.equal(normalizeBase(null), '');
    assert.equal(normalizeBase(undefined), '');
    assert.equal(normalizeBase(123), '');
});

test('normalizeBase：只给域名也照样能用（模型列表专项，自包含用例 R-TST-05）', () => {
    assert.equal(normalizeBase('https://api.x.com'), 'https://api.x.com');
});

/* ————————————— sortModelIds ————————————— */

test('sortModelIds：按首字母排序，不区分大小写（模型列表专项，自包含用例 R-TST-05）', () => {
    const got = sortModelIds(['gpt-4o', 'Claude-3', 'deepseek-chat', 'Qwen2.5']);
    assert.deepEqual(got, ['Claude-3', 'deepseek-chat', 'gpt-4o', 'Qwen2.5']);
});

test('sortModelIds：数字按数值而不是按字符比（模型列表专项，自包含用例 R-TST-05）', () => {
    assert.deepEqual(sortModelIds(['model-10', 'model-2', 'model-1']), ['model-1', 'model-2', 'model-10']);
});

test('sortModelIds：去重，保留第一次出现的写法（模型列表专项，自包含用例 R-TST-05）', () => {
    const got = sortModelIds(['b-model', 'a-model', 'b-model', 'a-model']);
    assert.deepEqual(got, ['a-model', 'b-model']);
});

test('sortModelIds：丢掉空串、纯空白和非字符串（模型列表专项，自包含用例 R-TST-05）', () => {
    const got = sortModelIds(['b-model', '', '   ', null, undefined, 42, { id: 'x' }, 'a-model']);
    assert.deepEqual(got, ['a-model', 'b-model']);
});

test('sortModelIds：去掉前后空白再排（模型列表专项，自包含用例 R-TST-05）', () => {
    assert.deepEqual(sortModelIds(['  b-model  ', 'a-model']), ['a-model', 'b-model']);
});

test('sortModelIds：不修改入参（模型列表专项，自包含用例 R-TST-05）', () => {
    const input = ['b', 'a'];
    sortModelIds(input);
    assert.deepEqual(input, ['b', 'a']);
});

test('sortModelIds：空数组与非法入参都返回空数组（模型列表专项，自包含用例 R-TST-05）', () => {
    assert.deepEqual(sortModelIds([]), []);
    assert.deepEqual(sortModelIds(null), []);
    assert.deepEqual(sortModelIds('not-an-array'), []);
    assert.deepEqual(sortModelIds(undefined), []);
});

/* ————————————— filterModelIds ————————————— */

const POOL = ['gpt-4o', 'gpt-4o-mini', 'claude-3-5-sonnet', 'deepseek-chat', 'Qwen2.5-72B'];

test('filterModelIds：空查询返回全部（模型列表专项，自包含用例 R-TST-05）', () => {
    assert.deepEqual(filterModelIds(POOL, ''), POOL);
    assert.deepEqual(filterModelIds(POOL, '   '), POOL);
    assert.deepEqual(filterModelIds(POOL, null), POOL);
});

test('filterModelIds：大小写不敏感的子串匹配（模型列表专项，自包含用例 R-TST-05）', () => {
    assert.deepEqual(filterModelIds(POOL, 'GPT'), ['gpt-4o', 'gpt-4o-mini']);
    assert.deepEqual(filterModelIds(POOL, 'qwen'), ['Qwen2.5-72B']);
});

test('filterModelIds：查询前后空白被忽略（模型列表专项，自包含用例 R-TST-05）', () => {
    assert.deepEqual(filterModelIds(POOL, '  mini  '), ['gpt-4o-mini']);
});

test('filterModelIds：没有命中返回空数组（模型列表专项，自包含用例 R-TST-05）', () => {
    assert.deepEqual(filterModelIds(POOL, 'llama'), []);
    assert.deepEqual(filterModelIds([], 'gpt'), []);
});
