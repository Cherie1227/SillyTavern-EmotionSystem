import assert from 'node:assert/strict';
import test from 'node:test';
import { collectAuthorLedgerSources } from '../src/platform/author-ledger.js';

const stageRule = {
    id: 10, enabled: true, comment: '对{{user}}的关系发展阶段',
    content: '【阶段一：陌生】\n【阶段二：熟悉】\n【阶段三：和解】\n【阶段四：重逢】',
};
const cell = (key, value) => `<label class="field-name">${key}</label><output class="field-value">${value}</output>`;
const statusTemplate = {
    id: 20, enabled: true, comment: '作者状态',
    content: `<details class="role-status"><summary>状态</summary>
    ${cell('当前阶段', '[填充当前阶段]（初始阶段为陌生，按剧情解锁）')}
    ${cell('攻略值', '[填写读数]%')}
    ${cell('当前剧本', '[填写阶段与标题]')}
    ${cell('信用点', '[填写数值]')}
    ${cell('{{user}}对徐秋的好感值', '[读玩家数值]%')}
    ${cell('好感值', '99%')}
    </details>`,
};
const card = (...entries) => ({ avatar: 'actor.png', data: { character_book: { entries } } });

test('reads ordered author rules and adjacent registered fields without taking template example values（R-X-10）', () => {
    const result = collectAuthorLedgerSources(card(stageRule, statusTemplate));
    assert.deepEqual(result.stages, ['陌生', '熟悉', '和解', '重逢']);
    assert.equal(result.initialStage, '陌生');
    assert.equal(result.templates.length, 1);
    assert.deepEqual(result.templates[0].fields, [
        { key: '当前阶段', kind: 'stage' }, { key: '攻略值', kind: 'number' },
    ]);
    assert.equal(result.templates[0].text, statusTemplate.content);
});

test('owner-bound linked and embedded books may mirror one another, disabled rules do not register（R-X-10）', () => {
    const linkedBooks = [{ name: '作者绑定', entries: {
        10: { ...stageRule, uid: 10 }, 20: { ...statusTemplate, uid: 20 },
        30: { ...stageRule, id: 30, disable: true, content: '【阶段一：假规则】' },
    } }];
    const result = collectAuthorLedgerSources(card(statusTemplate), { linkedBooks });
    assert.deepEqual(result.stages, ['陌生', '熟悉', '和解', '重逢']);
    assert.equal(result.templates.length, 1);
    assert.equal(result.templates[0].sourceId, JSON.stringify(['card', 'actor.png', '20']));
    assert.equal(collectAuthorLedgerSources(card({ ...statusTemplate, enabled: false })), null);
    assert.equal(collectAuthorLedgerSources({ data: {} }), null);
});

test('competing author tracks leave the stage unresolved while the independent numeric label stays usable（R-X-11）', () => {
    const conflicting = { ...stageRule, id: 30, content: '【阶段一：隔阂】\n【阶段二：对立】' };
    const result = collectAuthorLedgerSources(card(stageRule, statusTemplate, conflicting));
    assert.equal(result.stageConflict, true);
    assert.equal(result.stages, undefined);
    assert.equal(result.initialStage, undefined);
    assert.deepEqual(result.templates[0].fields, [{ key: '攻略值', kind: 'number' }]);
    assert.equal(collectAuthorLedgerSources(card({
        ...stageRule, content: '【阶段一：陌生】\n【阶段一：熟悉】',
    })).stageConflict, true);
    assert.equal(collectAuthorLedgerSources(card({
        ...stageRule, content: '【第一阶段：陌生】\n【第三阶段：和解】\n【第二阶段：熟悉】',
    })).stageConflict, true);
    assert.deepEqual(collectAuthorLedgerSources(card({
        ...stageRule, content: '【第一阶段：陌生】\n【第二阶段：熟悉】',
    })).stages, ['陌生', '熟悉']);
});

test('ordered stage definition is registered even if the card uses no status template（R-X-10）', () => {
    assert.deepEqual(collectAuthorLedgerSources(card({
        ...stageRule, comment: '与玩家的四阶段感情与亲密进阶',
        content: '【任务期 → 动摇期】的转换条件\n【任务期】\n【动摇期】\n【谋划期】\n【确定期】',
    })), {
        characterId: 'actor.png', templates: [], stages: ['任务期', '动摇期', '谋划期', '确定期'],
        stageSources: [JSON.stringify(['card','actor.png','10'])],
    });
    assert.equal(collectAuthorLedgerSources(card({ ...stageRule, comment: '通用任务步骤' })), null);
});

test('a number mentioned in free prose or an isolated fragment does not register an author readout（R-X-12）', () => {
    const looseFields = { ...statusTemplate, content: '攻略值 27%\n' + cell('攻略值', '[读取百分比]%') };
    assert.equal(collectAuthorLedgerSources(card(looseFields)), null);
});

test('a rule about a named NPC cannot become the current player stage（R-REL-01）', () => {
    const rule = { ...stageRule, comment: '和陆安的关系发展阶段', content: stageRule.content + '\n对玩家的态度见另一章节。' };
    const forOtherPlayer = collectAuthorLedgerSources(card(rule, statusTemplate), { currentUserName: '林澄' });
    assert.equal(forOtherPlayer.stages, undefined);
    assert.deepEqual(forOtherPlayer.templates[0].fields, [{ key: '攻略值', kind: 'number' }]);
    const forNamedPlayer = collectAuthorLedgerSources(card(rule, statusTemplate), { currentUserName: '陆安' });
    assert.deepEqual(forNamedPlayer.stages, ['陌生', '熟悉', '和解', '重逢']);
});

test('a conditional example cannot establish the author initial stage（R-X-11）', () => {
    const example = { ...statusTemplate, content: statusTemplate.content.replace('初始阶段为陌生', '例如初始阶段为陌生') };
    assert.equal(collectAuthorLedgerSources(card(stageRule, example)).initialStage, undefined);
});
