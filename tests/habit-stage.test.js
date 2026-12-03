import assert from 'node:assert/strict';
import test from 'node:test';
import { partitionCurrentHabits } from '../core/habits.js';
import { selectCurrentHabits } from '../core/habit-injection.js';

const actor = { characterId: 'li', characterName: '黎舟', characterKind: 'card' };
const options = { playerKey: 'qinghe', playerName: '青禾' };
const joint = {
    id: 'joint', status: 'established', audience: 'user', audienceKey: options.playerKey, target: options.playerName,
    stage: '同行', condition: '整理账簿', trigger: '整理账簿', displayConditions: ['整理账簿'],
    source: 'story', noteKey: 'ledger', meaning: '检查账簿', quote: '每次整理账簿都检查账簿。',
};
const personal = { ...joint, id: 'personal', audience: 'shared', audienceKey: '', target: '', stage: '' };
const stage = (label, extras = {}) => ({ key: 'phase', scope: '', value: label, stageLabel: label, ...extras });
const scene = { text: '我和你现在一起整理账簿。', isUser: true, directCharacterId: actor.characterId };

test('the panel and injector retire phase-specific habits together while personal ones survive', () => {
    const before = { stages: [stage('同行')] };
    const after = { stages: [stage('合伙')] };
    assert.deepEqual(partitionCurrentHabits([joint, personal], options.playerKey, before).directed, [joint]);
    const projection = partitionCurrentHabits([joint, personal], options.playerKey, after);
    assert.deepEqual(projection.personal, [personal]);
    assert.deepEqual(projection.directed, []);
    assert.equal(projection.history[0].stageInactive, true);
    assert.deepEqual(selectCurrentHabits([joint], actor, scene, {}, before, options), [joint]);
    assert.deepEqual(selectCurrentHabits([joint, personal], actor, scene, {}, after, options), [personal]);
    const conflict = { stages: [stage('同行'), stage('合伙')] };
    assert.deepEqual(partitionCurrentHabits([joint], options.playerKey, conflict).directed, []);
    assert.deepEqual(selectCurrentHabits([joint], actor, scene, {}, conflict, options), []);
});

test('an inactive author rule does not hide a distinct valid current habit', () => {
    const author = { text: '检查账簿', action: '检查账簿', quote: '合伙后才按要求检查账簿。' };
    const view = { stages: [stage('同行')], rules: [author], authorApplicableRules: [] };
    assert.deepEqual(selectCurrentHabits([joint], actor, scene, {}, view, options), [joint]);
    assert.deepEqual(selectCurrentHabits([joint], actor, scene, {}, { ...view, authorApplicableRules: [author] }, options), []);
});

test('a stored exception only blocks a habit when the current opportunity matches it', () => {
    const routine = { ...joint, exception: '除非在公开场合' };
    const view = { stages: [stage('同行')] };
    assert.deepEqual(selectCurrentHabits([routine], actor, scene, {}, view, options), [routine]);
    const publicScene = { ...scene, text: '我和你现在在公开场合一起整理账簿。' };
    assert.deepEqual(selectCurrentHabits([routine], actor, publicScene, {}, view, options), []);
});
