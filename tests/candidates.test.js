import test from 'node:test';
import assert from 'node:assert/strict';
import { discoverCandidates } from '../core/candidates.js';

const roster = [
    { avatar: 'A.png', name: '角色 A', data: { description: 'A 的设定' } },
    { avatar: 'B.png', name: '角色 B', data: { description: 'B 的设定' } },
    { avatar: 'C.png', name: '角色 C', data: { description: 'C 的设定' } },
];
const message = { name: '角色 B', mes: '正文', is_user: false, original_avatar: 'B.png' };

test('当前角色上下文可用时保留人物卡', () => {
    const result = discoverCandidates({ characters: roster, characterId: 0, chat: [] });
    assert.equal(result[0].characterId, 'A.png');
    assert.match(result[0].profile, /A 的设定/);
});

test('当前角色失效时按正文原始头像回退识别', () => {
    const result = discoverCandidates({ characters: roster, characterId: null, chat: [message] });
    assert.equal(result[0].characterId, 'B.png');
});

test('正文没有头像时可使用唯一角色名，并覆盖近期实际发言者', () => {
    const result = discoverCandidates({
        characters: roster,
        characterId: 0,
        chat: [message, { name: '角色 C', mes: '另一段正文', is_user: false }],
        historyLength: 12,
    });
    assert.deepEqual(new Set(result.map((item) => item.characterId)), new Set(['A.png', 'B.png', 'C.png']));
});

test('群成员对象与头像字符串都可识别', () => {
    const result = discoverCandidates({
        characters: roster,
        groupId: 'group-1',
        groups: [{ id: 'group-1', members: ['A.png', roster[1]] }],
        chat: [],
    });
    assert.deepEqual(result.map((item) => item.characterId), ['A.png', 'B.png']);
});

test('重名且没有头像时不猜测角色，也不把整个角色库加入候选', () => {
    const duplicated = [roster[0], { ...roster[1], name: '角色 A' }, roster[2]];
    const result = discoverCandidates({ characters: duplicated, characterId: null, chat: [{ name: '角色 A', mes: '正文' }] });
    assert.deepEqual(result, []);
});

test('角色识别遍历全量聊天，语境窗口小不丢较早出场的角色', () => {
    const chat = [
        message,
        { name: '角色 C', mes: '有效正文', is_user: false, original_avatar: 'C.png' },
        { name: '角色 A', mes: '已隐藏的正文', is_system: true, original_avatar: 'A.png' },
    ];
    const result = discoverCandidates({ characters: roster, chat, historyLength: 1 });
    assert.deepEqual(result.map(item => item.characterId), ['C.png', 'B.png']);
});
