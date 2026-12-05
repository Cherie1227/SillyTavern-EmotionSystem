import assert from 'node:assert/strict';
import test from 'node:test';
import { p } from '../src/domain/params/index.js';
import { PERSONALITY_LABELS } from '../src/domain/personality-labels.js';
import { INITIAL_REALTIME_STATE, reduceRealtimeTurn, RESTING_HEART_RATE } from '../src/domain/realtime/index.js';
import { JUDGEMENT_SECTION_LABELS, renderJudgementCards } from '../src/panel/judgement-cards.js';

function testContainer() {
    const document = {
        createElement(tagName) {
            return {
                tagName, ownerDocument: document, className: '', children: [], textContent: '',
                append(...children) { this.children.push(...children); },
                replaceChildren(...children) { this.children = children; },
                set innerHTML(_) { assert.fail('判定结果必须用文本节点渲染'); },
            };
        },
    };
    return document.createElement('div');
}

function descendants(node) {
    return [node, ...node.children.flatMap(descendants)];
}

function textOf(node) {
    return descendants(node).map(child => child.textContent).join('\n');
}

function displayedMetrics(node) {
    return Object.fromEntries(descendants(node).filter(child => child.tagName === 'dl')
        .flatMap(({ children }) => children.map(({ children: [label, value, source] }) =>
            [label.textContent, { value: value.textContent, source: source?.textContent }])));
}

test('可读人格维度名称覆盖全部现行判定码位', () => {
    assert.deepEqual(Object.keys(PERSONALITY_LABELS).sort(), Object.keys(p('P-PER-01')).sort());
    assert.equal(PERSONALITY_LABELS['17'], '条理');
    assert.equal(PERSONALITY_LABELS['30'], undefined);
});

test('五区结果按角色展示，试算数值和已校验的判定观察分开', () => {
    const container = testContainer();
    const roles = [{ characterId: 'actor', name: '角色甲', modules: ['emotion', 'desire', 'state', 'relationship', 'personality'] }];
    const targetId = 'persona:target.png';
    const quote = '“你来了。”她笑了。<img src=x onerror=alert(1)>';
    const observations = {
        emotion: { characters: [{ characterId: 'actor', roots: [{
            rootId: 'joy',
            stimulus: [{ sourceId: '见到朋友', strength: 25, quote, targetId }],
        }] }] },
        desire: { characters: [{ characterId: 'actor', desires: [{
            rootCategory: 'giveTake', polarity: 1, target: targetId, response: 'acted', quote: '她递过礼物。',
        }] }] },
        state: { characters: [{ characterId: 'actor', pad: { p: '偏高', quote } }] },
        relationship: { characters: [{ characterId: 'actor', targetId, effects: [{
            field: 'attachment', direction: 1, strength: 35, matter: '主动赴约', quote,
        }] }] },
        personality: { characters: [{ characterId: 'actor', observations: [{
            code: '17', direction: 1, contextId: '给朋友准备礼物', quote,
        }] }] },
    };
    const calculation = { baseline: 'initial', characters: [{
        characterId: 'actor',
        emotion: { roots: { joy: { value: 36.25 } } },
        realtime: { pad: { p: 40, a: 0, d: 0 }, motion: 0, load: { stress: 0, fatigue: 0 } },
    }] };
    renderJudgementCards(container, {
        participants: roles, observations, calculation, currentUserId: targetId, currentUserName: '用户乙',
    });

    const card = container.children[0];
    assert.equal(card.className, 'emov2-result-card');
    assert.equal(card.children[0].textContent, '角色甲');
    assert.deepEqual(card.children.slice(1).map(section => section.children[0].textContent),
        roles[0].modules.map(key => JUDGEMENT_SECTION_LABELS[key]));
    const metrics = displayedMetrics(card);
    assert.deepEqual(metrics.喜悦, { value: '36.25', source: undefined });
    assert.deepEqual(metrics.愉悦度, { value: '40', source: undefined });
    assert.deepEqual(metrics.唤醒度, { value: '0', source: undefined });
    assert.deepEqual(metrics.运动强度, { value: '0', source: undefined });
    assert.deepEqual(metrics.静息心率, { value: '72 次/分', source: undefined });
    assert.deepEqual(metrics.剩余精力, { value: '100', source: undefined });
    assert.equal(metrics.呼吸.value, '待校准');
    const summary = textOf(card);
    assert.match(summary, /给予 · 对象 用户乙 · 已行动/u);
    assert.match(summary, /对用户乙：依恋上升倾向 · 观察强度 35/u);
    assert.match(summary, /条理 · 正向观察 · 给朋友准备礼物/u);
    assert.doesNotMatch(summary, /persona:|初始值|本轮未观察/u);
    assert.ok(descendants(card).some(node => node.tagName === 'li' && node.textContent === quote));
    assert.ok(!descendants(card).some(node => node.tagName === 'img'));
});

test('请求范围和校验失败控制展示，显式观察为零依然显示', () => {
    const container = testContainer();
    renderJudgementCards(container, {
        participants: [{ characterId: 'actor', name: '角色乙', modules: ['emotion', 'state', 'personality'] }],
        observations: {
            state: { characters: [{ characterId: 'actor', motion: '无', motionEvidence: { quote: '坐着休息' } }] },
            emotion: { characters: [{ characterId: 'actor', roots: [{
                rootId: 'fear', stimulus: [{ sourceId: '该区失败', strength: 90, quote: '应被隐藏' }],
            }] }] },
            relationship: { characters: [{ characterId: 'actor', targetId: 'user', effects: [] }] },
        },
        calculation: { characters: [{
            characterId: 'actor', realtime: { motion: 0 }, emotion: { roots: { fear: { value: 80 } } },
        }] },
        failedSections: ['emotion'],
    });
    const summary = textOf(container);
    assert.match(summary, /情绪\n该区未通过校验。/u);
    assert.match(summary, /运动强度\n0/u);
    assert.deepEqual(displayedMetrics(container).运动强度, { value: '0', source: undefined });
    assert.match(summary, /人格\n本轮没有可显示的观察。/u);
    assert.doesNotMatch(summary, /关系|欲望|作者账本|恐惧|80|应被隐藏/u);
    renderJudgementCards(container);
    assert.equal(container.children.length, 0);
});

test('疲劳经过试算后的剩余精力和缺项默认数值直接显示', () => {
    const container = testContainer();
    const observation = { characterId: 'actor', fatigueDelta: { amount: 28, cause: '一直站着', quote: '站得腿酸。' } };
    assert.equal(RESTING_HEART_RATE, 72);
    assert.deepEqual(INITIAL_REALTIME_STATE, {
        pad: { p: 0, a: 0, d: 0 }, motion: 0, load: { stress: 0, fatigue: 0 },
    });
    renderJudgementCards(container, {
        participants: [{ characterId: 'actor', name: '角色甲', modules: ['state'] }],
        observations: { state: { characters: [observation] } },
        calculation: { characters: [{ characterId: 'actor', realtime: reduceRealtimeTurn(undefined, { observation }) }] },
    });
    const metrics = displayedMetrics(container);
    assert.deepEqual(metrics.疲劳, { value: '28', source: undefined });
    assert.deepEqual(metrics.剩余精力, { value: '72', source: undefined });
    assert.deepEqual(metrics.压力, { value: '0', source: undefined });
    assert.deepEqual(metrics.面色, { value: '待接入', source: undefined });
    assert.deepEqual(metrics.指尖温度, { value: '待接入', source: undefined });
});
