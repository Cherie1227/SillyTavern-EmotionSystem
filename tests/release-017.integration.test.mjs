import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {callDirect,callQuiet} from '../src/api.js';import {st} from '../src/st.js';import {createRequestInputs} from '../src/platform/request-inputs.js';import {createTurnReceipt} from '../src/platform/request-receipt.js';
import {buildGuides} from '../src/domain/injection/guides.js';
import {personalityProtocolForView} from '../src/platform/personality-protocol.js';
import {parseAuthorRange,readPrintedAuthorNumber} from '../src/domain/author-number.js';import {authorCompoundSlots,readAuthorCompoundValues} from '../src/input/author-template.js';
const hashes=["995370c60c0ee6c24a6045bbb1536671b9366fd8ff7d869e9232b23f1c074574","fc91a8308a938d7ff1d39fa7ef1eb0ab750f794597c17ade951c1773955ef2a0","5214a20cf8e49ac6c77d149693c815b02fbd87a715102fcfc439e7611552b071","678828f168ae4d9bc787a337028c35cab010ef0ebbe311e62420c57379636170","c2138a9301d4fa3c183332d0bfa0f991dc78898112cf3879e9e9a016fead1345","57c3c5c463d1ba3650e8cecb7ddfc2c1878b0c7bf5fe80668a9dae771b253777"];
const unescape=s=>s.replaceAll('&quot;','"').replaceAll('&apos;',"'").replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&');
const segment=(xml,name)=>{const m=new RegExp('<'+name+'>([\\s\\S]*?)</'+name+'>').exec(xml);return m?unescape(m[1]):null};
test('原稿六段按顺序逐字核对，全部开关组合、作者段和旧自定义分别检查',()=>{
 const tags=['brief','read_emotion','read_desire','read_relationship','read_personality','combine'],flags=['injectEmotion','injectDesire','injectRelationship','injectPersonality'];
 const {reading}=buildGuides({},true,true);assert.deepEqual(tags.map(k=>createHash('sha256').update(segment(reading,k)).digest('hex')),hashes);
 assert.ok(segment(reading,'read_author_game'));
 const lines=segment(reading,'combine').split('\n');const needs=[[],[0,1],[1],[0,1],[2],[3],[]];
 for(let m=0;m<16;m++){
   const cfg=Object.fromEntries(flags.map((f,i)=>[f,Boolean(m&(1<<i))]));const {reading,decision}=buildGuides(cfg,false,true);
   for(let i=0;i<4;i++)assert.equal(segment(reading,tags[i+1])!==null,cfg[flags[i]]);
   assert.equal(segment(reading,'combine'),lines.filter((_,i)=>needs[i].every(j=>cfg[flags[j]])).join('\n'));
   assert.equal(segment(reading,'read_author_game'),null);assert.ok(decision.includes('逐人分清知情范围'));
 }
 assert.equal(segment(buildGuides({readingGuide:{C1:'附记甲',C3:'附记乙'}},false).reading,'combine').match(/附记[甲乙]/g).length,2);
 assert.equal(buildGuides({injectionGuideChars:0},true,true).reading,'<how_to_read></how_to_read>');
});
test('新建档、旧档、旧楼重判分别使用该档自己的版本，重置后的新档采用新版',()=>{
 assert.equal(personalityProtocolForView({},3),3);
 for(const k of [1,2,3,4]) assert.equal(personalityProtocolForView({activeHeadInput:{frame:{personalityAnchorValueVersion:k}}},3),k);
 assert.equal(personalityProtocolForView({storedInput:{frame:{}},activeHeadInput:{frame:{personalityAnchorValueVersion:3}}},3),2);
 assert.equal(personalityProtocolForView({activeHeadInput:{frame:{}}},3),2);
});
test('星图引擎共享当前入口的运行时，清单、主程序、引擎及转发模块均属于当前包',async()=>{
 const dashboard=new URL('../dashboard/',import.meta.url),index=await readFile(new URL('index.html',dashboard),'utf8');
 const main=/src="\.\/(assets\/index-[a-f0-9]+\.js)"/.exec(index)[1],app=await readFile(new URL(main,dashboard),'utf8');
 const eng=/\.\/(personality-space-engine-[a-f0-9]+\.js)/.exec(app)[1],body=await readFile(new URL('assets/'+eng,dashboard),'utf8');
 assert.ok(body.includes('../personality-runtime.js'));assert.ok((await readFile(new URL('personality-runtime.js',dashboard),'utf8')).includes('./'+main));
 assert.ok(main.includes(createHash('sha256').update(app.replaceAll('\r\n','\n')).digest('hex').slice(0,12)));
});
test('明确的双槽、单一分母、负向与零值、分隔符不符或分母不符分开处理',()=>{
 const layout=authorCompoundSlots('[信任数值] / [好感数值]%');assert.ok(layout); const rows=readAuthorCompoundValues('−4 / 0%',layout);
 assert.deepEqual(rows.map(x=>[x.value,x.unit??'']),[[-4,''],[0,'%']]);assert.deepEqual(readAuthorCompoundValues('−4 | 0%',layout),[]);
 assert.equal(authorCompoundSlots('[当前数值]/100'),null);assert.deepEqual(parseAuthorRange('［－１００，＋１００］'),{min:-100,max:100});
 assert.equal(readPrintedAuthorNumber('－12（−2，价值下降）').reportedDelta,-2);
 assert.deepEqual(readAuthorCompoundValues('7/90 | 0%',authorCompoundSlots('[一号数值]/100 | [二号数值]%')).map(x=>x?.value??null),[null,0]);
});
test('流式前半段可读回，密钥和推理字段不展示，同楼两次重判按编号隔离',async t=>{
 const old=st.getRequestHeaders;st.getRequestHeaders=()=>({});t.after(()=>{st.getRequestHeaders=old;});
 const journal=createRequestInputs(),owner='same/chat',trace=createTurnReceipt(),other=createTurnReceipt();assert.notEqual(trace.context().runId,other.context().runId);
 let controller;const stream=new ReadableStream({start(c){controller=c}}),enc=new TextEncoder();
 t.mock.method(globalThis,'fetch',async()=>new Response(stream,{headers:{'Content-Type':'text/event-stream'}}));
 const req=callDirect({apiUrl:'https://test.invalid/v1',apiKey:'demo-secret',model:'fixture',stream:true},[{role:'user',content:'x'}],{trace,stage:'detail',onRequest:r=>journal.record(owner,r)});
 const fire=o=>controller.enqueue(enc.encode('data: '+JSON.stringify({choices:[o]})+'\n\n'));
 fire({delta:{reasoning_content:'hidden-fixture',content:'part demo-'}});await new Promise(done=>setImmediate(done));let out=journal.readOutput(owner,'1');assert.equal(out.text,'part ');assert.equal(out.state,'streaming');
 fire({delta:{content:'secret end'},finish_reason:'stop'});controller.enqueue(enc.encode('data: [DONE]\n\n'));controller.close();const result=await req;
 assert.equal(result.content,'part demo-secret end');trace.pending();trace.finish('saved',undefined,{revision:18,recordId:'checked'});trace.finish('failed','late');
 out=journal.readOutput(owner,'1');assert.equal(out.text,'part [已隐藏] end');assert.equal(out.save,'saved');assert.equal(out.archiveRevision,18);assert.equal(out.recordId,'checked');assert.ok(out.turnMs>=out.writeMs);assert.equal(journal.readOutput('other','1'),null);
});
test('酒馆当前连接有最终正文和失败回执，一次判定的有效回包与磁盘拒写可分别确认',async t=>{
 const original=st.generateQuietPrompt;t.after(()=>{st.generateQuietPrompt=original});
 const journal=createRequestInputs();const trace=createTurnReceipt(),opts={trace,onRequest:x=>journal.record('p',x)};
 st.generateQuietPrompt=async()=> '普通正文';const response=await callQuiet({apiKey:'test-secret'},'原文',opts);
 response.report({type:'judgement',state:'accepted'});trace.pending();trace.finish('failed','archive-host-write-unconfirmed');
 let out=journal.readOutput('p','1');assert.equal(out.text,'普通正文');assert.equal(out.judgement,'accepted');assert.equal(out.save,'failed');assert.equal(out.archiveRevision,undefined);
 st.generateQuietPrompt=async()=>{throw Error('test-secret')};await assert.rejects(callQuiet({apiKey:'test-secret'},'文本',{...opts,trace:createTurnReceipt()}));out=journal.readOutput('p','2');assert.equal(out.state,'failed');assert.ok(!out.message.includes('test-secret'));
});
