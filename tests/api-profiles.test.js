import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureApiProfiles, getActiveApiProfile, syncLegacyApiSettings } from '../core/api-profiles.js';

test('旧版单 API 配置迁移为默认方案并保留保存密钥偏好', () => {
    const settings = {
        apiEndpoint: ' https://api.example.com/v1 ',
        apiModel: ' judge ',
        apiKey: 'persisted-test-key',
        rememberApiKey: true,
        apiTimeoutMs: 45000,
    };
    ensureApiProfiles(settings);
    assert.equal(settings.apiProfiles.length, 1);
    assert.equal(settings.activeApiProfileId, 'default');
    assert.deepEqual(getActiveApiProfile(settings), {
        id: 'default', name: '默认方案', endpoint: 'https://api.example.com/v1',
        model: 'judge', apiKey: 'persisted-test-key', rememberApiKey: true, timeoutMs: 45000,
    });
});

test('不保存密钥的方案会清除持久化密钥，但可使用独立运行时密钥', () => {
    const settings = {
        apiEndpoint: 'https://api.example.com/v1', apiModel: 'judge',
        apiKey: 'stale-secret', rememberApiKey: false,
    };
    ensureApiProfiles(settings);
    assert.equal(settings.apiProfiles[0].apiKey, '');
    assert.equal(getActiveApiProfile(settings).apiKey, '');
    assert.equal(getActiveApiProfile(settings, 'runtime-only-key').apiKey, 'runtime-only-key');
    assert.equal(settings.apiProfiles[0].apiKey, '');
});

test('多方案字段和运行时密钥相互隔离，重复 ID 会自动去重', () => {
    const settings = {
        apiProfiles: [
            { id: 'same', name: '甲', endpoint: 'https://a.example.com/v1', model: 'model-a', apiKey: 'key-a', rememberApiKey: true, timeoutMs: 10000 },
            { id: 'same', name: '乙', endpoint: 'https://b.example.com/v1', model: 'model-b', apiKey: 'should-not-persist', rememberApiKey: false, timeoutMs: 20000 },
        ],
        activeApiProfileId: 'same',
    };
    ensureApiProfiles(settings);
    assert.deepEqual(settings.apiProfiles.map((profile) => profile.id), ['same', 'same-2']);
    const first = getActiveApiProfile(settings, 'runtime-a');
    settings.activeApiProfileId = 'same-2';
    const second = getActiveApiProfile(settings, 'runtime-b');
    assert.equal(first.endpoint, 'https://a.example.com/v1');
    assert.equal(first.apiKey, 'runtime-a');
    assert.equal(second.endpoint, 'https://b.example.com/v1');
    assert.equal(second.apiKey, 'runtime-b');
    assert.equal(settings.apiProfiles[0].apiKey, 'key-a');
    assert.equal(settings.apiProfiles[1].apiKey, '');
});

test('当前方案同步旧字段以兼容既有判定入口', () => {
    const settings = { apiProfiles: [], activeApiProfileId: '' };
    ensureApiProfiles(settings);
    const profile = {
        id: 'new', name: '新方案', endpoint: 'https://new.example.com/v1', model: 'new-model',
        apiKey: '', rememberApiKey: false, timeoutMs: 30000,
    };
    syncLegacyApiSettings(settings, profile, 'temporary-key');
    assert.equal(settings.apiEndpoint, profile.endpoint);
    assert.equal(settings.apiModel, profile.model);
    assert.equal(settings.apiTimeoutMs, 30000);
    assert.equal(settings.rememberApiKey, false);
    assert.equal(settings.apiKey, '');
});
