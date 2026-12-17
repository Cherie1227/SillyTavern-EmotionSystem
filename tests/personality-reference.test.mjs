import test from 'node:test';
import assert from 'node:assert/strict';
import {buildJudgeRequest} from '../src/judge/request.js';
import {parseJudgeResponse} from '../src/judge/response.js';
import {prepareTurnFrame,settleTurn} from '../src/domain/turn.js';
import {PERSONALITY_LABELS} from '../src/domain/personality-labels.js';
import {initialReview,reviewStatus} from '../src/domain/personality/initial-review.js';
import {profileForEffects} from '../src/domain/personality/effect-profile.js';
import {personalityParameters,pendingInitials,reducePersonalityTurn,restorePersonality} from '../src/domain/personality/index.js';
import {presentPersonality} from '../src/panel/personality-readings.js';

const id='actor.png',player='player',q='此人一向会在收工后把所有工具归回原位。';
const codes=Object.keys(PERSONALITY_LABELS).sort();
const frame=(n=0,overrides={})=>({
    roles:[{characterId:id,name:'此人',modules:['personality'],materials:[q]}],
    currentUserId:player,currentUserName:'小青',knownTargets:[],
    current:[{messageRef:'floor'+n,messageIndex:30+n,speakerId:id,speaker:'此人',text:q,turnId:'turn'+n}],
    personalityAnchorValueVersion:4,personalityReferenceVersion:1,personalityEvidenceVersion:1,
    personalityConditionVersion:1,personalityAdmissionVersion:1,bootstrapVersion:1,
    ...(n===0 && {initializePersonality:true,personalityInitIds:[id],allowPersonalityAudit:true,
        personalityInitCodes:{[id]:codes},personalityStoryInitCodes:{[id]:[]}}),
    ...overrides,
});
const roster=f=>buildJudgeRequest(f).flatMap(m=>{try{return [JSON.parse(m.content)]}catch{return []}}).find(x=>x.roles);
const parse=(f,data)=>parseJudgeResponse(JSON.stringify({personality:{characters:[{characterId:id,...data}]}}),f);
const row=p=>p.sections.personality.characters[0];
const read=(extra={},f=frame())=>parse(f,{checked:{card:'all',conditions:'all'},facts:[
    {quote:q,factQuote:'把所有工具归回原位',materialIndex:0,kind:'trait',limits:{},
    readings:[{code:'17',proofQuote:'把所有工具归回原位',stability:'general',level:3,reason:'明示长期习惯',...extra}]}]});
const settle=(previous,f,p)=>settleTurn(previous,{frame:f,sections:p.sections});
const profile=s=>s.characters[id].personality;
const reload=x=>JSON.parse(JSON.stringify(x));
const score={scoreReason:'很少例外',scoreQuote:'一向',value:76};
const initial=()=>settle(undefined,prepareTurnFrame(undefined,frame(),{}),parse(frame(),{facts:[],checked:{card:'all',conditions:'all'}}));

test('all 59 criteria are requested once, without adding a reviewer for a new baseline',()=>{
    const all=roster(frame()).reviewGroups;
    assert.deepEqual(all.map(g=>g.length),[12,12,6,2,13,14]);
    assert.deepEqual(all.flat().sort(),codes);
    assert.equal(roster(frame(0,{personalityAnchorValueVersion:3,personalityReferenceVersion:undefined})).reviewGroups,undefined);
});
test('a 50 reference is visible, unmeasured, absent from effects and next request, and round-trips',()=>{
    const s=reload(initial()),p=restorePersonality(profile(s)),shown=presentPersonality(p);
    assert.equal(Object.keys(p.facets).length,59);
    assert.equal(Object.values(p.facets).filter(f=>f.referenceOnly && f.level===null && f.baseline===50 && f.current===50).length,57);
    assert.equal(shown.facets['02'].current,50);
    assert.equal(shown.facets['42'].baseline,50);
    assert.equal(p.facets['54'].baseline,null);
    assert.equal(p.facets['55'].current,null);
    assert.equal(p.facets['30'],undefined);
    assert.equal(Object.values(p.facets).some(f=>f.anchorEvidence),false);
    assert.equal(profileForEffects(p,1).facets['02'],undefined);
    assert.deepEqual(prepareTurnFrame(s,frame(1),{}).personalityBaselines[id],{});
    assert.equal(shown.facets['02'].readingDisplay.review,'unknown');
});
test('reviewed unknown, incomplete review, conflict, conditions and direction remain distinguishable',()=>{
    const f=frame(),done=row(read()).factReview;
    assert.equal(initialReview(f,id,[],true)['17'],'incomplete');
    assert.equal(initialReview(f,id,[{factReview:{...done,auditPending:[{code:'17'}]}}])['17'],'incomplete');
    assert.equal(initialReview(f,id,[{factReview:done}])['17'],'checked');
    assert.equal(reviewStatus({reviewState:'incomplete'}),'incomplete');
    assert.equal(reviewStatus({reviewState:'checked'},true),'conditional');
    assert.equal(reviewStatus({readingReview:[{}]}),'conflict');
    const p=profile(settle(undefined,f,read({level:undefined,direction:1})));
    assert.equal(reviewStatus(p.facets['17']),'direction');
    assert.equal(p.facets['17'].current,50);
    assert.equal(profileForEffects(p,1).facets['17'],undefined);
});
test('same value, different meaning: supported 50 and 58 are both passed downstream',()=>{
    for(const [level,value] of [[0,50],[1,58],[3,76]]) {
        const s=settle(undefined,frame(),read({level,...score,value}));
        const p=profile(s),facet=p.facets['17'];
        assert.equal(facet.baseline,value);
        assert.equal(facet.current,value);
        assert.equal(reviewStatus(facet),'scored');
        assert.equal(profileForEffects(p,1).facets['17'].baseline,value);
        assert.equal(prepareTurnFrame(s,frame(1),{}).personalityBaselines[id]['17'],value);
        assert.equal(restorePersonality(reload(p)).facets['17'].baseline,value);
    }
});
test('existing v3, unmarked and prior v4 trial profiles are not converted',()=>{
    for(const version of [undefined,3,4]) {
        const old=frame(0,{personalityAnchorValueVersion:version,personalityReferenceVersion:undefined});
        const p=profile(settle(undefined,prepareTurnFrame(undefined,old,{}),parse(old,{facts:[],checked:{card:'all',conditions:'all'}})));
        assert.equal(p.referenceVersion,undefined);
        assert.equal(p.facets['01'].baseline,58);
        assert.equal(p.facets['13'].baseline,50);
        assert.equal(p.facets['42'].level,null);
        assert.deepEqual(restorePersonality(reload(p)),p);
    }
});
test('a supported within-band score differs from the fallback, and invalid estimates never escape the band',()=>{
    assert.equal(profile(settle(undefined,frame(),read(score))).facets['17'].baseline,76);
    for(const data of [{},{...score,value:78},{...score,scoreQuote:'没有的程度词'},{...score,value:72.6}]) {
        const f=profile(settle(undefined,frame(),read(data))).facets['17'];
        assert.equal(f.baseline,74);
        assert.equal(f.precision,'band');
    }
});

import {runJudgement} from '../src/judge/run.js';
test('backfill cannot turn an empty scout into a second billed request',async()=>{
    const f=prepareTurnFrame(series(),frame(9),{});
    f.current[0]={...f.current[0],text:q.repeat(20),isUser:false};
    for(const [trigger,mode,expected] of [['automatic','two-stage',['scout']],['manual','single',['detail']]]) {
        const seen=[];
        const result=await runJudgement(f,{trigger,mode,isCurrent:()=>true,call:async(messages,{stage})=>{
            seen.push(stage);
            if (stage==='scout') {
                assert.ok(!JSON.stringify(messages).includes('personalityBackfill'));
                return {content:'{"candidates":[]}',finishReason:'stop'};
            }
            assert.ok(JSON.stringify(messages).includes('personalityBackfill'));
            return {content:JSON.stringify({personality:{characters:[{characterId:id,backfill:[fill]}]}}),finishReason:'stop'};
        }});
        assert.deepEqual(seen,expected,result.status+' '+result.reason);
        if(trigger==='automatic') assert.equal(result.status,'no-change');
        else {
            assert.equal(result.status,'accepted');
            assert.equal(row(result.parsed).anchors[0].value,68);
        }
    }
});
test('a direction scoped to one relationship keeps the original conditional profile and no general score',()=>{
    const anchor={characterId:id,code:'02',readingVersion:4,precision:'direction',direction:1,level:null,
        evidenceId:'ct',quote:'只在与玩家分工时他才重视分配公平。',scope:'conditional',
        targetId:player,baselineSource:'card',stability:'general'};
    const newP=reducePersonalityTurn(undefined,{characterId:id,anchors:[anchor],referenceVersion:1}).state;
    assert.equal(newP.relationshipProfiles[0].targetId,player);
    assert.equal(newP.facets['02'].level,null);
    assert.equal(newP.facets['02'].baseline,50);
    assert.equal(presentPersonality(newP).facets['02'].readingDisplay.review,'conditional');
    const legacy=reducePersonalityTurn(undefined,{characterId:id,anchors:[anchor]}).state;
    assert.equal(legacy.relationshipProfiles[0].baseline,58);
    assert.deepEqual(newP.relationshipProfiles,legacy.relationshipProfiles);
    for (const code of ['02','35']) {
        const args={characterId:id,anchors:[{...anchor,code,stageQuote:'工作期间'}]};
        const unscored=reducePersonalityTurn(undefined,args).state;
        const upgraded=reducePersonalityTurn(undefined,{...args,referenceVersion:1}).state;
        assert.equal(upgraded.relationshipProfiles,undefined);
        assert.deepEqual(upgraded.conditionalEvidence,unscored.conditionalEvidence);
        assert.equal(upgraded.facets[code].current,50);
    }
});
test('replacing a historical floor and a repeated quotation cannot re-offer the same observations',()=>{
    const s=series();
    assert.equal(prepareTurnFrame(s,frame(9),{},{replacing:true}).personalityBackfill,undefined);
    const done=prepareTurnFrame(s,frame(9),{});
    const declined=settle(s,done,parse(done,{observations:[]}));
    assert.equal(prepareTurnFrame(add(declined,6,sample[0]),frame(10),{}).personalityBackfill,undefined);
});
const sample=['他给货架贴上分类标签。','收工后他逐一收好工具。','他把资料按日期分格。','他总是按目录收纳图纸。','他整理好备用器材。','他按次序放好标本。'];
const count=personalityParameters('17','general',1).minNet;
function add(s,n,text=sample[n-1],speakerId=id,contextId='place'+n) {
    const messageRef='floor'+n;
    const f=prepareTurnFrame(s,frame(n,{current:[{messageRef,speakerId,speaker:'此人',text,messageIndex:30+n}]}),{});
    const p=parse(f,{observations:[{messageRef,quote:text,code:'17',sourceType:'present',contextId,direction:1}]});
    assert.equal(row(p).observations.length,1);
    assert.equal(!!row(p).observations[0].ownedSource,speakerId===id);
    return settle(s,f,p);
}
const series=(build=add)=>{
    let s=initial();
    for(let i=1;i<=count;i++) s=build(reload(s),i);
    return s;
};
const fill={code:'17',owner:'self',scope:'shared',refs:Array.from({length:count},(_,i)=>i+1),
    level:2,stability:'general',reason:'在不同地点反复按规则收纳',scoreQuote:'逐一',scoreReason:'持续整理',value:68};
test('only repeated, attributable, independent observations are offered, for this player only',()=>{
    for(const s of [series((s,i)=>add(s,i,sample[0])),series((s,i)=>add(s,i,sample[i-1],'other.png')),
        series((s,i)=>add(s,i,sample[i-1],id,'same'))]) {
        assert.equal(prepareTurnFrame(s,frame(9),{}).personalityBackfill,undefined);
    }
    const s=series();
    assert.equal(prepareTurnFrame(s,frame(9,{currentUserId:'another'}),{}).personalityBackfill,undefined);
    for(const key of ['sliceOnlyInitialization','cardOnlyInitialization','replacing']) {
        assert.equal(prepareTurnFrame(s,frame(9,{[key]:true}),{}).personalityBackfill,undefined);
    }
    const p=profile(s),points=p.facets['17'].pendingEvidence;
    assert.equal(points.length,count);
    assert.equal(pendingInitials(p,player,null).length,1);
    const reject=changes=>pendingInitials({...p,facets:{'17':{...p.facets['17'],...changes}}},player,null);
    assert.deepEqual(reject({direction:-1}),[]);
    assert.deepEqual(reject({code:'44'}),[]);
    assert.deepEqual(reject({pendingEvidence:points.map(x=>({...x,turnId:'one'}))}),[]);
    assert.deepEqual(reject({pendingEvidence:points.map((x,i)=>({...x,direction:i?-1:1}))}),[]);
    assert.deepEqual(reject({code:'14',pendingEvidence:points.map(p=>({...p,sourceTag:'user'}))}),[]);
    const reset=reducePersonalityTurn(p,{characterId:id,turnId:'later',deltaMinutes:1e7,storyMinute:1e7});
    assert.deepEqual(pendingInitials(reset.state,player,1e7),[]);
});
test('ordinary follow-up supplies baseline and current together and never produces a +18 drift',()=>{
    const s=series(),f=prepareTurnFrame(s,frame(9),{});
    assert.equal(profile(s).facets['17'].current,50);
    const tasks=roster(f).personalityBackfill;
    assert.equal(tasks.length,1);
    assert.equal(tasks[0].rows.length,count);
    assert.deepEqual(Object.keys(tasks[0].rows[0]).sort(),['id','quote']);
    const p=parse(f,{backfill:[fill]});
    const a=row(p).anchors[0];
    assert.equal(a.basis.observations.length,count);
    const next=settle(s,f,p),person=profile(reload(next)),facet=person.facets['17'];
    assert.equal(facet.baselineSource,'story');
    assert.equal(facet.baseline,68);
    assert.equal(facet.current,68);
    assert.equal(facet.pendingEvidence.length,0);
    assert.equal(facet.referenceOnly,false);
    assert.equal(prepareTurnFrame(next,frame(10),{}).personalityBackfill,undefined);
    assert.equal(prepareTurnFrame(next,frame(10),{}).personalityBaselines[id]['17'],68);
    assert.deepEqual(reducePersonalityTurn(profile(s),{characterId:id,anchors:[a],turnId:'floor9',storyMinute:0,deltaMinutes:0}).changes,[]);
});
test('wrong subject, restricted target, insufficient independent votes and duplicate or reversed judgements cannot promote 50',()=>{
    const s=series(),f=prepareTurnFrame(s,frame(9),{});
    for(const extra of [{owner:'other'},{scope:'conditional'},{level:-2},{targetId:'player'},{contextId:'place1'},
        {limits:{stage:'work'}},{refs:[1,1]},{refs:[1,2,999]},{refs:[1,2]},{reason:''}]) {
        const p=parse(f,{backfill:[{...fill,...extra}]});
        assert.equal(row(p).anchors?.length??0,0);
    }
    assert.equal(row(parse(f,{backfill:[fill,fill]})).anchors?.length??0,0);
    assert.equal(row(parse(frame(9),{backfill:[fill]})).anchors?.length??0,0);
    const decline=settle(s,f,parse(f,{observations:[]}));
    assert.equal(profile(decline).facets['17'].current,50);
    assert.equal(prepareTurnFrame(decline,frame(10),{}).personalityBackfill,undefined);
    assert.ok(prepareTurnFrame(add(decline,5,sample[4]),frame(10),{}).personalityBackfill?.length);
});
