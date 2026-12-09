import assert from 'node:assert/strict';
import test from 'node:test';
import { filterJudgeText } from '../src/input/filter.js';
import { buildJudgeRequest } from '../src/judge/request.js';
import { parseJudgeResponse } from '../src/judge/response.js';
import { prepareAuthorReview } from '../src/platform/author-review.js';
import { bootstrapAuthorStatuses } from '../src/platform/bootstrap-author.js';
import { worldbookImportCandidates, worldbookRoleRows } from '../src/domain/roles/worldbook.js';

const actor = 'iris', player = 'mira';
const rules = 'Mira 与 Iris 的羁绊沿着纸船、月舟、星港依次前行。故事拉开帷幕时，二人已在月舟。';
const template = '【{{user}}的关系】\n航向：[当前阶段]\n';
const materials = [{ id:'declaration', title:'水手手记', text:rules }, { id:'board', title:'舷窗', text:template }];
const proof = { i:0, plan:{ names:['纸船','月舟','星港'], orderQuote:rules.split('。')[0], scopeQuote:'Mira 与 Iris 的羁绊',
    reason:'逐项列出两人的发展次序。' }, opening:{ name:'月舟', quote:'故事拉开帷幕时，二人已在月舟。', scopeQuote:'Mira 与 Iris 的羁绊',
    reason:'明确交代开场时点。' } };
const played = 'Iris 把桅杆收起，一边等候潮水，一边将当天的航程写进日志。\n【Mira的关系】\n航向：月舟（航程：0幕/12幕）';
const frame = { roles:[{ characterId:actor, name:'Iris', modules:['relationship'] }], currentUserId:player, currentUserName:'Mira',
    current:[{ messageRef:'m1', messageIndex:0, speakerId:actor, speaker:'Iris', isUser:false, text:filterJudgeText(played).text }] };
const sources = [{characterId:actor, materials}];
const progress = [{parentKey:'航向',children:[{key:'航程',rawText:'0幕/12幕',quote:'航程：0幕/12幕',reason:'当前累计值。'}]}];
function modelReview(work, actorRows) {
    const judge = {...frame, authorReviewRequests:work.requests};
    const payload = JSON.parse(buildJudgeRequest(judge).at(-3).content);
    assert.equal(payload.authorMaterials[0].characterId,actor);
    assert.equal(JSON.parse(buildJudgeRequest(judge,{ stage:'scout' }).at(-3).content).authorMaterials,undefined);
    return work.resolve(parseJudgeResponse(JSON.stringify({relationship:{characters:[]},authorReview:actorRows}),judge).authorReview);
}
test('author rules piggyback on the detail response, preserving ordered free names, opening and a printed zero with custom units', () => {
    const work=prepareAuthorReview(sources,frame);
    const resolved=modelReview(work,[{characterId:actor,complete:true,rows:[proof],progress}]);
    assert.deepEqual(resolved.sources[0].stages,proof.plan.names);
    assert.equal(resolved.sources[0].initialStage,'月舟');
    const read=bootstrapAuthorStatuses({}, {frame,authorMarkup:played},{sources:resolved.sources,enabled:true,progressByActor:resolved.progress});
    assert.deepEqual(read.get(actor).author.readings.map(row=>[row.key,row.rawText??row.stageName]),[['航向','月舟'],['航程','0幕/12幕']]);
    const prior=[{characterId:actor,targetId:player,authorReview:resolved.reviews.get(actor)}];
    const repeated=prepareAuthorReview(sources,frame,prior);
    assert.equal(repeated.requests[0].materials,undefined);
    assert.deepEqual(repeated.resolve().sources[0].stages,proof.plan.names);
    assert.ok(prepareAuthorReview(sources,{...frame,currentUserId:'other'},prior).requests[0].materials);
    assert.ok(prepareAuthorReview([{characterId:actor,materials:[...materials,{id:'edit',title:'',text:'新规则'}]}],frame,prior).requests[0].materials);
});
test('unbound nominations, reordered stages, current readings with invented units and titles of other actors never set author state', () => {
    const work=prepareAuthorReview(sources,frame);
    assert.equal(modelReview(work,[{characterId:'other',rows:[proof]}]).sources[0].stages,undefined);
    const reversed={...proof,plan:{...proof.plan,names:[...proof.plan.names].reverse()}};
    assert.equal(modelReview(work,[{characterId:actor,rows:[reversed]}]).sources[0].stages,undefined);
    const forged=[{parentKey:'航向',children:[{...progress[0].children[0],rawText:'0章/12章'}]}];
    const verified=modelReview(work,[{characterId:actor,rows:[proof],progress:forged}]);
    const read=bootstrapAuthorStatuses({}, {frame,authorMarkup:played},{sources:verified.sources,enabled:true,progressByActor:verified.progress});
    assert.ok(!read.get(actor).author.readings.some(row=>row.key==='航程'));
    const short=[{parentKey:'航向',children:[{...progress[0].children[0],rawText:'0幕/12',quote:'航程：0幕/12'}]}];
    const verifiedShort=modelReview(work,[{characterId:actor,rows:[proof],progress:short}]);
    const shortRead=bootstrapAuthorStatuses({}, {frame,authorMarkup:played},{sources:verifiedShort.sources,enabled:true,progressByActor:verifiedShort.progress});
    assert.ok(!shortRead.get(actor).author.readings.some(row=>row.key==='航程'));
});

test('a completed no-declaration scan is reused while failed and truncated calls stay eligible to retry', () => {
    const work=prepareAuthorReview(sources,frame);
    assert.equal(work.resolve(undefined,[]).reviews.size,0);
    assert.equal(work.resolve(undefined,[actor]).reviews.size,0);
    assert.equal(work.resolve([{characterId:actor,rows:[]}],[actor]).reviews.size,0);
    const noRules=work.resolve([{characterId:actor,complete:true,rows:[]}],[actor]).reviews.get(actor);
    assert.deepEqual(noRules.rows,[]);
    const saved=[{characterId:actor,targetId:player,authorReview:noRules}];
    assert.deepEqual(prepareAuthorReview(sources,frame,saved).requests,[]);
});

test('a declared rule reads an unfamiliar active annotation while preserving its value and reported change', () => {
    const definition = '潮痕记录 Iris 对 Mira 已有的喜爱，不是完成航行的进度，值域为 0 至 160。';
    const work = prepareAuthorReview([{characterId:actor,materials:[materials[0],{id:'metric',title:'',text:definition}]}],frame);
    const stage = 'Iris 【航向:月舟】';
    const score = 'Iris 潮痕76（+1，真实相处）';
    const reverse = 'Mira 潮痕0';
    const markup = [stage, score, reverse].join('\n');
    const current = {...frame.current[0],text:filterJudgeText(markup).text};
    const proposals = [
        {key:'航向',kind:'stage',rawText:'月舟',quote:stage,ownerQuote:'Iris',reason:'当前作者阶段。'},
        {key:'潮痕',kind:'number',rawText:'76',quote:score,ownerQuote:'Iris',reason:'当前角色已结算的原值。'},
    ];
    const response = readouts => work.resolve([{characterId:actor,complete:true,rows:[proof,{i:1,
        metrics:[{key:'潮痕',definitionQuote:definition,meaningQuote:'Iris 对 Mira 已有的喜爱',reason:'衡量角色已有喜爱。',field:'liking',
            range:{min:0,max:160,quote:'0 至 160'}}]}],readouts}]);
    const read = resolved => bootstrapAuthorStatuses({}, {frame:{...frame,current:[current]},authorMarkup:markup},
        {sources:resolved.sources,enabled:true,readoutsByActor:resolved.readouts}).get(actor)?.author;
    const result = response(proposals);
    assert.equal(result.sources[0].metrics[0].field,'liking');
    assert.deepEqual(result.sources[0].metrics[0].range,[0,160]);
    assert.equal(read(result).stageName,'月舟');
    assert.deepEqual(read(result).readings.filter(row=>row.key==='潮痕').map(row=>[row.rawText,row.reportedDelta]),[['76',1]]);
    assert.ok(!read(response([proposals[0],{...proposals[1],quote:reverse,rawText:'0',ownerQuote:undefined}]))
        ?.readings.some(row=>row.key==='潮痕'));
    assert.ok(!read(response([proposals[0],{...proposals[1],quote:'Iris 潮痕7',rawText:'7'}]))
        ?.readings.some(row=>row.key==='潮痕'));
});
test('a free-form person record can nominate a name without prescribed headings, a verified place exclusion suppresses matching fallback', () => {
    const content='港口的人都叫她沢•海，掌灯三十年，每晚把归船迎回镇里。';
    const entries=worldbookRoleRows('港口',{entries:[{uid:1,content,comment:'当值者'},{uid:2,content:'姓名：青嶂\n青嶂是西山的一座城。'}]});
    const suggestions=new Map([[entries[0].entryId,{person:{name:'沢•海',quote:content,reason:'当地掌灯人的称呼。'}}],
        [entries[1].entryId,{person:{excluded:true,quote:'青嶂是西山的一座城。',reason:'条目主体为地名。'}}]]);
    assert.deepEqual(worldbookImportCandidates(entries,[],[],suggestions).map(row=>row.suggestedName),['沢•海','']);
    suggestions.get(entries[0].entryId).person.quote='伪造摘录';
    assert.equal(worldbookImportCandidates(entries,[],[],suggestions)[0].suggestedName,'');
});
