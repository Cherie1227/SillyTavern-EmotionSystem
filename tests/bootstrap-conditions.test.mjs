import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeOpening, normalizeOpening } from '../src/domain/bootstrap-conditions.js';
import { settleTurn } from '../src/domain/turn.js';
import { resolveStoryClock } from '../src/domain/time/index.js';

const id = 'xu', currentUserId = 'player';
const modules = ['state','emotion','desire'];
const text = '许秋一早就在担忧，也已发消息说要去接林澄。';
const now = '许秋仍然担忧，等待林澄回复。';
const basis = { messageRef:'h', quote:text }, still = { messageRef:'c', quote:now };
const frame = { bootstrapVersion:1, currentUserId, roles:[{ characterId:id, modules, materials:[] }],
    openingActors:{ xu:modules }, bootstrapHistory:[{ messageIndex:1, messageRef:'h', text }],
    current:[{ messageIndex:5, messageRef:'c', text:now, speaker:'许秋', isUser:false }] };
const claim = { characterId:id, emotion:[{ rootId:'anxiety',sourceId:'接人',value:40,basis,still }],
    desire:[{ type:'接林澄',rootCategory:'保护',polarity:0,target:currentUserId,drive:33,urgency:40,
        frustration:0,response:'acted',action:basis,basis,still }],
    state:[{field:'stress',value:40,basis,still},{field:'p',value:-28,basis,still},{field:'motion',value:0,basis,still}] };
const normalize = (row, f=frame) => normalizeOpening({ characters:[row] }, f);

test('接入时 PAD 和运动各按证据保留整数，同楼重核旧起点时保留原已存精度', () => {
    const reading = (field, value) => ({ field, value, basis, still });
    const proposed = { characterId: id, state: [reading('p', -12.5), reading('motion', 7.5),
        reading('a', '偏低'), reading('d', -17), reading('stress', 8.5)] };
    const fresh = normalize(proposed);
    assert.deepEqual(fresh[0].state.map(({ field, value }) => [field, value]), [['d', -17], ['stress', 8.5]]);
    const historic = [{ characterId: id, state: proposed.state.slice(0, 2) }];
    const selected = new Map([[id, ['state']]]);
    const retained = mergeOpening(historic, { frame, opening: fresh }, selected);
    assert.deepEqual(retained[0].state.map(({ field, value }) => [field, value]),
        [['p', -12.5], ['motion', 7.5], ['d', -17], ['stress', 8.5]]);
});

test('中途建档复原当下绝对值，历史等待不产生本轮行动，另一角色的旧时钟不会再扣一次', () => {
    const previous = { currentUserId, clock:resolveStoryClock(null,'时间：2026年11月2日 10:00'),
        characters:{ other:{ openedModules:[] } } };
    const input = { frame, opening:normalize(claim), timing:{ absoluteText:'时间：2026年11月6日 10:00' },
        sections:{ state:{characters:[{characterId:id,stressDelta:{ amount:5,cause:'接到催办电话' }}]} } };
    const state = settleTurn(previous,input), actor = state.characters[id];
    assert.ok(state.clock.delta > 100);
    assert.equal(actor.realtime.load.stress,45);
    assert.equal(actor.realtime.pad.p,-28);
    assert.equal(actor.realtime.motion,0);
    assert.deepEqual(actor.loadChanges,{stress:5});
    assert.ok(Math.abs(actor.emotion.roots.anxiety.value - 40) < 1e-8);
    assert.equal(actor.desire.desires[0].motivation.response,'acted');
    assert.equal(actor.desire.desires[0].frustration,0);
    assert.deepEqual(actor.pendingEmotionFeedback, []);
    assert.deepEqual(state.relationshipPersonalityCandidates, []);
    assert.deepEqual(settleTurn(previous,structuredClone(input)),state);
    assert.equal(previous.characters[id],undefined);
    const later = settleTurn(state,{ frame:{...frame,current:[{...frame.current[0],messageRef:'next'}]},
        opening:normalize({...claim,state:[{field:'stress',value:17,basis,still}]}),sections:{} });
    assert.equal(later.characters[id].realtime.load.stress,45);
});

test('已过滤、未选模块、错误角色、跨摘录、当前新事实均不能变成历史起点；有凭据的零有效', () => {
    for (const bad of [{messageRef:'hidden',quote:text},still,{materialIndex:0,quote:text},
        {messageRef:'future',quote:now}]) {
        assert.equal(normalize({characterId:id,state:[{field:'stress',value:40,basis:bad,still}]}),undefined);
    }
    assert.equal(normalize({...claim,characterId:'other'}),undefined);
    assert.equal(normalize(claim,{...frame,openingActors:{}}),undefined);
    const split = {...frame,bootstrapHistory:[{...frame.bootstrapHistory[0],excerpts:['许秋一早就在','担忧']} ]};
    assert.equal(normalize(claim,split),undefined);
    const previousPlayer = { ...frame, bootstrapHistory:[{...frame.bootstrapHistory[0], relationshipEligible:false}] };
    const isolated = normalize(claim, previousPlayer)[0];
    assert.equal(isolated.desire,undefined);
    assert.equal(isolated.state.find(item=>item.field==='stress').value,40);
    assert.equal(normalize(claim)[0].state.find(item=>item.field==='motion').value,0);
});
