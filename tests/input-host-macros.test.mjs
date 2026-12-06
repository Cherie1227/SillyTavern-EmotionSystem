import test from 'node:test';
import assert from 'node:assert/strict';
import { readHostVariableMacro } from '../src/input/host-macros.js';

test('面板专规 §4.4｜读宏只走对应的宿主变量读取接口（面板 §4.4 宏，自包含用例 R-TST-05）', () => {
    const local = new Map([['zero', 0], ['empty', ''], ['raw', '{{setglobalvar::a::b}}']]);
    const global = new Map([['score', 2]]);
    const host = { variables: { local, global }, substituteParams: () => assert.fail('通用宏引擎不应触发') };
    assert.equal(readHostVariableMacro(host, '{{getvar::zero}}'), '0');
    assert.equal(readHostVariableMacro(host, '{{getvar::empty}}'), '');
    assert.equal(readHostVariableMacro(host, '{{getglobalvar::score}}'), '2');
    assert.equal(readHostVariableMacro(host, '{{getvar::raw}}'), '{{setglobalvar::a::b}}');
    assert.equal(readHostVariableMacro(host, '{{getvar::missing}}'), undefined);
    assert.equal(readHostVariableMacro(host, '{{getvar::{{getvar::name}}}}'), undefined);
    assert.equal(readHostVariableMacro(host, '{{getvar::{{setvar::name::score}}}}'), undefined);
    assert.equal(readHostVariableMacro(host, '{{setvar::name::x}}'), undefined);
});
