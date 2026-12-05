import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCharacterRoster, createWorldCharacter, synchronizeCharacterRoster, userRosterEntry } from '../core/roster.js';
import { createCharacterState, createChatState } from '../core/state.js';
import { normalizeAppraisal } from '../core/schema.js';
import * as worldbooks from '../core/worldbooks.js';

const cards = [{ characterId: 'A.png', characterName: '角色 A', profile: '克制', characterKind: 'card' }];
const worldInfoEntries = [{ entryId: '7', title: '酒馆老板', content: '经营街角酒馆，重视承诺' }];

test('角色卡、已有 NPC、用户人设与世界书来源进入统一只读名单', () => {
    const state = createChatState();
    state.characters['npc:旧角色'] = createCharacterState('npc:旧角色', '旧角色', 'npc');
    const roster = buildCharacterRoster({
        state, candidates: cards, userPersona: { name: '旅人', avatar: 'persona.png', description: '医师' }, worldInfoEntries,
    });
    assert.deepEqual(roster.characters.map((item) => item.characterKind).sort(), ['card', 'npc', 'user']);
    assert.equal(roster.characters.find((item) => item.characterKind === 'user').trackingEnabled, false);
    assert.equal(roster.worldEntries[0].name, '酒馆老板');
    assert.equal(roster.worldEntries[0].matchedCharacterId, '');
});

test('名单物化为每聊天独立状态，零值角色也保存，用户默认不追踪', () => {
    const result = synchronizeCharacterRoster(createChatState(), {
        candidates: cards, userPersona: { name: '旅人', description: '医师' }, worldInfoEntries,
    });
    assert.ok(result.state.characters['A.png']);
    assert.deepEqual(result.state.characters['A.png'].emotions, {});
    assert.equal(result.state.characters['A.png'].stress, 0);
    const user = Object.values(result.state.characters).find((item) => item.characterKind === 'user');
    assert.equal(user.trackingEnabled, false);
    assert.equal(user.profile, '医师');
    const repeated = synchronizeCharacterRoster(result.state, { candidates: cards, userPersona: { name: '旅人', description: '医师' } });
    assert.deepEqual(repeated.addedCharacterIds, []);
    assert.equal(repeated.changed, false);
    const updated = synchronizeCharacterRoster(result.state, { candidates: [{ ...cards[0], profile: '外向' }] });
    assert.equal(updated.changed, true);
    assert.equal(updated.state.revision, result.state.revision + 1);
    assert.equal(updated.state.characters['A.png'].profile, '外向');
});

test('用户角色启用后刷新名单，不会被用户人设的默认值覆盖', () => {
    const user = userRosterEntry({ name: '旅人', avatar: 'one.png', description: '医师' });
    const state = createChatState();
    state.characters[user.characterId] = {
        ...createCharacterState(user.characterId, user.characterName, 'user'),
        profile: user.profile,
        profileSource: 'user',
        trackingEnabled: true,
    };
    const roster = buildCharacterRoster({ state, userPersona: { name: '旅人', avatar: 'one.png', description: '医师' } });
    assert.equal(roster.characters.find((item) => item.characterId === user.characterId).trackingEnabled, true);
    const repeated = synchronizeCharacterRoster(state, { userPersona: { name: '旅人', avatar: 'one.png', description: '医师' } });
    assert.equal(repeated.state.characters[user.characterId].trackingEnabled, true);
});

test('世界书只有明确收录才建立角色，保留条目来源且不重复建档', () => {
    const state = createChatState();
    const character = createWorldCharacter(state, '7', worldInfoEntries);
    assert.equal(character.characterId, 'npc:酒馆老板');
    assert.equal(character.profileSource, 'world');
    assert.equal(character.sourceEntryId, '7');
    assert.equal(character.trackingEnabled, true);
    state.characters[character.characterId] = character;
    assert.throws(() => createWorldCharacter(state, '7', worldInfoEntries), /已有同名角色/);
    assert.throws(() => createWorldCharacter(state, 'missing', worldInfoEntries), /已失效/);
});

test('世界书人物读取保留完整内容与关键词，条目标识使用实际读取的书', () => {
    const content = '人物资料'.repeat(100) + '\n角色名：米拉';
    const keys = Array.from({ length: 23 }, (_, i) => `称谓${i}`);
    const data = { entries: { 7: { book: '旧来源', comment: '档案标题', key: keys, use_regex: true, content } } };
    assert.deepEqual(worldbooks.worldbookRoleRows('当前世界书', data), [{
        book: '当前世界书', uid: '7', entryId: worldbooks.worldEntryId('当前世界书', '7'),
        title: '档案标题', keys, sourceType: 'world', disabled: false, content,
        keysAreRegex: true, declaredName: '米拉',
    }]);
    const [preview] = worldbooks.worldbookRows('当前世界书', data);
    assert.deepEqual(preview, {
        book: '旧来源', uid: '7', entryId: worldbooks.worldEntryId('旧来源', '7'),
        title: '档案标题', sourceType: 'world', disabled: false,
    });
});

test('标题和普通正文仅作条目，明确而单一的姓名字段才给人物提示', () => {
    const cases = [
        ['人物档案\r\n 姓名: Ａｎａ·兰\r\n　角色名：Ana·兰', 'Ana·兰'],
        ['档案\n角色名：三月七', '三月七'],
        ['角色名：甲\n姓名：乙', ''],
        ['日期资料\n姓名：2026年12月5日', ''],
        ['日期资料\n姓名：二〇二六年十二月五日', ''],
        ['日期资料\n姓名：2026-12-05', ''],
        ['叙述说姓名：甲在附近。', ''],
        ['姓名：<strong>甲</strong>', ''],
        [`姓名：${'长'.repeat(81)}`, ''],
    ];
    const data = { entries: Object.fromEntries(cases.map(([content], i) => [i, { title: '标题', content }])) };
    assert.deepEqual(worldbooks.worldbookRoleRows('书', data).map(row => row.declaredName), cases.map(([, name]) => name));
});

test('确认手填姓名可将世界书角色暂停后保存，仍按相同条目找到资料', () => {
    const state = createChatState();
    const sources = [{ entryId: 'row:7', title: '山间旅店', content: '主人经营山间旅店', sourceType: 'world' }];
    const paused = createWorldCharacter(state, 'row:7', sources, { characterName: ' 叶 行 ', trackingEnabled: false });
    assert.equal(paused.characterId, 'npc:叶 行');
    assert.equal(paused.characterName, '叶 行');
    assert.equal(paused.profile, sources[0].content);
    assert.equal(paused.sourceEntryId, 'row:7');
    assert.equal(paused.trackingEnabled, false);
    assert.deepEqual(state.characters, {});
    state.characters[paused.characterId] = paused;
    const roster = buildCharacterRoster({ state, worldInfoEntries: sources });
    assert.equal(roster.worldEntries[0].matchedCharacterId, paused.characterId);
    assert.throws(() => createWorldCharacter(state, 'row:7', sources, { characterName: '另一名称' }), /条目已收录/);
});

test('确认建档复核当前角色卡、人设、停用状态、条目来源和重复 UID', () => {
    const state = createChatState();
    const source = { entryId: 'row:7', title: '档案', content: '资料', sourceType: 'world' };
    const knownCharacters = [
        { characterName: 'Ｍｉｒａ', characterId: 'card-a', characterKind: 'card' },
        userRosterEntry({ name: '旅人', avatar: 'persona.png' }),
    ];
    for (const characterName of ['mira', '旅人']) {
        assert.throws(() => createWorldCharacter(state, source.entryId, [source], { characterName, knownCharacters }), /已有同名角色/);
    }
    assert.throws(() => createWorldCharacter(state, source.entryId, [source, { ...source }]), /不唯一/);
    assert.throws(() => createWorldCharacter(state, source.entryId, [{ ...source, disabled: true }]), /停用/);
    assert.throws(() => createWorldCharacter(state, source.entryId, [{ ...source, sourceType: 'anima-history' }]), /不能收录/);
    assert.throws(() => createWorldCharacter(state, source.entryId, [source], { characterName: ' ' }), /请填写/);
    assert.throws(() => createWorldCharacter(state, source.entryId, [source], { characterName: '甲\n乙' }), /一行文本/);
});

test('同一用户人设 ID 稳定，关闭追踪的已有状态仍保留', () => {
    const first = userRosterEntry({ name: '旅人', avatar: 'one.png' });
    assert.equal(first.characterId, userRosterEntry({ name: '旅人', avatar: 'one.png' }).characterId);
    assert.notEqual(first.characterId, userRosterEntry({ name: '旅人', avatar: 'two.png' }).characterId);
    const state = createChatState();
    state.characters['A.png'] = createCharacterState('A.png', '角色 A');
    state.characters['A.png'].trackingEnabled = false;
    const result = synchronizeCharacterRoster(state, { candidates: cards });
    assert.equal(result.state.characters['A.png'].trackingEnabled, false);
});

test('每轮更新人数只限制结算数量，不限制单角色的情绪或欲望条数', () => {
    const character = (id) => ({
        characterId: id, characterName: id, characterKind: 'card', eventId: `event-${id}`, appraisal: {},
        padDelta: { P: 0, A: 0, D: 0 }, stressDelta: 0, fatigueDelta: 0,
        emotionUpdates: [{ emotionId: 'anger', S: 50, R: 0, cause: id }, { emotionId: 'joy', S: 20, R: 0, cause: id }],
        releaseUpdates: [], desireUpdates: [],
    });
    const result = normalizeAppraisal({
        turnId: 't1', storyTimeAdvanceMinutes: 0, sceneTransition: false,
        characters: [character('A'), character('B'), character('C')],
    }, { maxUpdatedCharacters: 2 });
    assert.deepEqual(result.characters.map((item) => item.characterId), ['A', 'B']);
    assert.equal(result.characters[0].emotionUpdates.length, 2);
});

test('已启用的用户角色沿用稳定 ID，不另建 NPC', () => {
    const user = userRosterEntry({ name: '旅人', avatar: 'one.png' });
    const raw = {
        turnId: 't1', storyTimeAdvanceMinutes: 0, sceneTransition: false,
        characters: [{ ...user, eventId: 'e1', appraisal: {}, emotionUpdates: [], releaseUpdates: [] }],
    };
    const result = normalizeAppraisal(raw, {
        allowedCharacterIds: [user.characterId], knownCharacters: [user], excludedCharacterNames: ['旅人'],
    });
    assert.equal(result.characters[0].characterKind, 'user');
    assert.equal(result.characters[0].characterId, user.characterId);
});
