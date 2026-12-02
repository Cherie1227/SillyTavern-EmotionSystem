import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCharacterRoster, createWorldCharacter, synchronizeCharacterRoster, userRosterEntry } from '../core/roster.js';
import { createCharacterState, createChatState } from '../core/state.js';
import { normalizeAppraisal } from '../core/schema.js';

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
    state.characters[character.characterId] = character;
    assert.throws(() => createWorldCharacter(state, '7', worldInfoEntries), /已有同名角色/);
    assert.throws(() => createWorldCharacter(state, 'missing', worldInfoEntries), /已失效/);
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
