import test from 'node:test';
import assert from 'node:assert/strict';
import { dashboardConfig, dashboardPatch } from '../src/panel/dashboard-config.js';
import { createDashboardCommands } from '../src/panel/dashboard-commands.js';
import { buildDashboardSnapshot, readDashboardTimeline } from '../src/panel/dashboard-snapshot.js';

const people = [{ key: 'actor', name: '贝瑞恩', kind: 'char' }, { key: '__user__', name: '林澄', kind: 'user' }];
const candidate = (entryId, name = '贝瑞恩') => ({
    id: `candidate-${entryId}`, name,
    candidate: { id: `candidate-${entryId}`, book: '人物书', entryId, content: `${name}的原文`, sourceSignature: `signature-${entryId}` },
    excerpt: `${name}的原文`,
});

function harness(overrides = {}) {
    let config = { enabled: true, apiMode: 'direct', modelProfiles: [], settingProfiles: [] };
    const calls = [];
    const roleStore = { roles: [], overrides: {}, roster: [], moduleSwitches: {} };
    const commands = createDashboardCommands({
        getConfig: () => config,
        persist: async patch => { calls.push(['persist', patch]); config = { ...config, ...patch }; },
        getPeople: () => people,
        getRoleStore: async () => roleStore,
        importer: {
            list: async () => ({ loadedBooks: [], entries: [], failedBooks: [], books: [] }),
            confirm: async request => {
                if (request.entryId === 'bad') throw new Error('条目已变化');
                return { characterId: 'actor', characterName: request.characterName };
            },
        },
        runtime: {
            setRoster: async (...args) => calls.push(['setRoster', ...args]),
            initialize: async (...args) => calls.push(['initialize', ...args]),
            listAnimaBackgrounds: async () => [],
        },
        runManual: async options => { calls.push(['runManual', options]); return { status: 'accepted', message: '已写入真实判定' }; },
        updater: { check: async () => 'available', update: async () => 'updated' },
        fetchModelList: async () => ({ config: dashboardConfig(config), ids: ['model-a'] }),
        testConnection: async () => ({ latencyMs: 12 }),
        ...overrides,
    });
    return { commands, calls, config: () => config };
}

test('看板配置拒绝未知字段、非法范围和跨组方案字段，保留扁平方案结构', () => {
    assert.throws(() => dashboardPatch({ unknown: true }), /不支持的配置字段/);
    assert.throws(() => dashboardPatch({ maxTokens: 0 }), /超出有效范围/);
    assert.throws(() => dashboardPatch({ injectEnabled: 'yes' }), /必须是布尔值/);
    assert.deepEqual(dashboardPatch({ modelProfiles: [{ name: '日常', model: 'model-a', temperature: 0.2 }] }),
        { modelProfiles: [{ name: '日常', model: 'model-a', temperature: 0.2 }] });
    assert.throws(() => dashboardPatch({ modelProfiles: [{ name: '错误', injectEnabled: true }] }), /不支持的字段/);
    const exposed = dashboardConfig({ apiKey: 'secret', enabled: true, privateHostValue: 'not-exported' });
    assert.equal(exposed.apiKey, 'secret');
    assert.equal(exposed.privateHostValue, undefined);
});

test('配置保存、方案载入、更新检测与错误均走真实宿主命令', async () => {
    const { commands, calls } = harness();
    const saved = await commands.handle('config-save', { patch: { injectionGuideChars: 4321 } });
    assert.equal(saved.config.injectionGuideChars, 4321);
    await commands.handle('config-profile', { kind: 'model', action: 'save', name: '日常', values: { model: 'model-a' } });
    const loaded = await commands.handle('config-profile', { kind: 'model', action: 'load', name: '日常', values: {} });
    assert.equal(loaded.config.activeModelProfile, '日常');
    assert.equal((await commands.handle('extension-check')).status, 'available');
    assert.equal((await commands.handle('extension-update')).status, 'updated');
    assert.ok(calls.some(([name]) => name === 'persist'));
    await assert.rejects(commands.handle('config-save', { patch: { nope: 1 } }), /不支持的配置字段/);
});

test('打开世界书栏目只读本地，主动同步才允许语义扫描', async () => {
    const analysis=[];
    const {commands}=harness({importer:{ async list({analyze}) {
        analysis.push(analyze);
        return {loadedBooks:[], entries:[], failedBooks:[], books:[]};
    } }});
    await commands.handle('worldbook-list');
    await commands.handle('worldbook-list',{analyze:true});
    assert.deepEqual(analysis,[false,true]);
});

test('独立 API 单项保存保留历史方案与作者条目，失败时可重试', async () => {
    const profile = { name: '旧方案', model: 'old-model', oldLabel: '历史字段' };
    const author = { key: '心动', characterId: 'actor', targetId: 'player', kind: 'number' };
    const stored = { model: 'old-model', modelProfiles: [profile], authorLedgerEntries: [author] };
    let failOnce = true;
    const { commands } = harness({
        getConfig: () => stored,
        persist: async patch => {
            assert.deepEqual(patch, { model: 'new-model' });
            if (failOnce) {
                failOnce = false;
                throw new Error('保存失败');
            }
            Object.assign(stored, patch);
        },
    });
    await assert.rejects(commands.handle('config-save', { patch: { model: 'new-model' } }), /保存失败/);
    assert.equal(stored.model, 'old-model');
    const { config } = await commands.handle('config-save', { patch: { model: 'new-model' } });
    assert.equal(config.model, 'new-model');
    assert.deepEqual(config.modelProfiles, [profile]);
    assert.deepEqual(config.authorLedgerEntries, [author]);
});

test('世界书逐条收录并如实返回部分成功，失败条目不伪装成功', async () => {
    const { commands } = harness();
    const response = await commands.handle('worldbook-import', { requests: [candidate('good'), candidate('bad', '另一位')] });
    assert.deepEqual(response.results.map(result => result.ok), [true, false]);
    assert.equal(response.results[0].characterId, 'actor');
    assert.match(response.results[1].message, /条目已变化/);
    assert.match(response.message, /已收录 1 条，1 条未收录/);
});

test('手动判定调用真实面板 runManual，并传递角色、模块和作者玩法范围', async () => {
    const { commands, calls } = harness();
    const response = await commands.handle('role-judge', {
        roster: ['actor'], moduleSwitches: { actor: { emotion: true, relation: false } }, includeAuthor: true,
    });
    assert.equal(response.message, '已写入真实判定');
    const call = calls.find(([name]) => name === 'runManual');
    assert.deepEqual(call[1], { roleIds: ['actor'], modules: { actor: { emotion: true, relation: false } }, includeAuthor: true });
    await commands.handle('role-judge', { roster: ['actor'] });
    assert.equal(calls.at(-1)[1].includeAuthor, true);
    await commands.handle('role-judge', { roster: ['actor'], includeAuthor: false });
    assert.equal(calls.at(-1)[1].includeAuthor, false);
    await assert.rejects(commands.handle('role-judge', { roster: ['stranger'] }), /不属于当前聊天/);
    const missingPanel = harness({ runManual: undefined });
    await assert.rejects(missingPanel.commands.handle('role-judge', { roster: ['actor'] }), /手动判定面板尚未就绪/);
    const alreadyRunning = harness({ runManual: async () => undefined });
    await assert.rejects(alreadyRunning.commands.handle('role-judge', { roster: ['actor'] }), /已有判定正在进行/);
});

test('真实时间线提供最近记录与情绪历史，快照保留五区、角色和正文摘要', async () => {
    const reading = {
        id: 'record-1', messageId: 'local:1', turnId: 'turn-1', position: 0, sentAt: '2026-12-08T04:00:00.000Z',
        summary: { characters: [{ characterId: 'actor', emotions: { anger: 42 }, desires: [{ id: 'd1' }], realtime: { pad: { p: 0, a: 1, d: 0 } }, relationship: { trust: 1 }, personality: { P1: 1 } }] },
        current: [{ text: '这是当前楼的真实正文。' }],
    };
    const view = {
        state: { currentUserId: 'player', characters: { actor: {} } },
        activeReadings: async () => [reading], historicalReadings: async () => [],
    };
    const timeline = await readDashboardTimeline(view, people);
    assert.equal(timeline.latest.id, 'turn-1');
    assert.equal(timeline.records[0].floor, 1);
    assert.equal(timeline.records[0].excerpt, '这是当前楼的真实正文。');
    assert.deepEqual(timeline.emotionHistory['actor/anger'], [42]);
    const snapshot = buildDashboardSnapshot({ people, view, currentUserId: 'player', currentUserName: '林澄', timeline, vitals: {} });
    const actor = snapshot.state.characters.actor;
    for (const key of ['emotion', 'desire', 'realtime', 'relationship', 'personality']) assert.ok(actor[key], key);
    assert.equal(snapshot.roleStore.currentUserName, '林澄');
    assert.equal(snapshot.latest.id, 'turn-1');
    assert.equal(snapshot.records.length, 1);
});
