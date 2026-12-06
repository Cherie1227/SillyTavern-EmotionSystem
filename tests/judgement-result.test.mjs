import assert from 'node:assert/strict';
import test from 'node:test';
import { runJudgement } from '../src/judge/run.js';
import { bindJudgementResult } from '../src/panel/judgement-result.js';

function panelFixture() {
    const doc = {
        createElement(tag) {
            return {
                tag, ownerDocument: doc, dataset: {}, textContent: '', children: [],
                append(...items) { this.children.push(...items); },
                replaceChildren(...items) { this.children = items; },
                addEventListener() {},
            };
        },
    };
    const controls = new Map();
    const lookup = name => {
        if (!controls.has(name)) controls.set(name, doc.createElement('div'));
        return controls.get(name);
    };
    let selections = 0;
    const panel = bindJudgementResult({ ownerDocument: doc, querySelector: lookup }, {
        showResult: () => { selections++; },
    });
    return { panel, lookup, selections: () => selections };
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
    const { panel, lookup } = panelFixture();
    const result = await publishFrom(JSON.stringify({
        emotion: { characters: [{ characterId: 'actor', roots: [{ rootId: 'joy', stimulus: [
            { sourceId: '未发生的事件', strength: 80, messageRef: 'floor-ref', quote: '他忽然跳上舞台' },
            { sourceId: '另一条错误事件', strength: 90, messageRef: 'floor-ref', quote: '所有人突然欢呼' },
        ] }] }] },
        state: { characters: [{ characterId: 'actor', pad: {
            p: '偏高', messageRef: 'floor-ref', quote: '松了一口气',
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
    assert.doesNotMatch(lookup('#emov2_judge_observations').textContent, /舞台|欢呼/u);
});

test('手动重判失败或配置缺失保留已有成功结果，首次失败只显示可用本地资料（R-X-20）', async () => {
    const { panel, lookup } = panelFixture();
    const success = await publishFrom(JSON.stringify({ emotion: { characters: [] }, state: { characters: [] } }));
    const failed = await publishFrom('{');
    const local = { relationshipStatuses: [{ characterId: 'actor', authorEnabled: false }] };
    panel.publish(success, turn, { committed: true });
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
    assert.deepEqual(JSON.parse(lookup('#emov2_judge_observations').textContent).relationshipStatuses, local.relationshipStatuses);
    panel.publish(failed, turn);
    assert.equal(lookup('#emov2_judge_floor').textContent, '第 18 楼 · 判定未保存');
    assert.equal(lookup('#emov2_judge_raw').hidden, true);
    assert.equal(lookup('#emov2_judge_cards').children.length, 0);
});
