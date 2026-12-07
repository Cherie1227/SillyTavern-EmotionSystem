import test from 'node:test';
import assert from 'node:assert/strict';
import { buildJudgeTurn, isJudgeTurnCurrent, latestManualJudgeTargetIndex } from '../src/platform/judge-turn.js';

const player = 'persona:traveler.png';
const examine = { analyze: true };
const role = {
    characterId: 'actor.png', characterName: '林澄', aliases: ['阿澄'],
    modules: { personality: examine, emotion: examine, relation: examine },
};
const longBody = '林澄走过去打开靠窗的木门，向客人点头并邀请对方在门廊旁坐下。';
const reply = (mes = longBody, extra) => ({ name: '林澄', original_avatar: 'actor.png', mes, ...extra });
const user = (mes, extra) => ({ name: '行者', is_user: true, mes, ...extra });
const build = (chat, overrides) => buildJudgeTurn({ chat, roles: [role], currentUserId: player, ...overrides });

test('T-CALL-13｜手动重判只认最新楼，删掉后续楼或从该处开分支可以重试（R-X-20）', () => {
    const old = [user('请帮我打开门。'), reply()];
    const after = [...old, user('我们现在去花园吧。')];
    assert.equal(latestManualJudgeTargetIndex(after), -1);
    assert.equal(build(after, { targetMessageIndex: 1 }).reason, 'notLatest');
    assert.equal(build(after).reason, 'noReadableRoleReply');
    assert.equal(build([...old, reply('隐藏续写', { is_system: true })]).reason, 'noReadableRoleReply');
    assert.equal(build([...old, reply('   ')]).reason, 'noReadableRoleReply');
    assert.equal(build(old, { targetMessageIndex: 1, selectedIds: new Set([role.characterId]) }).ok, true);
});

test('R-CALL-03｜最近玩家和活动角色滑层组成证据集合，语境没有引用标识', () => {
    const userLine = '行者答应明天带给你钥匙。';
    const chat = [reply('旧的承诺'), user(userLine), reply('备用文案', { swipes: ['备选', longBody], swipe_id: 1 })];
    const result = build(chat, {
        currentUserName: '行者',
        resolveMessageId: (_message, index) => `host:message-${index}`,
    });

    assert.equal(result.ok, true);
    assert.equal(result.frame.currentUserId, player);
    assert.equal(result.frame.currentUserName, '行者');
    assert.deepEqual(result.frame.current, [
        { messageRef: 'host:message-1', messageIndex: 1, speaker: '行者', text: userLine, isUser: true, speakerId: player },
        { messageRef: 'host:message-2', messageIndex: 2, speaker: '林澄', text: longBody, isUser: false, speakerId: 'actor.png' },
    ]);
    assert.deepEqual(result.frame.context, [{ messageIndex: 0, speaker: '林澄', text: '旧的承诺', isUser: false }]);
    assert.equal(Object.hasOwn(result.frame.context[0], 'messageRef'), false);
    assert.equal(result.filterReport.contextCount, 1);
});

test('语境沿物理楼位，不补空楼，当前玩家正文不随窗口变化（R-INP-01）', () => {
    const chat = [reply('窗口外的旧楼'), reply('窗口内尚有正文'), reply('隐藏', { is_system: true }),
        reply('<秘密>不发送的附加材料</秘密>'), user('当前玩家正文'), reply()];
    const preprocessRules = [{ mode: 'exclude', format: 'tag', pattern: '秘密' }];
    const broad = build(chat, { contextWindow: 4, preprocessRules });
    const narrow = build(chat, { contextWindow: 1, preprocessRules });
    assert.equal(broad.frame.context.length, 1);
    assert.equal(broad.frame.context[0].messageIndex, 1);
    assert.equal(narrow.frame.context.length, 0);
    assert.deepEqual(narrow.frame.current, broad.frame.current);
    assert.match(broad.frame.current[1].messageRef, /^m_preview_5_[a-f0-9]{64}$/u);
});

test('同一用户发言后的连续角色楼不反复把玩家楼当作新证据（R-X-09）', () => {
    const chat = [user('我来赴约。'), reply(), reply(longBody, { name: '茗', original_avatar: 'ming.png' })];
    const current = build(chat).frame.current;
    assert.equal(current.length, 1);
    assert.equal(current[0].isUser, false);
    assert.equal(Object.hasOwn(current[0], 'speakerId'), false);
    assert.deepEqual(build(chat).frame.context.map(message => message.messageIndex), [0, 1]);
});

test('SDC 和被排除的内容不进入模型，清洁后的角色正文仍需达到 20 字（R-INP-01）', () => {
    const tag = '<!-- SDC-start | date=2026-03-14 | time=10:00 -->';
    const preprocessing = {
        preprocessRules: [{ mode: 'exclude', format: 'tag', pattern: 'details' }],
        expandReadMacro: expression => expression === '{{getvar::extra}}' ? '乙' : null,
    };
    const body = addon => `${tag}${'甲'.repeat(19)}${addon}<details>排除内容</details>`;
    const below = build([user('这段文字再长也不是角色正文长度。'), reply(body(''))], preprocessing);
    assert.equal(below.reason, 'shortBody');
    const equal = build([reply(body('{{getvar::extra}}'))], preprocessing);
    assert.equal(equal.ok, true);
    assert.equal(equal.frame.current[0].text, '甲'.repeat(19) + '乙');
    assert.equal(equal.filterReport.absoluteTimePoints, 1);
});

test('角色配额先筛本轮人物，手动仅限明确选中，暂停者不进入请求（R-X-20）', () => {
    const named = { characterId: 'npc:里安', name: '里安', aliases: ['阿里'], modules: { state: examine } };
    const old = { characterId: 'npc:莫离', name: '莫离', modules: { desire: examine } };
    const paused = { characterId: 'npc:宁远', name: '宁远', modules: { emotion: examine }, trackingEnabled: false };
    const chat = [reply('莫离当时也来过。'), user('这次阿里和宁远也想一起进屋。'), reply()];
    const automatic = build(chat, { roles: [old, paused, named, role], limit: 1 });
    assert.deepEqual(automatic.frame.roles.map(row => row.characterId), [role.characterId]);
    assert.deepEqual(automatic.diagnostics.skippedNotPresent, [old.characterId]);
    assert.deepEqual(automatic.diagnostics.truncatedByQuota, [named.characterId]);

    const manual = build(chat, { roles: [old, paused, named, role], selectedIds: new Set([old.characterId, paused.characterId]) });
    assert.deepEqual(manual.frame.roles.map(row => row.characterId), [old.characterId]);
    assert.equal(build(chat, { selectedIds: new Set() }).reason, 'noEligibleRoles');
});

test('关系只可指向稳定当前玩家，未知身份时保留其他分区（R-REL-01）', () => {
    const full = build([reply()]);
    assert.deepEqual(full.frame.roles[0].modules, ['emotion', 'relationship', 'personality']);
    const unknown = build([user('我就是玩家。'), reply()], { currentUserId: '__user__' });
    assert.equal(unknown.frame.currentUserId, null);
    assert.equal(Object.hasOwn(unknown.frame.current[0], 'speakerId'), false);
    assert.deepEqual(unknown.frame.roles[0].modules, ['emotion', 'personality']);
    assert.deepEqual(unknown.diagnostics.relationshipSkips, [{ characterId: role.characterId, reason: 'unresolvedCurrentUser' }]);
    const userRole = { characterId: player, role: 'user', characterName: '行者', modules: { emotion: examine, relation: examine } };
    const own = build([reply()], { roles: [userRole] });
    assert.deepEqual(own.frame.roles[0].modules, ['emotion']);
    assert.equal(own.diagnostics.relationshipSkips[0].reason, 'invalidRelationshipSubject');
});

test('用户切换、正文或语境编辑、隐藏、删楼、新消息和切换相同文字的滑层使旧请求失效（R-STOR-03）', () => {
    const makeChat = () => [reply('旧背景'), user('当前玩家表态。'), reply('', { swipes: [longBody, longBody], swipe_id: 0 })];
    const original = makeChat();
    const { frame, guard } = build(original);
    assert.equal(isJudgeTurnCurrent(guard, { chat: original, currentUserId: player }), true);
    assert.equal(isJudgeTurnCurrent(guard, { chat: original, currentUserId: 'persona:other.png' }), false);
    for (const mutate of [
        chat => { chat[0].mes = '旧背景有改动'; },
        chat => { chat[1].is_system = true; },
        chat => { chat[2].swipe_id = 1; },
        chat => { chat[2].swipes[0] = '新正文'; },
        chat => chat.pop(),
        chat => chat.push(user('下一轮开始。')),
    ]) {
        const chat = makeChat();
        mutate(chat);
        assert.equal(isJudgeTurnCurrent(guard, { chat, currentUserId: player }), false);
    }
    assert.equal(frame.current[1].text, longBody);
    assert.throws(() => { frame.roles[0].modules.push('state'); }, TypeError);
    assert.throws(() => { frame.current[0].text = '改写'; }, TypeError);
});

test('同一请求中的消息引用不能互相冒用（R-CALL-06）', () => {
    const result = build([user('新玩家正文。'), reply()], { resolveMessageId: () => 'same' });
    assert.equal(result.reason, 'ambiguousMessageRef');
});

test('宿主有稳定消息 ID 时，相同正文替换成另一条消息也会使旧请求失效（R-STOR-02）', () => {
    const chat = [reply(longBody, { id: 'original' })];
    const resolveMessageId = message => message.id;
    const { guard } = build(chat, { resolveMessageId });
    assert.equal(isJudgeTurnCurrent(guard, { chat, currentUserId: player, resolveMessageId }), true);
    chat[0] = reply(longBody, { id: 'replacement' });
    assert.equal(isJudgeTurnCurrent(guard, { chat, currentUserId: player, resolveMessageId }), false);
});
