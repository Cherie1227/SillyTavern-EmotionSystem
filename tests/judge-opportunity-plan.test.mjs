import assert from 'node:assert/strict';
import test from 'node:test';
import { parseJudgeResponse } from '../src/judge/response.js';

const actor = 'xu', player = 'lin', actionRef = 'earlier-action';
const goal = '去接林澄';
const promise = '许秋说：“必须等到下午五点，而且东桥通车才出发去接林澄。”';
const plan = { mode: 'all', conditions: [{kind:'time',quote:'下午五点'}, {kind:'fact',quote:'东桥通车'}] };
const existing = { id:'goal', description:goal, characterId:actor, target:player, lastAction:{quote:promise,plan}, lastActionRef:actionRef };
const evidence = quote => ({ messageRef:'current', quote });
function decode(text, changes, { version=1, prior=existing, source=actor, replacing=false } = {}) {
    const frame = { desireOpportunityPlanVersion:version, desireGoalVersion:2, currentUserId:player, currentUserName:'林澄',
        roles:[{characterId:actor,name:'许秋',modules:['desire']}], knownTargets:[{characterId:'qin',name:'秦溪'}],
        existingDesires:[prior], replacing, current:[{messageRef:'current',text,speakerId:source,isUser:source===player}] };
    const raw={id:'goal',goalMatch:{goal,...evidence(text)},...changes};
    return parseJudgeResponse(JSON.stringify({desire:{characters:[{characterId:actor,desires:[raw]}]}}),frame);
}
const observation = result => result.sections.desire?.characters[0].desires[0];

test('结构只绑定已核验行动，坏计划或遗漏保留等待，普通行动无预约', () => {
    const action = {response:'deferred',responseEvidence:evidence(promise),actionImpact:40};
    assert.deepEqual(observation(decode(promise,{...action,opportunityPlan:plan})).opportunityPlan,plan);
    for (const candidate of [undefined,{mode:'all',conditions:[{kind:'fact',quote:'西门开门'}]}]) {
        const response=decode(promise,{...action,opportunityPlan:candidate});
        assert.equal(observation(response).opportunityPlan,null);
        assert.equal(observation(response).response,'deferred');
        assert.ok(response.diagnostics.some(issue=>issue.code==='unresolved-desire-opportunity-plan'));
    }
    const simple='许秋把一把钥匙递给了林澄。';
    assert.equal(observation(decode(simple,{response:'acted',responseEvidence:evidence(simple),actionImpact:40})).opportunityPlan,undefined);
    assert.equal(observation(decode(promise,{...action,opportunityPlan:plan},{version:0})).opportunityPlan,undefined);
    assert.equal(observation(decode(promise,{...action,responseEvidence:evidence('旧楼才有的句子'),opportunityPlan:plan})).opportunityPlan,undefined);
    for (const [text, kind, quote] of [
        ['许秋给林澄发了条还钥匙的消息，等她回话。', 'fact', '她回话'],
        ['许秋说：“五点一刻到薄扶林道口接你。”', 'time', '五点一刻'],
    ]) {
        const stated = { mode: 'single', conditions: [{ kind, quote }] };
        const acted = { response: 'acted', responseEvidence: evidence(text), actionImpact: 40 };
        assert.deepEqual(observation(decode(text, { ...acted, opportunityPlan: stated })).opportunityPlan, stated);
        assert.equal(observation(decode(text, acted)).opportunityPlan, null);
    }
});

test('原行动、登记事实和当前完整断言逐一验证，保留同楼多条不同条件', () => {
    const candidate=(quote,status='met',conditionQuote='东桥通车')=>({actionRef,conditionQuote,status,...evidence(quote)});
    for (const [text,status] of [['东桥已经通车了。','met'],['东桥仍未通车。','blocked']]) {
        const update=observation(decode(text,{conditionUpdates:[candidate(text,status)]})).conditionUpdates[0];
        assert.deepEqual([update.actionRef,update.conditionQuote,update.status,update.quote],[actionRef,'东桥通车',status,text]);
        assert.ok(update.evidenceId);
        assert.equal(update.passageStart,0);
    }
    const text='东桥已经通车了。文书尚未盖章。';
    const prior={...existing,lastAction:{quote:'等东桥通车而且文书盖章再出发。',plan:{mode:'all',conditions:[
        {kind:'fact',quote:'东桥通车'},{kind:'fact',quote:'文书盖章'}]}}};
    const rows=observation(decode(text,{conditionUpdates:[candidate('东桥已经通车了。'),candidate('文书尚未盖章。','blocked','文书盖章')]},{prior})).conditionUpdates;
    assert.deepEqual(rows.map(x=>x.status),['met','blocked']);
    for (const [body,update] of [
        ['如果东桥已经通车了，他会去。',candidate('东桥已经通车了')], ['听说东桥已经通车了。',candidate('东桥已经通车了')],
        ['东桥已经通车了吗？',candidate('东桥已经通车了')], ['西桥通车了。',candidate('西桥通车了。')],
        ['东桥仍未通车。',candidate('通车')], ['东桥仍未通车。',candidate('通车','blocked')],
        ['东桥通车，东桥又不通车了。',candidate('东桥通车')],
        ['东桥将通车。',candidate('东桥将通车。')], ['东桥通车了。',candidate('东桥通车了。','met','下午五点')],
        ['东桥已经通车了。',{...candidate('东桥已经通车了。'),actionRef:'another-action'}],
    ]) {
        const result=decode(body,{conditionUpdates:[update]},{replacing:true});
        assert.deepEqual(result.failedSections,['desire'],body);
    }
});

test('正文中他人可以改变物件，同一动作落在不同物件、假设或其他说话人不能作为证据', () => {
    const priorFor = quote => ({ ...existing, lastAction: { quote: '许秋告诉林澄：“等' + quote + '再出发。”',
        plan: { mode: 'single', conditions: [{ kind: 'fact', quote }] } } });
    const seen = (text, quote, conditionQuote, source) => observation(decode(text, { conditionUpdates: [{
        actionRef, conditionQuote, status: 'met', ...evidence(quote),
    }] }, { prior: priorFor(conditionQuote), source }))?.conditionUpdates;
    for (const text of ['工作人员当着两人的面把柜门打开了。','工作人员在两人面前把柜门打开了。']) {
        assert.equal(seen(text,text,'柜门打开')?.length,1);
    }
    for (const text of ['工作人员差点把柜门打开了。','工作人员当着两人的面把后门打开了。','如果工作人员当着两人的面把柜门打开了。']) {
        assert.equal(seen(text,text,'柜门打开'),undefined);
    }
    const role = '许秋说：“我到了。”', another = '秦溪说：“我到了。”', playerLine = '林澄说：“我到了。”';
    assert.equal(seen(role,'我到了','我到了')?.length,1);
    assert.equal(seen(another,'我到了','我到了'),undefined);
    assert.equal(seen(playerLine,'我到了','你到了',player)?.length,1);
    const voices = '许秋说：“我还没到”，秦溪说：“我到了”。';
    assert.equal(seen(voices, '我到了', '我到了'), undefined);
});

test('撤约只接纳同一行动的明确撤回，保留错人、错事、否定及反问的原安排', () => {
    const read=(text,quote=text,action=actionRef)=>decode(text,{cancelOpportunity:{actionRef:action,...evidence(quote)}});
    const yes='许秋取消了今天下午五点出发去接林澄的安排。';
    const result=observation(read(yes));
    assert.equal(result.cancelOpportunity.actionRef,actionRef);
    assert.ok(result.cancelOpportunity.evidenceId);
    assert.equal(result.abandon,undefined);
    assert.equal(result.outcome,undefined);
    for (const [text,quote] of [
        ['许秋并没有取消下午五点出发去接林澄的安排。','取消下午五点出发去接林澄的安排'],
        ['秦溪取消了下午五点出发去接林澄的安排。'],['许秋取消了下午五点去买电影票的安排。'],
        ['许秋说：“秦溪取消了下午五点出发去接林澄的安排。”'],['秦溪说：“取消了下午五点出发去接林澄的安排。”'],
        ['许秋取消了下午五点出发去接林澄的安排吗？'],['许秋希望取消下午五点出发去接林澄的安排。'],
        ['许秋取消了。'],
    ]) assert.equal(observation(read(text,quote)).cancelOpportunity,undefined,text);
    assert.equal(observation(read(yes,yes,'other')).cancelOpportunity,undefined);
});
