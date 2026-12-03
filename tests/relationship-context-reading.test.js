import test from 'node:test';
import assert from 'node:assert/strict';
import { applyRelationship, getRelationshipView, remapRelationship } from '../core/relationship.js';
import { readRelationshipResponse } from '../core/relationship-analysis.js';

const actor = { characterId: 'lead.png', characterName: '林澄', player: { key: 'yao.png', name: '阿遥' } };
const pair = { playerKey: actor.player.key, actorName: actor.characterName, playerName: actor.player.name, directPair: true };

function observe(previous, text, extra = {}, turnId = 'm49-s0-current', contextRows = [], profileFields = {}) {
    const report = readRelationshipResponse({
        characterId: actor.characterId, turnId, effects: [], facts: [], stages: [], ...extra,
    }, { ...actor, turnId, targetMessage: { text, name: actor.characterName }, directPair: true,
        profileFields, contextMessages: contextRows, worldInfo: { entries: [] } }, false);
    return applyRelationship(previous, report, {
        ...pair, turnId, bodyText: text, profileFields, contextRows, messageName: actor.characterName,
    });
}

test('两处可见楼层可推断合作，作者阶段和双方身份仍不受影响', () => {
    const prior = { turnId: 'm44-s0-history', text: '林澄与阿遥分工整理案卷，分别承担核验和装订。' };
    const current = '林澄和阿遥再次共同完成清点，各自交接负责的材料。';
    const relationshipContext = { actor: actor.characterId, target: actor.player.key,
        state: 'cooperating', source: 'story', quote: current, basisSource: prior.turnId, basisQuote: prior.text };
    const saved = observe(null, current, { relationshipContext }, 'm49-s0-current', [prior]);
    const data = getRelationshipView(saved, actor.player.key);
    assert.equal(data.relationshipContext?.value, '持续合作');
    assert.equal(data.relationshipContext?.basisQuote, prior.text);
    assert.deepEqual(data.stages, []);
    assert.deepEqual(data.facts, []);
    assert.equal(getRelationshipView(observe(null, current, { relationshipContext }), actor.player.key).relationshipContext, undefined);
    const withdrawn = remapRelationship(saved, id => id === prior.turnId ? null : id);
    assert.equal(getRelationshipView(withdrawn, actor.player.key).relationshipContext, undefined);
});

test('省掉说话人的逐字短引可在同一段直接对白内补齐双方', () => {
    const prior = { turnId: 'm44-s0-history', text: '林澄与阿遥这几周常一起见面和闲聊。' };
    const quote = '当然。这段时间相处下来，和你聊天比刚认识时自在多了。';
    const attributed = '林澄把借书单递给阿遥，笑着说：“' + quote + '”';
    const relationshipContext = { actor: actor.characterId, target: actor.player.key,
        state: 'familiarizing', source: 'story', quote, basisSource: prior.turnId, basisQuote: prior.text };
    const read = text => getRelationshipView(observe(null, text, { relationshipContext },
        'm49-s0-current', [prior]), actor.player.key);
    const accepted = read('阿遥又问林澄下周还想不想一起去旧书摊。' + attributed);
    assert.equal(accepted.relationshipContext?.value, '逐渐熟悉');
    assert.equal(accepted.relationshipContext?.quote, attributed);
    assert.deepEqual(accepted.facts, []);
    assert.deepEqual(accepted.stages, []);
    assert.equal(read('林澄和阿遥站在门口。旁人对林澄说：“' + quote + '”').relationshipContext, undefined);
    assert.equal(read('林澄把借书单递给阿遥，沈渡笑着说：“' + quote + '”').relationshipContext, undefined);
    assert.equal(read('林澄给阿遥转述沈渡的原话：“' + quote + '”').relationshipContext, undefined);
    assert.equal(read(attributed + '\n' + '沈渡接着说：“' + quote + '”').relationshipContext, undefined);
});

test('相处判断跨漏回保留，已核实的原卡依据删除后撤回', () => {
    const quote = '林澄和阿遥再次共同完成清点，各自交接负责的材料。';
    const basisQuote = '林澄与阿遥分工整理案卷，分别承担核验和装订。';
    const relationshipContext = { actor: actor.characterId, target: actor.player.key,
        state: 'cooperating', source: 'story', quote, basisSource: 'scenario', basisQuote };
    const opening = { ...pair, cardKey: 'original', profileFields: { scenario: basisQuote } };
    const report = { baselines: [], facts: [], stages: [], rules: [] };
    const seed = applyRelationship(null, report, opening);
    const saved = observe(seed, quote, { relationshipContext }, 'm49-s0-current', [], opening.profileFields);
    const state = model => getRelationshipView(model, actor.player.key).relationshipContext?.value;
    const continued = observe(saved, '林澄把台灯关了。', {}, 'm51-s0-later');
    const sameCard = applyRelationship(continued, report, opening);
    assert.equal(state(sameCard), '持续合作');
    const changedCard = applyRelationship(sameCard, report, {
        ...opening, cardKey: 'edited', profileFields: { scenario: '林澄独自整理案卷。阿遥还没有加入。' },
    });
    assert.equal(state(changedCard), undefined);
    assert.equal(state(applyRelationship(sameCard, report, { ...opening, cardKey: 'removed', profileFields: {} })), undefined);
});

test('世界书休眠保留有据相处判断，确认条目撤销或不再支持时撤回', () => {
    const world = 'world:contract';
    const quote = '林澄和阿遥再次共同完成清点，各自交接负责的材料。';
    const basisQuote = '林澄与阿遥分工整理案卷，分别承担核验和装订。';
    const relationshipContext = { actor: actor.characterId, target: actor.player.key,
        state: 'cooperating', source: 'story', quote, basisSource: world, basisQuote };
    const report = { baselines: [], facts: [], stages: [], rules: [] };
    const opening = { ...pair, cardKey: 'original', profileFields: { [world]: basisQuote } };
    const saved = observe(applyRelationship(null, report, opening), quote, { relationshipContext },
        'm49-s0-current', [], opening.profileFields);
    const inactive = applyRelationship(saved, report, { ...opening, profileFields: {} });
    const label = model => getRelationshipView(model, actor.player.key).relationshipContext?.value;
    assert.equal(label(inactive), '持续合作');
    assert.equal(label(applyRelationship(inactive, report, {
        ...opening, profileFields: {}, knownWorldSources: { [world]: basisQuote + '最近一次发生在工坊。' },
    })), '持续合作');
    assert.equal(label(applyRelationship(inactive, report, {
        ...opening, profileFields: {}, knownWorldSources: { [world]: '案卷由林澄独自整理。' },
    })), undefined);
    assert.equal(label(applyRelationship(inactive, report, { ...opening, revokedWorldSources: [world] })), undefined);
});

test('通用信任从零结算可信的相对变化，后续绝对读数只结算一次', () => {
    const draft = (text, kind = 'relative', value = null) => ({ effects: [{
        actor: actor.characterId, target: actor.player.key, field: 'trust', subjectSide: 'actor',
        source: 'story', sourceType: 'present', quote: text, currentQuote: text, current: true,
        eventId: text, sequence: 1, kind, value, direction: 1, grade: 'light', estimated: value === null,
    }] });
    const current = saved => getRelationshipView(saved, actor.player.key).fields.find(row => row.field === 'trust');
    const first = '林澄比以前更信任阿遥。';
    let saved = observe(null, first, draft(first), 'm49-s0-first');
    assert.ok(Math.abs(current(saved).value - 2.7) < 1e-8);
    assert.equal(current(saved).initialDefault, false);
    assert.equal(getRelationshipView(saved, actor.player.key).changes[0].before, 0);
    const second = '另一件事处理妥当后，林澄发现自己比从前更信任阿遥。';
    saved = observe(saved, second, draft(second), 'm52-s0-second');
    assert.ok(current(saved).value > 5);
    const anchor = '林澄对阿遥的信任值为64。';
    saved = observe(saved, anchor, draft(anchor, 'absolute', 64), 'm55-s0-anchor');
    assert.equal(current(saved).value, 64);
    assert.equal(current(saved).unanchoredChange, null);
});

test('无需角色直说信任，主动交出原本保留的钥匙可记录限定事项的变化', () => {
    const old = { turnId: 'm44-s0-before', text: '前几次阿遥伸手，林澄总把库房的钥匙收回口袋，独自守到天亮。' };
    const current = '这次林澄把唯一的库房钥匙交到阿遥手里，没叫人跟着，便转身回去休息了。';
    const saved = observe(null,current,{ effects: [{
        actor: actor.characterId, target: actor.player.key, field: 'trust', scope: '库房钥匙保管', subjectSide: 'actor',
        source: 'story', sourceType: 'present', quote: current, currentQuote: current, current: true,
        eventId: 'warehouse-key', sequence: 1, kind: 'inferred', value: null, direction: 1, grade: 'meaningful',
        reason: '前几次收回钥匙并自己守夜；这次主动交出唯一钥匙，也没有额外监督。', estimated: true,
    }] },'m49-s0-key',[old]);
    const trust = getRelationshipView(saved,actor.player.key).fields.filter(row => row.field === 'trust');
    assert.equal(trust.find(row => !row.scope)?.value, 0);
    assert.equal(trust.find(row => !row.scope)?.initialDefault, true);
    assert.ok(trust.find(row => row.scope === '库房钥匙保管')?.value > 0);
    assert.equal(getRelationshipView(saved, actor.player.key).changes[0].before, 0);
    const reversed = '这次阿遥把唯一的库房钥匙交到林澄手里，没叫人跟着，便转身回去休息了。';
    const wrongDirection = observe(null,reversed,{ effects: [{
        actor: actor.characterId, target: actor.player.key, field: 'trust', scope: '库房钥匙保管', subjectSide: 'actor',
        source: 'story', sourceType: 'present', quote: reversed, currentQuote: reversed, current: true,
        eventId: 'other-holder', sequence: 1, kind: 'inferred', value: null, direction: 1, grade: 'meaningful', estimated: true,
    }] });
    assert.ok(getRelationshipView(wrongDirection,actor.player.key).fields.every(row => row.scope !== '库房钥匙保管'));
});

test('有作者累计规则的攻略值按已核实的玩家指令初始化，尊重明确初值', () => {
    const quote = '核心机制：系统不自动计算好感度，完全读取用户输入的 (好感+x) 或 (好感-x)。';
    const profileFields = { scenario: '攻略值机制\n' + quote };
    const report = { baselines: [{ owner: 'card', field: 'custom', binding: '攻略值', scale: 'raw', value: null,
        source: 'scenario', quote }] };
    const current = (historyRows, fields = profileFields) => getRelationshipView(applyRelationship(null, report, {
        ...pair, cardKey: 'opening', profileFields: fields, historyRows,
    }), actor.player.key).fields.find(row => row.binding === '攻略值')?.rawValue;
    assert.equal(current([]), 0);
    assert.equal(current([{ isUser:true,text:'问候。 (好感+5)' }, { isUser:false,text:'系统显示 (好感+9)' },
        { isUser:true,text:'(好感-2)' }]), 3);
    assert.equal(current([], { scenario: '攻略值初始值为10。\n' + profileFields.scenario }), 10);
    assert.equal(current([], { scenario: quote }), null);
});
