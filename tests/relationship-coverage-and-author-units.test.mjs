import test from 'node:test';
import assert from 'node:assert/strict';
import { runJudgement } from '../src/judge/run.js';
import { parseJudgeResponse } from '../src/judge/response.js';
import { relationshipRepairFrame } from '../src/judge/relationship-repair.js';
import { reduceAuthorRelationshipTurn } from '../src/domain/author-relationship.js';
import { emotionBaselines } from '../src/domain/emotion/baselines.js';
import { relationshipRankingFields, withMappedRelationshipFields } from '../src/domain/relationship/index.js';
import { mergeJudgedTurn } from '../src/platform/turn-runtime.js';
import { timingVersionFor } from '../src/domain/turn.js';

const actor='librarian', player='player', stranger='porter';
const fallbackText='薄岚独自上楼整理散落在柜台上的报纸，把纸页按印刷日期理好，随后拉开窗帘。';
function frame(materials=[], text=fallbackText) {
    return {roles:[{characterId:actor,name:'薄岚',modules:['relationship'],materials}], knownTargets:[{characterId:stranger,name:'季成'}],
        current:[{messageIndex:4,messageRef:'m',speaker:'薄岚',speakerId:actor,isUser:false,text}],
        currentUserId:player,currentUserName:'周棠',relationshipBasisVersion:1,relationshipCompletenessVersion:1,
        allowRelationshipInitialization:true,allowRelationshipBaselineRepair:true,relationshipInitIds:[actor],
        relationshipStageInitIds:[actor],relationshipBaselineFields:{[actor]:['liking','trust']}};
}
const pair=body=>({characterId:actor,targetId:player,...body});
const packet=rows=>({relationship:{characters:rows}});
const content=value=>({content:JSON.stringify(value),finishReason:'stop'});
async function run(f, primary, extra) {
    const calls=[];
    const result=await runJudgement(f,{mode:'single',call:(_messages,{stage})=>{
        calls.push(stage);
        if(stage==='detail')return content(primary);
        if(extra===undefined)throw new Error('不应补核');
        return content(extra);
    }});
    assert.equal(result.status,'accepted'); return {calls, rows:result.parsed.sections.relationship.characters};
}
const baselines=(rows)=>rows.flatMap(row=>row.baselines??[]).map(({field,value})=>[field,value]);
const book='薄岚一直喜欢周棠。';
test('主判整段漏答，有人物对卡文时仍只补核一次，即使换卡名也能取回好感',async()=>{
    const f=frame([book]);const {calls,rows}=await run(f,{},packet([pair({baselines:[{field:'liking',value:40,source:'card',materialIndex:0,quote:book}]})]));
    assert.deepEqual(calls,['detail','baseline-repair']);assert.deepEqual(baselines(rows),[['liking',40]]);
});
test('没有这对人物的资料，其他模块或空主判直接结束；不把有限摘录外的同名人物送入补核',async()=>{
    const f=frame(['季成的同学写来一封信。']); const raw=f.current[0];
    for (const obj of [f,{...f,current:[{...raw,text:raw.text+book,excerpts:[raw.text]}]},
        {...f,bootstrapHistory:[{messageIndex:1,messageRef:'o',text:book,relationshipEligible:false}]},
        {...f,bootstrapHistory:[{messageIndex:6,messageRef:'future',text:book}]},
        {...f,confirmedBackground:{characterId:stranger,targetId:player,text:book}},
        {...f,cardOnlyInitialization:true,current:[{...raw,text:book}]}]) {
        const {calls,rows}=await run(obj,{},undefined);assert.deepEqual(calls,['detail']);assert.deepEqual(baselines(rows),[]);
    }
});
test('已经逐项答过缺证时不重问；换成有证据的独立历史仍有补核入口',async()=>{
    const f=frame();f.bootstrapHistory=[{messageIndex:1,messageRef:'old',text:book,speakerId:actor}];
    const ordinary=await run(f,packet([pair({insufficientEvidence:{stage:true,fields:['liking','trust']}})]));assert.equal(ordinary.calls.length,1);
    const {rows,calls}=await run(f,{},packet([pair({baselines:[{field:'liking',value:38,source:'history',messageRef:'old',quote:book}]})]));
    assert.equal(calls.length,2);assert.deepEqual(baselines(rows),[['liking',38]]);
});
test('已核实的间接关系可继续查剩项；无关人名和无证字段不写值',()=>{
    const f=frame();const p={ok:true,sections:{relationship:{characters:[pair({effects:[{field:'trust'}]})]}},diagnostics:[]};
    assert.ok(relationshipRepairFrame(f,p)?.relationshipInitIds.includes(actor));
});
test('玩家选定的 Anima 关系背景和卡中直接对玩家的称呼仍可送审，不自动产生数值',async()=>{
    const f=frame();
    const source={messageIndex:0,messageRef:'old',text:'曾经托付的盒子一直收在抽屉里。',sourceKind:'animaSlice',relationshipBackgroundFor:actor};
    for(const [material,history,calls] of [
        [[],[source],2],[[],[{...source,relationshipBackgroundFor:stranger}],1],
        [[],[{...source,excerpts:[]}],1],[[],[{...source,relationshipEligible:false}],1],
        [['每年都会给你留一张票。'],[],2],[['Only your letters stay in the drawer.'],[],2],
    ]){
        const v=await run({...f,roles:[{...f.roles[0],materials:material}],bootstrapHistory:history},{},{});
        assert.equal(v.calls.length,calls);assert.deepEqual(baselines(v.rows),[]);
    }
});
test('关系随条件变化的方向不能单独核定起点，同段独立陈述的真实信任仍保留',async()=>{
    for(const [text,predicate,expected] of [
        ['交情越深，薄岚就越信任周棠。','信任周棠',false],
        ['薄岚与周棠接触越久越信任周棠。','信任周棠',false],
        ['薄岚一直信任周棠，交情越深，薄岚就越信任周棠。','一直信任周棠',true],
        ['薄岚越想越确定一件事，薄岚一直信任周棠。','一直信任周棠',true],
    ]){
        const f=frame([text]);const item={field:'trust',value:45,source:'card',materialIndex:0,quote:text,
            fieldEvidence:{actorQuote:'薄岚',targetQuote:'周棠',predicateQuote:predicate,reason:'查验人物态度'}};
        const candidate=packet([pair({baselines:[item]})]);const {rows}=await run(f,candidate,candidate);
        assert.deepEqual(baselines(rows),expected?[['trust',45]]:[],text);
    }
});
test('第二次模型再提单次邀约、假设和虚构说法，也不能凭双方姓名升成熟识',()=>{
    for(const [fact,text] of [
        ['薄岚邀请周棠明天去听讲座','薄岚邀请周棠明天去听讲座。'],
        ['薄岚和周棠每天一起交班','如果下个月换班，薄岚和周棠每天一起交班。'],
        ['薄岚和周棠每天一起交班','薄岚和周棠每天一起交班，那不是真的。']]){
        const f=frame([],text);
        for(const reviewingRelationshipStage of [false,true]){
            const input=pair({initialization:{stage:2,position:0.4,source:'current',messageRef:'m',quote:fact,
                stageBasis:{owner:'薄岚',target:'周棠',observed:true,fact,indicator:fact,reason:'两人认识。'}}});
            const got=parseJudgeResponse(JSON.stringify(packet([input])),{...f,reviewingRelationshipStage});
            assert.equal(got.sections.relationship.characters[0].initialization,undefined,text);
        }
    }
});
function authorCase({field='trust',value='80/100',range=[0,100],inverted=false,stageName,stages,independent=false}={}) {
    const reading={key:'泉水',characterId:actor,sourceId:'stat',messageRef:'m',quote:'薄岚的泉水：'+(stageName??value),
        ...(stageName?{stageName}:{rawText:value}),evidenceId:'one'};
    const opts={characterId:actor,currentUserId:player,turnId:'t',authorScale:true,
        ledgerEntries:[{key:'泉水',characterId:actor,targetId:player,...(!independent&&{mapsTo:field}),...(range&&{range}),inverted,stages}],
        ledgerReadings:[reading],current:[{messageRef:'m',speakerId:actor,isUser:false,text:reading.quote}]};
    const author=reduceAuthorRelationshipTurn(undefined,opts);
    return {authorRelationship:author,relationship:{characterId:actor,targetId:player,fields:withMappedRelationshipFields({},author)}};
}
const floors=(row,version=2,separated=false,who=actor,target=player)=>emotionBaselines(row,target,separated,version,who).relationBaselines;
const near=(a,b)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<1e-9,`${a} != ${b}`);
test('同义作者量尺在新楼给同一恐惧保留量，原数、角色排序、旧楼协议各自不变',()=>{
    const a=authorCase(),b=authorCase({value:'800/1000',range:[0,1000]}),c=authorCase({value:'60',range:[-100,100]});
    for(const [row,raw] of [[a,80],[b,800],[c,60]]){
        near(floors(row).fear,4); assert.equal(row.relationship.fields.trust,raw);
        assert.equal(relationshipRankingFields(row,actor,player).trust,undefined);
    }
    near(floors(a,1).fear,3.5);near(floors(b,1).fear,3);near(floors(c,1).fear,4);
    near(floors(authorCase({value:'20',inverted:true})).fear,4);
    near(floors(authorCase({value:'-75',range:[-100,100]})).fear,7.375);
    near(floors(authorCase({value:'0'})).fear,8); near(floors(authorCase({value:'100'})).fear,3);
});
test('目标、作者、量尺、映射或数字未确认，各自均不能提供保留量，游戏原值仍可保留',()=>{
    const row=authorCase();
    assert.deepEqual(floors(row,2,false,actor,'other'),{});assert.deepEqual(floors(row,2,false,'other'),{});
    for(const invalid of [
        authorCase({value:'80/100',range:null}),authorCase({range:[6,6],value:'6'}),authorCase({value:'80/200'}),
        authorCase({stageName:'春天',range:null,stages:[{name:'春天'}]}),authorCase({independent:true})]) assert.deepEqual(floors(invalid),{});
    const unproven=structuredClone(row);delete unproven.authorRelationship.state.entries[0].basis;
    assert.deepEqual(floors(unproven),{});assert.equal(unproven.relationship.fields.trust,80);
    assert.deepEqual(floors({...row,relationship:{...row.relationship,fields:{trust:13}}}),{});
    assert.deepEqual(floors({...row,relationship:{...row.relationship,unobservedFields:['trust']}}),{});
});
test('紧张、依恋和原生信任沿用各自方向与分离条件，原生及已投影值不做第二次换算',()=>{
    const attachment=authorCase({field:'attachment',value:'75/500',range:[0,500]});
    const tension=authorCase({field:'tension',value:'300/500',range:[0,500],inverted:true});
    near(floors(tension).anger,5);assert.equal(floors(attachment).loneliness,undefined);near(floors(attachment,2,true).loneliness,3.75);
    const native={relationship:{characterId:actor,targetId:player,fields:{trust:60,tension:40,resentment:70}}};
    near(floors(native).fear,4); near(floors(native).anger,6.5);
    near(floors({...native,authorRelationship:{...authorCase().authorRelationship,authorScale:false}}).fear,4);
});
test('同楼只重判某个角色的情绪，其他角色和只重判关系的楼仍用原协议',()=>{
    const other='watcher',m={messageRef:'m',text:'资料'};
    const roles=[actor,other].map(characterId=>({characterId,modules:['emotion','relationship']}));
    const old={frame:{roles,current:[m],emotionTimingVersion:1},sections:{emotion:{characters:[]},relationship:{characters:[]}},evaluatedRoles:roles};
    for(const modules of [['emotion'],['relationship']]){
        const fresh={...old,frame:{...old.frame,emotionTimingVersion:2},evaluatedRoles:[{characterId:actor,modules}]};
        const out=mergeJudgedTurn(old,fresh);
        assert.equal(timingVersionFor(out.frame,'emotion',actor),modules.includes('emotion')?2:1);
        assert.equal(timingVersionFor(out.frame,'emotion',other),1);
    }
});
