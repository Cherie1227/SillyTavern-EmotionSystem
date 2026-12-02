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
        { turnId: 'm24-s0', eventId: 'event-goodbye', characterName: '角色 A', appliedAt: '2026-01-02T00:00:00Z', storyTimeAdvanceMinutes: 60, changes: [{ label: '悲伤', before: 10, after: 30, delta: 20, type: 'emotion', cause: '离别', S: 25, R: 0 }], desireIds: ['desire:home'], desireChanges: [{ desireId: 'desire:home', label: '回到家中', field: 'urgency', before: 50, after: 20, delta: -30, eventTypes: ['fulfillment'], cause: '到家了' }] },
    ];
    state.injectionLog = [{ turnId: 'm24-s0', enabled: true, text: '[下一楼预览] 悲伤 30', truncated: false, fullLength: 18, maxChars: 3500 }];
    state.generationInjectionLog = [{ turnId: 'm24-s0', messageIndex: 24, enabled: true, text: '[本楼生成前] 愤怒 60', truncated: false, fullLength: 18, maxChars: 3500 }];
    state.judgeInputLog = [{
        turnId: 'm24-s0',
        targetMessage: { messageIndex: 24, name: '角色 A', isUser: false, text: '只有本楼正文' },
        filterReport: {
            originalLength: 100,
            filteredLength: 7,
            contextCount: 2,
            fallback: false,
            rules: [{ id: 'extract', mode: 'extract', pattern: '/<content>(.*?)<\\/content>/gs', enabled: true, matched: true, matchCount: 1 }],
        },
        contextMessages: [{ messageIndex: 22, name: '用户', isUser: true, filteredLength: 5 }],
    }];
    return { chat, state };
}

test('日志按原始索引分别关联生成前输入、结算后预览和过滤后判定正文', () => {
    const { chat, state } = fixture();
    const result = buildTestLog({ chat, state, settings: {}, recentCount: 5, format: 'json', extensionVersion: '0.1.3', exportedAt: '2026-01-03T00:00:00Z' });
    const data = JSON.parse(result.content);
    const floor = data.floors.at(-1);
    assert.equal(data.logFormatVersion, 2);
    assert.equal(data.floors.length, 5);
    assert.equal(data.floors[0].message.index, 20);
    assert.equal(floor.message.index, 24);
    assert.equal(floor.settlements.length, 1);
    assert.equal(floor.inputInjection.text, '[本楼生成前] 愤怒 60');
    assert.equal(floor.nextInjection.text, '[下一楼预览] 悲伤 30');
    assert.equal(floor.judgeInput.targetMessage.text, '只有本楼正文');
    assert.equal(data.floors[0].inputInjection, null);
    assert.equal(Object.hasOwn(floor, 'injection'), false);
    assert.match(result.filename, /-5\.json$/);
});

test('TXT 区分两种注入并输出 eventId、S／R 和规则命中报告', () => {
    const { chat, state } = fixture();
    const result = buildTestLog({
        chat, state, settings: {}, recentCount: 5, format: 'txt', extensionVersion: '0.1.3',
        exportedAt: '2026-01-03T00:00:00Z', injectionPreview: { text: '当前预览文本' },
    });
    assert.match(result.content, /生成前实际注入/);
    assert.match(result.content, /\[本楼生成前\] 愤怒 60/);
    assert.match(result.content, /结算后下一楼预览（不是本楼生成前输入）/);
    assert.match(result.content, /\[下一楼预览\] 悲伤 30/);
    assert.match(result.content, /eventId event-goodbye/);
    assert.match(result.content, /S 25／R 0/);
    assert.match(result.content, /欲望｜回到家中｜urgency 50 → 20（-30）｜fulfillment｜到家了/);
    assert.doesNotMatch(result.content, /回到家中[\s\S]{0,80}无数值变化记录/);
    assert.match(result.content, /判定读取（过滤后的最新目标正文）/);
    assert.match(result.content, /命中 1 次/);
    assert.match(result.content, /导出时的当前注入预览（不是历史楼层记录）/);
    assert.match(result.filename, /\.txt$/);
});

test('旧版日志明确标记生成前输入和判定正文不可回溯', () => {
    const { chat, state } = fixture();
    state.generationInjectionLog = [];
    state.judgeInputLog = [];
    const result = buildTestLog({ chat, state, recentCount: 1, format: 'txt', exportedAt: '2026-01-03T00:00:00Z' });
    assert.match(result.content, /未捕获，或旧版本未保存；无法回溯/);
    assert.match(result.content, /旧版本未保存过滤后的目标正文；无法回溯/);
    assert.match(result.content, /\[下一楼预览\] 悲伤 30/);
});

test('JSON 与 TXT 均不包含密钥、URL 用户凭据或查询敏感信息', () => {
    const { chat, state } = fixture();
    const activeApiProfile = {
        name: '测试方案', endpoint: 'https://user:password@api.example.com/v1?api_key=query-secret#hash-secret',
        model: 'judge', timeoutMs: 60000, rememberApiKey: true, apiKey: 'runtime-secret',
    };
    const settings = {
        apiKey: 'settings-secret', apiProfiles: [activeApiProfile], independentApiEnabled: true,
        judgePreprocessRules: [{ id: 'safe', mode: 'exclude', pattern: '秘密', enabled: true, apiKey: 'rule-secret' }],
    };
    for (const format of ['json', 'txt']) {
        const result = buildTestLog({ chat, state, settings, activeApiProfile, format, exportedAt: '2026-01-03T00:00:00Z' });
        for (const secret of ['runtime-secret', 'settings-secret', 'rule-secret', 'password', 'query-secret', 'hash-secret']) {
            assert.doesNotMatch(result.content, new RegExp(secret));
        }
        assert.doesNotMatch(result.content, /"apiKey"/);
        assert.match(result.content, /https:\/\/api\.example\.com\/v1/);
    }
});

test('聊天状态清洗分别限制预览、生成输入与判定输入日志数量', () => {
    const state = createChatState();
    state.injectionLog = Array.from({ length: 105 }, (_, index) => ({ turnId: `m${index}-s0`, text: String(index) }));
    state.generationInjectionLog = Array.from({ length: 105 }, (_, index) => ({ turnId: `m${index}-s0`, text: String(index) }));
    state.judgeInputLog = Array.from({ length: 25 }, (_, index) => ({ turnId: `m${index}-s0`, text: String(index) }));
    const clean = ensureChatState(state);
    assert.equal(clean.injectionLog.length, 100);
    assert.equal(clean.generationInjectionLog.length, 100);
    assert.equal(clean.judgeInputLog.length, 20);
    assert.equal(clean.injectionLog[0].turnId, 'm5-s0');
    assert.equal(clean.generationInjectionLog[0].turnId, 'm5-s0');
    assert.equal(clean.judgeInputLog[0].turnId, 'm5-s0');
});

test('撤销快照时同步删除该正文的所有新增日志', () => {
    const state = createChatState();
    state.processedTurns = ['m1-s0'];
    state.snapshots = [{ turnId: 'm1-s0', characters: {} }];
    for (const key of ['eventLog', 'injectionLog', 'generationInjectionLog', 'judgeInputLog']) {
        state[key] = [{ turnId: 'm1-s0', text: '撤销' }, { turnId: 'm0-s0', text: '保留' }];
    }
    const result = restoreLatestSnapshot(state);
    for (const key of ['eventLog', 'injectionLog', 'generationInjectionLog', 'judgeInputLog']) {
        assert.deepEqual(result.state[key], [{ turnId: 'm0-s0', text: '保留' }]);
    }
});
