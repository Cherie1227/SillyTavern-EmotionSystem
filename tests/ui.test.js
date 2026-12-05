import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_SETTINGS, EXTENSION_VERSION } from '../core/constants.js';

const settings = readFileSync(new URL('../settings.html', import.meta.url), 'utf8');
const panel = readFileSync(new URL('../panel.html', import.meta.url), 'utf8');
const renderer = readFileSync(new URL('../ui/panel.js', import.meta.url), 'utf8');
const entry = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('全部功能迁入悬浮面板，外部设置页只保留打开入口', () => {
    for (const id of [
        'emotion-system-floating-panel', 'emotion-system-panel-page', 'emotion-system-injection-page',
        'emotion-system-settings-page', 'emotion-system-characters-page', 'emotion-system-character-tabs', 'emotion-system-pad-list',
        'emotion-system-desire-list', 'emotion-system-roster-list', 'emotion-system-world-list', 'emotion-system-roster-refresh',
        'emotion-system-load-list', 'emotion-system-emotion-list', 'emotion-system-event-list',
        'emotion-system-injection-text', 'emotion-system-injection-details', 'emotion-system-npc-name',
        'emotion-system-npc-profile', 'emotion-system-enabled', 'emotion-system-analyze',
        'emotion-system-view', 'emotion-system-undo', 'emotion-system-reset',
    ]) assert.match(panel, new RegExp(`id="${id}"`));
    assert.match(settings, /id="emotion-system-open-panel"/);
    assert.doesNotMatch(settings, /data-setting=|emotion-system-api-key/);
    assert.match(panel, /全部 29 条/);
    assert.match(entry, /extensionsMenu/);
    assert.match(entry, /emotion-system-wand-button/);
});

test('悬浮面板和设置模板没有重复 ID，普通设置字段都有默认值', () => {
    const ids = [...`${settings}\n${panel}`.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
    assert.equal(new Set(ids).size, ids.length);
    const fields = [...panel.matchAll(/data-setting="([^"]+)"/g)].map((match) => match[1]);
    for (const field of fields) assert.ok(Object.hasOwn(DEFAULT_SETTINGS, field), `未注册设置：${field}`);
    for (const field of ['enabled', 'injectionEnabled', 'trackNarrativeNpcs', 'maxUpdatedCharacters', 'maxInjectedCharacters', 'maxInjectedEmotions', 'maxInjectedDesires']) {
        assert.ok(fields.includes(field), `缺少设置字段：${field}`);
    }
    assert.match(renderer, /root\(\)\?\.querySelectorAll\('\[data-setting\]'\)/);
});

test('世界书收录保留其他条目和用户填写名称后的确认入口', () => {
    for (const id of ['emotion-system-world-import', 'emotion-system-world-import-refresh', 'emotion-system-world-import-status']) {
        assert.match(panel, new RegExp(`id="${id}"`));
    }
    assert.match(renderer, /其他条目/);
    assert.match(renderer, /确认收录/);
    assert.match(renderer, /onImportWorldCharacter\(\{\s*entryId: entry\.entryId, book, characterName, expectedContent: entry\.content/);
});

test('多套 API 方案与密钥偏好控件完整，密钥不走普通设置持久化', () => {
    for (const id of [
        'emotion-system-api-profile', 'emotion-system-api-profile-new', 'emotion-system-api-profile-save',
        'emotion-system-api-profile-delete', 'emotion-system-api-profile-name', 'emotion-system-api-endpoint',
        'emotion-system-api-model', 'emotion-system-api-timeout', 'emotion-system-api-key',
        'emotion-system-remember-key', 'emotion-system-test-api',
    ]) assert.match(panel, new RegExp(`id="${id}"`));
    assert.match(panel, /id="emotion-system-api-key" type="password"/);
    assert.doesNotMatch(panel, /data-setting="apiKey"/);
    assert.match(renderer, /const runtimeApiKeys = new Map\(\)/);
    assert.match(renderer, /syncLegacyApiSettings/);
    assert.doesNotMatch(renderer, /innerHTML/);
});

test('模型拉取、搜索选择和最近楼层日志下载均已接线', () => {
    for (const id of [
        'emotion-system-fetch-models', 'emotion-system-model-search', 'emotion-system-model-results',
        'emotion-system-model-status', 'emotion-system-log-count', 'emotion-system-log-format',
        'emotion-system-export-log', 'emotion-system-log-status',
    ]) assert.match(panel, new RegExp(`id="${id}"`));
    for (const value of ['5', '10', '20']) assert.match(panel, new RegExp(`value="${value}"`));
    assert.match(renderer, /filterModelIds\(availableModels, query\)/);
    assert.match(renderer, /onFetchModels/);
    assert.match(renderer, /onExportLog/);
    assert.match(renderer, /URL\.createObjectURL/);
    assert.match(renderer, /URL\.revokeObjectURL/);
    assert.match(entry, /fetchIndependentModels/);
    assert.match(entry, /buildTestLog/);
});

test('面板支持打开关闭、拖动和明确时间标签', () => {
    assert.match(renderer, /function open\(/);
    assert.match(renderer, /function close\(\)/);
    assert.match(renderer, /setPointerCapture/);
    assert.match(renderer, /现实结算：/);
    assert.match(renderer, /剧情推进：/);
    assert.match(renderer, /预览，不会发送给主模型/);
});

test('标签名快捷规则和本地试过滤已接入面板', () => {
    for (const id of [
        'emotion-system-preprocess-rules', 'emotion-system-preprocess-sample',
        'emotion-system-preprocess-output', 'emotion-system-preprocess-preview-status',
    ]) assert.match(panel, new RegExp(`id="${id}"`));
    assert.match(renderer, /filterJudgeText/);
    assert.match(renderer, /function renderPreprocessPreview\(\)/);
    assert.match(renderer, /emotion-system-preprocess-format/);
    assert.match(renderer, /addEventListener\('input', renderPreprocessPreview\)/);
    assert.deepEqual(DEFAULT_SETTINGS.judgePreprocessRules, []);
});

test('更新保护提供滚动备份、文件导入导出和安全恢复入口', () => {
    for (const id of [
        'emotion-system-backup-export', 'emotion-system-backup-import', 'emotion-system-backup-file',
        'emotion-system-backup-status', 'emotion-system-backup-list',
    ]) assert.match(panel, new RegExp(`id="${id}"`));
    assert.match(panel, /最近 3 份/);
    assert.match(entry, /addRollingStateBackup/);
    assert.match(entry, /return ensureChatState\(context\.chatMetadata\[STORAGE_KEY\]\)/);
    assert.match(entry, /backupReason: 'before-import'/);
    assert.match(entry, /backupReason: 'before-restore'/);
    assert.match(renderer, /function renderBackups\(\)/);
    assert.match(renderer, /onImportBackup/);
    assert.match(renderer, /onRestoreBackup/);
});

test('发布版本一致且保留在线更新声明', () => {
    assert.equal(manifest.version, EXTENSION_VERSION);
    assert.equal(pkg.version, EXTENSION_VERSION);
    assert.ok(panel.includes(`v${EXTENSION_VERSION}`));
    assert.ok(settings.includes(`v${EXTENSION_VERSION}`));
    assert.equal(manifest.auto_update, true);
    assert.equal(manifest.homePage, 'https://github.com/Cherie1227/SillyTavern-EmotionSystem');
});
