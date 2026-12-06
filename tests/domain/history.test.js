import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
    BODY_VERSION, INPUT_FRAME_VERSION, createInputFrame, createTurnVariant,
    matchesFrameContext, reconcileMessageIdentities, sameTurnVariant,
} from '../../src/domain/history/index.js';

const message = (effectiveBody, fields = {}) => ({ speakerId: 'actor', effectiveBody, ...fields });
const state = (...messages) => reconcileMessageIdentities(null, messages);
const frame = (variant, fields = {}) => createInputFrame({
    frameId: 'frame:C',
    previousFrameId: 'frame:B',
    variant,
    currentUserId: 'user:A',
    rulesVersion: 'rules-v2',
    config: { window: 1 },
    clock: { minutes: 3 },
    participants: [{ characterId: 'actor', analyze: ['emotion'] }],
    observations: { emotion: [{ quote: '正文甲' }] },
    partitionStatus: { emotion: 'accepted', relationship: 'skipped' },
    ...fields,
});

test('正文的完整摘要使用固定 UTF-8 编码和正文版本（R-STOR-02）', () => {
    const cases = ['', '中文🧭', '首行\r\n次行', '\ud800', '片段'.repeat(60)];
    for (const body of cases) {
        const original = createTurnVariant('local:1', 0, body);
        const bodyDigest = createHash('sha256').update(JSON.stringify([BODY_VERSION, body]), 'utf8').digest('hex');
        assert.equal(original.bodyDigest, bodyDigest);
        assert.ok(sameTurnVariant(original, JSON.parse(JSON.stringify(original))));
        const differentBody = createTurnVariant('local:1', 0, body + 'x');
        const differentVersion = createTurnVariant('local:1', 0, body, 'l0-v2');
        assert.notEqual(original.turnId, differentBody.turnId);
        assert.notEqual(original.turnId, differentVersion.turnId);
        // A matching index key alone cannot authenticate different indexed metadata.
        assert.equal(sameTurnVariant(original, { ...differentBody, turnId: original.turnId }), false);
    }
});

test('T-STOR-01｜删楼后可按稳定身份核对后继，依赖已删除前驱的旧帧不得生效（R-STOR-03）', () => {
    const floors = Array.from({ length: 12 }, (_, i) => message(`正文 ${i + 1}`));
    const before = state(...floors);
    const readout = { emotion: [{ strength: 35, quote: '正文 11' }] };
    const saved = frame(before.entries[10].variant, { previousFrameId: 'frame:10', observations: readout });
    const after = reconcileMessageIdentities(before, floors.filter((_, i) => i !== 9));
    assert.deepEqual(after.deletedMessageIds, [before.entries[9].messageId]);
    assert.equal(after.entries[9].messageId, before.entries[10].messageId);
    assert.equal(after.entries[9].variant.turnId, saved.variant.turnId);
    assert.deepEqual(saved.observations, readout);
    assert.equal(matchesFrameContext(saved, {
        variant: after.entries[9].variant, previousFrameId: 'frame:9',
        rulesVersion: saved.rulesVersion, currentUserId: saved.currentUserId,
    }), false);
});

test('T-STOR-02｜按持久身份找回隐藏前的原始说话者与同一变体（R-STOR-03、R-STOR-06）', () => {
    const original = message('正文甲', { hostId: 'message-a', sentAt: 21 });
    const before = state(original);
    const hidden = reconcileMessageIdentities(before, [{ ...original, speakerId: 'host-system', hidden: true }]);
    assert.equal(hidden.entries[0].hidden, true);
    assert.equal(hidden.entries[0].anchor.speakerId, before.entries[0].anchor.speakerId);
    assert.equal(hidden.entries[0].variant.turnId, before.entries[0].variant.turnId);
    const restored = reconcileMessageIdentities(JSON.parse(JSON.stringify(hidden)), [original]);
    assert.equal(restored.entries[0].hidden, false);
    assert.equal(restored.entries[0].variant.turnId, before.entries[0].variant.turnId);
});

test('T-STOR-03｜切回 A 沿用相同前驱的原帧，候选总数不参与变体身份（R-STOR-01、R-STOR-02）', () => {
    const replyA = message('甲正文', { sentAt: 41 });
    const before = state(replyA);
    const a = frame(before.entries[0].variant, { frameId: 'frame:A' });
    const changed = reconcileMessageIdentities(before, [message('乙正文', { swipeId: 1, sentAt: 41, swipeCount: 2 })]);
    assert.equal(changed.entries[0].messageId, before.entries[0].messageId);
    assert.notEqual(changed.entries[0].variant.turnId, before.entries[0].variant.turnId);
    const after = reconcileMessageIdentities(changed, [{ ...replyA, swipeCount: 2 }]);
    const context = { variant: after.entries[0].variant, previousFrameId: a.previousFrameId, currentUserId: a.currentUserId, rulesVersion: a.rulesVersion };
    assert.equal(matchesFrameContext(a, context), true);
    assert.equal(matchesFrameContext(a, { ...context, previousFrameId: 'different-predecessor' }), false);
    assert.equal(matchesFrameContext(a, { ...context, currentUserId: 'user:B' }), false);
    assert.equal(matchesFrameContext(a, { ...context, rulesVersion: 'unsupported-rules' }), false);
});

test('T-STOR-06｜相同台词事件缺少足够标识时保留待核，后续可按持久标识认回（R-STOR-06）', () => {
    const duplicate = message('相同台词');
    const initial = state(duplicate, duplicate);
    const [first, second] = initial.entries;
    assert.notEqual(first.messageId, second.messageId);
    const after = reconcileMessageIdentities(initial, [duplicate]);
    assert.equal(after.entries[0].status, 'ambiguous');
    assert.equal(after.entries[0].messageId, null);
    assert.deepEqual(after.unresolved.map(entry => entry.messageId), [first.messageId, second.messageId]);
    assert.deepEqual(after.deletedMessageIds, []);
    const roundTrip = reconcileMessageIdentities(JSON.parse(JSON.stringify(after)), [duplicate]);
    assert.equal(roundTrip.entries[0].status, 'ambiguous');
    const resolved = reconcileMessageIdentities(roundTrip, [{ ...duplicate, localId: second.messageId }]);
    assert.equal(resolved.entries[0].variant.turnId, second.variant.turnId);
    assert.deepEqual(resolved.deletedMessageIds, [first.messageId]);
});

test('T-STOR-06｜上一版本与新正文即使在同楼、同 swipe、同一时刻仍是不同变体（R-STOR-02、R-STOR-06）', () => {
    const reply = message('初版正文', { sentAt: 40 });
    const before = state(reply);
    const after = reconcileMessageIdentities(before, [message('修改正文', { sentAt: 40 })]);
    assert.equal(after.entries[0].messageId, before.entries[0].messageId);
    assert.notEqual(after.entries[0].variant.turnId, before.entries[0].variant.turnId);
});

test('同 speaker 且无时间的未知编辑保留问题，顺序变化仍可按唯一原文回找（R-STOR-06）', () => {
    const alpha = message('第一次说话');
    const beta = message('第二次说话');
    const before = state(alpha, beta);
    const reordered = reconcileMessageIdentities(before, [beta, alpha]);
    assert.deepEqual(reordered.entries.map(entry => entry.messageId), [
        before.entries[1].messageId, before.entries[0].messageId,
    ]);
    const changed = reconcileMessageIdentities(reordered, [beta, message('新的话')]);
    assert.equal(changed.entries[0].messageId, before.entries[1].messageId);
    assert.equal(changed.entries[1].status, 'ambiguous');
    assert.deepEqual(changed.unresolved.map(entry => entry.messageId), [before.entries[0].messageId]);
    assert.deepEqual(changed.deletedMessageIds, []);
});

test('重复宿主持久 ID 不分给任一楼，本地编号不会重用（R-STOR-06）', () => {
    const alpha = message('甲', { hostId: 'host-a' });
    const beta = message('乙', { localId: 'local:12' });
    const before = state(alpha, beta);
    const after = reconcileMessageIdentities(before, [alpha, alpha, message('丙', { speakerId: 'different' })]);
    assert.deepEqual(after.entries.map(entry => entry.status), ['ambiguous', 'ambiguous', 'new']);
    assert.deepEqual(after.unresolved.map(entry => entry.messageId), [before.entries[0].messageId]);
    assert.deepEqual(after.deletedMessageIds, [before.entries[1].messageId]);
    assert.equal(after.entries[2].messageId, 'local:13');
});

test('输入帧可序列化，保留原配置、玩家绑定和跳过分区（R-STOR-04、R-STOR-05）', () => {
    const original = { windows: { limit: 2 } };
    const variant = createTurnVariant('local:1', 0, '正文甲');
    const saved = frame(variant, { config: original });
    original.windows.limit = 3;
    assert.equal(saved.version, INPUT_FRAME_VERSION);
    assert.equal(saved.config.windows.limit, 2);
    assert.equal(saved.partitionStatus.relationship, 'skipped');
    assert.deepEqual(JSON.parse(JSON.stringify(saved)), saved);
    assert.throws(() => { saved.config.windows.limit = 4; }, TypeError);
    assert.throws(() => frame(variant, { clock: { minutes: NaN } }), /clock\.minutes/);
    assert.throws(() => frame(variant, { previousFrameId: 'frame:C' }), /itself/);
    assert.equal(frame(variant, { currentUserId: null }).currentUserId, null);
    const unsupported = { ...saved, version: INPUT_FRAME_VERSION + 1 };
    assert.equal(matchesFrameContext(unsupported, saved), false);
});
