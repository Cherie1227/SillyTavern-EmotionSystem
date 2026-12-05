import assert from 'node:assert/strict';
import test from 'node:test';
import { filterJudgeText } from '../src/input/filter.js';
import { readAuthorStatus } from '../src/judge/author-status.js';

const characterId = 'actor';
const player = 'persona:current';
const classes = { heading: 'author-status', title: 'author-title', label: 'author-label', value: 'author-value' };
const cell = (key, value) => `<div><span class="${classes.label}">${key}</span><span class="${classes.value}">${value}</span></div>`;
const panel = (title, cells) => `<details class="${classes.heading}"><summary class="${classes.title}">${title}</summary>${cells.join('')}</details>`;
const stage = '【阶段三：拉扯】（保持阶段三｜累积真实相处进度：第4天/30天）';
const played = panel('小程的进度', [cell('当前阶段', stage), cell('攻略值', '27%'), cell('资源值', '99')]);
const data = `正文有一处说攻略值99%。${played}${panel('表演标题', [cell('攻略值', '0%')])}`;
const source = {
    characterId, stages: ['陌生', '裂缝', '拉扯', '倒退', '真爱'],
    templates: [{ sourceId: 'card/status', text: panel('{{user}}的进度',
        [cell('当前阶段', '[填写阶段]'), cell('攻略值', '[累计数值]%'), cell('资源值', '[资源]')]),
        fields: [{ key: '当前阶段', kind: 'stage' }, { key: '攻略值', kind: 'number' }] }],
};
const current = text => ({ messageRef: 'm', speakerId: characterId, isUser: false, text });
const frame = {
    currentUserId: player, currentUserName: '小程', roles: [{ characterId, name: '小叶' }],
    current: [current(filterJudgeText(data).text)],
};
const read = (activeText, overrides = {}, sources = [source]) => readAuthorStatus({
    ...frame, current: [current(filterJudgeText(activeText).text)], ...overrides,
}, { sources, activeText });

test('reads current stage, author score and labeled progress from the registered markup', () => {
    const [status] = read(data);
    assert.deepEqual([status.characterId, status.stageName, status.stageNumber], [characterId, '拉扯', 3]);
    assert.deepEqual(status.readings.map(({ key, rawText, stageName }) => [key, rawText ?? stageName]), [
        ['当前阶段', '拉扯'], ['累积真实相处进度', '第4天/30天'], ['攻略值', '27%'],
    ]);
    for (const item of status.readings) {
        assert.ok(frame.current[0].text.includes(item.quote));
        assert.equal(item.sourceId, 'card/status');
        assert.equal(item.messageRef, 'm');
        assert.match(item.evidenceId, /^[a-f\d]{64}$/u);
    }
});

test('only the active authorized role can supply a status panel for this persona', () => {
    assert.deepEqual(read(data, { currentUserName: '另一位玩家' }), []);
    assert.deepEqual(read(data, { roles: [] }), []);
    assert.deepEqual(read(data, { current: [{ ...frame.current[0], speakerId: 'other' }] }), []);
    assert.deepEqual(read(data, { current: [{ ...frame.current[0], isUser: true }] }), []);
    assert.deepEqual(read(data, {}, [{ ...source, characterId: 'other' }]), []);
    assert.deepEqual(readAuthorStatus(frame, { activeText: data }), []);
    assert.deepEqual(readAuthorStatus(frame, { sources: [source], activeText: frame.current[0].text }), []);
});

test('filtered-out boards, template examples and lookalike panel headings cannot produce author readings', () => {
    const filtered = filterJudgeText(data, { preprocessRules: [{ mode: 'exclude', format: 'tag', pattern: 'details' }] });
    assert.deepEqual(readAuthorStatus({ ...frame, current: [current(filtered.text)] }, {
        sources: [source], activeText: filtered.text + '\n攻略值 27%',
    }), []);
    assert.deepEqual(read(panel('小程的进度', [cell('当前阶段', '[填写阶段]'), cell('攻略值', '[累计数值]%')])), []);
    assert.deepEqual(read(played.replace('小程的进度', '另一条关系')), []);
    assert.deepEqual(read(played.replaceAll(classes.heading, 'unregistered')), []);
});

test('a status template reproduced inside a quoted or example block is not a live author readout', () => {
    const fence = '\`\`\`';
    for (const markup of [
        '<blockquote><blockquote>玩家引用</blockquote>' + played + '</blockquote>',
        '<pre><code>' + played + '</code></pre>',
        '> ' + played,
        fence + 'html\n' + played + '\n' + fence,
    ]) assert.deepEqual(read(markup), []);
    assert.equal(read(fence + 'html\n示例\n' + fence + '\n' + data)[0].stageName, '拉扯');
});

test('an ambiguous field or mismatched stage does not suppress an independent verified field', () => {
    const repeated = panel('小程的进度', [cell('当前阶段', stage), cell('攻略值', '27%'), cell('攻略值', '63%')]);
    const [ambiguous] = read(repeated);
    assert.equal(ambiguous.stageName, '拉扯');
    assert.ok(!ambiguous.readings.some(row => row.key === '攻略值'));
    const [badStage] = read(played.replace('阶段三：拉扯', '阶段二：拉扯'));
    assert.equal(badStage.stageName, undefined);
    assert.deepEqual(badStage.readings.map(row => row.rawText), ['27%']);
    assert.deepEqual(read(played + played), []);
});
