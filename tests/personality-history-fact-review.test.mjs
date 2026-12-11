import test from 'node:test';
import assert from 'node:assert/strict';
import { rejectedHistoryClaim, pendingHistoryClaims, buildHistoryFactReview, applyHistoryFactReview } from '../src/judge/personality-fact-review.js';
import { runJudgement } from '../src/judge/run.js';
import { reducePersonalityTurn, restorePersonality, relationshipPersonalityAnchor } from '../src/domain/personality/index.js';

const id='test-actor', context='保管账册', trait='历来先编号再分类', fact='她保管账册历来先编号再分类', text=fact+'，柜中木盒都依次排好。';
const old={characterId:id,speakerId:id,speaker:'受测者',isUser:false,messageIndex:7,messageRef:'archive-m7',text};
const p=(f={},b={})=>({code:'17',source:'story',stability:'general',scope:'conditional',precision:'direction',level:null,direction:1,
    contextId:'负责账册的时候',messageIndex:7,messageRef:old.messageRef,quote:text,basis:{kind:'trait',factQuote:fact,reason:'明确写出一贯做法。',...b},
    conditionEvidence:{conditionQuote:context,traitQuote:trait,reason:'条件和惯常选择可分别定位。'},...f});
function claim(r=p()) {return rejectedHistoryClaim(r,r.basis,{direction:r.direction,readingVersion:3},old,r.quote,'受测者','fact-id');}
const parsed=(anchors=[])=>({ok:true,sections:{personality:{characters:[{characterId:id,anchors}]}}});
const result=(more={})=>({ref:'f1',decision:'supported',choice:'fact',standingQuote:trait,scopeQuote:'账册',scopeDecision:'equivalent',...more});
const named=()=>({...claim(),id,ref:'f1'}),review=(rows,doc=parsed())=>applyHistoryFactReview(JSON.stringify({reviews:rows}),doc,[named()]);
test('复核只提交已核实的单个维度、方向与本句，不提交整楼',()=>{
 const c=named(),m=buildHistoryFactReview([c]);assert.equal(m.length,2);
 const f=JSON.parse(m[1].content).facts[0];assert.deepEqual(f.options,['passage','fact']);assert.equal(f.source,text);
 assert.match(f.dimension,/条理/);assert.equal(f.direction,1);assert.ok(!JSON.stringify(f).includes('archive-m7'));
 for(const r of [p({source:'card'}),p({messageRef:'different'}),p({targetId:'p'}),p({stageQuote:'中学'}),p({conditionEvidence:{}}),
   p({quote:'前人说，'+text}),p({quote:text+'后面不同的一句。'}),p({direction:0}),p({}, {kind:'appraisal'})])assert.equal(claim(r),null);
});
test('冲突提名、错误角色、已建同一事实或解析不全，全部继续留空',()=>{
 const c=named();assert.equal(pendingHistoryClaims(parsed(),[c,c],[]).length,1);
 const opposite={...c,anchor:{...c.anchor,direction:-1}};assert.equal(pendingHistoryClaims(parsed(),[c,opposite],[]).length,0);
 const overlap={...opposite,anchor:{...opposite.anchor,evidenceId:'other-id',basis:{...c.anchor.basis,factQuote:trait}}};
 assert.equal(pendingHistoryClaims(parsed(),[c,overlap],[]).length,0);
 assert.equal(pendingHistoryClaims(parsed(),[c],[{id,anchor:c.anchor}]).length,0);
 assert.equal(pendingHistoryClaims(parsed([c.anchor]),[c],[]).length,0);
 for(const x of [{...parsed(),truncated:true},{...parsed(),failedCharacterSections:[{section:'personality',characterId:id}]}])assert.deepEqual(pendingHistoryClaims(x,[c],[]),[]);
});
test('核证回包不能改维度或方向，不能编造范围，坏回包不能写入',()=>{
 for(const rows of [[],[result(),result()],[result({ref:'f2'})]])assert.deepEqual(review(rows),{invalid:true,added:0});
 for(const content of ['{"reviews":[],"reviews":[]}','{"reviews":[',JSON.stringify({reviews:[result()],personality:{}})])
  assert.equal(applyHistoryFactReview(content,parsed(),[named()]).invalid,true);
 for(const x of [{code:'60'},{direction:-1},{choice:'new'},{scope:'shared'},{scopeQuote:'手表'},{scopeQuote:'保管账册'},{scopeDecision:'different'},{standingQuote:context},{decision:'uncertain'}])assert.equal(review([result(x)]).added,0);
});
test('同一事实重放、读档与同键保护保持方向，不改变通用档或关系输入',()=>{
 const doc=parsed();assert.equal(review([result()],doc).added,1);assert.equal(review([result()],doc).added,0);
 const a=doc.sections.personality.characters[0].anchors[0],reduce=(prior,anchor)=>reducePersonalityTurn(prior,{characterId:id,turnId:'t',anchors:[anchor]}).state;
 const original=reduce(undefined,{...a,level:2,precision:'band',evidenceId:'original',conditionEvidence:{conditionQuote:context,traitQuote:trait,reason:'old'}});
 const st=restorePersonality(JSON.parse(JSON.stringify(reduce(undefined,a))));
 assert.equal(st.conditionalEvidence.length,1);assert.equal(st.conditionalEvidence[0].contextId,p().contextId);assert.equal(st.conditionalEvidence[0].level,null);
 assert.equal(st.conditionalEvidence[0].conditionEvidence.verifiedStatement,fact);assert.equal(st.conditionalEvidence[0].direction,1);assert.equal(st.conditionalEvidence[0].conditionEvidence.scopeCheck,'historical-fact');
 assert.equal(relationshipPersonalityAnchor(st.conditionalEvidence[0]),null);assert.equal(st.facets['17'].anchorEvidence,undefined);
 assert.deepEqual(reduce(original,a).conditionalEvidence,original.conditionalEvidence);
 const renamed={...a,contextId:'另外一种说法'};
 assert.deepEqual(reduce(st,renamed).conditionalEvidence,st.conditionalEvidence);
 const shared={...a,scope:'shared',contextId:undefined,level:2,precision:'band',conditionEvidence:undefined};
 assert.equal(reduce(reduce(undefined,shared),renamed).conditionalEvidence?.length??0,0);
 const independent={...renamed,messageRef:'other-source',evidenceId:'new-source'};
 assert.equal(reduce(st,independent).conditionalEvidence.length,2);
});
function frame(extra={}) {return {roles:[{characterId:id,name:'受测者',modules:['personality'],materials:[]}],currentUserId:'user',currentUserName:'玩家',
 current:[{...old,messageIndex:8,messageRef:'current',text:'她把手里的书放回桌上，望了一眼墙上的挂钟，转身离开这个安静的房间。'}],
 bootstrapHistory:[old],storyMaterials:[old],allowPersonalityAudit:true,initializePersonality:true,allowStoryInitialization:true,
 personalityInitIds:[id],personalityInitCodes:{[id]:[]},personalityStoryInitCodes:{[id]:['17']},personalityAnchorValueVersion:3,...extra};}
async function run(extra={},mode='accept',anchor=p()) {const stages=[],ac=new AbortController();let live=true;
 const x=await runJudgement(frame(extra),{trigger:'manual',mode:'single',isCurrent:()=>live,signal:ac.signal,call:async(m,{stage})=>{
 stages.push(stage);if(stage==='personality-fact-review'){
  if(mode==='network')throw Error('test unavailable');if(mode==='cancel')ac.abort();if(mode==='stale')live=false;
  return{content:JSON.stringify({reviews:[result()]}),finishReason:mode==='length'?'length':'stop'};}
 const data=m.filter(u=>u.role==='user').map(u=>JSON.parse(u.content));const src=data.flatMap(u=>u.sources??u.bootstrapHistory??[]).find(u=>u.text===text);
 const row=stage==='detail'&&anchor?{anchors:[{...anchor,messageRef:src?.messageRef??anchor.messageRef}]}:{noEvidenceCodes:['17']};
 return{content:JSON.stringify({personality:{characters:[{characterId:id,...row}]}}),finishReason:'stop'};}});
 return{stages,x,anchors:x.parsed?.sections?.personality?.characters.flatMap(c=>c.anchors??[])??[]};}
test('首次建档只能在显式开启且已有真实历史提名时多请求一次',async()=>{
 const on={reviewRejectedPersonalityFacts:true};const good=await run(on);assert.equal(good.stages.filter(s=>s==='personality-fact-review').length,1,JSON.stringify(good));assert.equal(good.anchors[0].contextId,p().contextId);
 for(const extra of [{}, {...on,allowPersonalityAudit:false},{...on,cardOnlyInitialization:true},{...on,allowStoryInitialization:false},{...on,personalityAnchorValueVersion:2}]){
 const r=await run(extra);assert.ok(!r.stages.includes('personality-fact-review'));}
 assert.ok(!(await run(on,'accept',null)).stages.includes('personality-fact-review'));
 for(const selector of [{includes:1},'只在玩家面前'])assert.ok(!(await run(on,'accept',p({contextId:selector}))).stages.includes('personality-fact-review'));
 const newer=await run({...on,personalityAnchorValueVersion:4});assert.equal(newer.anchors.length,1);
 assert.equal(newer.anchors[0].readingVersion,4);assert.equal(newer.anchors[0].value,undefined);
 const eligible=await run(on,'accept',p({contextId:context}));assert.ok(!eligible.stages.includes('personality-fact-review'));assert.equal(eligible.anchors.length,1);
});
test('断流、网络失败、手动取消与切聊天均不能从补核写入',async()=>{
 for(const mode of ['network','length','cancel','stale']){const r=await run({reviewRejectedPersonalityFacts:true},mode);
 assert.equal(r.stages.filter(s=>s==='personality-fact-review').length,1);assert.equal(r.anchors.length,0);
 assert.equal(r.x.status,({cancel:'cancelled',stale:'stale'})[mode]??'accepted');
 if(['network','length'].includes(mode))assert.ok(r.x.diagnostics.some(d=>d.code==='personality-history-fact-review'&&d.reason));}
});
