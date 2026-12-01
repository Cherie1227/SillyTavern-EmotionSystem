import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_SETTINGS } from '../core/constants.js';

const settings = readFileSync(new URL('../settings.html', import.meta.url), 'utf8');
const panel = readFileSync(new URL('../panel.html', import.meta.url), 'utf8');
const renderer = readFileSync(new URL('../ui/panel.js', import.meta.url), 'utf8');
const entry = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('独立悬浮面板、注入预览与设置入口都存在于模板', () => {
    for (const id of [
        'emotion-system-floating-panel', 'emotion-system-panel-page', 'emotion-system-injection-page',
        'emotion-system-character-tabs', 'emotion-system-pad-list', 'emotion-system-load-list',
        'emotion-system-emotion-list', 'emotion-system-event-list', 'emotion-system-injection-text',
        'emotion-system-injection-details', 'emotion-system-npc-name', 'emotion-system-npc-profile',
    ]) assert.match(panel, new RegExp(`id="${id}"`));
    for (const id of [
        'emotion-system-open-panel', 'emotion-system-api-endpoint', 'emotion-system-api-model',
        'emotion-system-api-key', 'emotion-system-remember-key', 'emotion-system-test-api',
    ]) assert.match(settings, new RegExp(`id="${id}"`));
    assert.match(panel, /全部 26 条/);
    assert.match(entry, /extensionsMenu/);
    assert.match(entry, /emotion-system-wand-button/);
});

test('悬浮面板和设置模板没有重复 ID，设置字段都有默认值', () => {
    const ids = [...`${settings}\n${panel}`.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
    assert.equal(new Set(ids).size, ids.length);
    const fields = [...settings.matchAll(/data-setting="([^"]+)"/g)].map((match) => match[1]);
    for (const field of fields) assert.ok(Object.hasOwn(DEFAULT_SETTINGS, field), `未注册设置：${field}`);
    for (const field of ['enabled', 'injectionEnabled', 'trackNarrativeNpcs', 'maxInjectedCharacters', 'maxInjectedEmotions']) {
        assert.ok(fields.includes(field), `缺少设置字段：${field}`);
    }
});

test('API Key 使用密码框且不走普通设置自动持久化', () => {
    assert.match(settings, /id="emotion-system-api-key" type="password"/);
    assert.doesNotMatch(settings, /data-setting="apiKey"/);
    assert.doesNotMatch(renderer, /innerHTML/);
});

test('面板支持打开关闭、拖动和明确时间标签', () => {
    assert.match(renderer, /function open\(\)/);
    assert.match(renderer, /function close\(\)/);
    assert.match(renderer, /setPointerCapture/);
    assert.match(renderer, /现实结算：/);
    assert.match(renderer, /剧情推进：/);
    assert.match(renderer, /预览，不会发送给主模型/);
});

test('发布版本一致且保留在线更新声明', () => {
    assert.equal(manifest.version, '0.1.2');
    assert.equal(pkg.version, '0.1.2');
    assert.equal(manifest.auto_update, true);
    assert.equal(manifest.homePage, 'https://github.com/Cherie1227/SillyTavern-EmotionSystem');
});
