import test from 'node:test';
import assert from 'node:assert/strict';
import { activeSwipeText } from '../src/platform/anchor.js';

test('当前消息正文取自选中变体，保留空变体，无有效变体时回读原消息（R-STOR-01）', () => {
    const message = { mes: '普通消息', swipes: ['第一版', '', '最后一版'] };
    assert.equal(activeSwipeText({ ...message, swipe_id: 0 }), '第一版');
    assert.equal(activeSwipeText({ ...message, swipe_id: 1 }), '');
    assert.equal(activeSwipeText(message), '最后一版');
    assert.equal(activeSwipeText({ ...message, swipe_id: 5 }), '普通消息');
    assert.equal(activeSwipeText({ mes: '普通消息' }), '普通消息');
    assert.equal(activeSwipeText(null), '');
});
