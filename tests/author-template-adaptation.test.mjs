import assert from 'node:assert/strict';
import test from 'node:test';
import { collectAuthorLedgerSources } from '../src/platform/author-ledger.js';
import { authorStatusPanels, authorValueSlot } from '../src/input/author-template.js';

const card = (entries, extra = {}) => ({ avatar: 'actor.png', data: { character_book: { entries }, ...extra } });
const entry = (id, comment, content) => ({ id, comment, content });
const collect = (entries, extra) => collectAuthorLedgerSources(card(entries, extra), { currentUserName: '小宁' });
const keys = result => result?.templates.flatMap(template => template.fields.map(field => field.key)) ?? [];

test('自定义角色标签可声明读数，旁边的生命值、日期和引用中的具体值不构成关系字段', () => {
    const template = [
        '<role-card>', '时间: {当前时间}', '心动值: {当前数值}/100', '潮汐刻度: {当前数值}/100', '</role-card>',
        '<task-status>', '生命值: {当前数值}/100', '地点: {当前场景}', '</task-status>',
        '示例：生命值为50，心动值曾经为4。',
    ].join('\n');
    const result = collect([entry(1, '状态栏', template), entry(2, '好感度规则', '  name: 潮汐刻度\n  range: 0–100')]);
    assert.deepEqual(keys(result), ['心动值', '潮汐刻度']);
    assert.deepEqual(authorValueSlot('{当前数值}/100'), { kind: 'number', denominator: 100 });
    assert.equal(authorValueSlot('{当前时间，如12月3日}'), null);
    assert.deepEqual(authorStatusPanels(template).filter(row => row.cells.length).map(row => row.title).slice(0, 2),
        ['role-card', 'task-status']);
});

test('主卡明确给玩家的关系面板支持任意作者名称、零分和阶段；带数值的正文不自动登记', () => {
    const description = '【与{{user}}的关系】\n月相仪（刻度）: {当前数值}\n航标: [当前阶段]\n气温: 20';
    const stage = entry(1, '与玩家的关系发展阶段', '第一阶段：雾起\n第二阶段：云开');
    const result = collect([stage], { description });
    assert.deepEqual(result.stages, ['雾起', '云开']);
    assert.deepEqual(keys(result), ['月相仪（刻度）', '航标']);
    assert.deepEqual(authorStatusPanels('【与小宁的关系】\n月相仪（刻度）: 0\n航标: 雾起', true)[0].cells[0],
        { key: '月相仪（刻度）', value: '0', shape: 'key-value', structured: true, plainText: '月相仪（刻度）: 0' });
});

test('同名关系字段在另一个人或反向面板中出现时，登记保留原有归属', () => {
    const content = '【与{{user}}的关系】\n潮声: {当前数值}\n\n【对陆安的关系】\n潮声: {当前数值}\n\n【小宁对角色的关系】\n潮声: {当前数值}';
    const result = collect([entry(1, '状态提示', content)]);
    assert.deepEqual(keys(result), ['潮声']);
    assert.deepEqual(result.templates[0].panelFields, [['潮声'], [], []]);
    const explicitOther = entry(2, '对陆安的关系', '<g-status>心动值: {读数}/100</g-status>');
    assert.equal(collect([explicitOther]), null);
    assert.equal(collect([entry(3, '角色生涯', '林安爱情: {数值}\n陈澄爱情: {数值}')]), null);
});

test('旧卡数值占位符和模板来源标识保留原状，便于重开已有存档', () => {
    const text = '<details class="score"><summary>状态</summary><b class="k">攻略值</b><output class="v">[角色的好感值]</output></details>';
    const result = collect([entry(5, '状态', text)]);
    assert.deepEqual(result.templates, [{ sourceId: JSON.stringify(['card', 'actor.png', '5']), text,
        fields: [{ key: '攻略值', kind: 'number' }] }]);
});
