import test from 'node:test';import assert from 'node:assert/strict';
import {buildJudgeRequest} from '../src/judge/request.js';
import {pendingPersonalityAudit,mergePersonalityAudit} from '../src/judge/personality-audit.js';
import {parseJudgeResponse} from '../src/judge/response.js';
import {runJudgement} from '../src/judge/run.js';
import {reviewHistory} from '../src/platform/history-review.js';
import {PERSONALITY_LABELS} from '../src/domain/personality-labels.js';
import {PERSONALITY_CRITERIA} from '../src/judge/personality-criteria.js';
import {PERSONALITY_CATALOG} from '../src/judge/personality-catalog.js';
import {reducePersonalityTurn,restorePersonality} from '../src/domain/personality/index.js';
const id='r',other='s',q='她在分工时一向把任务按时段排成清单。',self='学编曲时，她常觉得自己只会模仿而不会创作。';
const m=(n,text=q)=>({characterId:id,speakerId:id,speaker:'此人',messageIndex:n,messageRef:'source-with-a-long-ref-'+n,isUser:false,text});
const frame=(extra={})=>({roles:[{characterId:id,name:'此人',modules:['personality'],materials:[]}],
 currentUserId:'player',currentUserName:'玩家',allowStoryInitialization:true,initializePersonality:true,personalityAnchorValueVersion:3,allowPersonalityAudit:true,
 personalityInitIds:[id],personalityInitCodes:{[id]:[]},personalityStoryInitCodes:{[id]:['17','44']},
 knownTargets:[],current:[{...m(11),text:'她走过已经关了门的书店，在路口站定，抬头看了一眼忽然放晴的天空。'}],
 bootstrapHistory:[m(7)],storyMaterials:[m(7)],...extra});
const anchor=(code,quote,more={})=>({code,quote,source:'story',messageIndex:7,scope:'shared',stability:'general',level:2,basis:{kind:'trait',factQuote:quote,reason:'原文明示一贯倾向。'},...more});
const payload=(row)=>JSON.stringify({personality:{characters:[{characterId:id,...row}]}});
const parsed=(f,r)=>parseJudgeResponse(payload(r),f);
test('卡与历史开放范围分开，单句、多句及已有另一维都不会把未核历史关闭',()=>{
 assert.deepEqual(Object.keys(PERSONALITY_CATALOG).sort(),Object.keys(PERSONALITY_LABELS).sort());
 for(const code of Object.keys(PERSONALITY_LABELS))assert.equal(PERSONALITY_CATALOG[code],PERSONALITY_LABELS[code]+' · '+PERSONALITY_CRITERIA[code]);
 for(const txt of [q,q+'她关上日记。']){
 const f=frame({storyMaterials:[m(7,txt)],bootstrapHistory:[m(7,txt)]});const r=parsed(f,{anchors:[anchor('17',q)],noEvidenceCodes:['44']});
 assert.ok(r.sections.personality.characters[0].anchors.length);
 const a=pendingPersonalityAudit(f,r);assert.deepEqual(a.personalityInitCodes[id],[]);assert.ok(a.personalityStoryInitCodes[id].includes('44'));
 assert.equal(pendingPersonalityAudit({...f,allowPersonalityAudit:false},r),null);
 }});
test('同一楼号的错误引用、无效引用、未来楼、当前楼和玩家楼都不能成为该角色旧证据',()=>{
 for(const ref of ['other','',null])assert.equal(parsed(frame(),{anchors:[anchor('17',q,{messageRef:ref})]}).sections.personality?.characters[0]?.anchors?.length??0,0);
 for(const row of [m(12),m(11),{...m(7),isUser:true},{...m(7),speakerId:other}]){
 const f=frame({storyMaterials:[row],bootstrapHistory:[]});assert.equal(parsed(f,{anchors:[anchor('17',q,{messageIndex:row.messageIndex})]}).sections.personality?.characters[0]?.anchors?.length??0,0);
 }});
test('人格专属历史只展现获准摘句并支持长消息编号往返，其他模块的通用历史仍为空',async()=>{
 const secret='不在获准摘录中的内容。',row={...m(7,secret+q),excerpts:[q]};
 const f=frame({storyMaterials:[row],bootstrapHistory:[],roles:[{characterId:id,name:'此人',modules:['personality','emotion'],materials:[]}]});
 const req=buildJudgeRequest(f);assert.ok(!req.some(x=>x.content.includes(secret)));
 const inputs=req.filter(x=>x.role==='user').map(x=>JSON.parse(x.content));assert.ok(inputs.find(x=>x.personalitySourcesOnly).sources.some(x=>x.text===q));assert.ok(!inputs.some(x=>x.bootstrapHistory?.length));
 const r=await runJudgement(f,{trigger:'manual',isCurrent:()=>true,call:async(msg,{stage})=>{
  const data=msg.filter(x=>x.role==='user').map(x=>JSON.parse(x.content));
  const source=data.flatMap(x=>x.sources??x.bootstrapHistory??[]).find(x=>x.text===q);assert.ok(source && !source.messageRef.includes('long-ref'));
  return {content:stage==='detail'?payload({anchors:[anchor('17',q,{messageRef:source.messageRef})]}):payload({noEvidenceCodes:['44']})};
 }});
 assert.equal(r.parsed.sections.personality.characters[0].anchors[0].messageRef,row.messageRef);
});
test('初判与补查重复引用同一事实且改变范围时，无法凭省略或未经核实的新提名另写通用档',()=>{
 const old={...anchor('17',q),evidenceId:'fact',baselineSource:'story',readingVersion:3,scope:'conditional',contextId:'分工时'};
 const fake=(a,rest={})=>({ok:true,sections:{personality:{characters:[{characterId:id,anchors:a,...rest}]}}});
 const scope={personalityAuditCodes:{[id]:['17']},personalityClaimReview:[]};
 const p=fake([old]);mergePersonalityAudit(p,fake([{...old,contextId:undefined,scope:'shared'}]),scope);
 assert.deepEqual(p.sections.personality.characters[0].anchors,[old]);
 const another={...old,contextId:undefined,scope:'shared',messageIndex:6,quote:'她向来保持秩序。',basis:{factQuote:'保持秩序'},evidenceId:'other-fact'};
 mergePersonalityAudit(p,fake([another]),scope);assert.equal(p.sections.personality.characters[0].anchors.length,2);
});
test('领域自评与被评价的子任务可以重叠，虚构子任务及拼接不相干句仍拒收',()=>{
 const f=frame({bootstrapHistory:[m(7,self)],storyMaterials:[m(7,self)]});
 const a=anchor('44',self,{scope:'conditional',level:-2,basis:{kind:'trait',factQuote:'觉得自己只会模仿而不会创作',appraisalQuote:'觉得自己只会模仿而不会创作',domainQuote:'创作',domainParts:['编曲','创作'],reason:'对该活动中的创作能力持怀疑态度。'}});
 const got=parsed(f,{anchors:[a]}).sections.personality.characters[0].anchors;assert.equal(got[0].contextId,'编曲 · 创作');
 const saved=restorePersonality(JSON.parse(JSON.stringify(reducePersonalityTurn(undefined,{characterId:id,anchors:got}).state)));
 assert.equal(saved.conditionalEvidence[0].contextId,'编曲 · 创作');assert.equal(saved.facets['44'].baselineSource,'unknown');
 for(const parts of [['编曲','演出'],['创作','创作']]) assert.ok(!parsed(f,{anchors:[{...a,basis:{...a.basis,domainParts:parts}}]}).sections.personality.characters[0]?.anchors?.length);
});
test('长历史分批时前批的人格原句不靠后批重抄；可恢复，其他模块仍只读最终通用引文',async()=>{
 const a=m(1,q+'甲'.repeat(11500)),b=m(2,'她收好了伞。'+'乙'.repeat(11500));const mem=new Map();let count=0,extra;
 const run=()=>reviewHistory([a,b],{scope:['chat','role'],roles:[{characterId:id,name:'此人',modules:['emotion','personality']}],knownTargets:[],player:{id:'player',name:'玩家'},
  config:{model:'fixture',maxTokens:1024},isCurrent:()=>true,storage:{getItem:k=>mem.get(k),setItem:(k,v)=>mem.set(k,v)},onPersonalityHistory:r=>{extra=r},call:async(_,msgs)=>{
    const {sources}=JSON.parse(msgs.at(-1).content);count++;const first=count===1;
    return {content:JSON.stringify({quotes:first?[]:[{messageRef:sources.at(-1).messageRef,quote:'她收好了伞。'}],personalityQuotes:first?[{messageRef:sources[0].messageRef,quote:q}]:[]}),finishReason:'stop'};
  }});
 const out=await run();assert.equal(count,2);assert.deepEqual(out.map(r=>r.messageIndex),[2]);assert.deepEqual(extra.map(r=>r.messageIndex),[1,2]);assert.ok(extra[0].text.includes(q));
 extra=null;await run();assert.equal(count,2);assert.equal(extra[0].messageIndex,1);assert.ok(![...mem.values()].some(v=>v.includes(q)));
});


test('补查的简式提名复用相同的来源和适用范围校验，无效提名不能被缓存成无依据',()=>{
 const f=frame({personalityAuditCodes:{[id]:['17','44']}});
 const valid={code:'17',scope:'shared',messageIndex:7,messageRef:m(7).messageRef,quote:q,factQuote:q,kind:'trait',stability:'general',level:2,reason:'原文明示一贯倾向。'};
 const invalid={...valid,code:'44',scope:'elsewhere'};
 const row=parsed(f,{findings:[valid,invalid],noEvidenceCodes:['17','44']}).sections.personality.characters[0];
 assert.deepEqual(row.anchors.map(a=>a.code),['17']);assert.deepEqual(row.noEvidenceCodes??[],[]);
 assert.ok(!parsed({...f,personalityAuditCodes:undefined},{findings:[valid]}).sections.personality?.characters[0]?.anchors?.length);
});
test('显式范围更正必须有同一事实的替代依据，不认失效的复查编号',()=>{
 const shared={...anchor('17',q),baselineSource:'story',evidenceId:'fact',readingVersion:3,scope:'shared'};
 const limited={...shared,scope:'conditional',contextId:'分工时'};
 const row=(anchors,intakeReviews=[])=>({ok:true,sections:{personality:{characters:[{characterId:id,anchors,intakeReviews}]}}});
 const scope={personalityAuditCodes:{[id]:['17']},personalityClaimReview:[{characterId:id,ref:'p1',...shared}]};
 const act=(replacement,ref='p1')=>{const main=row([shared]);mergePersonalityAudit(main,row(replacement,[{ref,decision:'scope',factQuote:q,reason:'只限分工。',test:'原文指定分工时。'}]),scope);return main.sections.personality.characters[0].anchors};
 assert.deepEqual(act([], 'p2'),[shared]);assert.deepEqual(act([]),[shared]);assert.deepEqual(act([limited]),[limited]);
 assert.deepEqual(act([limited],'p9'),[shared]);
});
test('人格专用摘录异常不使其他模块失败，保留同批合法摘录，坏批不会被记成已完成',async()=>{
 const a=m(1,'甲'.repeat(15700)+q),b=m(2,'乙'.repeat(1000)+'她收好了伞。');const mem=new Map(),issues=[];let n=0,extra;
 const run=()=>reviewHistory([a,b],{scope:['chat','actor'],roles:[{characterId:id,name:'此人',modules:['emotion','personality']}],knownTargets:[],player:{id:'player'},config:{model:'fixture'},
 isCurrent:()=>true,storage:{getItem:k=>mem.get(k),setItem:(k,v)=>mem.set(k,v)},onPersonalityHistory:r=>{extra=r},onPersonalityReviewIssue:e=>issues.push(e),call:async(_,msgs)=>{
 const src=JSON.parse(msgs.at(-1).content).sources.at(-1);n++;return {finishReason:'stop',content:JSON.stringify(src.text.includes(q)?{quotes:[],personalityQuotes:[{messageRef:src.messageRef,quote:q},{messageRef:src.messageRef,quote:'没有写过的句子'}]}:{quotes:[{messageRef:src.messageRef,quote:'她收好了伞。'}],personalityQuotes:[]})}}});
 assert.deepEqual((await run()).map(r=>r.messageIndex),[2]);assert.deepEqual(extra.map(r=>r.messageIndex),[1,2]);
 assert.deepEqual(issues,[{code:'incomplete-personality-history-review',batch:1}]);assert.equal(mem.size,0);await run();assert.equal(n,4);
});

test('补查推翻主判须引用同一段里可区分动机或主体的原词，一句泛泛理由不够',()=>{
 const fact='他在人前说原谅对方',cause='为了得到旁观者的支持';const quote=fact+'，'+cause+'。';
 const old={...anchor('13',quote),baselineSource:'story',evidenceId:'factA',readingVersion:3,scope:'shared'};
 const claim={...old,ref:'p1',characterId:id,factQuote:fact};const f=frame({personalityAuditCodes:{[id]:['13']},personalityClaimReview:[claim]});
 const review={ref:'p1',decision:'unsupported',factQuote:fact,reason:'只有表态，另有明确的策略动机。',test:'原文解释了表态目的。'};
 for(const [counter,accepted] of [[undefined,false],[fact,false],['为了使对方付出代价',false],[cause,true]]){
  const audit=parsed(f,{intakeReviews:[{...review,counterQuote:counter}]});const r=audit.sections.personality?.characters[0]?.intakeReviews??[];
  assert.equal(r.length,accepted?1:0);
  const main={ok:true,sections:{personality:{characters:[{characterId:id,anchors:[old]}]}}};
  mergePersonalityAudit(main,audit,f);assert.equal(main.sections.personality.characters[0].anchors?.length??0,accepted?0:1);
 }
});
test('人格专用数组重复时报其不完整，完整通用摘录仍然有效',async()=>{
 const rows=[m(1,'甲'.repeat(15700)+q),m(2,'乙'.repeat(1000)+'她收好了伞。')],problems=[];
 const out=await reviewHistory(rows,{scope:['chat'],roles:[{characterId:id,modules:['personality','emotion']}],player:{},knownTargets:[],isCurrent:()=>true,config:{},onPersonalityHistory:()=>{},onPersonalityReviewIssue:x=>problems.push(x),
 call:async(_,msgs)=>{const s=JSON.parse(msgs.at(-1).content).sources.at(-1);const quotes=JSON.stringify([{messageRef:s.messageRef,quote:s.text.includes(q)?q:'她收好了伞。'}]);return {content:'{"quotes":'+quotes+',"personalityQuotes":[],"personalityQuotes":[]}',finishReason:'stop'}}});
 assert.equal(out.length,1);assert.equal(out[0].messageIndex,2);assert.equal(problems.length,2);
});

test('主判有结果而补查提名被拒时，保留复核阶段、维度和原因，不在诊断中泄露原文',async()=>{
 const wire=await runJudgement(frame(),{trigger:'manual',isCurrent:()=>true,call:async(_,opts)=>({content:opts.stage==='detail'
 ?payload({anchors:[anchor('17',q)],noEvidenceCodes:['44']})
 :payload({findings:[{code:'44',scope:'unsupported-shape',quote:'不能进入诊断的正文'}]})})});
 const d=wire.diagnostics.find(i=>i.code==='invalid-personality-finding'&&i.stage==='personality-audit');
 assert.equal(d?.characterId,id);assert.equal(d?.facet,'44');assert.ok(!JSON.stringify(wire.diagnostics).includes('不能进入诊断的正文'));
 assert.equal(wire.parsed.sections.personality.characters[0].anchors[0].code,'17');
});
