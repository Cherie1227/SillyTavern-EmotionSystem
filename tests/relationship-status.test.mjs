import assert from 'node:assert/strict';
import test from 'node:test';
import { readRelationshipStatus } from '../src/judge/relationship-status.js';
import { parseJudgeResponse } from '../src/judge/response.js';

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

test('逐字核对开放称谓及对应身份的方向，并隔离另一位角色', () => {
    const text='许秋持有林澄唯一的归港印，林澄是由许秋领航的夜行者。';
    const f=frame(text);
    const answer={ source:'current', messageRef:'current', quote:text, identity:'领航人',line:'归港契约',label:'领航人',
        basis:{owner:'许秋',target:'林澄',fact:'林澄是由许秋领航的夜行者',indicator:'由许秋领航',observed:true,
            reason:'原文明确指出为玩家领航的正是角色。'} };
    const run=(spec, options=f)=>{
        const parsed=parseJudgeResponse(JSON.stringify({relationship:{characters:[{characterId:actor,targetId:target,identities:[spec]}]}}),options);
        const identities=parsed.sections.relationship.characters.flatMap(r=>r.identities??[]);
        return readRelationshipStatus(options,actor,null,identities);
    };
    assert.deepEqual(valueOf(run(answer)),[['领航人','领航人']]);
    assert.equal(run({...answer,basis:{...answer.basis,target:'罗宁'}}),null);
    assert.equal(run({...answer,basis:{...answer.basis,observed:false}}),null);
});

test('两人关系小节只读取角色自己的视角；引文保留标题和对象，玩家的看法不能反向采纳', () => {
    const head = '人物关系：许秋与林澄的关系。\n';
    const own = '→ 许秋眼中仍很在意的一位前任；';
    const reverse = '林澄眼中是偶尔在船坞碰面的熟人。';
    const status = readRelationshipStatus(frame(head + own + reverse), actor);
    assert.deepEqual(valueOf(status), [['前任', '角色视角']]);
    assert.equal(status.states[0].quote, head + own);
    for (const text of [head + '林澄眼中很在意的前任。', head.replace('林澄','罗宁') + own, own + reverse,
        '假设' + head + own, head + '许秋眼中是朋友的前任。', head + '许秋眼中也许是前任。']) {
        assert.equal(readRelationshipStatus(frame(text), actor), null, text);
    }
});

test('过去的身份加上有归属的结束事实显示旧关系，保留完整原句', () => {
    const past = '在会馆门外，许秋和昔日的好友{{user}}再次相见。';
    const ending = '争执以后双方已经决裂。';
    const result = readRelationshipStatus(frame('街上安静了。', [past + ending]), actor);
    assert.deepEqual(valueOf(result), [['昔日好友', '已决裂']]);
    assert.equal(result.states[0].quote, past + ending);
    for (const after of ['', '双方也许已经决裂。', '许秋和罗宁、两人已经决裂。', '如果双方已经决裂就麻烦了。']) {
        assert.equal(readRelationshipStatus(frame('街上安静了。', [past + after]), actor), null, after);
    }
    const story = '许秋和林澄曾经是恋人。两人已分手。';
    const first = readRelationshipStatus(frame(story), actor);
    assert.deepEqual(valueOf(first), [['前任', '已分手']]);
    assert.deepEqual(valueOf(readRelationshipStatus(frame('下雨了。', ['与{{user}}的关系：恋人。']), actor, first)), [['前任', '已分手']]);
    const next = readRelationshipStatus(frame('许秋和林澄恢复了恋爱关系。'), actor, first);
    assert.deepEqual(valueOf(next), [['恋人', '交往已确立']]);
    assert.equal(readRelationshipStatus(frame('下雨了。'), actor, { ...first, targetId: 'other-player' }), null);
});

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
