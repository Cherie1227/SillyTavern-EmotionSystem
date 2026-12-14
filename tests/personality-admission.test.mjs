import test from 'node:test';
import assert from 'node:assert/strict';
import { buildJudgeRequest } from '../src/judge/request.js';
import { parseJudgeResponse } from '../src/judge/response.js';
import { runJudgement } from '../src/judge/run.js';
import { pendingPersonalityAudit, mergePersonalityAudit } from '../src/judge/personality-audit.js';
import { reducePersonalityTurn, restorePersonality } from '../src/domain/personality/index.js';
import { presentPersonality } from '../src/panel/personality-readings.js';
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
import {ADMISSION_RULES, admissionCatalog, intakeProgress, usesAdmission, unresolvedLeadCodes} from '../src/judge/personality-admission.js';
import {PERSONALITY_LABELS} from '../src/domain/personality-labels.js';
const response=content=>({content,finishReason:'stop'});
const flags={personalityConditionVersion:1,personalityAdmissionVersion:1};
const active=(text=q,options={})=>frame([text],{...flags,...options});
const lead=(code='17',gap='meaning',extra={})=>fact(q,'把所有工具归回原位',{readings:[],leads:[{code,gap}],...extra});
const messages=f=>buildJudgeRequest(f,{stage:'detail'});
const user=f=>JSON.parse(messages(f).at(-2).content);
const masked='此人常用笑容掩饰内心的忧虑。';
const act=fact(masked,'常用笑容掩饰内心的忧虑',{kind:'mask',readings:[]});
const low={code:'50',direction:-1,proofQuote:'笑容掩饰内心的忧虑',signalQuote:'笑容',concealQuote:'掩饰',reason:'反复掩饰且明确给出感受',stability:'local'};
const proof={...act,kind:'pattern',habitQuote:'常',limits:{subject:'忧虑'},readings:[low]};
const auditAfter=(f,first,second,extra)=>{
    const p=parse(f,first,extra), a=pendingPersonalityAudit(f,p);
    assert.ok(a);
    mergePersonalityAudit(p,parse(a,second),a);
    return p;
};

const attempt=(f,call)=>runJudgement(f,{trigger:'manual',mode:'single',isCurrent:()=>true,call});
const progress=p=>intakeProgress(p.sections.personality)[0];

test('59 维与通用维度表匹配，近邻存在且不自指，时延仅描述',()=>{
    assert.deepEqual(Object.keys(ADMISSION_RULES).sort(),Object.keys(PERSONALITY_LABELS).sort());
    assert.equal(Object.keys(ADMISSION_RULES).length,59);
    assert.equal(ADMISSION_RULES['30'],undefined);
    for (const [code,r] of Object.entries(ADMISSION_RULES)) {
        for (const name of ['definition','high','low','exclude','degree']) assert.ok(r[name].trim(),code);
        assert.ok(r.compare.every(x=>ADMISSION_RULES[x] && x!==code),code);
        assert.deepEqual(Object.keys(admissionCatalog(new Set([code]))),[code]);
    }
    for (const c of ['54','55']) assert.match(admissionCatalog()[c],/只描述/);
});
test('首轮未替换提示，旧帧、旧协议、日常更新和未初始化不启用准入',()=>{
    const old=frame([q],{personalityConditionVersion:1});
    assert.deepEqual(messages(active()),messages(old));
    for (const opts of [{personalityAdmissionVersion:0},{personalityConditionVersion:0},
        {personalityEvidenceVersion:0},{initializePersonality:false},{personalityAnchorValueVersion:2}]) {
        assert.equal(usesAdmission(active(q,opts)),false);
    }
    assert.equal(row(parse(old,[lead()])).factReview.leads,undefined);
    assert.equal(pendingPersonalityAudit(active(q,{allowPersonalityAudit:false}),parse(active(),[lead()])),null);
});
test('待核只回指原文，不能写入、赋分或被 all 和错误出处清除',()=>{
    const f=active(), p=parse(f,[lead()]);
    const body=user(pendingPersonalityAudit(f,p));
    const item=body.pending[0].pending[0];
    assert.deepEqual(anchors(p),[]);
    assert.deepEqual(progress(p).pending,['17']);
    assert.equal(item.factQuote,fact().factQuote);
    assert.equal(item.degree,ADMISSION_RULES['17'].degree);
    assert.match(body.catalog['17'],/仅凭/);
    for (const key of ['pointer','fingerprint','direction','level']) assert.ok(!(key in item));
    for (const replies of [[],[lead('17','excluded',{materialIndex:99})]]) {
        const merged=auditAfter(f,[lead()],replies);
        assert.deepEqual(progress(merged).pending,['17']);
        assert.ok(!row(merged).noEvidenceCodes?.includes('17'));
        assert.ok(!row(merged).factReview.checks.card.includes('17'));
    }
    const different=auditAfter(frame([q,q],flags),[lead()],[lead('17','excluded',{materialIndex:1})]);
    assert.deepEqual(progress(different).pending,['17']);
});
test('同一出处可以补足或排除，多个维度各自结算',()=>{
    const f=active(), admitted=auditAfter(f,[lead()],[fact()]);
    assert.deepEqual(progress(admitted).pending,[]);
    assert.deepEqual(progress(admitted).admitted,['17']);
    assert.equal(reload(admitted).facets['17'].baseline,66);
    const excluded=auditAfter(f,[lead()],[lead('17','excluded')]);
    assert.deepEqual(progress(excluded).excluded,['17']);
    assert.deepEqual(anchors(excluded),[]);
    const mixed=parse(f,[fact(q,undefined,{leads:[{code:'18',gap:'motive'},{code:'19',gap:'excluded'}]})]);
    assert.deepEqual(row(mixed).factReview.work,[{index:0,state:'pending',admitted:['17'],excluded:['19'],unresolved:['18']}]);
    assert.deepEqual(anchors(mixed).map(a=>a.code),['17']);
});
test('越界、夹带分数、伪造出处及同维相冲不能变成人格结论',()=>{
    for (const leads of [[{code:'30',gap:'meaning'}],[{code:'17',gap:'guessed'}],
        [{code:'17',gap:'scope',level:4}],{code:'17',gap:'scope'}]) {
        const p=parse(active(),[lead('17','meaning',{leads})]);
        assert.ok(row(p).factReview.pending.some(x=>x.issue==='invalid-personality-lead'));
        assert.deepEqual(anchors(p),[]);
        assert.deepEqual(progress(p).pending,[]);
    }
    for (const item of [lead('17','scope',{quote:'从来没有的原话'}),lead('17','scope',{materialIndex:2})]) {
        assert.deepEqual(progress(parse(active(),[item])).pending,[]);
    }
    const conflict=parse(active(),[lead('17','pattern',{readings:fact().readings})]);
    assert.deepEqual(anchors(conflict),[]);
    assert.deepEqual(progress(conflict).pending,['17']);
    const both=parse(active(),[lead('17','scope',{leads:[{code:'17',gap:'motive'},{code:'17',gap:'excluded'}]})]);
    assert.deepEqual(row(both).factReview.leads.map(l=>l.gap),['unchecked']);
});
test('合并补核只一次，补核中断不能清除待核或输出引句到进度',async()=>{
    const stages=[];
    const result=await attempt(active(),async(messages,{stage})=>{
        stages.push(stage);
        if (stages.length===1) return response(wire([lead()]));
        throw new Error('interrupted');
    });
    assert.equal(stages.length,2);
    const {progress:[stats]}=result.diagnostics.find(d=>d.code==='personality-admission-progress');
    assert.deepEqual(stats.pending,['17']);
    assert.deepEqual(stats.admitted,[]);
    assert.ok(!JSON.stringify(stats).includes(q));
});
test('两个人共享补核，已有项走范围复核，未定维项独立查漏',()=>{
    const other='second.png', t='他经常把工作间的每件器材放回原位。';
    const f=active(), a={...f,personalityInitIds:[id,other],
        roles:[{...f.roles[0],materials:[q,'平日也整理图纸。']},{...f.roles[0],characterId:other,name:'小林',materials:[t]}]};
    const p=parseJudgeResponse(JSON.stringify({personality:{characters:[
        {characterId:id,facts:[fact()],checked},
        {characterId:other,facts:[fact(t,'每件器材放回原位',{readings:[]})],checked}
    ]}}),a);
    const body=user(pendingPersonalityAudit(a,p));
    assert.equal(body.roles.find(r=>r.characterId===id).discovery,undefined);
    assert.ok(body.roles.find(r=>r.characterId===other).discovery['17']);
    assert.equal(body.priorClaims.length,1);
    assert.equal(body.priorClaims[0].characterId,id);
    assert.ok(!JSON.stringify(body.pending.find(t=>t.characterId===id)).includes('器材'));
});
test('历史和卡设按来源回指，不让未获准的楼层关闭待核',()=>{
    const s=history(9,q), f=frame([],{...flags,storyMaterials:[s],bootstrapHistory:[s],allowStoryInitialization:true,
        personalityInitCodes:{[id]:[]},personalityStoryInitCodes:{[id]:['17']}});
    const item={...lead(),materialIndex:undefined,messageIndex:9,messageRef:s.messageRef};
    const first=parse(f,[item],{checked:{story:'all',conditions:'all'}});
    assert.equal(progress(first).story,'available');
    assert.deepEqual([...unresolvedLeadCodes(row(first).factReview)],['17']);
    const altered={...item,messageIndex:8,leads:[{code:'17',gap:'excluded'}]};
    const p=auditAfter(f,[item],[altered]);
    assert.deepEqual(progress(p).pending,['17']);
    assert.ok(!row(p).factReview.checks.story.includes('17'));
});
test('惯常掩饰需四段独立原词，保留感受范围，仅定方向，不把表演记为通用结论',()=>{
    const p=auditAfter(active(masked),[act],[proof],{checked:{}});
    const saved=reload(p), [e]=saved.conditionalEvidence;
    assert.deepEqual([e.code,e.level,e.direction,e.contextId],['50',null,-1,'对象「忧虑」']);
    assert.equal(saved.facets['50'].anchorEvidence,undefined);
    assert.equal(saved.relationshipProfiles?.length??0,0);
    assert.deepEqual(progress(p).admitted,['50']);
});
test('单次表演、单独的笑容、缺少被掩饰内容、重叠或借词，均不能借补核翻案',()=>{
    const withReading=fields=>({...proof,readings:[{...low,...fields}]});
    for (const bad of [{...proof,habitQuote:undefined},{...proof,kind:'event'},{...proof,limits:{}},
        {...proof,habitQuote:'笑容'},{...proof,habitQuote:'一向'},withReading({signalQuote:'闪躲'}),
        withReading({direction:1}),withReading({code:'60'}),withReading({signalQuote:undefined}),
        withReading({concealQuote:'笑容掩饰'}),withReading({proofQuote:'掩饰内心的忧虑'}),
        withReading({signalQuote:undefined,concealQuote:undefined})]) {
        assert.deepEqual(anchors(auditAfter(active(masked),[act],[bad],{checked:{}})),[],JSON.stringify(bad));
    }
    for(const t of ['此人这次用笑容掩饰内心的忧虑。','此人常常露出笑容。']) {
        const earlier={...act,quote:t,factQuote:t.slice(2,-1)};
        const later={...proof,quote:t,factQuote:earlier.factQuote};
        assert.deepEqual(anchors(auditAfter(active(t),[earlier],[later],{checked:{}})),[]);
    }
});
test('启用准入时宿主显式建档、整楼保存、重新打开与人格牌保留同一原文与基线',async()=>{
    const chat=[{is_user:true,name:'玩家',mes:'请帮忙整理一下。'},
        {name:'此人',original_avatar:id,mes:'此人走回自己的工作间，把工具逐件收好，然后关上走廊尽头的窗子。'}];
    const role={characterId:id,characterName:'此人',role:'char',modules:{personality:{analyze:true,inject:false}},materials:[q]};
    let ctx={chatId:'test',characterId:0,chatMetadata:{},name1:'玩家',chat}, saved;
    const options={getContext:()=>ctx,rulesVersion:'test',reduce:settleTurn,save:async live=>{saved=JSON.stringify(live);}};
    const archive=createChatArchive(options),stages=[];
    const runtime=createTurnRuntime({archive,getContext:()=>ctx,getRoles:()=>[role],getCurrentUserId:()=>player,
        getGuard:()=>({isValid:()=>true}),getPlayerProfile:()=>null,publish:()=>{},personalityAnchorValueVersion:3,personalityEvidenceVersion:1,...flags,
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

test('独立的常态说明可限定内层掩饰，仍须给方向、主体和被掩饰的感受',()=>{
    const t='长期习惯是以玩笑掩饰伤心。';
    const original=fact(t,'以玩笑掩饰伤心',{kind:'mask',readings:[]});
    const reading={code:'50',direction:-1,proofQuote:original.factQuote,stability:'general',reason:'外在的玩笑掩饰真实的伤心'};
    const after={...original,kind:'pattern',habitQuote:'长期习惯',limits:{subject:'伤心'},readings:[reading]};
    const check=(item,earlier=[original])=>auditAfter(active(t),earlier,[item],{checked:{}});
    const saved=reload(check(after));
    assert.deepEqual(saved.conditionalEvidence.map(r=>[r.code,r.direction,r.contextId]),[['50',-1,'对象「伤心」']]);
    assert.ok(!saved.facets['50'].anchorEvidence);
    for(const bad of [{...after,limits:{}},{...after,limits:{subject:'长期习惯'}},{...after,habitQuote:'玩笑'},
        {...after,habitQuote:'习惯是以'}, {...after,readings:[{...reading,direction:1}]},
        {...after,factQuote:t,habitQuote:'掩饰'}, {...after,readings:[{...reading,proofQuote:'伤心'}]}]) {
        assert.deepEqual(anchors(check(bad)),[]);
    }
    const uncertain=fact(t,'长期习惯',{kind:'hypothetical',readings:[]});
    assert.deepEqual(anchors(check(after,[original,uncertain])),[]);
});

test('首建计数按角色和维度跨请求去重，拒绝项只计提名，线索和无权角色不计', async()=>{
    const reports=[];
    const result=await runJudgement(active(),{mode:'single',call:async(_messages,{stage})=>{
        const data=JSON.parse(stage==='detail'?wire([fact(),fact(q,'伪造',{readings:[
            reading('17','伪造'),reading('19','伪造'),reading('30','伪造')]}),lead('18')]):wire([fact()]));
        data.personality.characters.push({characterId:'unauthorized',facts:[fact()],checked});
        return {...response(JSON.stringify(data)),report:info=>reports.push([stage,info.nominated,info.admitted])};
    }});
    assert.equal(result.status,'accepted');
    assert.deepEqual(reports,[['detail',2,1],['personality-audit',2,1]]);
    assert.equal(anchors(result.parsed).length,1);
    const empty=[];
    await runJudgement(active(q,{allowPersonalityAudit:false}),{mode:'single',
        call:async()=>({...response(wire([])),report:info=>empty.push([info.nominated,info.admitted])})});
    assert.deepEqual(empty,[[0,0]]);
});
