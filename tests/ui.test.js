import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const settings = readFileSync(new URL('../settings.html', import.meta.url), 'utf8');
const renderer = readFileSync(new URL('../ui/panel.js', import.meta.url), 'utf8');
const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('可视化面板、独立 API 与操作入口都存在于模板', () => {
    for (const id of [
        'emotion-system-panel-page', 'emotion-system-character-tabs', 'emotion-system-pad-list',
        'emotion-system-load-list', 'emotion-system-emotion-list', 'emotion-system-event-list',
        'emotion-system-api-endpoint', 'emotion-system-api-model', 'emotion-system-api-key',
        'emotion-system-remember-key', 'emotion-system-test-api',
    ]) assert.match(settings, new RegExp(`id="${id}"`));
    assert.match(settings, /全部 26 条/);
});

test('API Key 使用密码框且不走普通设置自动持久化', () => {
    assert.match(settings, /id="emotion-system-api-key" type="password"/);
    assert.doesNotMatch(settings, /data-setting="apiKey"/);
    assert.doesNotMatch(renderer, /innerHTML/);
});

test('发布版本一致且保留在线更新声明', () => {
    assert.equal(manifest.version, '0.1.1');
    assert.equal(pkg.version, '0.1.1');
    assert.equal(manifest.auto_update, true);
    assert.equal(manifest.homePage, 'https://github.com/Cherie1227/SillyTavern-EmotionSystem');
});
