import assert from 'node:assert/strict';
import test from 'node:test';
import { characterNodes } from '../../src/domain/injection/characters.js';
import { MODULE_KEY, readSettings, turnSettingsSnapshot, writeSettings } from '../../src/settings.js';

test('旧配置沿用注入默认值，手动设置的零值和更高上限可持久化并进入楼层快照', () => {
    const defaults = { desireTopN: 2, injectionTotalChars: 1200, injectionRoleChars: 400,
        injectionGuideChars: 1300, injectionAuthorGameChars: 200 };
    const host = { [MODULE_KEY]: { desireTopN: 3 } };
    assert.equal(readSettings(host).desireTopN, 3);
    for (const value of [0, 6, 2500, Number.MAX_SAFE_INTEGER, -1, 1.4, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
        const patch = Object.fromEntries(Object.keys(defaults).map(key => [key, value]));
        writeSettings(host, patch);
        const stored = readSettings(JSON.parse(JSON.stringify(host)));
        const snapshot = turnSettingsSnapshot(stored);
        for (const [key, fallback] of Object.entries(defaults)) {
            const expected = Number.isSafeInteger(value) && value >= 0 ? value : fallback;
            assert.equal(stored[key], expected, key);
            assert.equal(snapshot[key], expected, key);
        }
    }
});

test('普通欲望可选零条或超过三条，仍保留必须决定项和单独的背景槽', () => {
    const desires = ['读书', '练字', '跑步', '画画', '散步', '看展'].map((type, i) => ({
        id: type, type, lifecycle: 'active', drive: 75 - i, urgency: 50 - i,
    }));
    const projections = desires.map(row => ({ id: row.id, window: 'scene', rankScore: row.urgency, impulse: 0 }));
    const read = settings => characterNodes({
        character: { characterId: '甲', desire: { desires }, desireProjections: projections },
        settings, modules: ['desire'], names: new Map(), refs: new Set(),
    }).map(row => row.id);
    const ids = desires.map(row => row.id);
    assert.deepEqual(read({}), ids.slice(0, 2));
    assert.deepEqual(read({ desireTopN: 0 }), []);
    assert.deepEqual(read({ desireTopN: 5 }), ids.slice(0, 5));
    assert.deepEqual(read({ desireTopN: 1000 }), ids);
    projections[1] = { ...projections[1], window: 'forced', impulse: 100 };
    projections[5] = { ...projections[5], window: 'background' };
    assert.deepEqual(read({ desireTopN: 0 }), [ids[1], ids[5]]);
});
