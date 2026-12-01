import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTestLog } from '../core/log-export.js';
import { createChatState, ensureChatState } from '../core/state.js';
import { restoreLatestSnapshot } from '../core/update.js';

function fixture() {
    const chat = Array.from({ length: 25 }, (_, index) => ({
        name: index % 2 ? '角色 A' : '用户', mes: `第 ${index} 条正文`, is_user: index % 2 === 0, swipe_id: 0,
    }));
    const state = createChatState();
    state.eventLog = [
        { turnId: 'm0-s0', characterName: '旧角色', appliedAt: '2026-01-01T00:00:00Z', storyTimeAdvanceMinutes: 0, changes: [] },
        { turnId: 'm24-s0', characterName: '角色 A', appliedAt: '2026-01-02T00:00:00Z', storyTimeAdvanceMinutes: 60, changes: [{ label: '悲伤', before: 10, after: 30, delta: 20, type: 'emotion', cause: '离别' }] },
    ];
    state.injectionLog = [{ turnId: 'm24-s0', enabled: true, text: '[测试] 悲伤 30', truncated: false, fullLength: 12, maxChars: 3500 }];
    return { chat, state };
}

test('日志只包含最近 N 条原始消息，并按原始索引关联结算和注入', () => {
    const { chat, state } = fixture();
    const result = buildTestLog({ chat, state, settings: {}, recentCount: 5, format: 'json', extensionVersion: '0.1.3', exportedAt: '2026-01-03T00:00:00Z' });
    const data = JSON.parse(result.content);
    assert.equal(data.floors.length, 5);
    assert.equal(data.floors[0].message.index, 20);
    assert.equal(data.floors.at(-1).message.index, 24);
    assert.equal(data.floors.at(-1).settlements.length, 1);
    assert.equal(data.floors.at(-1).injection.text, '[测试] 悲伤 30');
    assert.equal(data.floors[0].injection, null);
    assert.match(result.filename, /-5\.json$/);
});

test('TXT 明示旧楼注入不可回溯，并区分当前预览', () => {
    const { chat, state } = fixture();
    const result = buildTestLog({
        chat, state, settings: {}, recentCount: 5, format: 'txt', extensionVersion: '0.1.3',
        exportedAt: '2026-01-03T00:00:00Z', injectionPreview: { text: '当前预览文本' },
    });
    assert.match(result.content, /旧记录未保存本楼注入，无法回溯/);
    assert.match(result.content, /\[测试\] 悲伤 30/);
    assert.match(result.content, /导出时的当前注入预览（不是历史楼层记录）/);
    assert.match(result.content, /当前预览文本/);
    assert.match(result.filename, /\.txt$/);
});

test('JSON 与 TXT 均不包含密钥、URL 用户凭据或查询敏感信息', () => {
    const { chat, state } = fixture();
    const activeApiProfile = {
        name: '测试方案', endpoint: 'https://user:password@api.example.com/v1?api_key=query-secret#hash-secret',
        model: 'judge', timeoutMs: 60000, rememberApiKey: true, apiKey: 'runtime-secret',
    };
    const settings = { apiKey: 'settings-secret', apiProfiles: [activeApiProfile], independentApiEnabled: true };
    for (const format of ['json', 'txt']) {
        const result = buildTestLog({ chat, state, settings, activeApiProfile, format, exportedAt: '2026-01-03T00:00:00Z' });
        for (const secret of ['runtime-secret', 'settings-secret', 'password', 'query-secret', 'hash-secret']) {
            assert.doesNotMatch(result.content, new RegExp(secret));
        }
        assert.doesNotMatch(result.content, /"apiKey"/);
        assert.match(result.content, /https:\/\/api\.example\.com\/v1/);
    }
});

test('聊天状态清洗保留最近 100 条注入历史', () => {
    const state = createChatState();
    state.injectionLog = Array.from({ length: 105 }, (_, index) => ({ turnId: `m${index}-s0`, text: String(index) }));
    const clean = ensureChatState(state);
    assert.equal(clean.injectionLog.length, 100);
    assert.equal(clean.injectionLog[0].turnId, 'm5-s0');
    assert.equal(clean.injectionLog.at(-1).turnId, 'm104-s0');
});

test('撤销快照时同步删除该正文的注入历史', () => {
    const state = createChatState();
    state.processedTurns = ['m1-s0'];
    state.snapshots = [{ turnId: 'm1-s0', characters: {} }];
    state.eventLog = [{ turnId: 'm1-s0' }, { turnId: 'm0-s0' }];
    state.injectionLog = [{ turnId: 'm1-s0', text: '撤销' }, { turnId: 'm0-s0', text: '保留' }];
    const result = restoreLatestSnapshot(state);
    assert.deepEqual(result.state.injectionLog, [{ turnId: 'm0-s0', text: '保留' }]);
    assert.deepEqual(result.state.eventLog, [{ turnId: 'm0-s0' }]);
});
