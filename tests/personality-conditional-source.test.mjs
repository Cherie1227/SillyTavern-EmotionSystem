import test from 'node:test';
import assert from 'node:assert/strict';
import {parseJudgeResponse} from '../src/judge/response.js';
import {reducePersonalityTurn,restorePersonality} from '../src/domain/personality/index.js';
const actor='r',msg=text=>({characterId:actor,speakerId:actor,speaker:'梨子',messageIndex:2,messageRef:'earlier',isUser:false,text});
const role={characterId:actor,name:'梨子',modules:['personality']};
function read(text, quote, more={}, version=3, historical=false) {
 const frame={roles:[{...role,materials:historical?[]:[text]}],currentUserId:'you',currentUserName:'玩家',knownTargets:[{characterId:'peer',name:'同事甲'}],
  initializePersonality:true,personalityInitIds:[actor],personalityAnchorValueVersion:version,allowStoryInitialization:historical,
  current:[{...msg('梨子在路边等车。'),messageRef:'current',messageIndex:4}],storyMaterials:historical?[msg(text)]:[],bootstrapHistory:historical?[msg(text)]:[]};
 const a={code:'17',quote,level:2,stability:'general',scope:'conditional',...(historical?{source:'story',messageIndex:2,messageRef:'earlier'}:{materialIndex:0}),
  basis:{kind:'pattern',factQuote:'总会推迟整理账本',reason:'反复发生。'},conditionEvidence:{conditionQuote:'在盘库时',traitQuote:'总会推迟整理账本',reason:'盘库期间的习惯。'},...more};
 return parseJudgeResponse(JSON.stringify({personality:{characters:[{characterId:actor,anchors:[a]}]}}),frame).sections.personality?.characters?.[0]?.anchors??[];
}
const q='在盘库时，她总会推迟整理账本。';
test('中性资料字段可以排除，角色、阶段、否定、假设与后半句不能被当字段去掉',()=>{
 for(const key of ['core_traits: ','性格特征：','- **personality**: ']) assert.equal(read(key+q,q,{contextId:'在盘库时'})[0]?.contextId,'在盘库时');
 for(const key of ['只在学徒期：','同事甲的性格：','并非事实：','如果：','personality: 如果，','这是误会，']) assert.equal(read(key+q,q,{contextId:'在盘库时'}).length,0,key);
 assert.equal(read('性格：'+q,q,{contextId:'在盘库时'},2).length,0);
});
test('只有逐字条件及无歧义的语法简写可恢复，保存时保留完整范围',()=>{
 for(const contextId of [undefined,'盘库','在盘库时']) assert.equal(read(q,q,{contextId})[0]?.contextId,'在盘库时');
 for(const contextId of ['在工作时','库','inventory']) assert.equal(read(q,q,{contextId}).length,0);
 assert.equal(read(q,q,{targetId:'you',contextId:'盘库'}).length,0);
 assert.equal(read('只是假设：'+q,q).length,0);
});
const proof={conditionQuote:'在盘库时',traitQuote:'总会推迟整理账本',qualifierQuotes:['整理账本'],reason:'只证实盘库的账本整理。'};
test('同句触发情境与受限事项都写入，卡和旧楼的双限制不参与关系速度',()=>{
 for(const story of [false,true]){
  const a=read(q,q,{contextId:'在盘库时',conditionEvidence:proof},3,story);
  assert.equal(a[0]?.contextId,'在盘库时 · 整理账本');
  const state=restorePersonality(JSON.parse(JSON.stringify(reducePersonalityTurn(undefined,{characterId:actor,turnId:'t',anchors:a}).state)));
  assert.equal(state.conditionalEvidence?.[0]?.contextId,a[0].contextId);
  assert.equal(state.conditionalEvidence[0].conditionEvidence.qualifierQuotes[0],'整理账本');
  assert.equal(state.relationshipProfiles?.length??0,0);assert.equal(state.facets['17'].baselineSource,'unknown');
 }
});
test('凭相邻事实、复抄触发词、杜撰活动、另一对象均不能拼成第二项限制',()=>{
 for(const a of [['整理账本','整理账本'],['盘库'],['整理货物'],['她'],['同事甲'],[]]) assert.equal(read(q,q,{contextId:'在盘库时',conditionEvidence:{...proof,qualifierQuotes:a}}).length,0);
 assert.equal(read(q,q,{contextId:'加班',conditionEvidence:proof}).length,0);
 const text='在盘库时，她总会推迟整理账本，旁边的人忙着炒菜。';assert.equal(read(text,text,{contextId:'在盘库时',conditionEvidence:{...proof,qualifierQuotes:['炒菜']}}).length,0);
});
test('只有时间线或明确指向年龄的原词才限龄，静态年龄和下一句不误伤',()=>{
 const statement='她总会推迟整理账本。';const shared={scope:'shared',conditionEvidence:undefined};
 assert.equal(read('12岁，'+statement,statement,shared)[0]?.stageQuote,undefined);
 assert.equal(read('12岁，'+statement+'\n18岁，她已能按时整理。',statement,shared)[0]?.stageQuote,'12岁');
 const s='15岁，'+statement;const a=read(s,s,{contextId:'15岁',conditionEvidence:{...proof,conditionQuote:'15岁'}});
 assert.equal(a[0]?.stageQuote,'15岁');assert.equal(a[0]?.contextId,'整理账本');
 const next='12岁，她去了北方。'+statement+'\n18岁，她到南方务工。';assert.equal(read(next,statement,shared)[0]?.stageQuote,undefined);
 assert.equal(read('她的妹妹12岁，'+statement,statement,shared)[0]?.stageQuote,undefined);
});

test('模型把阶段或条件引文错报成对象时拒收该项，其余判定仍可用',()=>{
 for(const a of [{stageQuote:{trim:12}},{contextId:'盘库',conditionEvidence:{conditionQuote:{trim:12},traitQuote:'锁门',reason:'格式错误'}}]) assert.equal(read(q,q,a).length,0);
});
