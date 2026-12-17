import { test } from 'node:test';
import assert from 'node:assert/strict';
import { currentCardSources, openingSources } from '../src/judge/personality-trial.js';
import { trialSource } from '../src/panel/personality-trial.js';

const self = 'actor.png', player = 'persona:one', codes = ['35','39','50'];
const role = { role:'char', characterId:self, characterName:'小夏', modules:{personality:{analyze:true}},
    materials:['她一直想掌握集体最终决定权。必要的上下文。只在家里藏不住笑。','她一贯以亲友福祉为先。'] };
const line = { messageRef:'ref', messageIndex:2, speakerId:self, text:'一向很在意亲友的生活。' };
const frame = () => ({
    currentUserId:player, bootstrapVersion:1, personalityAnchorValueVersion:3, personalityConditionVersion:1,
    personalityEvidenceVersion:1, personalityAdmissionVersion:1, initializePersonality:true, allowPersonalityAudit:true,
    personalityInitIds:[self], personalityInitCodes:{[self]:codes}, personalityStoryInitCodes:{[self]:['39']},
    current:[{messageRef:'latest',messageIndex:4,text:'无权选用的当楼。'}],
    roles:[{ characterId:self, name:role.characterName, modules:['personality','emotion'], materials:role.materials },
        { characterId:'b', name:'小秋', modules:['personality'], materials:['别的角色卡。'] }],
    allowStoryInitialization:true, storyMaterials:[{...line,characterId:self}], bootstrapHistory:[{...line}],
});
const opening = (patch={}) => openingSources({...frame(), ...patch}, self, player);
const row = (patch={}) => ({ code:'35',refs:['e1'],owner:'self',level:3,scope:'general',bounds:[],why:'持续偏好',...patch });
const read = (items, b=opening(), finishReason='stop') => b.read({content:JSON.stringify({items}),finishReason});

test('only one actor and that actor’s eligible old message reach the API', () => {
    const b = opening();
    assert.equal(b.rows.length,5);
    assert.equal(b.rows[4].text,line.text);
    assert.doesNotMatch(b.messages[1].content,/无权|别的角色|persona:|actor\.png/);
    assert.equal(b.messages.length,2);
    assert.equal(read([row({refs:['e5'],code:'39'})]).items[0].messageIndex,2);
    assert.equal(read([row({refs:['e5']})]).items.length,0);
});

test('current card splits other profiles and player fields without including the chat', () => {
    const b=currentCardSources({...role,materials:['姓名：小夏\n我愿意关心家人。\n姓名：小秋\n他人的资料。\n姓名：玩家\n玩家原文。']},
        [role,{characterId:'b',characterName:'小秋'},{characterId:player,name:'玩家'}]);
    assert.match(b.messages[1].content,/关心家人/);
    assert.doesNotMatch(b.messages[1].content,/他人的资料|玩家原文/);
    assert(!currentCardSources({...role,paused:true},[role]));
    assert(!currentCardSources({...role,role:'npc'},[role]));
});

test('fail closed on missing actor, wrong player, old protocol and disabled scope', () => {
    for(const patch of [{currentUserId:'other'},{initializePersonality:false},{allowPersonalityAudit:false},
        {personalityInitIds:[]},{personalityEvidenceVersion:0},{personalityAnchorValueVersion:2},{roles:[]},
        {roles:[frame().roles[0],frame().roles[0]]},{personalityStoryInitCodes:{},personalityInitCodes:{}}]) assert(!opening(patch));
});

test('ambiguous, stale, other-speaker, summary, and present-floor data cannot become history', () => {
    for(const patch of [{current:[]},{cardOnlyInitialization:true},{sliceOnlyInitialization:true},
        {allowStoryInitialization:false},{bootstrapHistory:[line,line]},{storyMaterials:[line,line]},
        {storyMaterials:[{...line,isUser:true}]},{storyMaterials:[{...line,sourceKind:'animaSlice'}]},
        {bootstrapHistory:[{...line,speakerId:'b'}]},{bootstrapHistory:[{...line,text:'edited'}]},
        {storyMaterials:[{...line,characterId:'b'}]},{current:[{messageIndex:1}]},
        {current:[{messageIndex:5,messageRef:'ref'}]}]) {
        assert.equal(opening(patch).rows.length,4);
    }
});

test('cross-segment selection retains intervening words but rejects unknown, duplicated or mixed source IDs', () => {
    assert.equal(read([row({refs:['e3','e1']})]).items[0].quote,role.materials[0]);
    for(const refs of [['e1','e4'],['e1','e5'],['e6'],[],['e1','e1'],[1],null]) assert.equal(read([row({refs})]).items.length,0);
});

test('only admissible claims survive alongside unrelated or fabricated claims', () => {
    const invalid=[{owner:'other'},{owner:'unclear'},{code:'06'},{quote:'模型自己写的原话'},
        {level:0},{level:-6},{level:2.5},{level:2,direction:1},{why:''},{why:'<img>'},{bounds:['针对一人']},{scope:'local'}];
    const result=read([null,...invalid.map(row),row()]);
    assert.equal(result.items.length,1);
    assert.deepEqual(result.items[0].range,[70,77]);
    assert.equal(result.notes.length,invalid.length+1);
});

test('two restrictions survive, repeated claims merge, opposite directions on identical proof stay unresolved', () => {
    const a=row({code:'50',scope:'local',bounds:['高兴','家人'],refs:['e3']});
    const b={...a,bounds:['同伴']};
    const data=read([a,b,{...a,bounds:['家人','高兴']},row(),row({level:-1})]);
    assert.deepEqual(data.items.map(t=>t.bounds),[a.bounds,b.bounds]);
    assert.equal(data.notes.length,2);
});

test('no sign-to-score conversion, no acceptance of a truncated but parseable answer', () => {
    const [item]=read([row({level:undefined,direction:-1})]).items;
    assert.equal(item.direction,-1);
    assert.equal(item.range,undefined);
    assert.equal(item.value,undefined);
    for(const reason of ['length','max_tokens','error',null,'content_filter']) assert(read([row()],opening(),reason).error);
    for(const content of ['','{}','{']) assert(opening().read({finishReason:'stop',content}).error);
    assert.deepEqual(read([]),{items:[],notes:[]});
});

test('only a saved opening uses stored material and previous evidence, no archive writer', async () => {
    const input={frame:frame(),sections:{personality:{characters:[{characterId:self,anchors:[{code:'35',quote:'原判'}]}]}}};
    const before=JSON.stringify(input);
    let reads=0;
    const deps={getRoles:()=>[role],getContext:()=>({chatId:'x'}),getCurrentUserId:()=>player,
        archive:{readRoleSetup:()=>({}),open:()=>({revision:4}),expansionOrigin:()=>{reads++; return {input,recordId:'old'}}}};
    assert((await trialSource(deps,self,'card')).book);
    assert.equal(reads,0);
    const a=await trialSource(deps,self,'opening');
    assert.equal(a.previous[0].quote,'原判');
    assert.equal(reads,1);
    assert.doesNotMatch(a.book.messages[1].content,/原判/);
    deps.archive.open=()=>({roster:{moduleSwitches:{[self]:{personality:false}}}});
    assert((await trialSource(deps,self,'opening')).error);
    assert.equal(reads,1);
    assert.equal(before,JSON.stringify(input));
});
