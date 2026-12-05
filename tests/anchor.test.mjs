/*
 * anchor / reconcile 的行为测试。纯逻辑，不需要酒馆环境。
 * 跑法：node --test tests/
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildAnchor, buildAnchors, reconcile, normalizeStamp, hashText } from '../src/platform/anchor.js';

const msg = (over = {}) => ({
    name: '黎奖',
    is_user: false,
    is_system: false,
    send_date: '2026-12-05T10:00:00.000Z',
    swipe_id: 0,
    swipes: ['你好'],
    mes: '你好',
    ...over,
});

test('同一消息重复取锚点，结果稳定', () => {
    const a = buildAnchor(msg());
    const b = buildAnchor(msg());
    assert.equal(a.full, b.full);
    assert.equal(a.core, b.core);
});

test('改了正文，两条通道都变', () => {
    const a = buildAnchor(msg());
    const b = buildAnchor(msg({ swipes: ['你好。'], mes: '你好。' }));
    assert.notEqual(a.full, b.full);
    assert.notEqual(a.core, b.core);
});

test('切 swipe，两条通道都变', () => {
    const a = buildAnchor(msg({ swipe_id: 0, swipes: ['甲', '乙'] }));
    const b = buildAnchor(msg({ swipe_id: 1, swipes: ['甲', '乙'] }));
    assert.notEqual(a.full, b.full);
    assert.notEqual(a.core, b.core);
});

test('时间戳类型混杂：full 不同，core 相同，reconcile 走 loose', () => {
    const asString = buildAnchor(msg({ send_date: '2026-12-05T10:00:00.000Z' }));
    const asNumber = buildAnchor(msg({ send_date: 1764926400000 }));
    assert.notEqual(asString.full, asNumber.full, 'full 必须能看出时间戳差异');
    assert.equal(asString.core, asNumber.core, 'core 不含时间戳');

    const result = reconcile([asString], [asNumber]);
    assert.equal(result.mode, 'loose');
    assert.equal(result.length, 1);
});

test('normalizeStamp 把数字与数字字符串归到同一形状', () => {
    assert.equal(normalizeStamp(1764926400000), 'n1764926400000');
    assert.equal(normalizeStamp('1764926400000'), 'n1764926400000');
    assert.notEqual(normalizeStamp('2026-12-05T10:00:00.000Z'), normalizeStamp(1764926400000));
    assert.equal(normalizeStamp(undefined), '');
    assert.equal(normalizeStamp(null), '');
    assert.equal(normalizeStamp(''), '');
});

test('删掉中间一层：公共前缀止于删除点之前', () => {
    const chat = ['第1句', '第2句', '第3句', '第4句', '第5句'].map((t, i) => msg({ swipes: [t], mes: t, send_date: `2026-12-05T10:00:0${i}.000Z` }));
    const prev = buildAnchors(chat);
    const next = buildAnchors([chat[0], chat[1], chat[3], chat[4]]);

    const result = reconcile(prev, next);
    assert.equal(result.length, 2, '只有前两句能认回');
    assert.equal(result.mode, 'strict');
    assert.equal(result.dropped, 3, '后三句的记录作废');
    assert.equal(result.added, 2);
});

test('删掉最后一层：前缀保留，只丢一条', () => {
    const chat = ['A', 'B', 'C'].map((t, i) => msg({ swipes: [t], mes: t, send_date: `2026-12-05T10:00:0${i}.000Z` }));
    const prev = buildAnchors(chat);
    const next = buildAnchors(chat.slice(0, 2));
    const result = reconcile(prev, next);
    assert.equal(result.length, 2);
    assert.equal(result.dropped, 1);
    assert.equal(result.added, 0);
});

test('一句话都没变：全量认回，零成本', () => {
    const chat = ['A', 'B'].map((t, i) => msg({ swipes: [t], mes: t, send_date: `2026-12-05T10:00:0${i}.000Z` }));
    const prev = buildAnchors(chat);
    const result = reconcile(prev, buildAnchors(chat));
    assert.equal(result.length, 2);
    assert.equal(result.dropped, 0);
    assert.equal(result.added, 0);
});

test('完全对不上：一条都不保留', () => {
    const prev = buildAnchors([msg({ swipes: ['旧'], mes: '旧' })]);
    const next = buildAnchors([msg({ swipes: ['新'], mes: '新' })]);
    const result = reconcile(prev, next);
    assert.equal(result.length, 0);
    assert.equal(result.mode, 'none');
});

test('空历史不炸', () => {
    assert.deepEqual(reconcile([], []).length, 0);
    assert.deepEqual(reconcile(null, null).length, 0);
    assert.equal(buildAnchors(undefined).length, 0);
});

test('已知碰撞：同一人两次说了完全相同的话，core 相同', () => {
    const a = buildAnchor(msg({ swipes: ['嗯'], mes: '嗯', send_date: '2026-12-05T10:00:00.000Z' }));
    const b = buildAnchor(msg({ swipes: ['嗯'], mes: '嗯', send_date: '2026-12-05T10:00:05.000Z' }));
    assert.notEqual(a.full, b.full, '时间戳能区分');
    assert.equal(a.core, b.core, 'core 区分不了——这是 core 通道的已知代价，只在 full 全废时启用');
});

test('hashText 稳定且区分大小写', () => {
    assert.equal(hashText('abc'), hashText('abc'));
    assert.notEqual(hashText('abc'), hashText('ABC'));
    assert.equal(hashText(undefined), hashText(''));
});
