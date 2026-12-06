import assert from 'node:assert/strict';
import test from 'node:test';
import { readRelationshipStatus } from '../src/judge/relationship-status.js';

const actor = 'xu.png';
const target = 'persona:lin.png';
const frame = (text, materials = []) => ({
    currentUserId: target,
    currentUserName: '林澄',
    roles: [{ characterId: actor, name: '许秋', modules: ['relationship'], materials }],
    knownTargets: [{ characterId: 'other.png', name: '罗宁' }],
    current: [{ messageRef: 'current', speakerId: actor, speaker: '许秋', text }],
});
const valueOf = result => result?.states.map(({ identity, label }) => [identity, label]);

test('current status is attributable and retains the original line; card status survives an argument（R-REL-01）', () => {
    const material = '与{{user}}的关系：恋人。';
    const result = readRelationshipStatus(frame('许秋和林澄吵了一架。', [material]), actor);
    assert.deepEqual(valueOf(result), [['恋人', '交往已确立']]);
    assert.equal(result.targetId, target);
    assert.equal(result.states[0].quote, material);
    assert.equal(result.states[0].source, 'card');
    assert.equal(result.states[0].materialIndex, 0);
    assert.match(result.states[0].evidenceId, /^[\da-f]{64}$/u);
});

test('explicitly established relationship and breakup update only their own line, in story order（R-REL-01）', () => {
    const material = '许秋和林澄是同事。';
    const prompt = frame('林澄和许秋正式成为恋人。许秋和林澄正式分手了。', [material]);
    const result = readRelationshipStatus(prompt, actor);
    assert.deepEqual(valueOf(result), [['同事', '同事'], ['前任', '已分手']]);
    assert.equal(result.states[1].messageRef, 'current');
    assert.equal(result.states[1].quote, '许秋和林澄正式分手了。');
    const next = readRelationshipStatus(frame('许秋和林澄恢复了恋爱关系。', ['与{{user}}的关系：前任。']), actor);
    assert.deepEqual(valueOf(next), [['恋人', '交往已确立']]);
});

test('truce differs from reconciliation and one-sided hostility differs from mutual enmity（R-REL-01）', () => {
    const material = ['许秋和林澄是仇敌。'];
    const truce = readRelationshipStatus(frame('许秋与林澄签订了停战协议。许秋单方面仇视林澄。', material), actor);
    assert.deepEqual(valueOf(truce), [['仇敌', '已停战'], ['角色单方敌视', '敌视']]);
    assert.deepEqual(valueOf(readRelationshipStatus(frame('许秋与林澄正式和解了。', material), actor)), [['曾为仇敌', '已和解']]);
    assert.deepEqual(valueOf(readRelationshipStatus(frame('许秋单方面仇视林澄。'), actor)), [['角色单方敌视', '敌视']]);
    assert.equal(readRelationshipStatus(frame('林澄单方面仇视许秋。罗宁与林澄是仇敌。'), actor), null);
});

test('speculation, negative phrasing, other people, and quoted status examples do not create identities（R-REL-01）', () => {
    const lines = [
        '许秋和罗宁是恋人。',
        '林澄想和许秋成为恋人。',
        '如果许秋与林澄是恋人，就很好。',
        '许秋和林澄是恋人吗？',
        '许秋和林澄是恋人？',
        '许秋和林澄不是恋人。',
        '「许秋和林澄是恋人。许秋和林澄是仇敌。」',
        '罗宁说：“许秋和林澄是恋人。\n许秋和林澄是仇敌。”',
        '许秋和林澄曾经是恋人。',
        '许秋和林澄是恋人，但其实只是在演戏。',
    ];
    for (const text of lines) assert.equal(readRelationshipStatus(frame(text), actor), null, text);
    const template = '例子\n```\n{{char}}与{{user}}是恋人。\n```';
    assert.equal(readRelationshipStatus(frame('没有明确关系。', [template]), actor), null);
    assert.equal(readRelationshipStatus({ ...frame('许秋和林澄是恋人。'), currentUserId: '__user__' }, actor), null);
    const duplicate = frame('许秋和林澄是恋人。');
    duplicate.current.push({ ...duplicate.current[0] });
    assert.equal(readRelationshipStatus(duplicate, actor), null);
});

test('the frozen player and participant names must be unambiguous and novel status needs relationship permission（R-REL-01）', () => {
    const input = frame('许秋和林澄是恋人。');
    assert.equal(readRelationshipStatus({ ...input,
        knownTargets: [...input.knownTargets, { characterId: 'same-name', name: '林澄' }],
    }, actor), null);
    input.roles[0].modules = ['emotion'];
    assert.equal(readRelationshipStatus(input, actor), null);
});

test('same-pair identities can coexist without ambiguous claims resetting them（R-REL-01）', () => {
    const live = '许秋与林澄既是同事，也是恋人。';
    assert.deepEqual(valueOf(readRelationshipStatus(frame(live), actor)), [['同事', '同事'], ['恋人', '交往已确立']]);
    const ambiguous = '许秋与林澄是前任。许秋与林澄是恋人。';
    assert.equal(readRelationshipStatus(frame(ambiguous), actor), null);
    const transition = '许秋与林澄正式分手了。';
    assert.deepEqual(valueOf(readRelationshipStatus(frame(ambiguous + transition + ambiguous), actor)), [['前任', '已分手']]);
    const stable = readRelationshipStatus(frame('许秋和林澄是好友。', ['与{{user}}的关系：密友。']), actor);
    assert.deepEqual(valueOf(stable), [['密友', '密友']]);
});

test('marital evidence changes marriage status, and low familiarity is not inferred from missing data（R-REL-01）', () => {
    const married = ['与{{user}}的关系：配偶。'];
    const separation = '许秋与林澄开始分居了。';
    const divorce = '许秋与林澄已经离婚了。';
    assert.deepEqual(valueOf(readRelationshipStatus(frame(separation, married), actor)), [['配偶', '分居中']]);
    assert.deepEqual(valueOf(readRelationshipStatus(frame(divorce + separation, married), actor)), [['前配偶', '已离婚']]);
    const names = frame('许秋第一次进了那家咖啡店。');
    assert.equal(readRelationshipStatus(names, actor), null);
    const first = frame('许秋 与 林澄 第一次见面。');
    assert.deepEqual(valueOf(readRelationshipStatus(first, actor)), [['初识', '初次接触']]);
    const clearRefinement = frame('许秋与林澄相识多年。', ['与{{user}}的关系：相识。']);
    assert.deepEqual(valueOf(readRelationshipStatus(clearRefinement, actor)), [['熟人', '熟识']]);
});
