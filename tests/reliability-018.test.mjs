import assert from 'node:assert/strict';
import test from 'node:test';
import { createRecallCapture, replyRecall } from '../src/platform/anima-recall.js';
import { readAnimaMemories } from '../src/platform/anima-memory.js';
import { collectBootstrapHistory } from '../src/platform/bootstrap-history.js';
import { waitForVeridisReply } from '../src/platform/reply-finalization.js';
import { turnEventHandlers } from '../src/platform/events.js';

function ctx() {
    return { chatId:'desk', characterId:0, chatMetadata:{world_info:'book'},chat:[] };
}
test('同一生成多次组装，只保留最后实际发送的召回，预览不清掉已发送内容',async()=>{
    for(const last of ['none','preview','new']) {
        const c=ctx(), capture=createRecallCapture(()=>c,async()=>'p');
        const send = (text,dryRun=false) => {
            const content='<recalledMemories>'+text+'</recalledMemories>';
            capture.activated(text?[{comment:'[ANIMA_Chat_History_Container]',world:'book',content}]:[]);
            capture.promptReady(text?[{content}]:[],dryRun);
        };
        await capture.start('normal');
        send('旧摘录');
        send(last==='new'?'新摘录':'',last==='preview');
        c.chat.push({mes:'回复'});
        capture.finish(0,'normal');
        assert.deepEqual(replyRecall(c,0,'p'),last==='none'?null:{recalledMemories:last==='new'?'新摘录':'旧摘录'});
    }
});
test('章节内重号按完整内容判断，异文不由排列决定，同文只读一份',async()=>{
    for(const [left,right] of [['甲','乙'],['乙','甲'],['甲','甲']]) {
        const context=ctx();
        context.loadWorldInfo=async()=>({entries:{one:{
            content:'<1_1>'+left+'</1_1><1_1>'+right+'</1_1><1_2>独立</1_2>',
            extra:{createdBy:'anima_summary',history:['1_1','1_2'].map(unique_id=>({source_file:'desk',unique_id,range_start:0,range_end:2}))},
        }}});
        const read=await readAnimaMemories({context});
        assert.deepEqual(read.items.map(r=>r.text),left===right?['甲','独立']:['独立']);
        assert.equal(read.conflicts,Number(left!==right));
    }
});
test('未选角色长名中的短名不能占用 Anima 关系背景，双方分别出现时保留独立姓名',()=>{
    const role={characterId:'a',name:'安',modules:['relationship']};
    const c=ctx(); c.chat=Array.from({length:6},()=>({mes:'本楼'}));
    const frame={roles:[role],knownTargets:[role,{name:'长安',characterId:'b'}],current:[],currentUserId:'p',currentUserName:'江南'};
    const turn={frame,targetMessageIndex:5};
    const memory={status:'available', items:['长安与江南多年相熟。','安与江南一同长大。','长安来信。安与江南一起读信。'].map((text,i)=>({text,id:String(i),start:1,end:2}))};
    const bundle=collectBootstrapHistory({context:c,turn,mode:'quick',useAnima:true},memory);
    assert.deepEqual(bundle.history.map(row=>row.subjectId),[undefined,'a',undefined]);
    assert.deepEqual(bundle.animaFacts.map(row=>row.sliceId),['1']);
});
test('改写可恢复暂停时保留等待，随后恢复写回或终止均只提交一次最终正文',async()=>{
    for (const disposition of ['resume','terminate','switch']) {
        const c=ctx(), msg={mes:'原文',swipe_id:0};
        c.chat.push(msg);
        const seen=[],state={};
        const session={generationId:'g',chatRef:c.chat,messageRef:msg,messageId:0,requestState:'paused',finalSource:'message',phase:'finalizing'};
        const lifecycle={getActive:()=>session,getSession:()=>session};
        const hooks=turnEventHandlers({getContext:()=>c,getConfig:()=>({enabled:true}),
            runtime:{run:async()=>{seen.push(msg.mes);},refresh:async()=>{}},onHistoryChanged(){},report:assert.fail,
            waitForRewrite:target=>waitForVeridisReply(async()=>({lifecycle,state}),target)});
        hooks.MESSAGE_RECEIVED(0,'normal'); hooks.MESSAGE_RECEIVED(0,'normal');
        await new Promise(resolve=>setTimeout(resolve,55));
        assert.deepEqual(seen,[]);
        if(disposition==='switch'){msg.swipe_id=1;hooks.MESSAGE_SWIPED(0);}
        if(disposition==='resume')msg.mes='改写';
        session.requestState=disposition==='terminate'?'cancelled':'succeeded';
        await new Promise(resolve=>setTimeout(resolve,80));
        assert.deepEqual(seen,disposition==='switch'?[]:[msg.mes]);
    }
});

import { prepareTurnFrame, settleTurn } from '../src/domain/turn.js';
import { reducePersonalityTurn, restorePersonality } from '../src/domain/personality/index.js';
import { mergeJudgedTurn } from '../src/platform/turn-runtime.js';
import { parseJudgeResponse } from '../src/judge/response.js';
import { emotionBaselines } from '../src/domain/emotion/baselines.js';
import { rankWeightFor } from '../src/domain/desire/ranking.js';
const actor='a', player='p';
function prior() {
    const quote='明河向来喜欢沐清。', stage='明河和沐清是熟人。';
    const frame=prepareTurnFrame(undefined,{personalityAnchorValueVersion:3, bootstrapVersion:1,
        currentUserId:player,currentUserName:'沐清', roles:[{characterId:actor,name:'明河',modules:['personality','relationship']}],
        current:[{messageRef:'m1',turnId:'m1',speaker:'明河',speakerId:actor,text:stage+quote}],allowRelationshipInitialization:true},{});
    const parsed=parseJudgeResponse(JSON.stringify({relationship:{characters:[{characterId:actor,targetId:player,
        initialization:{source:'current',stage:2,position:0.5,messageRef:'m1',quote:stage},
        baselines:[{source:'current',field:'liking',value:95,messageRef:'m1',quote}]}]}}),frame);
    assert.deepEqual(parsed.diagnostics??[],[]);
    return settleTurn(undefined,{frame,sections:parsed.sections});
}
function effect(state) {
    const quote='明河对沐清多了一分好感。';
    const frame=prepareTurnFrame(state,{personalityAnchorValueVersion:3, bootstrapVersion:1,
        currentUserId:player,currentUserName:'沐清', roles:[{characterId:actor,name:'明河',modules:['personality','relationship']}],
        current:[{messageRef:'m2',turnId:'m2',speaker:'明河',speakerId:actor,text:quote}]},{});
    const parsed=parseJudgeResponse(JSON.stringify({relationship:{characters:[{characterId:actor,targetId:player,
        effects:[{field:'liking',direction:1,matter:'相助',grade:'light',strength:50,messageRef:'m2',quote}]}]}}),frame);
    assert.deepEqual(parsed.diagnostics??[],[]);
    return {frame,sections:parsed.sections,evaluatedRoles:frame.roles};
}
const speed=(before,input)=>+settleTurn(before,input).characters.a.relationship.changes[0].speed.toFixed(6);
test('无据画像的跨模块输入等同无画像，旧帧仍可准确回放，牌面和本人基线不改',()=>{
    const state=prior(),input=effect(state),old=structuredClone(input);
    delete old.frame.relationshipProfileTimingVersion;
    assert.equal(speed(state,old),1.2);
    assert.equal(speed(state,input),1);
    assert.equal(input.frame.personalityBaselines?.a?.['11'],undefined);
    assert.equal(state.characters.a.personality.facets['11'].baseline,58);
    const noProfile=structuredClone(state);
    delete noProfile.characters.a.personality;
    assert.equal(speed(noProfile,effect(noProfile)),1);
    const mixed=mergeJudgedTurn(old,{...input,sections:{},evaluatedRoles:[]});
    assert.equal(speed(state,mixed),1.2);
    assert.equal(speed(state,mergeJudgedTurn(old,input)),1);
});
test('同一默认数值有卡锚仍按原方向，保留真实动态偏移与本人条件画像',()=>{
    for(const [value,expected] of [[58,1.05],[50,1],[42,0.95]]){
        const state=prior(),f=state.characters.a.personality.facets['11'];
        Object.assign(f,{baseline:value,current:value,level:(value-50)/8,baselineSource:'card',anchorEvidence:{quote:'卡上明确说明',evidenceId:'a'}});
        assert.equal(speed(state,effect(state)),expected);
        assert.equal(effect(state).frame.personalityBaselines.a['11'],value);
    }
    const state=prior(),profile=state.characters.a.personality;
    profile.facets['11'].current+=4;
    const drifted=speed(state,effect(state));
    assert.ok(drifted>1 && drifted<1.2);
    profile.relationshipProfiles=[{code:'11',targetId:player,baseline:74,baselineSource:'card',evidenceId:'target',quote:'只对玩家'}];
    assert.equal(speed(state,effect(state)),1.15);
});

import { profileForEffects } from '../src/domain/personality/effect-profile.js';
test('缺证画像不产生情绪保留或欲望排序偏置，卡源、仅方向及旧版分别保留',()=>{
    const profile=restorePersonality();
    const raw=structuredClone(profile);
    const evaluate=p=>[emotionBaselines({personality:p},player,false,2,actor).personalityBaselines,rankWeightFor(p,'施虐／以痛为乐')];
    assert.deepEqual(evaluate(profileForEffects(profile,0)),[{fear:5.9,anxiety:5.9,attraction:5.9,anger:5.5},1.006]);
    assert.deepEqual(evaluate(profileForEffects(profile,1)),evaluate(undefined));
    assert.deepEqual(profile,raw);
    const quote='角色资料中有明示的长期偏向。';
    const anchors=['05','13','29'].map((code,i)=>({code,level:i===1?0:1,readingVersion:3,precision:'band',baselineSource:'card',
        stability:'general',scope:'shared',evidenceId:code,quote}));
    const card=reducePersonalityTurn(undefined,{characterId:actor,anchors}).state;
    assert.deepEqual(evaluate(profileForEffects(card,1)),[{fear:5.9,anger:5.5},1.006]);
    const direction=reducePersonalityTurn(undefined,{characterId:actor,
        anchors:[{...anchors[0],level:null,direction:1,precision:'direction'}]}).state;
    assert.equal(profileForEffects(direction,1).facets['05'].baseline,58);
    const after=structuredClone(profile);
    after.facets['29'].current=54;
    assert.equal(evaluate(profileForEffects(after,1))[1],0.997);
    assert.equal(after.facets['29'].current,54);
});
test('部分重判只更新本次成功的使用方，失败、未选人物和未选模块保持原规则',()=>{
    const state=prior(), next=effect(state), old=structuredClone(next);
    for(const module of ['emotion','desire','relationship'])delete old.frame[module+'ProfileTimingVersion'];
    const mixed=mergeJudgedTurn(old,{...next,sections:{emotion:{characters:[]},desire:{characters:[]}},failedSections:['desire'],
        evaluatedRoles:[{characterId:actor,modules:['emotion','desire']}]});
    assert.equal(mixed.frame.emotionProfileTimingOverrides.a,1);
    assert.equal(mixed.frame.emotionProfileTimingVersion,0);
    assert.deepEqual(mixed.frame.desireProfileTimingOverrides,{});
    assert.deepEqual(mixed.frame.relationshipProfileTimingOverrides,{});
    assert.equal(speed(state,mixed),1.2);
});

import { createDesireActorCheck } from '../src/judge/desire-actor.js';
import { verifiedPersonalitySource } from '../src/judge/response-evidence.js';

test('历史和 Anima 的引句边界不能截短他人姓名取得本人资格，真短名和全名照常入档', () => {
    const read = (full, quote, subject, peer, kind) => {
        const id = 'actor';
        const hist = { sourceKind:kind, characterId:id, speakerId:kind==='animaSlice'?undefined:id,
            speaker:kind==='animaSlice'?'Anima':subject,messageIndex:1,messageRef:'memory',text:full,isUser:false };
        const frame = { roles:[{characterId:id,name:subject,modules:['personality'],materials:[]}],
            knownTargets:[{characterId:'peer',name:peer}],currentUserId:'player',currentUserName:'玩家',
            current:[{messageRef:'floor',messageIndex:2,speakerId:id,speaker:subject,isUser:false,text:'屋外天色转暗。'}],
            initializePersonality:true,personalityInitIds:[id],cardOnlyInitialization:false,personalityAnchorValueVersion:3,
            allowStoryInitialization:true,storyMaterials:[hist],personalityStoryInitCodes:{[id]:['17']} };
        const anchor = { source:'story',code:'17',level:2,quote,messageIndex:1,messageRef:'memory',scope:'shared',stability:'general',
            basis:{kind:'pattern',factQuote:quote,reason:'长期归置物品。'} };
        const result = parseJudgeResponse(JSON.stringify({personality:{characters:[{characterId:id,anchors:[anchor]}]}}),frame);
        return result.sections.personality.characters[0].anchors?.length ?? 0;
    };
    const q='小星把所有工具按用途放回，每日如此。';
    for (const kind of ['animaSlice','chat']) {
        assert.equal(read('林'+q+'小星在听音乐。',q,'小星','林小星',kind),0);
        assert.equal(read('林小星在听音乐。'+q,q,'小星','林小星',kind),1);
        assert.equal(read('林'+q,'林'+q,'林小星','小星',kind),1);
    }
});

test('正文行动与独处证词不从较长姓名中借用主体，转述中确有本人行动仍保留',()=>{
    const check = (quote, name, other) => {
        const ctx = { currentUserId:'u',currentUserName:'玩家',roles:[{characterId:'a',name}],knownTargets:[{characterId:'b',name:other}],
            current:new Map([['m',{messageRef:'m',speakerId:'a',speaker:name,text:quote}]]) };
        const proof = {messageRef:'m',quote,passageStart:0,passageEnd:quote.length};
        const record = {sourceTag:'nonUser',sourceBasis:{kind:'solo',actual:true,actorQuote:name,factQuote:'打开箱子'}};
        return [createDesireActorCheck(ctx)('a',proof), verifiedPersonalitySource('a',record,proof,ctx)];
    };
    assert.deepEqual(check('林小星打开箱子。','小星','林小星'), [false,undefined]);
    assert.deepEqual(check('小星打开箱子。','小星','林小星'), [true,'nonUser']);
    assert.deepEqual(check('林小星打开箱子。','林小星','小星'), [true,'nonUser']);
    assert.equal(check('林小星说小星打开箱子。','小星','林小星')[0],true);
});

test('英文普通单词包含角色 ID 片段时，保留本人资料中无署名的独立人格描述', () => {
    const id='a', quote='Always puts all tools away in alphabetical order.';
    const role={characterId:id,name:'林星',modules:['personality'],materials:[quote]};
    const frame={roles:[role],currentUserId:'player',currentUserName:'玩家',
        current:[{messageRef:'floor',messageIndex:2,speakerId:id,speaker:role.name,isUser:false,text:'屋外天色转暗。'}],
        initializePersonality:true,personalityInitIds:[id],cardOnlyInitialization:true,personalityAnchorValueVersion:3,
        personalityInitCodes:{[id]:['17']}};
    const anchor={code:'17',level:2,quote,materialIndex:0,scope:'shared',stability:'general',
        basis:{kind:'pattern',factQuote:quote,reason:'长期按固定顺序整理物品。'}};
    const result=parseJudgeResponse(JSON.stringify({personality:{characters:[{characterId:id,anchors:[anchor]}]}}),frame);
    assert.equal(result.sections.personality.characters[0].anchors?.length,1);
});
