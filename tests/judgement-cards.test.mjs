import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateJudgementPreview } from '../src/domain/judgement-preview.js';
import { p } from '../src/domain/params/index.js';
import { PERSONALITY_LABELS } from '../src/domain/personality-labels.js';
import { INITIAL_REALTIME_STATE, reduceRealtimeTurn, RESTING_HEART_RATE } from '../src/domain/realtime/index.js';
import { parseJudgeResponse } from '../src/judge/response.js';
import { JUDGEMENT_SECTION_LABELS, renderJudgementCards } from '../src/panel/judgement-cards.js';
import { projectTurnCalculation } from '../src/domain/judgement-preview.js';

test('独立条件人格在已保存的判定记录保留范围、读数和原句', () => {
    const material = '对陶艺之外的课程缺乏耐心';
    const frame = { roles:[{ characterId:'actor', name:'乔宁', modules:['personality'], materials:[material] }],
        currentUserId:'player', initializePersonality:true, current:[{ messageRef:'m', text:'他翻开课表。' }] };
    const anchors = [{ code:'16', stability:'general', scope:'conditional', materialIndex:0, quote:material,
        level:-3, contextId:'陶艺之外的课程' }];
    const { sections } = parseJudgeResponse(JSON.stringify({ personality:{ characters:[{ characterId:'actor', anchors }] } }), frame);
    const { calculation } = calculateJudgementPreview({ frame, timing:{}, sections });
    for (const observations of [sections, {}]) {
        const container = testContainer();
        renderJudgementCards(container, { participants:frame.roles, currentUserId:'player', observations, calculation });
        const metrics = displayedMetrics(container);
        assert.equal(metrics['耐心 · 陶艺之外的课程'].value,'26');
        assert.equal(metrics.耐心.value,'58');
        assert.ok(textOf(container).includes(material));
    }
});

test('已保存的数值在失败或无新观察时仍可回看，失败的原文不会出现', () => {
    const participants = [{ characterId: 'actor', modules: ['emotion', 'relationship', 'personality'] }];
    const state = { currentUserId: 'player', characters: { actor: { relationship: {
        targetId: 'player', fields: { trust: -16 }, changes: [],
    } } } };
    const container = testContainer();
    renderJudgementCards(container, { participants, currentUserId: 'player',
        calculation: projectTurnCalculation(state, 'committed', participants),
        failedSections: ['relationship', 'personality', 'emotion'],
        observations: { relationship: { characters: [{ characterId: 'actor', targetId: 'player',
            effects: [{ field: 'trust', quote: '校验失败的原文' }] }] } } });
    const metrics = displayedMetrics(container);
    assert.equal(metrics.信任.value, '-16');
    assert.equal(metrics.嫉妒.value, '0');
    assert.equal(metrics.自我暴露意愿.value, '50');
    assert.doesNotMatch(textOf(container), /校验失败的原文/u);
});

test('作者读取关闭仍显示已判定的通用阶段，打开后尊重卡定义', () => {
    const calculation = { characters: [{ characterId: 'actor',
        relationship: { targetId: 'player', stage: 2, fields: { liking: 26, respect: -14 }, changes: [] } }] };
    for (const [enabled, expected] of [[false, '熟识'], [true, '作者阶段待确认']]) {
        const container = testContainer();
        renderJudgementCards(container, { participants: [{ characterId: 'actor', modules: ['relationship'] }],
            currentUserId: 'player', currentUserName: '乙', calculation,
            relationshipStatuses: [{ characterId: 'actor', authorDefinesStage: true, authorEnabled: enabled }] });
        assert.ok(textOf(container).includes('对乙 · ' + expected));
        assert.equal(displayedMetrics(container).好感.value, '26');
        assert.equal(displayedMetrics(container).尊重.value, '-14');
    }
});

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

test('可读人格维度名称覆盖全部现行判定码位（R-PER-01）', () => {
    assert.deepEqual(Object.keys(PERSONALITY_LABELS).sort(), Object.keys(p('P-PER-01')).sort());
    assert.equal(PERSONALITY_LABELS['17'], '条理');
    assert.equal(PERSONALITY_LABELS['30'], undefined);
});

test('五区结果按角色展示，试算数值和已校验的判定观察分开（R-X-20）', () => {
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
        state: { characters: [{ characterId: 'actor', pad: {
            p: 37, evidenceByAxis: { p: { messageRef: 'floor-ref', quote } },
        } }] },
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
        realtime: { pad: { p: 37, a: 0, d: 0 }, motion: 0, load: { stress: 0, fatigue: 0 } },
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
    assert.deepEqual(metrics.愉悦度, { value: '37', source: undefined });
    assert.deepEqual(metrics.唤醒度, { value: '0', source: undefined });
    assert.deepEqual(metrics.运动强度, { value: '0', source: undefined });
    assert.deepEqual(metrics.心率, { value: '72 次/分', source: undefined });
    assert.deepEqual(metrics.剩余精力, { value: '100', source: undefined });
    assert.equal(metrics.呼吸.value, '17 次/分');
    const summary = textOf(card);
    assert.match(summary, /给予 · 对象 用户乙 · 已行动/u);
    assert.match(summary, /对用户乙：依恋上升倾向 · 观察强度 35/u);
    assert.match(summary, /条理 · 正向观察 · 给朋友准备礼物/u);
    assert.doesNotMatch(summary, /persona:|初始值|本轮未观察/u);
    assert.ok(descendants(card).some(node => node.tagName === 'li' && node.textContent === quote));
    assert.ok(!descendants(card).some(node => node.tagName === 'img'));
});

test('请求范围和校验失败控制展示，显式观察为零依然显示（R-CALL-06）', () => {
    const container = testContainer();
    renderJudgementCards(container, {
        participants: [{ characterId: 'actor', name: '角色乙', modules: ['emotion', 'state', 'personality'] }],
        observations: {
            state: { characters: [{ characterId: 'actor', motion: 0, motionEvidence: { messageRef: 'floor-ref', quote: '坐着休息' } }] },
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

test('疲劳经过试算后的剩余精力和缺项默认数值直接显示（v2 §5.5 实时状态，自包含用例 R-TST-05）', () => {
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
    assert.deepEqual(metrics.面色, { value: '如常', source: undefined });
    assert.deepEqual(metrics.指尖温度, { value: '如常', source: undefined });
});

test('新 PAD 和运动经解码试算后保留非档位中点和零值，原文可以按轴核对（v2 §5.5 实时状态，自包含用例 R-TST-05）', () => {
    const container = testContainer();
    const participants = [{ characterId: 'actor', name: '角色甲', modules: ['state'] }];
    const quotes = {
        p: { messageRef: 'm', quote: '她嘴角抬了一下。' },
        a: { messageRef: 'm', quote: '门口一响，她便抬起了头。' },
        d: { messageRef: 'm', quote: '场面还没有完全在她掌控之中。' },
    };
    const motionQuote = { messageRef: 'm', quote: '她坐在椅子上一动不动。' };
    const frame = { roles: participants, current: [{ messageRef: 'm',
        text: [...Object.values(quotes), motionQuote].map(item => item.quote).join('\n') }] };
    const pad = { p: { value: 7, ...quotes.p }, a: { value: 13, ...quotes.a }, d: { value: -17, ...quotes.d } };
    const response = JSON.stringify({ state: { characters: [{
        characterId: 'actor', pad, motion: 0, motionEvidence: motionQuote,
    }] } });
    const { sections, diagnostics } = parseJudgeResponse(response, frame);
    assert.deepEqual(diagnostics, []);
    const { calculation } = calculateJudgementPreview({ frame, timing: {}, sections });
    renderJudgementCards(container, { participants, observations: sections, calculation });

    const metrics = displayedMetrics(container);
    const text = textOf(container);
    for (const [axis, label, value, band] of [
        ['p', '愉悦度', 7, '愉悦（轻微）'],
        ['a', '唤醒度', 13, '高唤醒（轻微）'],
        ['d', '掌控感', -17, '掌控感低（轻微）'],
    ]) {
        assert.equal(metrics[label].value, String(value));
        assert.ok(text.includes(`${label} · ${band}`));
        assert.ok(text.includes(`${label} · ${quotes[axis].quote}`));
    }
    assert.equal(metrics.运动强度.value, '0');
    assert.ok(text.includes('运动强度 · 静止'));
    assert.ok(text.includes(motionQuote.quote));
    assert.doesNotMatch(text, /待试算|undefined/u);
});

test('无本轮观察的角色继续显示已结算的六项状态和剩余精力；心率因子可核对（v2 §5.5 实时状态，自包含用例 R-TST-05）', () => {
    const container = testContainer();
    const before = { pad: { p: -23, a: 18, d: 3 }, motion: 90, load: { stress: 24, fatigue: 37 } };
    const realtime = reduceRealtimeTurn(before, { deltaMinutes: 0 });
    renderJudgementCards(container, { participants: [{ characterId: 'actor', name: '角色甲', modules: ['state'] }],
        observations: {}, calculation: { baseline: 'committed', characters: [{ characterId: 'actor', realtime }] } });
    const metrics = displayedMetrics(container);
    for (const [label, value] of Object.entries({ 愉悦度: '-23', 唤醒度: '18', 掌控感: '3', 运动强度: '90',
        压力: '24', 疲劳: '37', 剩余精力: '63', 静息基线: '72', 唤醒影响: '+7.2', 运动影响: '+70', 压力影响: '+3.6' })) {
        assert.equal(metrics[label].value, value);
    }
    assert.doesNotMatch(textOf(container), /查看原文依据|压力变化观察|愉悦度 ·/u);
});

test('旧 PAD 档名和共用引句可照常显示，缺失轴无伪造标签或证据（v2 §5.5 实时状态，自包含用例 R-TST-05）', () => {
    const container = testContainer();
    const quote = '她惬意地靠在窗边。';
    const row = { characterId: 'actor', pad: { p: '偏高', a: '中等', quote } };
    const participants = [{ characterId: 'actor', name: '角色甲', modules: ['state'] }];
    const observations = { state: { characters: [row] } };
    renderJudgementCards(container, { participants, observations });
    let metrics = displayedMetrics(container);
    let text = textOf(container);
    assert.equal(metrics.愉悦度.value, '40');
    assert.equal(metrics.掌控感.value, '0');
    assert.match(text, /愉悦度 · 偏高/u);
    assert.match(text, /唤醒度 · 中等/u);
    assert.doesNotMatch(text, /掌控感 ·/u);
    assert.equal(text.split(quote).length - 1, 1);

    const realtime = reduceRealtimeTurn(undefined, { observation: row });
    renderJudgementCards(container, { participants, observations,
        calculation: { characters: [{ characterId: 'actor', realtime }] } });
    metrics = displayedMetrics(container);
    text = textOf(container);
    assert.equal(metrics.愉悦度.value, '40');
    assert.match(text, /愉悦度 · 偏高/u);
});
