import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeOpening, applyOpening, mergeOpening } from '../src/domain/bootstrap-conditions.js';
import { parseJudgeResponse } from '../src/judge/response.js';
import { mergeJudgedTurn } from '../src/platform/turn-runtime.js';
import { reduceEmotionTurn } from '../src/domain/emotion/index.js';
import { reduceDesireTurn } from '../src/domain/desire/index.js';
import { desireId } from '../src/domain/desire/records.js';

const actor='guide',user='reader',mods=['emotion','desire'], root='亲近／融合', meeting='他想周五去河边赴约。', envy='听说有人代替自己赴约，他心里泛酸。';
const labels=['去河边见面','参与约见','周五赴约','参加约定'];
const role=(id=actor,m=[envy,meeting])=>({characterId:id,name:id,modules:mods,materials:m});
const msg=(messageRef,text,messageIndex=1)=>({messageRef,text,messageIndex,speakerId:actor,isUser:false});
const frame=(args={})=>({roles:[role()],currentUserId:user,knownTargets:[],openingActors:{[actor]:mods},current:[],bootstrapHistory:[],
    desireGoalVersion:2,turnEvidenceVersion:1,evidenceIdentityVersion:1,emotionTimingVersion:2,...args});
const ref=(materialIndex,quote)=>({materialIndex,quote});
const lit=(messageRef,quote)=>({messageRef,quote});
const em=(sourceId,value=52,basis=ref(0,envy),extra={})=>({rootId:'envy',sourceId,value,basis,still:basis,...extra});
const goal=(type,basis=ref(1,meeting),extra={})=>({rootCategory:root,polarity:0,target:user,type,basis,still:basis,drive:35,...extra});
const opening=(e,d,f=frame())=>normalizeOpening({characters:[{characterId:actor,emotion:e,desire:d}]},f);
const state=rows=>applyOpening(undefined,JSON.parse(JSON.stringify(rows))).characters[actor];
const pair=items=>new Set(items.map(x=>x.desire.id));
const turn=(f,e,d)=>parseJudgeResponse(JSON.stringify({emotion:{characters:e??[]},desire:{characters:d??[]}}),f);
const m=msg('now',meeting+envy+'他寄出了信，又向管理员借了一本书。',4);
const stim=(sourceId,quote,strength=60)=>({sourceId,quote,strength,relevance:1,messageRef:'now'});
const daily=(type,quote=meeting,x={})=>({type,quote,rootCategory:root,polarity:0,target:user,messageRef:'now',...x});
const es=(arr,rootId='envy')=>({characterId:actor,roots:[{rootId,stimulus:arr}]});
const ds=(arr)=>({characterId:actor,desires:arr});
const select=new Map([[actor,mods]]);
test('opening aliases share one reaction and one goal across order and serialization',()=>{
    let reference;
    for(const reversed of [false,true]){
        const e=[em('目睹约见',52),em('得知赴约',56)],d=labels.map(x=>goal(x));
        const group=opening(reversed?e.reverse():e, reversed?d.reverse():d),s=state(group);
        assert.equal(s.emotion.roots.envy.value,52);assert.equal(s.emotion.roots.envy.sources.length,1);
        assert.equal(s.desire.desires.length,1);assert.equal(s.desire.desires[0].goalAliases.length,3);
        assert.equal(s.emotion.roots.envy.sources[0].evidenceReadings.length,2);
        if(reference)assert.deepEqual(group,reference);reference=group;
    }
});
test('unversioned replay keeps the previous four goals and 78.88',()=>{
    const old=state(opening([em('源一',52),em('源二',56)],labels.map(x=>goal(x)),frame({evidenceIdentityVersion:undefined})));
    assert.equal(old.desire.desires.length,4);assert.equal(old.emotion.roots.envy.value.toFixed(2),'78.88');
});
test('rerating updates the absolute reading while preserving the old goal and its actions',()=>{
    const f=frame({current:[m]}), old=opening([em('旧',52)],[goal(labels[0])],f), fresh=opening([em('新',56)],[goal(labels[1])],f);
    const savedID=old[0].desire[0].desire.id,newID=fresh[0].desire[0].desire.id;
    const pack=(o,id)=>({frame:f,evaluatedRoles:f.roles,opening:o,sections:{desire:{characters:[ds([{id,response:'acted',responseEvidence:{messageRef:'now',quote:'他寄出了信'}}])]}}});
    const replaced=mergeJudgedTurn(pack(old,savedID),pack(fresh,newID));
    assert.equal(replaced.sections.desire.characters[0].desires[0].id,savedID);
    assert.equal(replaced.sections.desire.characters[0].desires[0].response,'acted');
    const next=mergeOpening(replaced.opening,{frame:f,opening:fresh},select);
    assert.deepEqual(next,replaced.opening);
    assert.ok(Math.abs(state(next).emotion.roots.envy.value-56)<1e-9);
});
test('editing the original or selecting only one module never rewrites another module',()=>{
    const prev=opening([em('现状')],[goal('约定')]);
    const changed=frame({roles:[role(actor,['内容已编辑',meeting])]});
    const result=mergeOpening(prev,{frame:changed},new Map([[actor,['emotion']]]));
    assert.equal(result[0].emotion,undefined);assert.deepEqual(result[0].desire,prev[0].desire);
});
test('two independently completable goals and two reactions in one sentence survive an ambiguous encompassing quote',()=>{
    const a='他想还书',b='他想寄信',source=a+'，'+b+'。', br=ref(0,source),f=frame({roles:[role(actor,[source])]});
    const obj=(name,clause)=>goal(name,br,{objective:{name,criterionQuote:clause}});
    const o=opening([em('甲',48,br,{factQuote:a}),em('乙',53,br,{factQuote:b}),em('泛指',55,br)],
        [obj('还书',a),obj('寄信',b),goal('做好这两件事',br)],f);
    assert.equal(o[0].emotion.length,2);assert.equal(pair(o[0].desire).size,2);
    assert.deepEqual(o[0].desire.map(x=>x.desire.type).sort(),['寄信','还书'].sort());
});
test('shared quote remains separate across actor, root, target, category, and polarity',()=>{
    const f=frame({roles:[role(),role('other')],openingActors:{[actor]:mods,other:mods},knownTargets:[{characterId:'peer'}]});
    const e=[em('反应',40),em('反应',45,ref(0,envy),{rootId:'anger'}),...['peer',user].map(targetId=>em('反应',50,ref(0,envy),{targetId,targetEvidence:ref(0,envy)}))];
    const d=[goal('愿望'),goal('愿望',ref(1,meeting),{target:'peer'}),...[-1,1].map(polarity=>goal('愿望',ref(1,meeting),{rootCategory:'giveTake',polarity}))];
    const o=normalizeOpening({characters:f.roles.map(r=>({characterId:r.characterId,emotion:e,desire:d}))},f);
    for(const r of o){assert.equal(r.emotion.length,4);assert.equal(pair(r.desire).size,4);}
    assert.ok(o[0].desire.every(d=>!pair(o[1].desire).has(d.desire.id)));
});

test('two named independent ends in one coordinated clause need no sentence punctuation',()=>{
    const t='他想借书和寄信',br=ref(0,t),f=frame({roles:[role(actor,[t])]});
    assert.deepEqual(opening([],[goal('借书',br),goal('寄信',br)],f)[0].desire.map(x=>x.desire.type).sort(),['借书','寄信'].sort());
});
test('literal offsets disambiguate repeated sentences; invented facts and offsets are rejected',()=>{
    const text=meeting+meeting, br=ref(0,meeting),f=frame({roles:[role(actor,[text])]});
    const at=i=>goal('约定',{...br,passageStart:i});
    const o=opening([], [at(0),at(meeting.length),at(1),goal('未知',br),goal('错引',{...br,passageStart:0},{factQuote:'不存在'})],f);
    assert.equal(pair(o[0].desire).size,2);
});
test('fresh events with identical text in different messages stay independent unless grounded as a recollection',()=>{
    const q='他想寄出周五的邀请信',a=lit('t1',q),b=lit('t2',q);
    const f=frame({bootstrapHistory:[msg('t1',q,1),msg('t2',q,2)]});
    for(const [extra,n] of [[{},2],[{sameAs:{...a,detail:q}},2],[{occurrence:'recalled',sameAs:{...a,detail:q}},1],[{occurrence:'recalled',sameAs:{...a,detail:'周五'}},2]]){
        const o=opening([], [goal('书信',a,{factQuote:q}),goal('再次寄信',b,{factQuote:q,...extra})],f);
        assert.equal(o[0].desire.length,n);
    }
});

test('a ranged Anima copy and its sole authorized verbatim original are the same event; an unlocated summary cannot join it',()=>{
    const q='他想寄出周五的邀请信',a=lit('t1',q),b=lit('slice',q);
    const slice={...msg('slice',q,3),subjectId:actor,sourceKind:'animaSlice',startFloor:1,endFloor:3};
    const samples=[[[msg('t1',q,2),slice],1],[[msg('t1',q,4),slice],2],
        [[msg('t1',q,2),msg('t2',q,1),slice],2],[[msg('t1',q,2),{...slice,startFloor:undefined}],2]];
    for(const [history,count] of samples){
        const r=opening([em('原始反应',42,a),em('切片反应',56,b)],[goal('原名',a),goal('记忆别称',b)],frame({bootstrapHistory:history}));
        assert.equal(r[0].emotion.length,count);assert.equal(r[0].desire.length,count);
    }
});
test('a later verified still-reading wins and a recalled unknown or private excerpt does not cross actors',()=>{
    const text='other 想给朋友寄信',source={...msg('h',text),excerpts:[text],sourceKind:'animaSlice',subjectId:'other'};
    const f=frame({bootstrapHistory:[source]});
    assert.equal(opening([],[goal('寄信',lit('h',text))],f),undefined);
    const f2=frame({bootstrapHistory:[msg('h',envy),msg('later','仍为约见泛酸。',2)]});
    const o=opening([em('甲',80,lit('h',envy),{still:lit('later','仍为约见泛酸。')}),em('乙',40,lit('h',envy))],[],f2);
    assert.equal(o[0].emotion[0].value,80);
});
test('daily long/short duplicate quotes across rows create one applied reaction; a second witnessed fact survives',()=>{
    const f=frame({current:[m]});
    const r=turn(f,[es([stim('同一反应',envy,54)]),es([stim('换名','他心里泛酸',52),stim('另一个',meeting,35)])]);
    const observations=r.sections.emotion.characters.flatMap(r=>r.roots);
    const out=reduceEmotionTurn(undefined,{characterId:actor,observations,emotionCalculationVersion:2});
    assert.equal(out.events.length,2);assert.equal(out.state.roots.envy.sources.length,2);
});
test('daily explicit and inferred aliases share one goal; separate action evidence is preserved',()=>{
    const f=frame({current:[m]}),actions=['他寄出了信','又向管理员借了一本书'];
    const entries=labels.map((name,i)=>daily(name,meeting,i<2?{driveDelta:{direction:1,strength:20,messageRef:'now',quote:actions[i]}}:{}));
    const rows=turn(f,[],[ds(entries.slice(0,2)),{...ds(entries.slice(2)),inferredCandidates:[{...daily('赴约'),rootId:'joy'}]}]).sections.desire.characters;
    const desires=rows.flatMap(x=>x.desires);
    const reduced=reduceDesireTurn(undefined,{characterId:actor,currentUserId:user,current:[m],desires,inferredCandidates:rows.flatMap(x=>x.inferredCandidates)});
    assert.equal(reduced.state.desires.length,1);assert.equal(reduced.state.desires[0].inferred,false);
    assert.equal(reduced.state.desires[0].goalAliases.length,4);assert.equal(new Set(desires.flatMap(x=>x.driveDelta?.quote??[])).size,2);
});
test('separate current purposes keep different IDs when their supplied titles coincide; broad observation does not create a third',()=>{
    const t='下周送信。下月送信。',f=frame({current:[msg('now',t)]});
    const r=turn(f,[],[ds([daily('送信',t,{factQuote:'下周送信'}),daily('送信',t,{factQuote:'下月送信'}),daily('送信',t)])]);
    assert.equal(new Set(r.sections.desire.characters[0].desires.map(x=>desireId(actor,x))).size,2);
});
test('a valid opening alias can address exactly one registered goal; fabricated alias cannot bind',()=>{
    const f=frame({current:[m]});
    const action=name=>({openingGoal:name,goalMatch:{goal:name,messageRef:'now',quote:meeting},driveDelta:{direction:1,strength:12,messageRef:'now',quote:meeting}});
    const parsed=parseJudgeResponse(JSON.stringify({opening:{characters:[ds([])].map(r=>({characterId:r.characterId,desire:labels.map(x=>goal(x))}))},
        desire:{characters:[ds([action(labels[2]),action('编造')])]}}),f);
    assert.equal(parsed.sections.desire.characters[0].desires.length,1);
    assert.equal(parsed.sections.desire.characters[0].desires[0].id,parsed.opening[0].desire[0].desire.id);
});

test('a current goal keeps its persistent ID when the next judgement only renames it',()=>{
    const f=frame({current:[m]}), old=turn(f,[],[ds([daily('原定会面')])]),fresh=turn(f,[],[ds([daily('去赴约')])]);
    const pack=r=>({frame:f,evaluatedRoles:f.roles,sections:r.sections});
    const next=mergeJudgedTurn(pack(old),pack(fresh)),row=next.sections.desire.characters[0].desires[0];
    assert.equal(desireId(actor,row),desireId(actor,old.sections.desire.characters[0].desires[0]));
    assert.ok(row.goalAliases.includes('去赴约'));assert.equal(fresh.sections.desire.characters[0].desires[0].type,'去赴约');
});

test('another turn can attribute a genuine action by a uniquely supported goal even with the ID omitted',()=>{
    const prior={characterId:actor,id:'reg-A',description:'河边约见',anchorQuote:meeting,rootCategory:root,target:user,polarity:0};
    const f=frame({current:[m],existingDesires:[prior]});
    const proposed={...daily('赴周五的约'),goalMatch:{goal:'河边约见',priorQuote:'周五去河边赴约',...lit('now',meeting)},
        driveDelta:{direction:1,strength:20,...lit('now',meeting)}};
    const result=turn(f,[],[ds([proposed])]).sections.desire.characters[0].desires;
    assert.equal(result.length,1);assert.equal(result[0].id,prior.id);assert.equal(result[0].driveDelta.strength,20);
    const other={...prior,id:'reg-B',description:'另一次见面'};
    assert.equal(turn({...f,existingDesires:[prior,other]},[],[ds([proposed])]).sections.desire.characters[0].desires.length,0);
});

test('stimulus plus repair of a claimed identical fact conflicts; two separate evidenced causes retain separate repairs',()=>{
    const f=frame({current:[m],emotionSources:['cause-A','cause-B'].map(sourceId=>({sourceId,rootId:'envy',characterId:actor,evidenceId:sourceId}))});
    const ev=id=>({...stim(id,envy),factQuote:'他心里泛酸'});
    const conflict=turn(f,[{characterId:actor,roots:[{rootId:'envy',stimulus:[ev('cause-A')],repair:[ev('cause-A')]}]}]);
    assert.equal(conflict.sections.emotion.characters[0].roots.length,0);
    const fixed=turn(f,[{characterId:actor,roots:[{rootId:'envy',repair:[ev('cause-A'),ev('cause-B')]}]}]);
    const twoSources=state(opening([em('cause-A',40),em('cause-B',48,ref(1,meeting))],[])).emotion;
    const done=reduceEmotionTurn(twoSources,{characterId:actor,emotionCalculationVersion:2,observations:fixed.sections.emotion.characters[0].roots});
    assert.equal(done.events.length,2);assert.deepEqual(done.events.map(e=>e.sourceId).sort(),['cause-A','cause-B']);
});
