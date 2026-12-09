import assert from 'node:assert/strict';
import { assertNear } from '../support/numeric.js';
import test from 'node:test';
import { personalityParameters, reducePersonalityTurn, relationshipPersonalityAnchor } from '../../src/domain/personality/index.js';

const characterId = 'actor';
const anchor = (code, level = 0, stability = 'local', baselineSource = 'card') => ({
    code, level, stability, baselineSource, evidenceId: 'anchor-' + code, quote: '角色材料中的对应描述',
});
test('启动时延与达峰时长保存描述证据，模型给出强弱档也不会换算成分数', () => {
    const evidence = anchor('54', 3);
    const result = reducePersonalityTurn(undefined, { characterId, anchors: [evidence] });
    const facet = result.state.facets['54'];
    assert.equal(facet.current, null);
    assert.equal(facet.baseline, null);
    assert.equal(facet.anchorEvidence.quote, evidence.quote);
});

const observation = (code, direction, index, overrides = {}) => ({
    code, direction, sourceType: 'present', sourceTag: 'nonUser', contextId: 'scene-' + index % 3,
    evidenceId: 'event-' + index, messageRef: 'message-' + index, quote: '当前消息中的引句' + index, ...overrides,
});
function turn(previous, index, options = {}) {
    return reducePersonalityTurn(previous?.state, {
        characterId, turnId: 'turn-' + index, storyMinute: index * 480, deltaMinutes: index ? 480 : null,
        consumedKeys: previous?.consumedKeys, ...options,
    });
}

test('每维从有效观察重新累计，插入无关过场不能续票，早期孤证不能堵住后来连续的观察', () => {
    function sequence(code, minutes, fillers, early) {
        let state, last = 0, turnIndex = 0;
        const step = (at, observe) => {
            const observations = observe ? [observation(code, 1, at, { contextId: 'scene-' + Math.floor(at / 480) % 3 })] : [];
            state = turn(state, turnIndex++, { facetContinuity:true, storyMinute:at, deltaMinutes:at-last,
                anchors:last === 0 ? [anchor(code,1,'general')] : [], observations });
            last = at;
        };
        if (early) step(0, true);
        for (const at of minutes) {
            if (fillers) while (at-last > 480) step(last+480, false);
            step(at, true);
        }
        return state.state.facets[code].current;
    }
    const daily = Array.from({length:16}, (_, i) => (i+1)*1440);
    assert.equal(sequence('50', daily, true, false), sequence('50', daily, false, false));
    const dense = Array.from({length:80}, (_, i) => 90*1440+i*480);
    assert.ok(sequence('17', dense, true, true) > 58);
    assert.equal(sequence('17', dense, true, true), sequence('17', dense, true, false));
});

test('T-PER-01/02/03/10/11 59 facets, all eleven levels, base defaults, optional absence and relationship input（R-PER-01、R-PER-02、R-PER-03、R-PER-09）', () => {
    const { facets } = turn(null, 0, { anchors: [
        { ...anchor('12', null), direction: -1 }, anchor('31', 0, 'general', 'story'), anchor('32', 1, 'general'),
    ] }).state;
    assert.equal(Object.keys(facets).length, 59);
    assert.ok(facets['59'] && facets['60']);
    assert.equal(facets['30'], undefined);
    assert.deepEqual([facets['13'].level, facets['13'].baseline, facets['12'].baseline], [0, 50, 42]);
    assert.deepEqual([facets['60'].level, facets['60'].current, facets['60'].baseline], [null, 50, 50]);
    assert.equal(facets['54'].current, null);
    assert.equal(facets['55'].current, null);
    assert.equal(relationshipPersonalityAnchor(facets['31']), null);
    assert.equal(relationshipPersonalityAnchor(facets['60']), null);
    assert.deepEqual(relationshipPersonalityAnchor(facets['01']), relationshipPersonalityAnchor(facets['32']));
    for (let level = -5; level <= 5; level++) {
        const facet = turn(null, 0, { anchors: [anchor('22', level)] }).state.facets['22'];
        assert.equal(facet.baseline, 50 + 8 * level);
        assert.equal(facet.current, facet.baseline);
        assert.equal(facet.stability, 'local');
    }
});

test('T-PER-04/05/06 direction selects volatility while stability fixes maximum drift（R-NUM-02、§8.3 人格易变性）', () => {
    const positive = personalityParameters('13', 'general', 1);
    const negative = personalityParameters('13', 'general', -1);
    const fast = personalityParameters('50', 'general', 1);
    assert.deepEqual([positive.k, negative.k, fast.k], [0.3, 0.15, 0.9]);
    assert.ok(fast.step > negative.step && fast.windowMinutes < negative.windowMinutes);
    assertNear(negative.windowMinutes, (7 + 14 * 0.85) * 1440);
    assert.deepEqual([positive.maxOffset, negative.maxOffset, fast.maxOffset], [13, 13, 13]);
    assert.deepEqual(['core', 'general', 'local'].map(tier => personalityParameters('21', tier, 1).maxOffset), [8, 13, 16]);
    assert.equal(personalityParameters('30', 'core', 1), null);
});

test('T-PER-07/08/09 same-turn sentences only cast one directional vote, neutrals count contexts, evidence consumed once（R-PER-05、R-PER-08、R-X-07）', () => {
    const code = '50';
    let result = turn(null, 0, { anchors: [anchor(code)], observations: [
        observation(code, -1, 0, { contextId: 'A' }), observation(code, -1, 100, { contextId: 'A' }),
    ] });
    for (let index = 1; index <= 4; index++) {
        result = turn(result, index, { observations: [observation(code, 0, index, { contextId: 'B' })] });
    }
    result = turn(result, 5, { observations: [observation(code, -1, 5, { contextId: 'A' })] });
    assert.equal(result.changes.length, 0);
    assert.equal(result.state.facets[code].pendingEvidence.length, 7);
    const obs = observation(code, -1, 6, { contextId: 'A' });
    const before = result;
    result = turn(result, 6, { observations: [obs] });
    assert.equal(before.state.facets[code].pendingEvidence.length, 7);
    assert.equal(result.changes.length, 1);
    const [{ from, to, k, direction }] = result.changes;
    assert.deepEqual([from, k, direction], [50, 0.9, -1]);
    assertNear(to, 46.2);
    assert.equal(result.changes[0].evidenceRefs.length, 8);
    assert.deepEqual(result.changes[0].lineage, [{ module: 'personality', characterId, code }]);
    assert.equal(result.state.facets[code].pendingEvidence.length, 0);
    const replay = turn(result, 6, { observations: [obs] });
    assert.deepEqual(replay.state, result.state);
    assert.deepEqual(replay.changes, []);
});

test('P23/P26 single-context, nonUser balance, target-only attitude, descriptive facets and self-lineage（R-X-05、R-PER-05、§8.4 人格观察准入）', () => {
    const code = '59';
    let result = turn(null, 0, { anchors: [anchor(code)], observations: [
        observation('54', 1, 'a'), observation('55', 1, 'b'), observation('30', 1, 'c'),
        observation(code, 1, 'd', { targetSpecific: true }),
        observation(code, 1, 'e', { lineage: [{ module: 'personality', characterId, code }] }),
    ] });
    assert.equal(result.state.facets[code].pendingEvidence.length, 0);
    assert.equal(result.state.facets['54'].pendingEvidence.length, 0);
    assert.equal(result.state.facets['55'].pendingEvidence.length, 0);
    for (let index = 1; index <= 20; index++) {
        result = turn(result, index, { observations: [observation(code, 1, index, { sourceTag: 'user', contextId: 'A' })] });
        assert.equal(result.changes.length, 0);
    }
    result = turn(result, 21, { observations: [observation(code, 0, 21, { sourceTag: 'user', contextId: 'B' })] });
    assert.equal(result.changes.length, 0);
    result = turn(result, 22, { observations: [observation(code, 0, 22, { contextId: 'B' })] });
    assertNear(result.changes[0].to, 52.6);
});

test('T-PER-12/12b gap affects untouched facets, epoch retains only new votes, absent time never votes as minute zero（R-PER-06、R-PER-07、R-CLK-10）', () => {
    const code = '50';
    let result = turn(null, 0, { anchors: [anchor(code)], observations: [observation(code, 1, 0)] });
    result = turn(result, 1, { storyMinute: 1000, deltaMinutes: 1000 });
    assert.equal(result.state.facets[code].pendingEvidence.length, 0);
    result = turn(result, 2, { storyMinute: 1100, deltaMinutes: 100, observations: [observation(code, 1, 2)] });
    assert.deepEqual(result.state.facets[code].pendingEvidence.map(row => row.absMinutes), [1100]);
    const jump = { storyMinute: 7000, deltaMinutes: 5900, observations: [observation(code, 1, 3)] };
    result = turn(result, 3, jump);
    assert.deepEqual(result.state.facets[code].pendingEvidence.map(row => row.absMinutes), [7000]);
    assert.deepEqual(turn(result, 3, jump).state, result.state);
    result = turn(result, 4, { deltaMinutes: null, storyMinute: null, observations: [observation(code, 1, 4)] });
    assert.deepEqual(result.state.facets[code].pendingEvidence.map(row => row.absMinutes), [7000, null]);
    assert.equal(result.changes.length, 0);
});

test('re-anchoring preserves the offset within the new bounds and conflicting source nominations are diagnosed（R-PER-02、R-PER-03、§8.2 重新定锚）', () => {
    const code = '17';
    const before = turn(null, 0, { anchors: [anchor(code, 2, 'general')] });
    before.state.facets[code].current = 76;
    const anchored = turn(before, 1, { anchors: [anchor(code, 3, 'core')] });
    assert.equal(anchored.state.facets[code].current, 82);
    assert.deepEqual(relationshipPersonalityAnchor(anchored.state.facets[code]), { baseline: 74, stability: 'core', offset: 0 });
    const sameFact = observation('08', 1, 2);
    const conflict = turn(anchored, 2, {
        anchors: [anchor(code, 1), anchor(code, -1)],
        observations: [sameFact, { ...sameFact, code: '56' }],
    });
    assert.equal(conflict.state.facets[code].current, 82);
    assert.deepEqual(conflict.diagnostics.map(row => row.code), ['conflicting-personality-anchors', 'conflicting-personality-fact']);
    assert.equal(conflict.state.facets['08'].pendingEvidence.length, 0);
    assert.equal(conflict.state.facets['56'].pendingEvidence.length, 0);
});
