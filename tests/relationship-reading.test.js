import test from 'node:test';
import assert from 'node:assert/strict';
import { buildInjectionPlan } from '../core/injection.js';
import { readRelationshipResponse } from '../core/relationship-analysis.js';
import { evaluateRelationshipCondition } from '../core/relationship-decision.js';
import { observedRelationshipValue } from '../core/relationship-development.js';
import { applyRelationship, getRelationshipView } from '../core/relationship.js';
import { createCharacterState, createChatState } from '../core/state.js';

const actor = 'wenyou';
const characterName = '温宥';
const player = { key: 'yao', name: '阿遥', aliases: ['阿遥'] };
const source = { actor, target: player.key, playerKey: player.key, playerName: player.name,
    actorName: characterName, messageName: characterName, directPair: true };
const turnId = 'm49-s0-reading';
const metric = (field, value, attributes) => ({ field, value, kind: 'absolute', estimated: true, direction: 1, ...attributes });
const lover = { key: 'identity', label: '关系身份', value: '恋人' };

function observed(body, effects, { previous, facts = [], stages = [] } = {}) {
    const proof = (row, index) => ({ ...source, source: 'story', sourceType: 'present', current: true,
        quote: body, currentQuote: body, sequence: index, eventId: 'proof-' + index, ...row });
    const report = readRelationshipResponse({ characterId: actor, turnId,
        effects: effects.map(proof), facts: facts.map(proof), stages: stages.map(proof) }, {
        characterId: actor, characterName, player, turnId, directPair: true,
        profileFields: {}, targetMessage: { name: characterName, text: body },
    }, false);
    return applyRelationship(previous, report, { ...source, turnId, bodyText: body });
}

function reading(saved, field, side = 'actor') {
    return getRelationshipView(saved, player.key).fields.find(row => row.field === field && (row.subjectSide || 'actor') === side);
}

function injection(saved) {
    const state = createChatState(), character = createCharacterState(actor, characterName);
    character.relationship = saved;
    state.characters[actor] = character;
    return buildInjectionPlan(state, { playerKey: player.key, playerName: player.name, playerPresent: true, nextSpeakerId: actor }).text;
}

test('通用分项初始为零，首个有据读数记录为 0 到 67', () => {
    const firstView = getRelationshipView(null, player.key);
    assert.equal(firstView.fields.length, 5);
    assert.ok(firstView.fields.every(row => row.value === 0 && row.initialDefault));
    for (const row of firstView.fields) {
        assert.equal(observedRelationshipValue(row), null);
        assert.equal(observedRelationshipValue(row, true), null);
        assert.equal(evaluateRelationshipCondition({ kind: 'field', key: row.field, scope: '', source: '', op: 'eq', value: '0' }, firstView), null);
    }
    assert.deepEqual(firstView.stages, []);
    assert.deepEqual(firstView.changes, []);
    assert.equal(reading(null, 'trust', 'user'), undefined);

    const quote = '温宥对阿遥的牵挂已经很明显，经常挂念她。';
    const saved = observed(quote, [metric('care', 67)]);
    const care = reading(saved, 'care');
    assert.equal(care.value, 67);
    assert.equal(care.initialDefault, false);
    const [change] = getRelationshipView(saved, player.key).changes;
    assert.deepEqual([change.before, change.after], [0, 67]);
    assert.equal(reading(saved, 'romance').initialDefault, true);
});

test('通用默认值不覆盖作者原刻度、明确初值和缺少读数的绑定', () => {
    const original = '试探值初始为100。';
    const declared = '温宥对阿遥的好感初始为34。';
    const descriptions = { description: original + declared };
    const saved = applyRelationship(null, { baselines: [
        { field: 'custom', binding: '试探值', owner: 'card', scale: 'raw', value: 100, source: 'description', quote: original },
        { field: 'liking', owner: 'generic', scale: 'signed', value: 34, source: 'description', quote: declared },
    ] }, { ...source, cardKey: 'opening', profileFields: descriptions,
        bindings: [{ key: '现在的信任', field: 'trust', scale: 'signed' },
            { key: '反向信任', field: 'trust', scale: 'signed', subjectSide: 'user' }] });
    assert.equal(reading(saved, 'custom').rawValue, 100);
    assert.equal(reading(saved, 'liking').value, 34);
    assert.equal(reading(saved, 'liking').initialDefault, false);
    for (const side of ['actor', 'user']) {
        const missingBinding = reading(saved, 'trust', side);
        assert.equal(missingBinding.owner, 'external');
        assert.equal(missingBinding.value, null);
        assert.equal(missingBinding.initialDefault, false);
    }
});

test('作者的零分条件仅在正文确认后成立', () => {
    const condition = { kind: 'field', key: 'resentment', scope: '', source: '', op: 'eq', value: '0' };
    assert.equal(evaluateRelationshipCondition(condition, getRelationshipView(null, player.key)), null);
    const saved = observed('温宥已经不再怨恨阿遥。', [metric('resentment', 0)]);
    assert.equal(evaluateRelationshipCondition(condition, getRelationshipView(saved, player.key)), true);
});

test('生效世界书里的长期积怨与恋慕各自建立非零开场读数', () => {
    const world = 'world:["原始设定","100"]';
    const quote = '温宥这些年一直怨着阿遥，认为自己在这段关系里一再被辜负。';
    const romance = '温宥对阿遥仍然有恋慕。';
    const profile = { ...source, cardKey: 'world-opening', profileFields: { [world]: quote + romance } };
    const report = readRelationshipResponse({ characterId: actor, cardKey: profile.cardKey,
        baselines: [metric('resentment', 67, { ...source, owner: 'generic', scale: 'signed', source: world, quote }),
            metric('romance', 50, { ...source, owner: 'generic', scale: 'signed', source: world, quote: romance })],
        facts: [], stages: [], stageDefinitions: [], rules: [],
    }, { ...profile, characterId: actor, characterName, player, historyRows: [], bindings: [] }, true);
    const saved = applyRelationship(null, report, profile);
    assert.equal(reading(saved, 'resentment').value, 67);
    assert.equal(reading(saved, 'resentment').quote, quote);
    assert.equal(reading(saved, 'resentment').initialDefault, false);
    assert.equal(reading(saved, 'romance').value, 50);
});

test('真实入口将普通好感过高估值收回，拒绝从同一好感推出恋慕和零怨恨', () => {
    const quote = '温宥看着阿遥，说：“我对你有好感。”';
    const saved = observed(quote, [metric('liking', 100), metric('romance', 67), metric('resentment', 0)]);
    assert.equal(reading(saved, 'liking').value, 34);
    for (const field of ['romance', 'resentment']) {
        assert.equal(reading(saved, field).value, 0);
        assert.equal(reading(saved, field).initialDefault, true);
    }
    assert.doesNotMatch(injection(saved), /项目="(?:恋慕|怨恨)"/);
});

test('明确只到朋友相处的原句可独立确认没有恋慕，省略名词的后一句保留原有对象', () => {
    const body = '温宥对阿遥确实有些好感，乐意和她一起看书。对他而言这些只是朋友间的好感，对她并无恋慕。';
    const quote = '对他而言这些只是朋友间的好感，对她并无恋慕。';
    const saved = observed(body, [metric('liking', 24), metric('romance', 0, { quote, currentQuote: quote })]);
    assert.equal(reading(saved, 'liking').value, 34);
    assert.equal(reading(saved, 'romance').value, 0);
    assert.equal(reading(saved, 'romance').estimated, false);
});

test('旁白写明但角色未察觉的恋慕保留中档，角色自知后才供生成使用', () => {
    const covert = '温宥早就对阿遥动了恋心。每次见到她，他都希望她愿意和自己约会，却一直把这份心动误当作普通朋友间的在意。';
    const unseen = observed(covert, [metric('romance', 95, { awareness: 'aware' })], { facts: [lover] });
    assert.equal(reading(unseen, 'romance').value, 50);
    assert.equal(reading(unseen, 'romance').awareness, 'unaware');
    assert.doesNotMatch(injection(unseen), /项目="恋慕"|<关系身份/);

    const open = '温宥已经意识到自己爱上了阿遥，想和她谈恋爱。';
    const aware = observed(open, [metric('romance', 50)]);
    assert.equal(reading(aware, 'romance').awareness, 'aware');
    assert.match(injection(aware), /项目="恋慕"/);
});

test('明确释怀结算精确零，否认当场发火和否认对第三人怨恨均不清零', () => {
    const text = '温宥对阿遥的怨恨为50。';
    const previous = applyRelationship(null, { baselines: [{ field: 'resentment', value: 50, owner: 'generic',
        scale: 'signed', quote: text, source: 'description' }] }, { ...source, cardKey: 'opening', profileFields: { description: text } });
    for (const quote of ['温宥没有当场对阿遥发火，冷静地继续谈印稿。', '温宥从不怨恨沈渡。']) {
        const kept = observed(quote, [metric('resentment', 0)], { previous });
        assert.equal(reading(kept, 'resentment').value, 50);
    }
    const resolved = observed('温宥已经不再怨恨阿遥。', [metric('resentment', 0)], { previous });
    const zero = reading(resolved, 'resentment');
    assert.equal(zero.value, 0);
    assert.equal(zero.estimated, false);
    assert.match(injection(resolved), /项目="怨恨">无/);
});

test('单方恋慕、愿望、非当前消息以及拒绝不产生双方恋人身份', () => {
    const fakeStage = { key: '关系阶段', label: '关系阶段', value: '恋人' };
    const errors = [
        '温宥对阿遥已有恋慕，希望将来能和她成为恋人。',
        '温宥单方面称阿遥为恋人。阿遥当面否认，说他们没有交往，也不是恋人。',
        '温宥问阿遥：“我们可以开始正式交往吗？”阿遥没有回复。',
        '温宥和阿遥只是在一起核对旧账。',
    ];
    for (const quote of errors) {
        const saved = observed(quote, [], { facts: [lover], stages: [fakeStage] });
        assert.deepEqual(getRelationshipView(saved, player.key).stages, []);
        assert.doesNotMatch(injection(saved), /<关系身份|<关系阶段/);
    }
    const mutual = '温宥问是否可以正式交往，阿遥回答她愿意。温宥也确认他们从现在起正式交往。';
    const saved = observed(mutual, [], { facts: [lover], stages: [fakeStage] });
    assert.deepEqual(getRelationshipView(saved, player.key).stages, []);
    assert.match(injection(saved), /<关系身份[^>]*>恋人/);
});
