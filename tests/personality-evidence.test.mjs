import test from 'node:test';
import assert from 'node:assert/strict';
import { buildJudgeRequest } from '../src/judge/request.js';
import { parseJudgeResponse } from '../src/judge/response.js';
import { runJudgement } from '../src/judge/run.js';
import { pendingPersonalityAudit, mergePersonalityAudit } from '../src/judge/personality-audit.js';
import { reducePersonalityTurn, restorePersonality } from '../src/domain/personality/index.js';
import { presentPersonality } from '../src/panel/personality-readings.js';
import { retainPersonalityAnchors } from '../src/judge/personality.js';
import { createTurnRuntime } from '../src/platform/turn-runtime.js';
import { createChatArchive } from '../src/platform/chat-archive.js';
import { settleTurn } from '../src/domain/turn.js';

const id='actor.png',player='player';
const q='此人一向会在收工后把所有工具归回原位。';
const frame=(texts=[q],overrides={})=>({
    roles:[{characterId:id,name:'此人',modules:['personality'],materials:texts}],
    currentUserId:player,currentUserName:'小青',knownTargets:[],
    current:[{messageRef:'floor',messageIndex:30,speakerId:id,speaker:'此人',text:q+q}],
    personalityAnchorValueVersion:3,personalityEvidenceVersion:1,initializePersonality:true,
    personalityInitIds:[id],allowPersonalityAudit:true,...overrides,
});
const checked={card:'all',conditions:'all'};
const reading=(code,proofQuote,more={})=>({code,proofQuote,stability:'general',level:2,reason:'原文明示长期倾向',...more});
const fact=(quote=q,factQuote='把所有工具归回原位',more={})=>({
    quote, factQuote,materialIndex:0,kind:'trait',limits:{},readings:[reading('17',factQuote)],...more,
});
const wire=(facts,extra={})=>JSON.stringify({personality:{characters:[{characterId:id,facts,checked,...extra}]}});
const parse=(f,facts,extra)=>parseJudgeResponse(wire(facts,extra),f);
const row=p=>p.sections.personality.characters[0];
const anchors=p=>row(p).anchors??[];
const reload=p=>restorePersonality(JSON.parse(JSON.stringify(reducePersonalityTurn(undefined,{characterId:id,anchors:anchors(p)}).state)));
const history=(i,t)=>({characterId:id,speakerId:id,speaker:'此人',messageIndex:i,messageRef:'archive-message-ref-'+i,text:t,isUser:false});
const withStory=rows=>frame([],{storyMaterials:rows,bootstrapHistory:rows,allowStoryInitialization:true,
    personalityInitCodes:{[id]:[]},personalityStoryInitCodes:{[id]:['17']}});

test('取证版本独立，未启动的人格与旧帧不更换提示，不采纳 facts',()=>{
    const f=frame(), messages=buildJudgeRequest(f,{stage:'detail'});
    assert.ok(messages.some(m=>m.content.includes('facts 每项')));
    for(const extra of [{personalityEvidenceVersion:undefined},{personalityAnchorValueVersion:2},{initializePersonality:false}]){
        const old={...f,...extra};
        assert.ok(!buildJudgeRequest(old,{stage:'detail'}).some(m=>m.content.includes('facts 每项')));
        assert.equal(anchors(parse(old,[fact()])).length,0);
    }
    const accepted=parse(f,[fact()]);
    assert.equal(reload(accepted).facets['17'].baseline,66);
    assert.match(presentPersonality(reload(accepted)).facets['17'].anchorEvidence.label,/关键原文/);
});

test('未证动机、假设、表演、他评与事件不能使反向评分生效，合法的独立事实保留',()=>{
    const f=frame();
    for (const kind of ['event','mask','hearsay','hypothetical','unclear','choice','pattern']) {
        const p=parse(f,[{...fact(),kind,readings:[reading('13','收工后',{level:-3})]},fact()]);
        assert.deepEqual(anchors(p).map(a=>a.code),['17']);
        assert.equal(reload(p).facets['13'].anchorEvidence,undefined);
    }
    const t='他心想自己向来有不足，不能独占大家的功劳。';
    const x=fact(t,'不能独占大家的功劳',{readings:[reading('04','自己向来有不足')]});
    assert.equal(anchors(parse(frame([t]),[x])).length,0);
    assert.equal(anchors(parse(frame([t]),[{...x,kind:'self'}])).length,1);
});

test('同一事实独立证明两维，时间和用途必须同时保留，复述不增分',()=>{
    const t='他任职期间，为了获取订单一向编造报价误导客人。';
    const item=fact(t,'编造报价误导客人',{kind:'choice',habitQuote:'一向',motiveQuote:'为了获取订单',
        limits:{time:'任职期间',scene:'获取订单'},readings:[reading('01','编造报价',{level:-2}),reading('27','误导客人')]});
    const f=frame([t]), p=parse(f,[item,item]);
    const profile=reload(p);
    assert.deepEqual(anchors(p).map(a=>a.code).sort(),['01','27']);
    assert.equal(profile.conditionalEvidence.length,2);
    assert.ok(profile.conditionalEvidence.every(a=>a.contextId==='任职期间 · 获取订单'));
    assert.equal(profile.relationshipProfiles?.length??0,0);
    assert.match(presentPersonality(profile).facets['27'].readingDisplay.details[0].label,/获取订单/);
    const retained=retainPersonalityAnchors(p.sections.personality.characters,[],f,f,new Map([[id,['personality']]]));
    assert.deepEqual(retained[0].anchors.map(a=>a.contextId),anchors(p).map(a=>a.contextId));
    for (const change of [{limits:{time:'翌年'}},{limits:{other:'任职期间'}},{motiveQuote:'从未有过'},{habitQuote:null}]) {
        assert.equal(anchors(parse(f,[{...item,...change}])).length,0);
    }
});

test('同一人同一对象与阶段同时保留，不外溢到另一位玩家',()=>{
    const t='每当小青向他倾诉时，他总会因真正的亲近而不自在。';
    const card='## 阶段一：初见\n'+t;
    const a=fact(t,'他总会因真正的亲近而不自在',{limits:{stage:'初见',player:'小青',scene:'向他倾诉时'},readings:[reading('43','不自在')]});
    const saved=reload(parse(frame([card]),[a]));
    assert.equal(saved.conditionalEvidence[0].targetId,player);
    assert.match(saved.conditionalEvidence[0].stageQuote,/初见/);
    assert.equal(saved.conditionalEvidence[0].contextId,'向他倾诉时');
    for (const extra of [{currentUserId:'p2',currentUserName:'小红'}, {personalityInitIds:['other']}]){
        assert.equal(anchors(parse(frame([card],extra),[a])).length,0);
    }
    assert.equal(anchors(parse(frame([card]),[{...a,limits:{...a.limits,stage:'终局'}}])).length,0);
});

test('例外只限定原特质，不生成反向项或通用值，44 保留领域',()=>{
    const t='他评价下属一向宽厚，唯独无法容忍弄虚作假。';
    const a=fact(t,'评价下属一向宽厚',{limits:{except:'弄虚作假'},readings:[reading('14','宽厚')]});
    const saved=reload(parse(frame([t]),[a]));
    assert.equal(saved.conditionalEvidence.length,1);
    assert.match(saved.conditionalEvidence[0].contextId,/例外/);
    assert.equal(saved.facets['14'].baselineSource,'unknown');
    const s='他一向相信自己能独立编曲。';
    const claim=fact(s,'相信自己能独立编曲',{kind:'self',readings:[reading('44','相信自己能独立编曲',{domainQuote:'编曲',appraisalQuote:'相信自己能独立编曲'})]});
    assert.equal(anchors(parse(frame([s]),[claim]))[0].contextId,'编曲');
    delete claim.readings[0].domainQuote;
    assert.equal(anchors(parse(frame([s]),[claim])).length,0);
});

const historical=(s,part,extra={})=>fact(s.text,part,{
    materialIndex:undefined,messageRef:s.messageRef,messageIndex:s.messageIndex,...extra
});
const attempt=(f,call)=>runJudgement(f,{trigger:'manual',mode:'single',isCurrent:()=>true,call});
const response=content=>({content,finishReason:'stop'});

test('旧楼查漏按人和获准片段回指，补核后再走证据核验与落档',async()=>{
    const s=history(3,q), f=withStory([s]);
    const item=historical(s,'把所有工具归回原位');
    const phases=[];
    const result=await attempt(f,async(messages,{stage})=>{
        phases.push(stage);
        if(stage==='detail')return response(wire([{...item,readings:[]}]));
        const task=JSON.parse(messages.at(-2).content).pending[0];
        assert.equal(task.characterId,id);
        assert.equal(task.pending[0].factQuote,item.factQuote);
        assert.equal(task.pending[0].messageIndex,3);
        assert.deepEqual(task.remaining.story,['17']);
        assert.equal(task.remaining.conditions.length,59);
        assert.ok(task.remaining.conditions.includes('17'));
        assert.equal(task.remaining.card,undefined);
        assert.ok(!messages.some(m=>m.content.includes('fingerprint')));
        const ref=JSON.parse(messages.at(-1).content).bootstrapHistory[0].messageRef;
        return response(wire([{...item,messageRef:ref}],{checked:{story:'all',conditions:'all'}}));
    });
    assert.deepEqual(phases,['detail','personality-audit']);
    assert.equal(result.status,'accepted');
    assert.equal(result.diagnostics.find(d=>d.code==='personality-baseline-audit').recovered,1);
    assert.equal(reload(result.parsed).facets['17'].baseline,66);
    assert.deepEqual(row(result.parsed).factReview.checks.card,[]);
    assert.equal(result.diagnostics.some(d=>d.code==='personality-evidence-review-incomplete'),false);
});

test('用户、未来、异人、换回复、未授权片段和编造的待核词均不得回传为线索',()=>{
    const s=history(3,q), orig=historical(s,'把所有工具归回原位');
    for (const change of [{isUser:true},{speakerId:'else'},{messageIndex:31},
        {messageRef:'other'},{excerpts:['此人一向']},{sourceKind:'animaSlice',text:'另一人把所有工具归回原位。'}]) {
        const f=withStory([{...s,...change}]);
        const p=parse(f,[{...orig,messageIndex:change.messageIndex??s.messageIndex}]);
        assert.equal(anchors(p).length,0);
        assert.ok(!row(p).factReview.pending[0]?.pointer);
    }
    const f=frame();
    for (const item of [{...fact(),quote:'编造的引语',factQuote:'编造',readings:[]},{...fact(),source:'story'}]) {
        const parsed=parse(f,[item]), follow=pendingPersonalityAudit(f,parsed);
        assert.equal(anchors(parsed).length,0);
        const data=JSON.parse(buildJudgeRequest(follow,{stage:'detail'}).at(-2).content);
        assert.ok(!data.pending[0].pending[0].factQuote);
        assert.ok(!JSON.stringify(data).includes('编造的引语'));
    }
    const p=parse(f,[{...fact(),readings:[]}]), a=pendingPersonalityAudit(f,p);
    a.roles=[{...a.roles[0],materials:['另一段资料']}];
    const m=buildJudgeRequest(a,{stage:'detail'});
    assert.ok(!JSON.stringify(m).includes('所有工具'));
});

test('相同系列需要不同事件和不同出处，重述、方向不一、不同事实类型不凑次数',()=>{
    const t='此人散会后整理好所有文件。';
    const f=frame([q,t]);
    const a={...fact(),kind:'pattern',series:'整理',event:'第一次'};
    const b=fact(t,'整理好所有文件',{kind:'pattern',series:'整理',event:'第二次',materialIndex:1});
    assert.equal(anchors(parse(f,[a,b])).length,2);
    for(const extra of [{event:a.event},{series:'其他'},{readings:[reading('17',b.factQuote,{level:-2})]}]){
        assert.equal(anchors(parse(f,[a,{...b,...extra}])).length,0);
    }
    assert.equal(anchors(parse(f,[a,{...b,kind:'trait'}])).length,1);
    assert.equal(anchors(parse(frame([q,q]),[a,{...a,materialIndex:1,event:'第二次'}])).length,0);
});

test('补核超时、截断或漏报时已有提名照常生效，不重复请求、不缓存未查维度',async()=>{
    for (const status of ['timeout','truncated','incomplete','empty']) {
        const f=frame([q,'还有另一种长期习惯。']);
        const result=await attempt(f,async(_,{stage})=>{
            if(stage==='detail')return response(wire([fact()],{checked:{card:['17']}}));
            if(status==='timeout')throw new Error('timeout');
            if(status==='truncated')return {content:wire([fact()]),finishReason:'length'};
            if(status==='incomplete')return response('{}');
            return response(wire([],{checked:{}}));
        });
        assert.equal(result.calls,2);
        assert.equal(result.status,'accepted');
        assert.equal(reload(result.parsed).facets['17'].baseline,66);
        assert.ok(result.diagnostics.some(d=>d.code==='personality-evidence-review-incomplete'));
        assert.equal(row(result.parsed).noEvidenceCodes?.length??0,0);
    }
});

test('补核更正范围须同向同程度、不能偷删限定，缺反证种类不能撤回主判',()=>{
    const t='此人在修船时一向会在收工后把所有工具归回原位。';
    const f=frame([t,q]);
    const a=fact(t,'把所有工具归回原位');
    const limited={...a,limits:{scene:'修船时'}};
    const run=(before,after,extra={})=>{
        const p=parse(f,[before]), follow=pendingPersonalityAudit(f,p);
        const rev={ref:'p1',factQuote:a.factQuote,decision:'scope',reason:'范围漏报',test:'重看原文',...extra};
        const r=parse(follow,after,{intakeReviews:[rev]});
        mergePersonalityAudit(p,r,follow);
        return anchors(p);
    };
    assert.equal(run(a,[limited])[0].contextId,'修船时');
    assert.equal(run(a,[{...limited,readings:[reading('17',a.factQuote,{level:4})]}])[0].scope,'shared');
    assert.equal(run(limited,[a])[0].contextId,'修船时');
    assert.equal(run(a,[],{decision:'unsupported',counterQuote:'修船时'}).length,1);
    assert.equal(run(a,[],{decision:'unsupported',counterQuote:'并没有',counterKind:'denial'}).length,1);
});

test('宿主显式建档、整楼保存、重新打开与人格牌保留同一原文与基线',async()=>{
    const chat=[{is_user:true,name:'玩家',mes:'请帮忙整理一下。'},
        {name:'此人',original_avatar:id,mes:'此人走回自己的工作间，把工具逐件收好，然后关上走廊尽头的窗子。'}];
    const role={characterId:id,characterName:'此人',role:'char',modules:{personality:{analyze:true,inject:false}},materials:[q]};
    let ctx={chatId:'test',characterId:0,chatMetadata:{},name1:'玩家',chat}, saved;
    const options={getContext:()=>ctx,rulesVersion:'test',reduce:settleTurn,save:async live=>{saved=JSON.stringify(live);}};
    const archive=createChatArchive(options),stages=[];
    const runtime=createTurnRuntime({archive,getContext:()=>ctx,getRoles:()=>[role],getCurrentUserId:()=>player,
        getGuard:()=>({isValid:()=>true}),getPlayerProfile:()=>null,publish:()=>{},personalityAnchorValueVersion:3,personalityEvidenceVersion:1,
        getConfig:()=>({enabled:true,judgeEnabled:true,apiMode:'direct',apiUrl:'https://example.invalid',apiKey:'test',
            model:'fixture',maxCharactersPerCall:1,contextWindow:6,maxTokens:2048,injectEnabled:true}),
        call:async(_,messages,{stage})=>{
            stages.push(stage);
            assert.ok(messages.some(message=>message.content.includes('facts 每项')));
            return response(wire([fact()]));
        }});
    await runtime.initialize('fromNow',[id]);
    const turn=await runtime.run({trigger:'manual',selectedIds:new Set([id])});
    assert.equal(turn.status,'accepted',turn.reason);
    assert.deepEqual(stages,['detail']);
    ctx=JSON.parse(saved);
    const reopened=await createChatArchive(options).open({currentUserId:player});
    const profile=reopened.state.characters[id].personality;
    const facet=profile.facets['17'];
    assert.deepEqual([facet.readingVersion,facet.baseline,facet.current,facet.anchorEvidence.quote],[3,66,66,q]);
    assert.equal(facet.anchorEvidence.basis.fact.proofQuote,fact().factQuote);
    assert.match(presentPersonality(profile).facets['17'].anchorEvidence.label,/关键原文/);
});

test('改变范围需要额外的限制，不能把习惯的宾语再当作条件，独立限制可以改',()=>{
    const cases=[
        ['此人历来喜欢结伴旅行。','喜欢结伴旅行','结伴旅行','喜欢结伴旅行','shared'],
        ['在出差期间，此人一向很享受与人相处。','很享受与人相处','出差期间','很享受与人相处','conditional'],
        ['此人只在值班时喜欢与其他人一起工作。','只在值班时喜欢与其他人一起工作','值班时','喜欢与其他人一起工作','conditional']
    ];
    for(const [quote,part,scene,proof,expected] of cases) {
        const f=frame([quote,q]);
        const a=fact(quote,part,{readings:[reading('11',part)]});
        const p=parse(f,[a]), follow=pendingPersonalityAudit(f,p);
        const r=parse(follow,[{...a,limits:{scene},readings:[reading('11',proof)]}],{
            intakeReviews:[{ref:'p1',decision:'scope',factQuote:part,reason:'复核',test:'尝试限制'}]
        });
        assert.equal(anchors(r).length,1);
        mergePersonalityAudit(p,r,follow);
        assert.equal(anchors(p).length,1);
        assert.equal(anchors(p)[0].scope,expected);
    }
});

test('既有通用读数仍可核查条件，同来源独立相反证据保留分歧，不按次数计分',()=>{
    const f=frame([q],{personalityInitCodes:{[id]:['19']}});
    const p=parse(f,[],{checked:{card:'all',conditions:['19']}});
    const follow=pendingPersonalityAudit(f,p);
    assert.ok(follow.personalityAuditCodes[id].includes('17'));
    assert.ok(!follow.personalityInitCodes[id].includes('17'));
    assert.equal(anchors(parse(follow,[fact()])).length,0);
    const t='此人常年随手乱放物品。';
    const other=fact(t,'随手乱放物品',{materialIndex:1,readings:[reading('17','乱放',{level:-3})]});
    const state=reload(parse(frame([q,t]),[fact(),fact(),other])).facets['17'];
    assert.equal(state.readingReview.length,2);
    assert.equal(state.baselineSource,'unknown');
});

test('补核不能只改存疑事实的类别，明确常态漏标与新引句仍可补建',()=>{
    const t='他总能整理好工具，平日里也一贯把它们放回原处。';
    const f=frame([t,q]);
    const item=fact(t,'总能整理好工具',{readings:[reading('17','整理好工具')]});
    const add=(kind,after)=>{
        const p=parse(f,[{...item,kind,readings:[]}]);
        const audit=pendingPersonalityAudit(f,p);
        const r=parse(audit,after);
        mergePersonalityAudit(p,r,audit);
        return anchors(p);
    };
    const changed={...item,kind:'pattern',habitQuote:'总'};
    for (const kind of ['event','mask','hearsay','hypothetical','unclear']) {
        assert.equal(add(kind,[changed]).length,0);
        assert.equal(add(kind,[{...changed,factQuote:'整理好工具',habitQuote:undefined,kind:'trait'}]).length,0);
        assert.equal(add(kind,[{...changed,habitQuote:'一贯',readings:[reading('17','把它们放回原处')]}]).length,1);
        assert.equal(add(kind,[{...fact(),materialIndex:1}]).length,1);
    }
    assert.equal(add('trait',[changed]).length,1);
});

test('既有一维后补另一维，需要能区分的依据，允许同一事实两种独立证明',()=>{
    const t='他一贯用虚假数字误导买家接受报价。';
    const f=frame([t,q]);
    const a=fact(t,'用虚假数字误导买家接受报价',{readings:[reading('01','虚假数字',{level:-3})]});
    const add=proof=>{
        const p=parse(f,[a]), audit=pendingPersonalityAudit(f,p);
        const r=parse(audit,[{...a,readings:[reading('27',proof)]}]);
        mergePersonalityAudit(p,r,audit);
        return anchors(p).map(a=>a.code).sort();
    };
    assert.deepEqual(add('虚假数字'),['01']);
    assert.deepEqual(add('误导买家接受报价'),['01','27']);
});

test('原未分维的条件行为再提报，应指出具体行为，明确设定不要求二次证明',()=>{
    const t='设备检修时他总会把所有工具归回原位。';
    const f=frame([t,q]);
    const whole=t.slice(0,-1);
    const a=fact(t,whole,{kind:'pattern',habitQuote:'总会',limits:{scene:'设备检修时'},readings:[]});
    const add=(kind,proof)=>{
        const p=parse(f,[{...a,kind}]), audit=pendingPersonalityAudit(f,p);
        const r=parse(audit,[{...a,kind,readings:[reading('17',proof)]}]);
        mergePersonalityAudit(p,r,audit);
        return anchors(p);
    };
    assert.equal(add('pattern',whole).length,0);
    assert.equal(add('pattern','把所有工具归回原位')[0].contextId,'设备检修时');
    assert.equal(add('trait',whole)[0].contextId,'设备检修时');
});

test('仅靠多次独立行为建档，改写其中一条后，孤证不得留存或叠加',()=>{
    const t='此人散会后整理好所有文件。';
    const f=frame([q,t]);
    const a={...fact(),kind:'pattern',series:'整理',event:'一'};
    const b=fact(t,'整理好所有文件',{kind:'pattern',series:'整理',event:'二',materialIndex:1});
    const p=parse(f,[a,b]);
    const kept=next=>retainPersonalityAnchors(JSON.parse(JSON.stringify(p.sections.personality.characters)),[],
        f,next,new Map([[id,['personality']]])).flatMap(r=>r.anchors??[]);
    assert.equal(kept(frame([t,q])).length,2);
    assert.equal(kept(frame([q,'另一条无关资料。'])).length,0);
    assert.match(presentPersonality(reload(p)).facets['17'].anchorEvidence.label,/独立事件/);
    const first=parse(f,[{...a,kind:'event',readings:[]},{...b,kind:'event',readings:[]}]);
    const audit=pendingPersonalityAudit(f,first);
    assert.equal(anchors(parse(audit,[a,b])).length,2);
    assert.equal(anchors(parse(audit,[a])).length,0);
});

test('重判同一位置明确收窄后不再把旧通用结论补回来',()=>{
    const t='设备检修时他总会把所有工具归回原位。';
    const f=frame([t]), a=fact(t);
    const old=parse(f,[a]), narrow=parse(f,[{...a,limits:{scene:'设备检修时'}}]);
    const rows=retainPersonalityAnchors(old.sections.personality.characters,narrow.sections.personality.characters,
        f,f,new Map([[id,['personality']]]));
    assert.deepEqual(rows.flatMap(r=>r.anchors.map(a=>a.scope)),['conditional']);
});

test('未提供、只读卡、不可用、部分可用和已核无证分开，不能为未来证据再请求一次',()=>{
    const s=history(3,q);
    const empty=parse(frame(),[]);
    assert.equal(row(empty).factReview.sources.story.state,'not-offered');
    assert.ok(row(empty).noEvidenceCodes.includes('17'));
    const only=parse({...withStory([s]),cardOnlyInitialization:true},[],{checked:{story:'all'}});
    assert.equal(row(only).factReview.sources.story.state,'card-only');
    assert.deepEqual(row(only).factReview.checks.story,[]);
    const future=withStory([history(31,q)]), invalid=parse(future,[]);
    assert.equal(row(invalid).factReview.sources.story.state,'ineligible');
    assert.equal(pendingPersonalityAudit(future,invalid),null);
    const f={...withStory([s]),bootstrapCoverage:{personalityReviewIncomplete:true}};
    const partial=parse(f,[historical(s,'把所有工具归回原位')],{checked:{story:'all',conditions:'all'}});
    assert.equal(row(partial).factReview.sources.card.state,'not-supplied');
    assert.equal(row(partial).factReview.sources.story.state,'partial');
    assert.deepEqual(row(partial).factReview.checks.story,['17']);
    assert.equal(row(partial).noEvidenceCodes,undefined);
    assert.equal(anchors(partial).length,1);
});

const scopedFrame=(t,opts)=>frame([t,q],{personalityConditionVersion:1,...opts});
const scopeChange=(a,addLimits,more={})=>({ref:'p1',decision:'scope',factQuote:a.factQuote,addLimits,
    reason:'需同时保留活动和适用对象',test:'移除后会错误外推同一活动中的其他对象',...more});
function reviewScope(f,initial,reviews=[],extraFacts=[]) {
    const original=parse(f,initial);
    const follow=pendingPersonalityAudit(f,original);
    assert.ok(follow);
    const repair=parse(follow,extraFacts,{intakeReviews:reviews});
    mergePersonalityAudit(original,repair,follow);
    return original;
}

test('受益对象只缩小原范围，读档与看板保留原文，不启用关系修正或共享基线',()=>{
    const t='他在值班时总会把新人的需要放在首位。';
    const a=fact(t,'把新人的需要放在首位',{limits:{scene:'值班时'},readings:[reading('39','新人的需要放在首位')]});
    const f=scopedFrame(t);
    const old=anchors(parse(f,[a]))[0];
    const p=reviewScope(f,[a],[scopeChange(a,{subject:'新人'})]);
    const [v]=anchors(p);
    assert.equal(v.contextId,'值班时 · 对象「新人」');
    assert.equal(anchors(p).length,1);
    for(const k of ['code','level','direction','value','stability','evidenceId','quote']) assert.equal(v[k],old[k]);
    const s=reload(p);
    assert.equal(s.conditionalEvidence.length,1);
    assert.equal(s.relationshipProfiles?.length??0,0);
    assert.ok(!s.facets['39'].anchorEvidence);
    assert.match(presentPersonality(s).facets['39'].readingDisplay.details[0].label,/值班时 · 对象「新人」/);
    assert.equal(retainPersonalityAnchors(p.sections.personality.characters,[],f,f,new Map([[id,['personality']]]))[0].anchors[0].contextId,v.contextId);
});

test('无效范围、虚构对象、已知他人、重号、假玩家、越权字段均不能改原项',()=>{
    const t='小青和小林都知道此人在值班时总会把新人的需要放在首位。';
    const f=scopedFrame(t,{knownTargets:[{characterId:'lin',name:'小林'}]});
    const a=fact(t,'把新人的需要放在首位',{limits:{scene:'值班时'},readings:[reading('39','新人的需要放在首位')]});
    const before=anchors(parse(f,[a]));
    assert.equal(before.length,1);
    const normal=scopeChange(a,{subject:'新人'});
    for(const bad of [{},{subject:'不存在'},{subject:'小青'},{subject:'小林'},{player:'小青'},{scene:'新人'},
        {subject:'值班'},{subject:'值班时'},{subject:'新人',direction:-1},{subject:' '},{subject:17},{until:a.factQuote}]) {
        assert.deepEqual(anchors(reviewScope(f,[a],[scopeChange(a,bad)])),before);
    }
    for(const list of [[normal,normal],[{...normal,ref:'p99'}],[{...normal,factQuote:'新人'}],[{...normal,test:''}]]) {
        assert.deepEqual(anchors(reviewScope(f,[a],list)),before);
    }
    assert.deepEqual(anchors(reviewScope({...f,personalityConditionVersion:undefined},[a],[normal])),before);
});

test('自评截止只保存当时的方向和领域，不能推断今天反向，改楼后不沿用',()=>{
    const t='此人一直对自己的编曲水平很有信心，直到首演失败才开始动摇。';
    const s=history(12,t);
    const f={...withStory([s]),personalityStoryInitCodes:{[id]:['44']},personalityConditionVersion:1};
    const a={kind:'self',quote:t,factQuote:'对自己的编曲水平很有信心',limits:{scene:'编曲'},
        messageRef:s.messageRef,messageIndex:12,readings:[reading('44','编曲水平很有信心',{domainQuote:'编曲',appraisalQuote:'很有信心'})]};
    const p=reviewScope(f,[a],[scopeChange(a,{until:'首演失败'})]);
    const saved=reload(p);
    assert.equal(anchors(p).length,1);
    assert.equal(anchors(p)[0].contextId,'编曲 · 「首演失败」之前');
    assert.equal(saved.conditionalEvidence[0].level,2);
    assert.ok(!saved.facets['44'].anchorEvidence);
    assert.equal(retainPersonalityAnchors(p.sections.personality.characters,[],f,f,new Map([[id,['personality']]]))[0].anchors[0].contextId,anchors(p)[0].contextId);
    const changed=history(12,t.replace('失败','成功'));
    const g={...f,storyMaterials:[changed],bootstrapHistory:[changed]};
    assert.equal(retainPersonalityAnchors(p.sections.personality.characters,[],f,g,new Map([[id,['personality']]])).length,0);
});

test('同一倾向的并列内容整组逐字验证，漏一项不得降为通用，旧协议不接收新字段',()=>{
    const t='他一向不肯主动透露自己的病情和收入。';
    const f=scopedFrame(t);
    const a=fact(t,'不肯主动透露自己的病情和收入',{limits:{subject:['病情','收入']},readings:[reading('60','不肯主动透露',{level:-2})]});
    const p=reviewScope(f,[],[],[a,a]);
    assert.equal(anchors(p).length,1);
    assert.equal(reload(p).conditionalEvidence[0].contextId,'对象「病情」或「收入」');
    for (const subject of [[],['病情'],['病情','学业'],['病情','病情'],['收入','病情'],['病情','情'],['自己的','自己的病情'],['病情',{}]]) {
        assert.equal(anchors(reviewScope(f,[],[],[{...a,limits:{subject}}])).length,0);
    }
    assert.equal(anchors(parse(f,[a])).length,0);
    assert.equal(anchors(reviewScope(frame([t,q]),[],[],[a])).length,0);
});

test('首轮提示不变，原协议原补核，混合材料先补证，再复核已确认的限定',()=>{
    const t='此人一向会整理文件，但只有在清点库存时才反复核实每一笔。';
    const f=scopedFrame(t);
    const old={...f,personalityConditionVersion:undefined};
    const messages=x=>buildJudgeRequest(x,{stage:'detail'});
    const follow=(x,items)=>messages(pendingPersonalityAudit(x,parse(x,items)));
    const a=fact(t,'一向会整理文件');
    const b=fact(t,'反复核实每一笔',{kind:'pattern',limits:{scene:'清点库存时'},readings:[]});
    assert.deepEqual(messages(f),messages(old));
    assert.deepEqual(follow(f,[]),follow(old,[]));
    assert.deepEqual(follow(f,[a,b]),follow(old,[a,b]));
    const bad={...b,readings:[reading('19','虚构证据')]};
    assert.deepEqual(follow(f,[a,bad]),follow(old,[a,bad]));
    const detail=JSON.stringify(follow(f,[a]));
    assert.match(detail,/addLimits/);
    assert.doesNotMatch(detail,/personalityScopeBases|evidenceId|hasLimit/);
    assert.doesNotMatch(JSON.stringify(follow(old,[a])),/addLimits/);
});

test('不能把引文中的第二人称、其他已知人物或转述对象当作当前玩家',()=>{
    const t='她在给读者的信里写道，她总是替你把所有事情安排妥当。';
    const f=scopedFrame(t);
    const a=fact(t,'她总是替你把所有事情安排妥当',{limits:{player:'你'}});
    assert.equal(anchors(reviewScope(f,[],[],[a])).length,0);
    const s='每当小青需要帮忙时，他总会把所有工具归回原位。';
    const linked=fact(s,'把所有工具归回原位',{limits:{player:'小青'}});
    assert.equal(anchors(reviewScope(scopedFrame(s),[],[],[linked]))[0].targetId,player);
    assert.equal(anchors(reviewScope(scopedFrame(s,{currentUserName:'小黄',currentUserId:'p2',
        knownTargets:[{name:'小青',characterId:player}]}),[],[],[linked])).length,0);
});

test('表演不能自行转正，另有固定模式的原话才可证明针对特定内容的反差',()=>{
    const t='惯常做法：他用夸张的笑容掩盖内心的惶恐。';
    const f=scopedFrame(t);
    const m=fact(t,'用夸张的笑容掩盖内心的惶恐',{kind:'mask',readings:[]});
    const a={...m,kind:'pattern',limits:{subject:'惶恐'},readings:[reading('50','掩盖内心的惶恐',{level:-2})]};
    assert.equal(anchors(reviewScope(f,[m],[],[{...a,habitQuote:'笑容'}])).length,0);
    assert.equal(anchors(reviewScope(f,[m],[],[{...a,habitQuote:'自幼'}])).length,0);
    const p=reviewScope(f,[m],[],[{...a,habitQuote:'惯常做法'}]);
    assert.equal(anchors(p).length,1);
    assert.equal(reload(p).conditionalEvidence[0].contextId,'对象「惶恐」');
    assert.ok(!reload(p).facets['50'].anchorEvidence);
});

test('原词限于同句，不接受否定、截断、混入时点或偷绑目标的范围建议',()=>{
    const t='此人在备课时总会把教具摆好，并非为了节日。明日放假。';
    const f=scopedFrame(t);
    const a=fact(t.split('。')[0]+'。','把教具摆好',{limits:{scene:'备课时'}});
    const original=anchors(parse(f,[a]));
    assert.equal(original.length,1);
    for(const add of [{subject:'明日'},{subject:'为了节日'},{until:'教具'},{targetId:'player'},{subject:'教具',scene:'备课时'}]){
        assert.deepEqual(anchors(reviewScope(f,[a],[scopeChange(a,add)])),original);
    }
});

test('旧楼未定维的惯常动作保持原查漏，不以频率代替影响维度的证据，不发本地标记',()=>{
    const t='平日里他一到家就把钥匙放回原位，今晚出门才发现自己忘了带钥匙。';
    const s=history(9,t);
    const f={...withStory([s]),personalityConditionVersion:1};
    const item={messageIndex:s.messageIndex,messageRef:s.messageRef,kind:'pattern',
        quote:t,factQuote:'平日里他一到家就把钥匙放回原位',habitQuote:'平日里',limits:{},readings:[]};
    const prompt=(which,a)=>JSON.stringify(buildJudgeRequest(pendingPersonalityAudit(which,parse(which,[a])),{stage:'detail'}));
    assert.equal(prompt(f,item),prompt(withStory([s]),item));
    assert.doesNotMatch(prompt(f,item),/habitual|hasLimit|fingerprint/);
    for(const a of [{...item,habitQuote:'一贯'},{...item,kind:'event'},{...item,messageRef:'other'}]){
        assert.equal(prompt(f,a),prompt(withStory([s]),a));
    }
});

test('核对相邻解释和抽象标签时可保留彼此独立的依据，不能由补核改动原分数',()=>{
    const t='他为下属着想，总把紧张藏在笑容下面，却常主动跟朋友说起自己的烦恼。';
    const f=scopedFrame(t);
    const a=fact(t,'总把紧张藏在笑容下面',{readings:[reading('50','藏在笑容下面',{level:-2})]});
    const open=fact(t,'他为下属着想',{readings:[]});
    const b=fact(t,'常主动跟朋友说起自己的烦恼',{limits:{subject:'朋友'},readings:[reading('60','主动跟朋友说起自己的烦恼')]});
    const audit=pendingPersonalityAudit(f,parse(f,[a,open]));
    const messages=JSON.stringify(buildJudgeRequest(audit,{stage:'detail'}));
    assert.match(messages,/自主决定/);
    assert.match(messages,/未定维|尚未定维/);
    const p=reviewScope(f,[a,open],[scopeChange(a,{subject:'紧张'})],[b]);
    assert.deepEqual(anchors(p).map(x=>[x.code,x.level,x.contextId]).sort(),[['50',-2,'对象「紧张」'],['60',2,'对象「朋友」']]);
    const saved=reload(p);
    assert.equal(saved.conditionalEvidence.length,2);
    assert.equal(saved.relationshipProfiles?.length??0,0);
});
