import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settled } from 'node:timers/promises';
import { bindExtensionUpdate } from '../src/panel/extension-update.js';

function panel(updater) {
    const controls = Object.fromEntries(['version', 'check', 'install', 'reload', 'status']
        .map(name => [name, new EventTarget()]));
    let reloads = 0;
    const root = { querySelector: id => controls[id.replace('#emov2_update_', '')] };
    bindExtensionUpdate(root, { version: Promise.resolve('2.1.3'), updater, reload: () => { reloads++; } });
    return { controls, click: name => controls[name].dispatchEvent(new Event('click')), reloads: () => reloads };
}

test('the panel performs one installation on explicit clicks and only reloads when requested', async () => {
    let checks = 0;
    let installs = 0;
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const { controls, click, reloads } = panel({
        check() { checks++; return 'available'; },
        update() { installs++; return pending; },
    });
    assert.equal(controls.install.disabled, true);
    assert.equal(controls.reload.hidden, true);
    click('install');
    assert.equal(installs, 0);
    click('check');
    click('check');
    await settled();
    assert.equal(checks, 1);
    assert.equal(installs, 0);
    click('install');
    click('install');
    assert.equal(installs, 1);
    finish('updated');
    await settled();
    assert.equal(controls.check.disabled, true);
    assert.equal(controls.reload.hidden, false);
    assert.equal(controls.version.textContent, '当前版本 v2.1.3');
    assert.equal(reloads(), 0);
    click('reload');
    assert.equal(reloads(), 1);
});

test('a failed installation can retry and a failed recheck withdraws the previous install action', async () => {
    let reachable = true;
    const { controls, click } = panel({
        check() { if (!reachable) throw new Error('检测失败'); return 'available'; },
        update() { throw new Error('下载失败'); },
    });
    click('check');
    await settled();
    click('install');
    await settled();
    assert.equal(controls.status.textContent, '下载失败');
    assert.equal(controls.install.disabled, false);
    reachable = false;
    click('check');
    await settled();
    assert.equal(controls.status.textContent, '检测失败');
    assert.equal(controls.check.disabled, false);
    assert.equal(controls.install.disabled, true);
});
