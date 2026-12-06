/*
 * 面板辅助函数的测试：计数文案与方案下拉的回落。
 *
 * 这两个函数不碰网络、不读设置，只拼字符串和选项，所以拉出来单测。
 * fillProfileSelect 要 createElement，用一个假的 document 顶着。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { describeModelCache, MODEL_LIST_LIMIT } from '../src/panel/pickers.js';

/* ————————————— describeModelCache ————————————— */

test('没拉取过时给出明确提示，而不是「共 0 个」（模型列表专项，自包含用例 R-TST-05）', () => {
    assert.equal(describeModelCache({ endpoint: '', fetchedAt: 0, ids: [] }, ''), '还没拉取过');
    assert.equal(describeModelCache(null, ''), '还没拉取过');
    assert.equal(describeModelCache(undefined, ''), '还没拉取过');
});

test('有缓存时报总数、端点、时间（模型列表专项，自包含用例 R-TST-05）', () => {
    const cache = {
        endpoint: 'https://api.x.com/v1',
        fetchedAt: new Date('2026-02-01T10:00:00+08:00').getTime(),
        ids: ['a', 'b', 'c'],
    };
    const text = describeModelCache(cache, '');
    assert.match(text, /共 3 个/);
    assert.match(text, /https:\/\/api\.x\.com\/v1/);
    assert.ok(!text.includes('筛选后'));
});

test('有搜索词时额外报筛选后数量（模型列表专项，自包含用例 R-TST-05）', () => {
    const cache = { endpoint: '', fetchedAt: 0, ids: ['gpt-4o', 'gpt-4o-mini', 'claude'] };
    assert.match(describeModelCache(cache, 'gpt'), /共 3 个 · 筛选后 2 个/);
});

test('筛选后为 0 也照实报，不隐藏（模型列表专项，自包含用例 R-TST-05）', () => {
    const cache = { endpoint: '', fetchedAt: 0, ids: ['a', 'b'] };
    assert.match(describeModelCache(cache, 'zzz'), /筛选后 0 个/);
});

test('只有时间缺失时不显示 "Invalid Date"（模型列表专项，自包含用例 R-TST-05）', () => {
    const text = describeModelCache({ endpoint: '', fetchedAt: 0, ids: ['a'] }, '');
    assert.equal(text, '共 1 个');
});

test('列表上限是个正数，界面上要用它算「还有几个没显示」（模型列表专项，自包含用例 R-TST-05）', () => {
    assert.ok(Number.isInteger(MODEL_LIST_LIMIT) && MODEL_LIST_LIMIT > 0);
});
