import assert from 'node:assert/strict';
import test from 'node:test';
import { reduceAuthorRelationshipTurn } from '../../src/domain/author-relationship.js';
import { EPS } from '../../src/domain/primitives/index.js';
import { parseJudgeResponse } from '../../src/judge/response.js';

const characterId = 'xu.png';
const targetId = 'persona:lin';
const stages = [[0, 19], [20, 39], [40, 59], [60, 89], [90, 100]].map(([from, to], i) => ({
    name: '作者阶段' + i, from, to,
}));
const defaults = { characterId, targetId, key: '攻略值', stages, mapsTo: 'liking' };

function run(previous, entry, literal, id, options = {}) {
    const narrative = '许秋的' + entry.key + '：' + literal;
    const message = { messageRef: id, turnId: id, sceneId: '书店', speakerId: characterId, speaker: '许秋',
        isUser: false, text: narrative };
    const frame = { currentUserId: targetId, roles: [{ characterId, name: '许秋', modules: ['relationship'] }],
        current: [message], ledgerEntries: [entry] };
    const reading = { characterId, key: entry.key, [entry.kind === 'stage' ? 'stageName' : 'rawText']: literal,
        messageRef: id, quote: narrative };
    const parsed = parseJudgeResponse(JSON.stringify({ external: { ledgerReadings: [reading, reading] } }), frame);
    assert.deepEqual(parsed.diagnostics, []);
    return reduceAuthorRelationshipTurn(previous?.state, { ...frame, characterId, turnId: id, storyMinute: 300,
        ledgerReadings: parsed.sections.external.ledgerReadings, ...options });
}

test('T-X-12 mapped field changes have the author stage and exact source, with no baseline or retry event（R-X-12、R-X-13、R-REL-13）', () => {
    for (const [field, start, end, beforeBand, afterBand] of [
        ['liking', '52%', '80%', 2, 3], ['trust', '52%', '80%', 2, 3], ['attachment', '80%', '93%', 3, 4],
    ]) {
        const entry = { ...defaults, mapsTo: field };
        const baseline = run(undefined, entry, start, 'old');
        assert.deepEqual(baseline.changes, []);
        const moved = run(baseline, entry, end, 'new');
        assert.deepEqual(moved.mappedFields, [field]);
        assert.deepEqual(moved.diagnostics, []);
        assert.equal(moved.state.entries[0].value, parseInt(end));
        assert.equal(moved.fields[field], field === 'attachment' ? 93 : 60);
        assert.equal(moved.changes.length, 1);
        const [change] = moved.changes;
        assert.deepEqual([change.kind, change.field, change.characterId, change.targetId, change.beforeBand, change.afterBand],
            ['mapped', field, characterId, targetId, beforeBand, afterBand]);
        assert.deepEqual([change.turnId, change.minute, change.primary.messageRef, change.primary.quote, change.primary.sceneId],
            ['new', 300, 'new', '许秋的攻略值：' + end, '书店']);
        assert.ok(change.primary.factKey && change.primary.evidenceId);
        const replay = run(moved, entry, end, 'new');
        assert.deepEqual(replay.state, moved.state);
        assert.deepEqual(replay.changes, []);
    }
});

test('T-X-12 actual author write after step clamp, gaps and overlap preserve the last valid stage（R-X-13、R-X-14）', () => {
    const entry = { ...defaults, stepRule: { min: -2, max: 2 } };
    const baseline = run(undefined, entry, '52', 'a');
    const limited = run(baseline, entry, '80', 'b');
    assert.equal(limited.state.entries[0].value, 54);
    assert.equal(limited.state.entries[0].ledgerViolation, 1);
    assert.deepEqual(limited.changes, []);
    const messages = ['first', 'second'].map(messageRef => ({ messageRef, text: '许秋的攻略值：80' }));
    const repeated = reduceAuthorRelationshipTurn(baseline.state, { characterId, currentUserId: targetId, turnId: 'later',
        current: messages, ledgerEntries: [entry], ledgerReadings: messages.map(m => ({ characterId, key: entry.key,
            evidenceId: m.messageRef + '-proof', messageRef: m.messageRef, quote: m.text, rawText: '80' })) });
    assert.equal(repeated.state.entries[0].value, 54);
    for (const from of [59, 61]) {
        const changedStages = stages.map((stage, i) => i === 3 ? { ...stage, from } : stage);
        const config = { ...defaults, stages: changedStages };
        const prior = run(undefined, config, '52', 'a');
        const unclear = run(prior, config, from === 59 ? '59' : '60', 'b');
        assert.equal(unclear.state.entries[0].band, 2);
        assert.ok(unclear.diagnostics.some(issue => issue.code === 'ambiguous-or-missing-author-stage'));
        assert.deepEqual(unclear.changes, []);
    }
});

test('T-X-12 authored order, descending values, non-five-stage mappings, and name-only stages（R-X-13）', () => {
    const short = [{ name: '起点', from: 51, to: 100 }, { name: '终点', from: 0, to: 50 }];
    const unmappedStages = { ...defaults, inverted: true, stages: short };
    const noMap = run(run(undefined, unmappedStages, '73', 'a'), unmappedStages, '20', 'b');
    assert.deepEqual(noMap.changes, []);
    assert.ok(noMap.diagnostics.some(issue => issue.code === 'unmapped-author-stage'));
    const config = { ...unmappedStages, stageMap: { 起点: 1, 终点: 4 } };
    const prior = run(undefined, config, '73', 'a');
    const advanced = run(prior, config, '20', 'b');
    assert.equal(advanced.fields.liking, 60);
    assert.deepEqual(advanced.changes.map(e => [e.beforeBand, e.afterBand]), [[1, 4]]);
    const retreat = run(advanced, config, '75', 'c');
    assert.deepEqual(retreat.changes.map(e => [e.beforeBand, e.afterBand]), [[4, 1]]);
    const named = { ...config, kind: 'stage', key: '阶段', stages: short.map(({ name }) => ({ name })) };
    const nameOnly = run(run(undefined, named, '起点', 'a'), named, '终点', 'b');
    assert.equal(nameOnly.state.entries[0].value, undefined);
    assert.deepEqual(nameOnly.fields, {});
    assert.deepEqual(nameOnly.changes.map(e => [e.beforeBand, e.afterBand]), [[1, 4]]);
});

test('T-X-12 only explicit, unique and current-player mappings own relationship fields（R-X-13、R-REL-01）', () => {
    for (const entry of [{ ...defaults, mapsTo: undefined }, { ...defaults, targetId: 'npc' }]) {
        const result = run(undefined, entry, '73%', 'a');
        assert.deepEqual(result.changes, []);
        assert.deepEqual(result.mappedFields, []);
        assert.deepEqual(result.fields, {});
        if (!entry.mapsTo) assert.equal(result.state.entries[0].value, 73);
    }
    const initial = run(undefined, defaults, '52%', 'a');
    const invalid = run(initial, defaults, '80%', 'b', { currentUserId: 'another-persona' });
    assert.deepEqual(invalid.state, initial.state);
    assert.deepEqual(invalid.changes, []);
    assert.throws(() => run(undefined, defaults, '52%', 'a', {
        ledgerEntries: [defaults, { ...defaults, key: '第二键' }],
    }), RangeError);
    for (const mapsTo of ['resentment', 'unknown']) {
        assert.throws(() => run(undefined, { ...defaults, mapsTo }, '52%', 'a'), RangeError);
    }
});

test('作者阶段越过门槛后只限制阶段下界，读数、映射和后续升降分别结算（R-X-13、§10.7.6 第12项）', () => {
    const entry = { ...defaults, stageFloorAfter: stages[2].name };
    const inputs = [28, 7, 96, 67, 11, 9, 92];
    const expected = [1, 0, 4, 3, 2, 2, 4];
    let prior;
    for (const [i, value] of inputs.entries()) {
        const next = run(prior, entry, String(value), '楼' + i);
        const [row] = next.state.entries;
        assert.equal(row.stageName, stages[expected[i]].name);
        assert.equal(row.value, value);
        assert.ok(Math.abs(next.fields.liking - (2 * value - 100)) < EPS);
        const change = i && expected[i] !== expected[i - 1] ? [[expected[i - 1], expected[i]]] : [];
        assert.deepEqual(next.changes.map(r => [r.beforeBand, r.afterBand]), change);
        prior = next;
    }
    const without = run(run(undefined, defaults, '96', '甲'), defaults, '11', '乙');
    assert.equal(without.state.entries[0].stageName, stages[0].name);
    const legacyBasis = JSON.stringify(['liking', stages.map(s => [s.name, s.from, s.to]), [0, 1, 2, 3, 4], [0, 100], false]);
    assert.equal(without.state.entries[0].basis, legacyBasis);
});

test('阶段按作者顺序也支持倒序数值与纯名称，模糊区间不触发门槛（R-X-13、§10.7.6 第12项）', () => {
    const authored = [{ name: '陌生', from: 70, to: 100 }, { name: '托付', from: 30, to: 60 }, { name: '相许', from: 0, to: 20 }];
    const entry = { ...defaults, stages: authored, inverted: true, stageMap: { 陌生: 0, 托付: 2, 相许: 4 }, stageFloorAfter: '托付' };
    const check = (prior, literal, stageName, unclear = false) => {
        const result = run(prior, entry, literal, '楼' + literal);
        assert.equal(result.state.entries[0].stageName, stageName);
        assert.equal(Boolean(result.state.entries[0].stageAmbiguous), unclear);
        return result;
    };
    const gap = check(undefined, '65', null, true);
    const initial = check(gap, '80', '陌生');
    const high = check(initial, '10', '相许');
    const back = check(check(high, '23', '相许', true), '75', '托付');
    assert.deepEqual(back.changes.map(r => [r.beforeBand, r.afterBand]), [[4, 2]]);
    assert.ok(Math.abs(back.fields.liking + 50) < EPS);
    const named = { ...entry, kind: 'stage', key: '阶段', stages: authored.map(({ name }) => ({ name })) };
    const namedBack = run(run(undefined, named, '托付', '甲'), named, '陌生', '乙');
    assert.equal(namedBack.state.entries[0].stageName, '托付');
    assert.equal(namedBack.state.entries[0].value, undefined);
    assert.deepEqual(namedBack.changes, []);
});

test('数值到达冻结点时整条停更，阶段门槛单独启用时数值可继续更新（§10.7.6 第12、13项）', () => {
    const locked = { ...defaults, frozenAt: 0, stageFloorAfter: stages[2].name };
    const endpoint = run(run(undefined, locked, '75', '甲'), locked, '0', '乙');
    assert.equal(endpoint.state.entries[0].stageName, stages[2].name);
    assert.equal(endpoint.state.entries[0].value, 0);
    const after = run(endpoint, locked, '95', '丙');
    assert.deepEqual(after.state.entries, endpoint.state.entries);
    assert.deepEqual(after.changes, []);
    const free = { ...defaults, stageFloorAfter: stages[2].name };
    const fromZero = run(run(run(undefined, free, '75', '甲'), free, '0', '乙'), free, '95', '丙');
    assert.equal(fromZero.state.entries[0].stageName, stages[4].name);
    assert.equal(fromZero.state.entries[0].value, 95);
});
