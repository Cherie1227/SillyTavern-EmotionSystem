import assert from 'node:assert/strict';
import test from 'node:test';
import { readRelationshipStatus } from '../src/judge/relationship-status.js';

const actor = 'actor.png';
function read(material, story = '', prior) {
    return readRelationshipStatus({
        currentUserId: 'persona:player.png', currentUserName: '林澄',
        roles: [{characterId: actor, name: '席云岑', modules: ['relationship'], materials: [material]}],
        knownTargets: [{characterId: 'other.png', name: '罗宁'}],
        current: story ? [{speakerId: actor, messageRef: 'm', text: story}] : [],
    },actor,prior);
}

test('卡内角色身份可按持有人绑定，配偶与旧有婚姻变更共用一条线', () => {
    const material = 'name: 席云岑\nidentity:\n  - 古钟修复师\n  - {{user}}的丈夫';
    const first = read(material);
    assert.deepEqual(first.states.map(s => [s.line,s.identity,s.cardTitle]), [['marriage','配偶','丈夫']]);
    assert.equal(first.states[0].quote,'- {{user}}的丈夫');
    assert.equal(first.states[0].source,'card');
    const separated = read(material,'席云岑与林澄开始分居了。',first);
    assert.deepEqual(separated.states.map(s => s.label), ['分居中']);
    assert.deepEqual(read(material,'席云岑与林澄已经离婚了。',separated).states.map(s => s.identity), ['前配偶']);
});

test('卡可以直接声明自定义称谓，婚约、原有恋爱身份和师徒各有其意', () => {
    assert.deepEqual(read('与{{user}}的关系称谓：昼夜双轨。').states.map(s=>s.identity),['昼夜双轨']);
    assert.deepEqual(read('与{{user}}的关系称谓：“掌星之印”。').states.map(s=>s.identity),['掌星之印']);
    assert.deepEqual(read('{{char}}和{{user}}互为潮汐见证者。').states.map(s=>s.identity),['潮汐见证者']);
    assert.deepEqual(read('身份：亲传剑士 / {{user}}的未婚夫').states.map(s=>[s.identity,s.label]),[['未婚夫','已订婚']]);
    assert.deepEqual(read('席云岑是{{user}}的前男友。').states.map(s=>s.identity),['前任']);
    assert.deepEqual(read('{{user}}是席云岑的妻子。').states.map(s=>s.identity),['配偶']);
    const packed = '{\n  "name": "席云岑",\n  "identity": [\n    "{{user}}的师尊（隐居山中）"\n  ]\n}';
    assert.deepEqual(read(packed).states.map(s=>s.identity),['师尊']);
});

test('同一份资料中的别人人设、物品、示例及尚未达成的身份都不能串入', () => {
    for (const material of [
        '姓名：罗宁\n身份：{{user}}的未婚夫。',
        '罗宁\n  生日：初冬\n  身份：{{user}}的丈夫',
        '姓名：罗宁\n与{{user}}的关系：夫妻。',
        '【罗宁】\n身份：{{user}}的丈夫。',
        '## 罗宁\n与{{user}}的关系：配偶。',
        '## 冉欢\n身份：{{user}}的丈夫。',
        '## 席云岑\n身份：领航师\n## 罗宁\n身份：{{user}}的丈夫。',
        '身份：{{user}}的手机。',
        '如果席云岑是{{user}}的丈夫就好了。',
        '席云岑是{{user}}的丈夫，但只是假扮。',
        '身份：{{user}}的朋友的丈夫。',
        '示例：\n  身份：{{user}}的妻子。',
        '示例：\n与{{user}}的关系：夫妻。',
        '例如：\n  与{{user}}的关系：配偶。',
        '与{{user}}的关系：每天一起喝茶。',
        '与{{user}}的关系：见面便吵架。',
        '{{user}}是席云岑的星潮见证人。',
        '身份：罗宁的妻子。',
        '席云岑曾经是{{user}}的前男友。',
        '“席云岑是{{user}}的丈夫。”',
        '"席云岑是{{user}}的丈夫。"',
    ]) assert.equal(read(material),null,material);
    const mixed = '姓名：席云岑\n身份：{{user}}的师尊\n姓名：罗宁\n身份：{{user}}的丈夫';
    assert.deepEqual(read(mixed).states.map(s => s.identity), ['师尊']);
    const repeated = '## 罗宁\n与{{user}}的关系：配偶。\n## 席云岑\n与{{user}}的关系：配偶。';
    assert.deepEqual(read(repeated).states.map(s => s.identity), ['配偶']);
});

test('角色卡给玩家占位符两侧留空格时，读取身份并保留作者原句', () => {
    for (const material of ['身份：{{user}} 的 丈夫。', '席云岑是 {{user}} 的丈夫。']) {
        const [state] = read(material).states;
        assert.equal(state.identity, '配偶');
        assert.equal(state.cardTitle, '丈夫');
        assert.equal(state.quote, material);
    }
    assert.equal(read('身份：{{user}} 的 姐姐的丈夫。'), null);
    assert.equal(read('罗宁是 {{user}} 的 丈夫。'), null);
});

test('英文资料段能标明未收录的第三人，只有选中人物的自述可作身份', () => {
    const stranger = '## 林秋\n  identity: {{user}} 的丈夫。';
    assert.equal(read(stranger), null);
    assert.equal(read('## 林秋\n\nidentity: {{user}}的丈夫。'), null);
    const card = stranger + '\n## 席云岑\nidentity: {{user}} 的师尊。';
    assert.deepEqual(read(card).states.map(state => state.identity), ['师尊']);
});

test('示例之后无需空行即可开始实名资料，示例本身不建立关系', () => {
    const example = '示例：\n  身份：{{user}}的未婚夫';
    assert.equal(read(example), null);
    const card = example + '\n姓名：席云岑\n身份：{{user}}的丈夫';
    assert.deepEqual(read(card).states.map(state => state.identity), ['配偶']);
    const unindented = '示例：\n与{{user}}的关系：恋人。';
    assert.equal(read(unindented), null);
    assert.deepEqual(read(unindented + '\n## 席云岑\n与{{user}}的关系：配偶。').states.map(state => state.identity), ['配偶']);
});
