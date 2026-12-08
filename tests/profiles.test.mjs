/*
 * 方案档案的纯逻辑测试。
 *
 * 口径：模型方案只管 API（换着试模型时不该动注入设定），
 *       设定方案只管判定调度与注入（换设定时不该动 API）。
 * 字段表就是这条口径的唯一实现，两组必须互不重叠——这里直接断言这一点。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { MODULE_KEY, readSettings, writeSettings } from '../src/settings.js';

import {
    MODEL_FIELDS,
    SETTING_FIELDS,
    pickFields,
    upsertProfile,
    removeProfile,
    findProfile,
} from '../src/profiles.js';

/* ————————————— 字段划分 ————————————— */

test('两套字段互不重叠：换模型不会碰到注入，换注入不会碰到 API（配置方案专项，自包含用例 R-TST-05）', () => {
    const overlap = MODEL_FIELDS.filter((key) => SETTING_FIELDS.includes(key));
    assert.deepEqual(overlap, [], `字段重叠：${overlap.join(', ')}`);
});

test('模型方案包含连接、采样和流式设置（配置方案专项，自包含用例 R-TST-05）', () => {
    for (const key of ['apiMode', 'apiUrl', 'apiKey', 'model', 'temperature', 'maxTokens', 'stream']) {
        assert.ok(MODEL_FIELDS.includes(key), `模型方案缺 ${key}`);
    }
});

test('独立 API 默认非流式，已有设置和无 stream 字段的旧模型方案均可往返（配置方案专项，R-TST-05）', () => {
    const original = { name: '旧方案', model: 'demo' };
    const store = { [MODULE_KEY]: { modelProfiles: [original] } };
    const previous = readSettings(store);
    assert.equal(previous.stream, false);
    assert.equal(previous.modelProfiles[0].stream, false);
    assert.equal(Object.hasOwn(original, 'stream'), false);

    const current = writeSettings(store, { stream: true });
    const profiles = upsertProfile(current.modelProfiles, '新方案', pickFields(current, MODEL_FIELDS));
    writeSettings(store, { modelProfiles: profiles });
    const reloaded = JSON.parse(JSON.stringify(store));
    assert.equal(readSettings(reloaded).stream, true);
    for (const [name, enabled] of [['旧方案', false], ['新方案', true]]) {
        const profile = findProfile(readSettings(reloaded).modelProfiles, name);
        assert.equal(writeSettings(reloaded, pickFields(profile, MODEL_FIELDS)).stream, enabled);
    }
});

test('设定方案包含判定调度与注入开关（配置方案专项，自包含用例 R-TST-05）', () => {
    for (const key of ['judgeEnabled', 'maxCharactersPerCall', 'contextWindow', 'injectEnabled', 'injectionDepth', 'authorGameInject']) {
        assert.ok(SETTING_FIELDS.includes(key), `设定方案缺 ${key}`);
    }
});

test('按角色的覆盖表不进任何方案：它跟角色走，不跟方案走（配置方案专项，自包含用例 R-TST-05）', () => {
    assert.ok(!MODEL_FIELDS.includes('characterModuleOverrides'));
    assert.ok(!SETTING_FIELDS.includes('characterModuleOverrides'));
});

test('切换设定方案恢复各自的注入预算，旧方案沿用原有欲望条数和默认字符预算', () => {
    const legacy = { name: '旧方案', desireTopN: 1 };
    const store = { [MODULE_KEY]: { settingProfiles: [legacy] } };
    const custom = { desireTopN: 7, injectionTotalChars: 2400, injectionRoleChars: 800,
        injectionGuideChars: 0, injectionAuthorGameChars: 440 };
    const current = writeSettings(store, custom);
    const profiles = upsertProfile(current.settingProfiles, '自定义', pickFields(current, SETTING_FIELDS));
    writeSettings(store, { settingProfiles: profiles });
    const reloaded = JSON.parse(JSON.stringify(store));
    const load = name => {
        const profile = findProfile(readSettings(reloaded).settingProfiles, name);
        return pickFields(writeSettings(reloaded, pickFields(profile, SETTING_FIELDS)), Object.keys(custom));
    };
    assert.deepEqual(load('旧方案'), { desireTopN: 1, injectionTotalChars: 1200, injectionRoleChars: 400,
        injectionGuideChars: 1300, injectionAuthorGameChars: 200 });
    assert.deepEqual(load('自定义'), custom);
    assert.deepEqual(legacy, { name: '旧方案', desireTopN: 1 });
});

/* ————————————— pickFields ————————————— */

test('pickFields：只取列出的键（配置方案专项，自包含用例 R-TST-05）', () => {
    const cfg = { model: 'gpt-4o', apiUrl: 'https://x/v1', enabled: true, debugLog: false };
    assert.deepEqual(pickFields(cfg, ['model', 'apiUrl']), { model: 'gpt-4o', apiUrl: 'https://x/v1' });
});

test('pickFields：缺失的键不写进结果，避免把 undefined 存进档案（配置方案专项，自包含用例 R-TST-05）', () => {
    assert.deepEqual(pickFields({ model: 'a' }, ['model', 'apiKey']), { model: 'a' });
});

test('pickFields：空配置返回空对象（配置方案专项，自包含用例 R-TST-05）', () => {
    assert.deepEqual(pickFields(null, MODEL_FIELDS), {});
    assert.deepEqual(pickFields(undefined, SETTING_FIELDS), {});
});

test('pickFields：返回的是副本，改结果不影响原配置（配置方案专项，自包含用例 R-TST-05）', () => {
    const cfg = { model: 'a' };
    const snapshot = pickFields(cfg, ['model']);
    snapshot.model = 'b';
    assert.equal(cfg.model, 'a');
});

/* ————————————— upsertProfile ————————————— */

test('upsertProfile：新名字追加在末尾（配置方案专项，自包含用例 R-TST-05）', () => {
    const list = [{ name: 'A', model: 'a' }];
    const next = upsertProfile(list, 'B', { model: 'b' });
    assert.deepEqual(next.map((p) => p.name), ['A', 'B']);
    assert.equal(next[1].model, 'b');
});

test('upsertProfile：同名就地覆盖，顺序不变（配置方案专项，自包含用例 R-TST-05）', () => {
    const list = [{ name: 'A', model: 'a' }, { name: 'B', model: 'b' }];
    const next = upsertProfile(list, 'A', { model: 'a2' });
    assert.deepEqual(next.map((p) => p.name), ['A', 'B']);
    assert.equal(next[0].model, 'a2');
    assert.equal(next.length, 2);
});

test('upsertProfile：不修改原数组（配置方案专项，自包含用例 R-TST-05）', () => {
    const list = [{ name: 'A', model: 'a' }];
    upsertProfile(list, 'A', { model: 'zzz' });
    assert.equal(list[0].model, 'a');
});

test('upsertProfile：名字前后空白被清掉（配置方案专项，自包含用例 R-TST-05）', () => {
    const next = upsertProfile([], '  主力  ', { model: 'a' });
    assert.equal(next[0].name, '主力');
});

test('upsertProfile：空名字直接抛错，不生成无名方案（配置方案专项，自包含用例 R-TST-05）', () => {
    assert.throws(() => upsertProfile([], '   ', { model: 'a' }), /名字/);
    assert.throws(() => upsertProfile([], '', { model: 'a' }), /名字/);
    assert.throws(() => upsertProfile([], null, { model: 'a' }), /名字/);
});

test('upsertProfile：非法入参当空列表处理（配置方案专项，自包含用例 R-TST-05）', () => {
    assert.deepEqual(upsertProfile(null, 'A', { model: 'a' }), [{ name: 'A', model: 'a' }]);
    assert.deepEqual(upsertProfile('nope', 'A', { model: 'a' }), [{ name: 'A', model: 'a' }]);
});

/* ————————————— removeProfile ————————————— */

test('removeProfile：删掉对应项，其余顺序不变（配置方案专项，自包含用例 R-TST-05）', () => {
    const list = [{ name: 'A' }, { name: 'B' }, { name: 'C' }];
    assert.deepEqual(removeProfile(list, 'B').map((p) => p.name), ['A', 'C']);
});

test('removeProfile：名字不存在时原样返回，不报错（配置方案专项，自包含用例 R-TST-05）', () => {
    const list = [{ name: 'A' }];
    assert.deepEqual(removeProfile(list, 'Z'), [{ name: 'A' }]);
});

test('removeProfile：不修改原数组（配置方案专项，自包含用例 R-TST-05）', () => {
    const list = [{ name: 'A' }, { name: 'B' }];
    removeProfile(list, 'A');
    assert.equal(list.length, 2);
});

/* ————————————— findProfile ————————————— */

test('findProfile：找到返回对象，找不到返回 null（配置方案专项，自包含用例 R-TST-05）', () => {
    const list = [{ name: 'A', model: 'a' }];
    assert.equal(findProfile(list, 'A')?.model, 'a');
    assert.equal(findProfile(list, 'Z'), null);
    assert.equal(findProfile(null, 'A'), null);
});

test('findProfile：名字比对忽略前后空白（配置方案专项，自包含用例 R-TST-05）', () => {
    assert.equal(findProfile([{ name: 'A' }], '  A  ')?.name, 'A');
});
