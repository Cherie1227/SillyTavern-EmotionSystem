import assert from 'node:assert/strict';
import test from 'node:test';
import { projectTurnCalculation } from '../src/domain/judgement-preview.js';
import { settleTurn } from '../src/domain/turn.js';
import { runJudgement } from '../src/judge/run.js';
import { bindJudgementResult } from '../src/panel/judgement-result.js';
import { bindPanelViews } from '../src/panel/surface.js';

function panelFixture(dialog) {
    let elementsCreated = 0;
    const doc = {
        createElement(tag) {
            elementsCreated++;
            return Object.assign(new EventTarget(), {
                tag, ownerDocument: doc, dataset: {}, textContent: '', children: [],
                append(...items) { this.children.push(...items); },
                replaceChildren(...items) { this.children = items; },
                setAttribute(name, value) { this[name] = value; },
                focus() { doc.activeElement = this; },
            });
        },
    };
    const controls = new Map();
    const lookup = name => {
        if (!controls.has(name)) controls.set(name, doc.createElement('div'));
        return controls.get(name);
    };
    let selections = 0;
    const root = { ownerDocument: doc, querySelector: lookup,
        closest(selector) {
            if (selector === '.emov2-dialog') return dialog;
            return selector === 'dialog:not([open])' && dialog?.open === false ? dialog : null;
        } };
    const views = dialog && bindPanelViews(root);
    const panel = bindJudgementResult(root, {
        showResult: () => { selections++; views?.showResult(); },
    });
    function setRawOpen(open) {
        const details = lookup('#emov2_judge_raw');
        details.open = open;
        details.dispatchEvent(new Event('toggle'));
    }
    return { panel, lookup, setRawOpen, selections: () => selections, doc, elementsCreated: () => elementsCreated };
}

const frame = {
    roles: [{ characterId: 'actor', name: '角色甲', modules: ['emotion', 'state'] }],
    current: [{ messageRef: 'floor-ref', speaker: '角色甲', text: '角色甲关掉机器，把修好的摇杆放回窗边的木桌上，松了一口气。' }],
};
const turn = { targetMessageIndex: 18, frame };
const publishFrom = content => runJudgement(frame, {
    trigger: 'manual',
    isCurrent: () => true,
    call: async () => ({ content, finishReason: 'stop' }),
});

test('正常结束但分区漏闭时页面显示 JSON 错误且无原始内容与旧角色卡（R-CALL-04）', async () => {
    const { panel, lookup, selections } = panelFixture();
    const partial = await publishFrom('{"emotion":{"characters":[],"state":{"characters":[]}}');
    lookup('#emov2_judge_cards').append('旧的计算');
    panel.clear();
    panel.publish(partial, turn);
    assert.equal(partial.status, 'failed');
    assert.match(lookup('#emov2_judge_outcome').textContent, /已收到模型回复，但 JSON 语法有误/u);
    assert.equal(lookup('#emov2_judge_cards').children.length, 0);
    assert.equal(lookup('#emov2_judge_raw').hidden, true);
    assert.equal(lookup('#emov2_judge_observations').textContent, '');
    assert.equal(selections(), 1);
});

test('有效区仍能显示，错引句只出现在折叠诊断中（R-CALL-06）', async () => {
    const { panel, lookup, setRawOpen } = panelFixture();
    const result = await publishFrom(JSON.stringify({
        emotion: { characters: [{ characterId: 'actor', roots: [{ rootId: 'joy', stimulus: [
            { sourceId: '未发生的事件', strength: 80, messageRef: 'floor-ref', quote: '他忽然跳上舞台' },
            { sourceId: '另一条错误事件', strength: 90, messageRef: 'floor-ref', quote: '所有人突然欢呼' },
        ] }] }] },
        state: { characters: [{ characterId: 'actor', pad: {
            p: { value: 19, messageRef: 'floor-ref', quote: '松了一口气' },
        } }] },
    }));
    panel.clear();
    panel.publish(result, turn);
    assert.equal(result.status, 'accepted');
    assert.equal(lookup('#emov2_judge_floor').textContent, '第 18 楼 · 试跑');
    assert.equal(lookup('#emov2_judge_cards').children.length, 1);
    const [item] = lookup('#emov2_judge_diagnostic_list').children;
    assert.match(item.textContent, /引句与本轮正文不匹配.*2 条/u);
    assert.equal(lookup('#emov2_judge_diagnostics').open, false);
    assert.equal(lookup('#emov2_judge_raw').open, false);
    setRawOpen(true);
    const { observations } = JSON.parse(lookup('#emov2_judge_observations').textContent);
    assert.equal(observations.state.characters[0].pad.p, 19);
    assert.doesNotMatch(lookup('#emov2_judge_observations').textContent, /舞台|欢呼/u);
});

test('手动重判失败或配置缺失保留已有成功结果，首次失败只显示可用本地资料（R-X-20）', async () => {
    const { panel, lookup, setRawOpen } = panelFixture();
    const success = await publishFrom(JSON.stringify({ emotion: { characters: [] }, state: { characters: [] } }));
    const failed = await publishFrom('{');
    const local = { relationshipStatuses: [{ characterId: 'actor', authorEnabled: false }] };
    panel.publish(success, turn, { committed: true });
    setRawOpen(true);
    const published = ['floor', 'outcome', 'observations'].map(name => lookup('#emov2_judge_' + name).textContent);
    const cards = lookup('#emov2_judge_cards').children;
    for (const result of [failed, { status: 'local-preview', reason: 'config', diagnostics: [] }]) {
        panel.publish(result, { ...turn, targetMessageIndex: 19 }, local);
        assert.deepEqual(['floor', 'outcome', 'observations'].map(name => lookup('#emov2_judge_' + name).textContent), published);
        assert.equal(lookup('#emov2_judge_cards').children, cards);
        assert.match(lookup('#emov2_judge_attempt').textContent, /第 19 楼重判未保存/u);
    }
    panel.clear();
    panel.publish(failed, turn, local);
    assert.equal(lookup('#emov2_judge_floor').textContent, '第 18 楼 · 本地关系资料');
    assert.match(lookup('#emov2_judge_outcome').textContent, /JSON 语法有误/u);
    setRawOpen(true);
    assert.deepEqual(JSON.parse(lookup('#emov2_judge_observations').textContent).relationshipStatuses, local.relationshipStatuses);
    panel.publish(failed, turn);
    assert.equal(lookup('#emov2_judge_floor').textContent, '第 18 楼 · 判定未保存');
    assert.equal(lookup('#emov2_judge_raw').hidden, true);
    assert.equal(lookup('#emov2_judge_cards').children.length, 0);
});

test('校验 JSON 收起时不格式化；展开只格式化最新成功结果，已打开时同步更新，清空会撤销待显示内容', async () => {
    const { panel, lookup, setRawOpen } = panelFixture();
    const result = await publishFrom(JSON.stringify({ emotion: { characters: [] }, state: { characters: [] } }));
    const formatted = [];
    function publish(mark) {
        const calculation = { characters: [], get sample() { formatted.push(mark); return mark; } };
        panel.publish(result, turn, { calculation });
    }
    const data = lookup('#emov2_judge_observations');
    panel.clear();
    publish(1);
    publish(2);
    panel.publish({ status: 'failed', reason: 'network', diagnostics: [] }, turn);
    assert.equal(data.textContent, '');
    assert.deepEqual(formatted, []);
    setRawOpen(true);
    assert.deepEqual(formatted, [2]);
    assert.equal(JSON.parse(data.textContent).calculation.sample, 2);
    setRawOpen(false);
    setRawOpen(true);
    assert.deepEqual(formatted, [2]);
    publish(3);
    assert.deepEqual(formatted, [2, 3]);
    assert.equal(JSON.parse(data.textContent).calculation.sample, 3);
    setRawOpen(false);
    publish(4);
    panel.clear();
    setRawOpen(true);
    assert.deepEqual(formatted, [2, 3]);
    assert.equal(data.textContent, '');
});

test('后台更新不创建判定卡；打开插件结果页只构建最新一份，重访保留折叠和焦点', async () => {
    const dialog = { open: false };
    const { panel, lookup, doc, elementsCreated } = panelFixture(dialog);
    const roles = ['甲', '乙', '丙'].map(name => ({ characterId: name, name,
        modules: ['emotion', 'desire', 'state', 'relationship', 'personality'] }));
    const sample = { ...frame, roles, currentUserId: 'user', relationshipInputVersion: 2 };
    const calculation = projectTurnCalculation(settleTurn(undefined, { frame: sample, sections: {}, timing: {} }), 'committed', roles);
    const success = { status: 'accepted', diagnostics: [], parsed: { sections: {}, failedSections: [] } };
    const failed = { status: 'failed', reason: 'network', diagnostics: [] };
    const cards = lookup('#emov2_judge_cards');
    const resultTab = lookup('#emov2_tab_result');
    const settingsTab = lookup('#emov2_tab_settings');
    const click = tab => tab.dispatchEvent(new Event('click'));
    function publish(name, navigate = false) {
        const renamed = [{ ...roles[0], name }, ...roles.slice(1)];
        panel.publish(success, { frame: { ...sample, roles: renamed } }, { calculation, navigate });
    }

    const start = elementsCreated();
    publish('甲的一楼');
    publish('甲的二楼', true);
    await Promise.resolve();
    assert.equal(elementsCreated(), start);
    assert.equal(cards.children.length, 0);

    click(resultTab);
    dialog.open = true;
    await Promise.resolve();
    assert.equal(cards.children.length, 3);
    assert.equal(cards.children[0].children[0].textContent, '甲的二楼');
    assert.ok(elementsCreated() - start > 500);
    const sameCards = cards.children;
    const folded = sameCards[0].children.flatMap(part => part.children).find(item => item.tag === 'details');
    folded.open = true;
    click(settingsTab);
    click(resultTab);
    await Promise.resolve();
    assert.equal(cards.children, sameCards);
    assert.equal(folded.open, true);

    publish('甲的三楼');
    assert.equal(cards.children[0].children[0].textContent, '甲的三楼');
    click(settingsTab);
    const beforeHidden = elementsCreated();
    publish('甲的四楼');
    assert.equal(elementsCreated(), beforeHidden);
    panel.publish(failed, { frame: sample, targetMessageIndex: 5 });
    await Promise.resolve();
    assert.equal(doc.activeElement, resultTab);
    assert.equal(cards.children[0].children[0].textContent, '甲的四楼');
    assert.match(lookup('#emov2_judge_attempt').textContent, /第 5 楼重判未保存/u);

    dialog.open = false;
    const beforeClose = elementsCreated();
    publish('甲的五楼');
    assert.equal(elementsCreated(), beforeClose);
    panel.clear();
    click(resultTab);
    dialog.open = true;
    await Promise.resolve();
    assert.equal(cards.children.length, 0);
});


test('单条人格历史复核显示实际通过数，回复失败不会宣称保存成功', async () => {
    const { panel, lookup } = panelFixture();
    const output = await publishFrom(JSON.stringify({ emotion: { characters: [{ characterId: 'actor', roots: [] }] } }));
    const info = { code: 'personality-history-fact-review', requested: 2, recovered: 1 };
    for (const [extra, expected] of [[{}, /共 2 项，通过 1 项/u], [{ reason:'invalid-response', recovered:0 }, /未从本次复核添加记录/u]]) {
        panel.clear();
        panel.publish({ ...output, diagnostics: [{...info,...extra}] }, turn);
        assert.match(lookup('#emov2_judge_diagnostic_list').children[0].textContent, expected);
    }
});

test('人格取证进度仅进原始记录，实际线索问题保留具体提示', async () => {
    const { panel, lookup, setRawOpen } = panelFixture();
    const result = await publishFrom(JSON.stringify({ emotion: { characters: [] }, state: { characters: [] } }));
    const progress = { code: 'personality-admission-progress', progress: [] };
    panel.publish({ ...result, diagnostics: [progress] }, turn);
    assert.equal(lookup('#emov2_judge_diagnostics').hidden, true);
    assert.equal(lookup('#emov2_judge_outcome').dataset.level, 'ok');
    setRawOpen(true);
    assert.deepEqual(JSON.parse(lookup('#emov2_judge_observations').textContent).diagnostics, [progress]);
    panel.publish({ ...result, diagnostics: [progress, { code: 'pending-personality-lead' }] }, turn);
    const items = lookup('#emov2_judge_diagnostic_list').children;
    assert.equal(items.length, 1);
    assert.match(items[0].textContent, /首轮只找到人格线索/u);
    assert.equal(lookup('#emov2_judge_outcome').dataset.level, 'warn');
});
