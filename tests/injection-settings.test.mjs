import test from 'node:test';
import assert from 'node:assert/strict';
import { authorEntriesForTurn, MODULE_KEY, readSettings, turnSettingsSnapshot, writeSettings } from '../src/settings.js';
import { pickFields, SETTING_FIELDS } from '../src/profiles.js';

test('D8 only explicit ledgers for the active subject and player enter the judge frame; nested configuration has no API credentials（R-X-13）', () => {
    const a = { characterId: 'a', targetId: 'u', key: '攻略值', kind: 'number', stages: [{ name: '开始', from: 0, to: 8, apiKey: 'secret' }],
        mapsTo: 'liking', apiKey: 'secret' };
    const state = {};
    writeSettings(state, { authorLedgerEnabled: true, authorLedgerEntries: [a, { ...a, targetId: 'u2' }, { ...a, characterId: 'b' }],
        apiKey: 'secret', apiUrl: 'secret', modelProfiles: [{ apiKey: 'secret' }],
        characterModuleOverrides: { a: { injectEmotion: false, apiKey: 'secret' } } });
    const config = readSettings(state);
    const entries = authorEntriesForTurn(config, ['a'], 'u');
    assert.equal(entries.length, 1);
    assert.equal(entries[0].characterId, 'a');
    assert.equal(entries[0].targetId, 'u');
    assert.ok(!JSON.stringify(entries).includes('secret'));
    entries[0].stages[0].name = 'changed';
    assert.equal(state[MODULE_KEY].authorLedgerEntries[0].stages[0].name, '开始');
    assert.deepEqual(authorEntriesForTurn({ ...config, authorLedgerEnabled: false }, ['a'], 'u'), []);
    const replay = turnSettingsSnapshot(config);
    assert.ok(!JSON.stringify(replay).includes('secret'));
    assert.deepEqual(replay.characterModuleOverrides, { a: { injectEmotion: false } });
});

test('D8 invalid guide/mapping saves retain the previous config and reset removes all guide overrides（R-INJ-19）', () => {
    const state = {};
    assert.equal(readSettings(state).emotionTopN, 4);
    assert.throws(() => writeSettings(state, { authorGameInject: true }), /记账/u);
    writeSettings(state, { readingGuide: { brief: '原文' } });
    assert.equal(readSettings(state).emotionTopN, 4);
    writeSettings(state, { emotionTopN: 5 });
    assert.equal(readSettings(state).emotionTopN, 5);
    assert.throws(() => writeSettings(state, { readingGuide: { brief: '文'.repeat(1301) } }), /预算/u);
    assert.deepEqual(readSettings(state).readingGuide, { brief: '原文' });
    const entry = { key: '试探值', characterId: 'a', targetId: 'u', mapsTo: 'trust', stages: [] };
    writeSettings(state, { authorLedgerEntries: [entry] });
    assert.throws(() => writeSettings(state, { authorLedgerEntries: [entry, { ...entry, key: '其他' }] }), /重复/u);
    assert.deepEqual(readSettings(state).authorLedgerEntries, [entry]);
    writeSettings(state, { readingGuide: {} });
    assert.deepEqual(readSettings(state).readingGuide, {});
    const legacy = { [MODULE_KEY]: { authorGameInject: true } };
    writeSettings(legacy, {});
    assert.equal(readSettings(legacy).authorLedgerEnabled, true);
});

test('setting profiles keep the global guide, limits and recording choice; existing author-enabled profiles can still load（R-INJ-19）', () => {
    const host = { [MODULE_KEY]: { settingProfiles: [{ name: '原方案', authorGameInject: true }] } };
    const profile = readSettings(host).settingProfiles[0];
    writeSettings(host, pickFields(profile, SETTING_FIELDS));
    assert.deepEqual([readSettings(host).authorGameInject, readSettings(host).authorLedgerEnabled], [true, true]);
    const settings = { readingGuide: { C1: '角色的情绪影响下一句话。' }, injectionRoleLimit: 4,
        authorLedgerEnabled: true, authorLedgerEntries: [{ key: '攻略值' }] };
    assert.deepEqual(pickFields(settings, SETTING_FIELDS), { readingGuide: settings.readingGuide, injectionRoleLimit: 4, authorLedgerEnabled: true });
});

test('only the cards in this chat can contribute an author hint to the stored frame（R-INJ-13）', () => {
    const cfg = { authorHintsByCard: { a: '原文', npc: '其他', c: '其他卡' } };
    assert.deepEqual(turnSettingsSnapshot(cfg, [{ role: 'char', characterId: 'a' }, { role: 'npc', characterId: 'npc' }]).authorHintsByCard, { a: '原文' });
});

test('魔法棒配置可省略阶段门槛，未登记名称拒绝保存，按楼冻结门槛和数值冻结点（R-X-13、§10.7.6 第12、13项）', () => {
    const store = {};
    const entry = { characterId: 'a', targetId: 'u', key: '试探值', stages: [{ name: '相识' }, { name: '信赖' }] };
    writeSettings(store, { authorLedgerEnabled: true, authorLedgerEntries: [entry] });
    const frozen = () => authorEntriesForTurn(readSettings(store), ['a'], 'u')[0];
    assert.equal(Object.hasOwn(frozen(), 'stageFloorAfter'), false);
    const set = { ...entry, stageFloorAfter: '信赖', frozenAt: 0 };
    writeSettings(store, { authorLedgerEntries: [set] });
    const saved = JSON.parse(JSON.stringify(frozen()));
    for (const rejected of [{ ...set, stageFloorAfter: '未知' }, { ...set, stages: [] }]) {
        assert.throws(() => writeSettings(store, { authorLedgerEntries: [rejected] }), /已登记/u);
        assert.deepEqual(frozen(), saved);
    }
    writeSettings(store, { authorLedgerEntries: [entry] });
    assert.equal(Object.hasOwn(frozen(), 'stageFloorAfter'), false);
    assert.deepEqual([saved.stageFloorAfter, saved.frozenAt], ['信赖', 0]);
});
