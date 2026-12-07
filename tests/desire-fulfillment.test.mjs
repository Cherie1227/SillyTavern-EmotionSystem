import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareTurnFrame, settleTurn } from '../src/domain/turn.js';
import { parseJudgeResponse } from '../src/judge/response.js';
import { readAuthorStatus } from '../src/judge/author-status.js';
import { filterJudgeText } from '../src/input/filter.js';
import { createDesire } from '../src/domain/desire/records.js';
import { reduceDesireTurn } from '../src/domain/desire/index.js';

const actor = 'porter', player = 'persona:partner', name = '林禾';
const scope = {rootCategory:'亲近／融合',polarity:0,target:player};
const role = {characterId:actor,name:'卓棠',modules:['desire','relationship']};
function frame(before,ref,text,extra={}) {
    return prepareTurnFrame(before,{bootstrapVersion:1,currentUserId:player,currentUserName:name,roles:[role],
        knownTargets:[{characterId:'x',name:'江桐'}],current:[{messageIndex:15,messageRef:ref,speakerId:actor,
            speaker:role.name,isUser:false,text}],...extra},{});
}
function settle(before,ref,text,report) {
    const input=frame(before,ref,text);
    const parsed=parseJudgeResponse(JSON.stringify({desire:{characters:[{characterId:actor,desires:report}]}}),input);
    return settleTurn(before,{frame:input,sections:parsed.sections});
}
const data = state => state.characters[actor].desire.desires;
const seed = (purpose,tail='') => {
    const quote='卓棠想'+purpose+tail+'。';
    return settle(undefined,'start',quote,[{...scope,type:purpose,messageRef:'start',quote,
        objective:{name:purpose,criterionQuote:purpose,...(tail && {afterwardQuote:tail})}}]);
};
function result(before,text,quote=text,scope='goal') {
    const [old]=data(before), e={messageRef:'result',quote};
    return settle(before,'result',text,[{id:old.id,goalMatch:{goal:old.type,...e},
        outcome:{status:'success',strength:65,scope,criterionQuote:old.goalCriterion.quote,...e}}]);
}

test('明确分手且有完整结果时终结同一目标；待决定、条件、第三者、另一步成功和持续陪伴都不能终结',()=>{
    const purpose='和林禾分手', before=seed(purpose);
    const fact='卓棠已经和林禾分手了。';
    const accepted=result(before,fact);
    const [closed]=data(accepted);
    assert.equal(closed.lifecycle,'fulfilled');
    assert.deepEqual([closed.drive,closed.urgency,closed.fulfillmentEvidence.quote],[0,0,fact]);
    assert.equal(accepted.characters[actor].desireProjections[0].window,'inactive');
    assert.ok(!frame(accepted,'next','后来他回家。').roles[0].unresolvedDesires);
    assert.deepEqual(result(before,fact),accepted);
    for (const [text,quote] of [
        ['如果卓棠已经和林禾分手了，他会归还钥匙。','卓棠已经和林禾分手了'],
        ['他不确定卓棠是否已经和林禾分手了。','卓棠是否已经和林禾分手了。'],
        ['江桐已经和林禾分手了。'],['卓棠已经和江桐分手了。'],
        ['卓棠已经给林禾发出短信了。'],
    ]) assert.equal(data(result(before,text,quote??text))[0].lifecycle,'active', text);
    const step=result(before,'卓棠已经给林禾发出短信了。',undefined,'step');
    assert.equal(data(step)[0].motivation.lastOutcomeScope,'step');
    assert.equal(step.characters[actor].desireProjections[0].window,'waiting');
    assert.equal(frame(step,'next','他等候回音。').roles[0].unresolvedDesires[0].id,closed.id);
    const companionship=seed('一直陪伴林禾');
    assert.equal(data(result(companionship,'卓棠今天已经一直陪伴林禾了。'))[0].lifecycle,'active');
    const discharge=seed('陪她去办完出院手续');
    assert.equal(data(result(discharge,'卓棠陪林禾去了医院，出院手续已经办妥了。'))[0].lifecycle,'fulfilled');
    assert.equal(data(result(discharge,'卓棠已经陪林禾到了医院。'))[0].lifecycle,'active');
    assert.equal(data(result(discharge,'卓棠陪林禾去了医院，但出院手续还没有办妥。'))[0].lifecycle,'active');
    const keys=seed('把钥匙还给林禾');
    assert.equal(data(result(keys,'卓棠已经把钥匙交回林禾手里了。'))[0].lifecycle,'fulfilled');
    assert.equal(data(result(keys,'林禾已经把钥匙交回卓棠手里了。'))[0].lifecycle,'active');
    const indecisive=seed('攒满旅费','，到时再决定要不要和林禾分手');
    assert.deepEqual(data(result(indecisive,fact)).map(r=>[r.type,r.lifecycle]),[['攒满旅费','active']]);
    const score=seed('提升林禾的协作值到100%');
    const asserted=result(score,'卓棠已经提升林禾的协作值到100%了。');
    assert.equal(data(asserted)[0].lifecycle,'active');
    assert.equal(data(asserted)[0].motivation.lastOutcomeStatus,undefined);
    const original=data(before)[0];
    const replay=settle(accepted,'another',original.anchorQuote,[{...scope,type:purpose,messageRef:'another',quote:original.anchorQuote,
        objective:{name:purpose,criterionQuote:purpose}}]);
    assert.deepEqual(data(replay).map(row=>[row.id,row.lifecycle]),[[closed.id,'fulfilled']]);
});

const template=(person,amount,key='协作值') => '<details class="score"><summary class="heading">'+person+
    '的协作进程</summary><div><span class="label">'+key+'</span><span class="value">'+amount+'</span></div></details>';
function authorRun(criterion,rawValue,extra={}) {
    const quoted='卓棠想'+criterion+'，达标后再决定是否离队。';
    const target = extra.target ?? player;
    const source = createDesire(actor,{...scope,target,type:criterion,quote:quoted,
        goalOrigin:'material:0',goalCriterion:{quote:criterion,afterwardQuote:'达标后再决定是否离队'}});
    const key=extra.key??'协作值';
    const html=template(name,rawValue,key).replace('</span><span', '</span>' + (extra.separator ?? '') + '<span');
    const text=filterJudgeText(html).text;
    const current=frame(null,'m2',text);
    const [live]=readAuthorStatus(current,{sources:[{characterId:actor,templates:[{sourceId:'card:progress',
        text:template('{{user}}',extra.templateValue??'[数值]',key),fields:[{key,kind:'number'}]}]}],activeText:html});
    assert.ok(live);
    const opts={characterId:actor,currentUserId:player,currentUserName:name,roleMaterials:[quoted],current:current.current,
        authorStatus:{...live,targetId:player,...extra.author},...extra.options};
    return reduceDesireTurn(extra.prior ?? {desires:[source]},opts);
}
test('已核实作者格只完成同角色、同玩家、原目标明确指定的指标与单位；达标不生成离队或好感',()=>{
    for(const criterion of ['提升林禾的协作值到100%','提升user的协作值到100%','提升{{user}}的协作值到100%']) {
        const start=authorRun(criterion,'32%'), done=authorRun(criterion,'100%');
        assert.equal(start.state.desires[0].lifecycle,'active');
        assert.equal(done.state.desires.length,1);
        assert.equal(done.state.desires[0].fulfillmentEvidence.rawText,'100%');
        assert.equal(done.state.desires[0].fulfillmentEvidence.source,'author');
        assert.deepEqual(done.queuedFeedback,[]);
        assert.equal(done.projections[0].window,'inactive');
    }
    const goal='提升user的协作值到80%';
    assert.equal(authorRun(goal,'81%').state.desires[0].lifecycle,'fulfilled');
    assert.equal(authorRun(goal,'81',{templateValue:'[数值]％'}).state.desires[0].lifecycle,'fulfilled');
    assert.equal(authorRun(goal,'81％').state.desires[0].lifecycle,'fulfilled');
    assert.equal(authorRun(goal,'4/5').state.desires[0].lifecycle,'fulfilled');
    assert.equal(authorRun('提升user的协作值恰好29%','29/100').state.desires[0].lifecycle,'fulfilled');
    assert.equal(authorRun(goal,'4/100').state.desires[0].lifecycle,'active');
    assert.equal(authorRun('提升user的协作值到4','4/100').state.desires[0].lifecycle,'fulfilled');
    assert.equal(authorRun(goal,'８１％',{separator:'\n'}).state.desires[0].lifecycle,'fulfilled');
    assert.equal(authorRun(goal,'81',{separator:'\n',templateValue:'[数值]％'}).state.desires[0].lifecycle,'fulfilled');
    const finished=authorRun(goal,'81%').state;
    const next=authorRun(goal,'32%',{prior:finished});
    assert.deepEqual(next.state,finished);
    const proposed='离队', old=finished.desires[0];
    const repeated=reduceDesireTurn(finished,{characterId:actor,currentUserId:player,
        desires:[{...scope,type:proposed,quote:old.anchorQuote,goalOrigin:'newref',goalCriterion:{quote:proposed}}]});
    assert.deepEqual(repeated.state,finished);
    for(const [criterion,v,opts] of [
        [goal,'79%'],[goal,'100'],[goal,'100%',{key:'好感'}],
        ['提升user的好感到80%','100%'],['提升江桐的协作值到80%','100%'],
        [goal,'100%',{target:'persona:other'}],[goal,'100%',{author:{targetId:'persona:other'}}],
        [goal,'100%',{author:{characterId:'x'}}],[goal,'100%',{options:{roleMaterials:['另一份卡']}}],
        [goal,'100%',{options:{current:[]}}],
    ]) assert.equal(authorRun(criterion,v,opts).state.desires[0].lifecycle,'active');
});
