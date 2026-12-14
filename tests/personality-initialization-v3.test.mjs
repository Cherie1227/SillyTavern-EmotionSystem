import assert from 'node:assert/strict';
import test from 'node:test';
import { PERSONALITY_LABELS } from '../src/domain/personality-labels.js';
import { readAnchorValue, personalityScoreRange } from '../src/domain/personality/anchor-values.js';
import { reducePersonalityTurn, restorePersonality, relationshipPersonalityAnchor } from '../src/domain/personality/index.js';
import { PERSONALITY_CRITERIA } from '../src/judge/personality-criteria.js';
import { parseJudgeResponse } from '../src/judge/response.js';
import { runJudgement } from '../src/judge/run.js';
import { presentPersonality } from '../src/panel/personality-readings.js';
import { buildJudgeTurn } from '../src/platform/judge-turn.js';
import { createTurnRuntime } from '../src/platform/turn-runtime.js';
import { createChatArchive } from '../src/platform/chat-archive.js';
import { settleTurn } from '../src/domain/turn.js';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const id = 'actor';
const first = '此人一向会在收工后把所有工具归回原位。';
const second = '每回开工前，他都会按用途摆好工具。';
const contrary = '此人向来随意堆放物品，经常找不到要用的东西。';
function frame(materials, extra = {}) {
    return { roles:[{characterId:id,name:'此人',modules:['personality'],materials}],currentUserId:'player',currentUserName:'玩家',
        current:[{messageRef:'floor',messageIndex:2,speakerId:id,speaker:'此人',isUser:false,text:first+second}],
        initializePersonality:true,personalityInitIds:[id],cardOnlyInitialization:true,personalityAnchorValueVersion:3,...extra };
}
function claim(code, level, quote, materialIndex = 0, extra = {}) {
    return {code,level,quote,materialIndex,scope:'shared',stability:'general',
        basis:{kind:'trait',factQuote:quote,reason:'作者明示这一贯表现。'},...extra};
}
const payload = body => JSON.stringify({personality:{characters:[{characterId:id,...body}]}});
const row = (f,body) => parseJudgeResponse(payload(body),f).sections.personality.characters[0];
const settle = (anchors,previous,extra={}) => reducePersonalityTurn(previous,{characterId:id,anchors,...extra}).state;

test('59 项判据、81 个整数、旧档原值与新精度协议分开校验',()=>{
    assert.deepEqual(Object.keys(PERSONALITY_CRITERIA).sort(),Object.keys(PERSONALITY_LABELS).sort());
    assert.ok(!Object.hasOwn(PERSONALITY_CRITERIA,'30'));
    const all = [];
    for (let level=-5;level<=5;level++) {
        const [low,high]=personalityScoreRange(level);
        for (let value=low;value<=high;value++) {
            all.push(value);
            assert.equal(readAnchorValue({code:'17',level,value,quote:first,scoreQuote:'一向',scoreReason:'有明确取舍'},4).value,value);
        }
    }
    assert.deepEqual(all,Array.from({length:81},(_,i)=>i+10));
    assert.equal(readAnchorValue({code:'17',level:3,value:73,scoreReason:'有成本'},3),null);
    assert.equal(readAnchorValue({code:'17',level:3,value:79,scoreReason:'有成本'},4),null);
    assert.equal(readAnchorValue({code:'17',level:3,value:73},4),null);
    assert.equal(readAnchorValue({code:'17',value:94},1).value,94);
    assert.equal(readAnchorValue({code:'17',value:74},2).level,3);
});
test('引文、事实和程度独立核对，同档多条留出处，重复提交不添条目',()=>{
    const f=frame([first,second]);
    const a=claim('17',3,first), b=claim('17',3,second,1);
    const accepted=row(f,{anchors:[a,b,a,{...a,basis:{...a.basis,factQuote:'引文以外'}},{...a,code:'35',basis:undefined}]}).anchors;
    assert.equal(accepted.length,2);
    const facet=settle(accepted).facets['17'];
    assert.equal(facet.baseline,74);
    assert.deepEqual(facet.range,[70,77]);
    assert.equal(facet.anchorEvidence.supportingEvidence.length,1);
    assert.equal(facet.precision,'band');
});
test('同向不同程度、相反方向、稳定性分歧各自保存，结果与提名顺序无关',()=>{
    const f=frame([first,second,contrary]);
    const a=claim('17',3,first), b=claim('17',2,second,1), c=claim('17',-2,contrary,2);
    for(const list of [[a,b],[b,a]]) {
        const facet=settle(row(f,{anchors:list}).anchors).facets['17'];
        assert.deepEqual([facet.baseline,facet.range,facet.precision],[66,[62,77],'degree-range']);
    }
    const established=settle(row(f,{anchors:[a]}).anchors);
    const conflicted=settle(row(f,{anchors:[a,c]}).anchors,established).facets['17'];
    assert.equal(conflicted.baseline,74);
    assert.equal(conflicted.readingReview.length,2);
    const fresh=settle(row(f,{anchors:[a,c]}).anchors).facets['17'];
    assert.equal(fresh.baselineSource,'unknown');
    const stable=settle(row(f,{anchors:[a,{...b,level:3,stability:'core'}]}).anchors).facets['17'];
    assert.equal(stable.baseline,74);
    assert.equal(stable.stabilityDisputed,true);
});
test('能核实的阶段只存适用范围，跨段标题及无据材料不会写共享人格',()=>{
    const material='### 阶段一：初识\n'+first+'\n### 阶段三：信赖\n'+second;
    const f=frame([material]);
    const a=claim('17',3,first),wrong={...a,stageQuote:'阶段三：信赖'};
    const output=row(f,{anchors:[a,wrong]});
    assert.equal(output.anchors.length,1);
    assert.equal(output.anchors[0].scope,'conditional');
    const saved=settle(output.anchors);
    assert.equal(saved.facets['17'].baselineSource,'unknown');
    assert.equal(saved.relationshipProfiles,undefined);
    assert.equal(saved.conditionalEvidence[0].stageQuote,'阶段一：初识');
    assert.equal(presentPersonality(saved).facets['17'].readingDisplay.category,'conditional');
    const onlyScoped=row(f,{anchors:[{...a,scope:'conditional',stageQuote:'阶段一'}],noEvidenceCodes:['17']});
    assert.deepEqual(onlyScoped.noEvidenceCodes,['17']);
});
test('可选未测、方向、明确中性、默认及描述值在看板可分辨；投影不改原档',()=>{
    const f=frame([first]);
    const claims=[claim('41',undefined,first,0,{direction:-1}),claim('13',0,first),claim('54',undefined,first)];
    const saved=settle(row(f,{anchors:claims}).anchors);
    const original=structuredClone(saved);
    const shown=presentPersonality(saved).facets;
    assert.match(shown['17'].readingDisplay.summary,/规则兜底/);
    assert.equal(shown['17'].readingDisplay.referenceOnly,true);
    assert.equal(shown['17'].readingDisplay.category,'default');
    assert.equal(shown['13'].readingDisplay.category,'evidence');
    assert.equal(shown['13'].readingDisplay.referenceOnly,false);
    assert.equal(shown['41'].readingDisplay.category,'evidence');
    assert.equal(shown['42'].readingDisplay.category,'unknown');
    assert.equal(shown['54'].readingDisplay.category,'evidence');
    assert.equal(presentPersonality(saved,{initialized:false}).facets['17'].readingDisplay.category,'unknown');
    const drifted=structuredClone(saved);
    drifted.facets['17'].current+=2;
    assert.equal(presentPersonality(drifted).facets['17'].readingDisplay.referenceOnly,false);
    assert.match(shown['13'].readingDisplay.summary,/有据中性/);
    assert.equal(shown['41'].current,null);
    assert.match(shown['41'].readingDisplay.summary,/仅能判向/);
    assert.equal(shown['42'].current,null);
    assert.match(shown['42'].readingDisplay.summary,/尚无读数/);
    assert.match(shown['54'].readingDisplay.summary,/时间描述/);
    assert.equal(relationshipPersonalityAnchor(saved.facets['41']),null);
    assert.deepEqual(saved,original);
    assert.equal(restorePersonality(JSON.parse(JSON.stringify(saved))).facets['41'].level,null);
});
test('档内估分、偏移及证据能在 JSON 回放后原样读取',()=>{
    const f=frame([first],{personalityAnchorValueVersion:4});
    const a=claim('17',3,first,0,{value:73,scoreReason:'设定明确写出每次惯例',scoreQuote:'一向会在收工后'});
    const saved=settle(row(f,{anchors:[a]}).anchors);
    saved.facets['17'].current=76;
    const again=settle(row(f,{anchors:[a]}).anchors,restorePersonality(JSON.parse(JSON.stringify(saved))));
    assert.deepEqual([again.facets['17'].baseline,again.facets['17'].current],[73,76]);
    assert.equal(again.facets['17'].anchorEvidence.scoreReason,a.scoreReason);
    assert.equal(again.facets['17'].anchorEvidence.scoreQuote,a.scoreQuote);
    assert.ok(presentPersonality(again).facets['17'].anchorEvidence.label.includes(a.scoreQuote));
    for (const invalidExtra of [{scoreQuote:'捏造的依据'},{scoreQuote:undefined},{value:81}]) {
        const parsed=parseJudgeResponse(payload({anchors:[{...a,...invalidExtra}]}),f);
        const [band]=parsed.sections.personality.characters[0].anchors;
        assert.deepEqual([band.level,band.precision,band.value],[3,'band',undefined]);
        assert.ok(parsed.diagnostics.some(issue=>issue.code==='unsupported-personality-estimate'));
    }
    const varied=settle(row(f,{anchors:[{...a,value:76,scoreReason:'同一事实的另一种措辞'}]}).anchors,again);
    assert.equal(varied.facets['17'].baseline,73);
    assert.equal(varied.facets['17'].anchorEvidence.scoreReason,a.scoreReason);
    const bandOnly={...a,value:undefined,scoreReason:undefined,scoreQuote:undefined};
    const noNewFact=settle(row(f,{anchors:[bandOnly]}).anchors,again).facets['17'];
    assert.deepEqual([noNewFact.baseline,noNewFact.current,noNewFact.precision,noNewFact.anchorEvidence.scoreQuote],
        [73,76,'estimate',a.scoreQuote]);
    const staged=frame(['### 阶段二：熟识\n'+first],{personalityAnchorValueVersion:4});
    const scoped=settle(row(staged,{anchors:[a]}).anchors);
    const scopedAgain=settle(row(staged,{anchors:[{...a,value:76}]}).anchors,scoped);
    assert.equal(scopedAgain.conditionalEvidence[0].baseline,73);
    const scopedBand=settle(row(staged,{anchors:[bandOnly]}).anchors,scoped).conditionalEvidence[0];
    assert.deepEqual([scopedBand.baseline,scopedBand.precision,scopedBand.scoreQuote],[73,'estimate',a.scoreQuote]);
});
test('首建最多一次集中补核，补核失败保留主回包；普通楼不追加请求',async()=>{
    const f=frame([first,second],{personalityInitCodes:{[id]:['17','04']},allowPersonalityAudit:true});
    const a=claim('17',3,first);
    for (const [flag,fail,expectedCalls] of [[true,false,2],[true,true,2],[false,false,1]]) {
        const stages=[];
        const result=await runJudgement({...f,allowPersonalityAudit:flag},{trigger:'manual',mode:'single',isCurrent:()=>true,
            call:async(messages,{stage})=>{
                stages.push(stage);
                if(stage==='personality-audit' && fail) throw new Error('offline');
                const body=stage==='detail'?{anchors:[a]}:{noEvidenceCodes:['04']};
                return {content:payload(body),finishReason:'stop'};
            }});
        assert.equal(result.status,'accepted');
        assert.equal(stages.length,expectedCalls);
        assert.equal(result.parsed.sections.personality.characters[0].anchors[0].level,3);
        if (flag && !fail) assert.deepEqual(result.diagnostics.find(x=>x.code==='personality-baseline-audit').remaining,{});
        if (flag && fail) assert.deepEqual(result.diagnostics.find(x=>x.code==='personality-baseline-audit').remaining,{[id]:['04']});
    }
});
test('同一条正文可提供两个独立行为，重复同一事实不会在两个维度投票',()=>{
    const narration=first+second;
    const f=frame([],{cardOnlyInitialization:false,turnEvidenceVersion:1});
    const observation=(code,factQuote)=>({code,direction:1,contextId:'工作',sourceType:'present',messageRef:'floor',quote:narration,factQuote});
    const process=observations=>settle([],undefined,{turnId:'t',storyMinute:0,deltaMinutes:0,observations:row(f,{observations}).observations});
    const independent=process([observation('17',first),observation('18',second)]);
    assert.equal(independent.facets['17'].pendingEvidence.length,1);
    assert.equal(independent.facets['18'].pendingEvidence.length,1);
    assert.equal(independent.facets['18'].pendingEvidence[0].factQuote,second);
    const repeated=process([observation('17',first),observation('18',first)]);
    assert.equal(repeated.facets['17'].pendingEvidence.length,0);
    assert.equal(repeated.facets['18'].pendingEvidence.length,0);
});
test('缺乏共享证据只随已核卡片指纹复用，换材料不复用，旧档能读',()=>{
    const old=settle([],undefined,{cardKey:'one',noEvidenceCodes:['43','43','30']});
    assert.deepEqual(old.reviewedCard,{key:'one',codes:['43']});
    const next=settle([],old,{cardKey:'one',noEvidenceCodes:['04']});
    assert.deepEqual(next.reviewedCard,{key:'one',codes:['04','43']});
    assert.equal(settle([],next,{cardKey:'two'}).reviewedCard,undefined);
    assert.equal(restorePersonality({facets:{'17':{baseline:73,current:74,baselineSource:'card'}}}).facets['17'].baseline,73);
});

test('同一建档事实换前后引句只记一次，同段两个独立事实保留两份',()=>{
    const text=first+second;
    const f=frame([text]);
    const from= (quote,factQuote)=>claim('17',2,quote,0,{basis:{kind:'pattern',factQuote,reason:'反复整理物品的事实。'}});
    const accepted=row(f,{anchors:[from(first,first),from(text,first),from(text,second)]}).anchors;
    assert.equal(accepted.length,2);
    const facet=settle(accepted).facets['17'];
    assert.equal(facet.anchorEvidence.supportingEvidence.length,1);
    assert.equal(facet.baseline,66);
});

test('人物名称和取舍均能核对才接纳对象画像，回包补上缺失的条件依据',async()=>{
    const material='她宁愿和玩家练琴也不想自己练习。';
    const f=frame([material],{personalityInitCodes:{[id]:['11']},allowPersonalityAudit:true});
    const choice=claim('11',undefined,material,0,{direction:1,scope:'conditional',targetId:'player',
        basis:{kind:'choice',factQuote:material,reason:'角色明说在这位对象和独处之间的选择。'}});
    const proof={conditionQuote:'和玩家',traitQuote:'不想自己练习',reason:'两者是她比较的选项。'};
    const calls=[];
    const result=await runJudgement(f,{trigger:'manual',mode:'single',isCurrent:()=>true,call:async(messages,{stage})=>{
        calls.push(stage);
        if (stage==='personality-audit') {
            assert.ok(messages.some(m=>m.content.includes('recheckConditions')));
            return {content:payload({anchors:[{...choice,conditionEvidence:proof}],noEvidenceCodes:['11']})};
        }
        return {content:payload({anchors:[choice]})};
    }});
    assert.deepEqual(calls,['detail','personality-audit']);
    const anchors=result.parsed.sections.personality.characters[0].anchors;
    assert.deepEqual(anchors.map(a=>[a.code,a.targetId,a.scope]),[['11','player','conditional']]);
    assert.equal(settle(anchors).facets['11'].baselineSource,'unknown');
    assert.equal(row(f,{anchors:[{...choice,targetId:'other',conditionEvidence:proof}]}).anchors?.length??0,0);
});

test('已报缺证仍可澄清卡文中明确点名的特质，普通楼和已复核的空项均不会多次补查',async()=>{
    const f=frame(['别人总在批评他的耐心，作者并未说明他的真实反应。'],{personalityInitCodes:{[id]:['16']},allowPersonalityAudit:true});
    for(const fail of [false,true]) {
        const stages=[];
        const result=await runJudgement(f,{trigger:'manual',mode:'single',isCurrent:()=>true,call:async(_,options)=>{
            stages.push(options.stage);
            if (options.stage==='personality-audit' && fail) throw Error('offline');
            return {content:payload({noEvidenceCodes:['16']})};
        }});
        assert.equal(stages.length,2);
        const audit=result.diagnostics.find(item=>item.code==='personality-baseline-audit');
        assert.deepEqual(audit.remaining,fail?{[id]:['16']}:{});
        assert.deepEqual(result.parsed.sections.personality.characters[0].noEvidenceCodes,fail?[]:['16']);
    }
});

test('年龄标题仅约束所属行或段落，阶段和玩家限制共同保留',()=>{
    const q = '她一向乐于与人相处。';
    const timeline = '17–19岁：'+q+'\n成年：她更喜欢独处。';
    const a = claim('11',2,q);
    for (const proposed of [a,{...a,scope:'conditional',stageQuote:'17–19岁：',contextId:'17–19岁'}]) {
        const [read] = row(frame([timeline]),{anchors:[proposed]}).anchors;
        assert.deepEqual([read.scope,read.stageQuote,read.contextId],['conditional','17–19岁',undefined]);
        const state=settle([read]);
        assert.equal(state.facets['11'].baselineSource,'unknown');
        assert.equal(state.conditionalEvidence[0].stageQuote,'17–19岁');
        assert.equal(state.relationshipProfiles?.length??0,0);
    }
    const nested='## 阶段二：相知\n## 大学时期\n面对玩家时十分坦诚。';
    const [nestedAnchor]=row(frame([nested]),{anchors:[claim('01',2,'面对玩家时十分坦诚。',0,
        {scope:'conditional',targetId:'player'})]}).anchors;
    assert.deepEqual([nestedAnchor.targetId,nestedAnchor.contextId,nestedAnchor.stageQuote],['player',undefined,'大学时期']);
    const within='## 阶段二：相知\n### 大学时期\n面对玩家时十分坦诚。';
    const [both]=row(frame([within]),{anchors:[claim('01',2,'面对玩家时十分坦诚。',0,
        {scope:'conditional',targetId:'player'})]}).anchors;
    assert.deepEqual([both.targetId,both.contextId,both.stageQuote],['player','大学时期','阶段二：相知']);
    assert.equal(row(frame(['## 大学时期\n\n### 习惯\n'+q]),{anchors:[a]}).anchors[0].stageQuote,'大学时期');
    for (const text of ['她说自己19岁。'+q,'Age 18: one event.\n'+q,'童年：\n旧事。\n \n'+q,'大学时期：\n服装：常穿白色。\n'+q]) {
        assert.equal(row(frame([text]),{anchors:[a]}).anchors[0].scope,'shared');
    }
    for (const [text,item] of [[timeline,{...a,stageQuote:'成年'}],['19岁：'+q+'\n30岁：'+q,a],
        [timeline,{...a,quote:timeline,basis:{kind:'trait',factQuote:q,reason:'有两个不同年龄。'}}]]) {
        assert.equal(row(frame([text]),{anchors:[item]}).anchors?.length??0,0);
    }
    assert.equal(row(frame([timeline],{personalityAnchorValueVersion:2}),{anchors:[a]}).anchors[0].scope,'shared');
});

test('领域自我评价须同时抄出本人判断和所评任务，零散能力、杜撰或错配领域会被拒收',()=>{
    const materials=['翻译古文时，她对自己的判断一向很有把握。','她已译完三本古籍。'];
    const f=frame(materials);
    const base=claim('44',undefined,materials[0],0,{direction:1,scope:'conditional',contextId:'翻译古文'});
    const full={...base,basis:{...base.basis,domainQuote:'翻译古文',appraisalQuote:'一向很有把握'}};
    const [read]=row(f,{anchors:[full]}).anchors;
    assert.equal(read.basis.appraisalQuote,'一向很有把握');
    assert.equal(read.contextId,'翻译古文');
    assert.equal(settle([read]).facets['44'].baselineSource,'unknown');
    for (const alternative of [{...full,scope:'shared'},{...full,scope:'shared',contextId:undefined}]) {
        const [normalized]=row(f,{anchors:[alternative]}).anchors;
        assert.deepEqual([normalized.scope,normalized.contextId],['conditional','翻译古文']);
        assert.equal(settle([normalized]).facets['44'].baselineSource,'unknown');
        assert.equal(row({...f,personalityInitCodes:{[id]:[]}},{anchors:[alternative]}).anchors[0].scope,'conditional');
    }
    const ability=claim('44',2,materials[1],1,{scope:'conditional',contextId:'古籍'});
    for(const invalid of [base,ability,{...full,basis:{...full.basis,appraisalQuote:'很不放心'}},
        {...full,contextId:'自己的判断'},{...full,basis:{...full.basis,appraisalQuote:'翻译古文'}}]) {
        assert.equal(row(f,{anchors:[invalid]}).anchors?.length??0,0);
    }
});

test('历史跨句条件须有同楼连续原文，每个中间句都有连接，入档后只对该情境展示',()=>{
    const q='此人参加合唱排练。他喜欢这个环节。每逢需要推选领唱，他总愿意让别人先试。';
    const trait='他总愿意让别人先试';
    const proof={contextQuotes:['合唱排练','需要推选领唱'],linkQuotes:['他喜欢这个环节'],traitQuote:trait,reason:'同一排练环节的固定取舍。'};
    const a=claim('04',2,q,0,{source:'story',messageIndex:1,scope:'conditional',
        basis:{kind:'pattern',factQuote:trait,reason:'在相同情境下反复让出机会。'},conditionEvidence:proof});
    const previous={characterId:id,speakerId:id,speaker:'此人',messageRef:'earlier',messageIndex:1,isUser:false,text:q};
    const f=frame([],{cardOnlyInitialization:false,allowStoryInitialization:true,storyMaterials:[previous],personalityStoryInitCodes:{[id]:['04']}});
    const [read]=row(f,{anchors:[a]}).anchors;
    assert.deepEqual([read.scope,read.contextId,read.baselineSource],['conditional','合唱排练 · 需要推选领唱','story']);
    const saved=settle([read]);
    assert.equal(saved.facets['04'].baselineSource,'unknown');
    assert.equal(saved.relationshipProfiles?.length??0,0);
    assert.deepEqual(saved.conditionalEvidence[0].conditionEvidence.contextQuotes,proof.contextQuotes);
    for (const change of [{linkQuotes:[]},{linkQuotes:['另外一个环节']},{contextQuotes:['合唱排练','合唱排练']},{traitQuote:'推选领唱'}]) {
        assert.equal(row(f,{anchors:[{...a,conditionEvidence:{...proof,...change}}]}).anchors?.length??0,0);
    }
    for (const changed of [q.replace('参加','没有参加'),q.replace('他喜欢','第二天，他喜欢'),
        q.replace('他喜欢','玩家喜欢'),q.replace('他喜欢','大家散场了。他喜欢')]) {
        const other=frame([],{...f,storyMaterials:[{...previous,text:changed}]});
        const link=changed.includes('玩家喜欢')?'玩家喜欢这个环节':'他喜欢这个环节';
        assert.equal(row(other,{anchors:[{...a,quote:changed,conditionEvidence:{...proof,linkQuotes:[link]}}]}).anchors?.length??0,0);
    }
    assert.equal(row({...f,storyMaterials:[{...previous,excerpts:[trait]}]},{anchors:[a]}).anchors?.length??0,0);
    assert.equal(row(frame([q]),{anchors:[{...a,source:'card'}]}).anchors?.length??0,0);
});

test('可见历史中逐字引用完整句子和无句号短引文得到同一条件，标点不能掩盖跨句或虚构',()=>{
    const quote='她带队参加彩排。\n\n这一环节让她投入。\n\n她总是主动把决定权交给组员。';
    const history={characterId:id,speakerId:id,speaker:'此人',messageRef:'earlier',messageIndex:1,isUser:false,text:quote};
    const f=frame([],{cardOnlyInitialization:false,allowStoryInitialization:true,storyMaterials:[history],personalityStoryInitCodes:{[id]:['35']}});
    const fact='她总是主动把决定权交给组员';
    const read=(contextQuote,linkQuote,traitQuote,contextId)=>row(f,{anchors:[claim('35',-2,quote,0,{
        source:'story',messageIndex:1,scope:'conditional',contextId,basis:{kind:'pattern',factQuote:fact,reason:'演练中一贯交出决定权。'},
        conditionEvidence:{contextQuotes:[contextQuote],linkQuotes:[linkQuote],traitQuote,reason:'同一人的连续叙述。'},
    })]}).anchors??[];
    const short=read('她带队参加彩排','这一环节让她投入',fact);
    const full=read('她带队参加彩排。','这一环节让她投入。',fact+'。','她带队参加彩排。');
    assert.equal(short.length,1);
    assert.deepEqual([full[0].contextId,full[0].scope,full[0].conditionEvidence.traitQuote],
        [short[0].contextId,'conditional',fact+'。']);
    assert.equal(read('她带队参加彩排！','这一环节让她投入',fact).length,0);
    assert.equal(read('。','这一环节让她投入',fact).length,0);
    assert.equal(read('她带队参加彩排。\n\n这一环节','这一环节让她投入',fact).length,0);
});

test('同报缺少通用依据和错误条件时仍有一次纠正机会，失败保留其他已核实的维度',async()=>{
    const q='她宁愿和玩家练琴也不想自己练习。';
    const f=frame([q,first],{personalityInitCodes:{[id]:['11','17']},allowPersonalityAudit:true});
    const claim11=claim('11',undefined,q,0,{direction:1,scope:'conditional',targetId:'player'});
    for(const fail of [false,true]){
        const stages=[];
        const result=await runJudgement(f,{trigger:'manual',mode:'single',isCurrent:()=>true,call:async(_, {stage})=>{
            stages.push(stage);
            if(stage==='detail') return {content:payload({anchors:[claim11,claim('17',2,first,1)],noEvidenceCodes:['11']})};
            if(fail) throw Error('offline');
            return {content:payload({anchors:[{...claim11,conditionEvidence:{conditionQuote:'和玩家',traitQuote:'不想自己练习',reason:'实际取舍。'}}],
                noEvidenceCodes:['11']})};
        }});
        assert.deepEqual(stages,['detail','personality-audit']);
        assert.deepEqual(result.parsed.sections.personality.characters[0].anchors.map(a=>a.code).sort(),fail?['17']:['11','17']);
    }
});

test('普通宿主保持已发协议，显式候选从首建经整楼提交至重新打开档案',async t=>{
    const actor='actor.png',player='persona:p.png';
    const chat=[{is_user:true,name:'玩家',mes:'请帮忙整理一下。'},
        {name:'此人',original_avatar:actor,mes:'此人走回自己的工作间，把工具逐件收好，然后关上走廊尽头的窗子。'}];
    const role={characterId:actor,characterName:'此人',role:'char',modules:{personality:{analyze:true,inject:false}},materials:[first]};
    assert.equal(buildJudgeTurn({chat,roles:[role],currentUserId:player}).frame.personalityAnchorValueVersion,2);
    const temp=await mkdtemp(join(tmpdir(),'persona-archive-'));
    const file=join(temp,'chat.json');
    t.after(async()=>{try {await unlink(file);} catch(error){ if(error.code!=='ENOENT') throw error;} await rmdir(temp);});
    let ctx={chatId:'test',characterId:0,chatMetadata:{},name1:'玩家',chat};
    const options={getContext:()=>ctx,rulesVersion:'test',reduce:settleTurn,
        save:async live=>writeFile(file,JSON.stringify(live),'utf8')};
    const archive=createChatArchive(options),stages=[];
    const runtime=createTurnRuntime({archive,getContext:()=>ctx,getRoles:()=>[role],getCurrentUserId:()=>player,
        getGuard:()=>({isValid:()=>true}),getPlayerProfile:()=>null,publish:()=>{},personalityAnchorValueVersion:3,
        getConfig:()=>({enabled:true,judgeEnabled:true,apiMode:'direct',apiUrl:'https://example.invalid',apiKey:'test',
            model:'fixture',maxCharactersPerCall:1,contextWindow:6,maxTokens:2048,injectEnabled:true}),
        call:async(_,messages,{stage})=>{
            stages.push(stage);
            assert.ok(messages.some(message=>message.content.includes(first)));
            const character={characterId:actor,anchors:[claim('17',3,first)],
                noEvidenceCodes:Object.keys(PERSONALITY_LABELS).filter(code=>code!=='17')};
            return {content:JSON.stringify({personality:{characters:[character]}}),finishReason:'stop'};
        }});
    await runtime.initialize('fromNow',[actor]);
    const turn=await runtime.run({trigger:'manual',selectedIds:new Set([actor])});
    assert.equal(turn.status,'accepted',turn.reason);
    assert.deepEqual(stages,['detail']);
    ctx=JSON.parse(await readFile(file,'utf8'));
    const reopened=await createChatArchive(options).open({currentUserId:player});
    const facet=reopened.state.characters[actor].personality.facets['17'];
    assert.deepEqual([facet.readingVersion,facet.baseline,facet.current,facet.anchorEvidence.quote],[3,74,74,first]);
});
