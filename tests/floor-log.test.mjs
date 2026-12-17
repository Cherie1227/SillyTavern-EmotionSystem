import test from 'node:test';
import assert from 'node:assert/strict';
import {createChatArchive} from '../src/platform/chat-archive.js';
import {createDashboardCommands} from '../src/panel/dashboard-commands.js';
import {createRequestInputs} from '../src/platform/request-inputs.js';
import {exportFloorLog} from '../src/platform/floor-log.js';

const user={currentUserId:'player'};
function fixture() {
    const context={chatId:'c',characterId:1,chatMetadata:{},chat:[]};
    const archive=createChatArchive({getContext:()=>context,rulesVersion:'v',hotLimit:1,
        save:async()=>{},reduce:()=>({currentUserId:'player',characters:{}})});
    const requestInputs=createRequestInputs();
    const opts={owner:'chat-a',isCurrent:()=>true,requestInputs,preview:()=>'<preview/>',
        config:{apiKey:'hidden-value',modelProfiles:[{apiKey:'spare-secret'}],apiUrl:'never-copy-endpoint'},
        version:'fixture',recentCount:5,format:'json'};
    async function add(text, extra={}) {
        context.chat.push({name:'甲',mes:text,...extra});
        const view=await archive.open(user);
        return archive.commit(view,{ input:{frame:user, sections:{ test:text }},
            summary:{text}, present:()=>({xml:'next-'+text,consumed:{xml:'sent-'+text}}) });
    }
    return {context,archive,opts,add};
}
function record(opts, saved, owner='chat-a', stage='detail', floor=0, text='正文'){
    const collect=opts.requestInputs.record(owner,{stage,floor,runId:'1',trigger:'manual',trackOutput:true,
        input:{apiKey:'forbidden',messages:[{role:'user',content:'input-only-material'}]},secret:'hidden-value'},
        {swipeId:0,name:'甲',isUser:false,text});
    collect({type:'response',text:'model-output hidden-value'});
    collect({type:'judgement',state:'accepted',nominated:9,admitted:4,recovered:1,expected:6});
    if (saved) collect({type:'save',state:'saved',recordId:saved.recordId});
}

test('导出最近 5/10/20 个可见正文，保留原索引、压缩楼层、当时注入和导出时预览，导出不写档',async()=>{
    const {context,archive,opts,add}=fixture();
    for (let i=0;i<22;i++) await add('正文'+i);
    context.chat.push({is_system:true,mes:'system-only'},{is_hidden:true,mes:'hidden-only'},{mes:' '},
        {name:'乙',is_user:true,mes:'old',swipe_id:1,swipes:['old','new']});
    const before=structuredClone(context);
    const view=await archive.open(user);
    for (const recentCount of [5,10,20]){
        const file=await exportFloorLog({...opts,view,recentCount});
        const data=JSON.parse(file.content);
        assert.equal(data.floors.length,recentCount);
        assert.equal(data.floors[0].message.index,23-recentCount);
        assert.equal(data.floors.at(-1).message.index,25);
        assert.equal(data.floors.at(-1).message.text,'new');
        assert.equal(data.floors.at(-1).inputInjection,null);
        assert.equal(data.floors.at(-2).inputInjection.xml,'sent-正文21');
        assert.equal(data.floors.at(-2).nextInjection.xml,'next-正文21');
        assert.equal(data.floors[0].settlements[0].sections.test,data.floors[0].message.text);
        assert.equal(data.currentInjection.text,'<preview/>');
        assert.doesNotMatch(file.content,/hidden-only|system-only|never-copy-endpoint/);
    }
    assert.deepEqual(context,before);
});
test('TXT / JSON 同时核对正式与补判回执，默认不附完整输入，拒绝其他聊天和旧记录，过滤凭据',async()=>{
    const {archive,opts,add}=fixture();
    const saved=await add('正文 hidden-value spare-secret https://someone:pw@example.org/path?x=private#key Bearer abcdef');
    record(opts,saved);record(opts,saved,'chat-a','personality-audit');
    record(opts,saved,'chat-a','baseline-repair');
    record(opts,saved,'chat-b','other-chat');
    record(opts,{recordId:'invalid'},'chat-a','old-swipe');
    const view=await archive.open(user);
    const commands=createDashboardCommands({readFloorLog:p=>exportFloorLog({...opts,view,...p})});
    for(const format of ['txt','json']){
        const {file}=await commands.handle('floor-log-export',{recentCount:10,format});
        assert.equal(file.count,1);assert.equal(file.requests,3);
        assert.ok(file.filename.endsWith('.'+format));
        assert.doesNotMatch(file.content,/other-chat|old-swipe|abcdef|spare-secret|hidden-value|someone|example.org|private|forbidden|input-only-material/);
        if(format==='txt'){
            assert.match(file.content,/提名 9 维，保留 4 维/);
            assert.match(file.content,/关系补判采纳 1 \/ 6/);
        }else{
            const row=JSON.parse(file.content).floors[0];
            assert.equal(row.requests[0].output.admitted,4);
            assert.match(row.requests[1].output.text,/model-output/);
        }
    }
    const full=await exportFloorLog({...opts,view,includeInputs:true});
    assert.match(full.content,/input-only-material/);assert.doesNotMatch(full.content,/forbidden/);
});
test('无记录时保留可匹配当前回复的失败请求，切换 swipe、玩家或页面不能混入原回包',async()=>{
    const {archive,context,opts}=fixture();
    context.chat.push({name:'甲',mes:'正文',swipes:['正文','另一个版本'],swipe_id:0});
    record(opts,null);
    const view=await archive.open(user);
    assert.equal((await exportFloorLog({...opts,view})).requests,1);
    await assert.rejects(exportFloorLog({...opts,view,isCurrent:()=>false}),/archive-stale/);
    await assert.rejects(exportFloorLog({...opts,view,recentCount:500}),/无效/);
    await assert.rejects(exportFloorLog({...opts,view,format:'html'}),/无效/);
    context.chat[0].swipe_id=1;
    await assert.rejects(exportFloorLog({...opts,view}),/archive-stale/);
    const fresh=await archive.open(user);
    const result=await exportFloorLog({...opts,view:fresh,format:'txt'});
    assert.equal(result.requests,0);
    assert.match(result.content,/无法回溯/);
    assert.doesNotMatch(result.content,/model-output/);
});
test('旧回包在同楼重判后不能冒充新结算，换人不带出记录，空聊天有提示',async()=>{
    const {archive,opts,add}=fixture();
    await assert.rejects(exportFloorLog({...opts,view:await archive.open(user)}),/没有可导出/);
    const saved=await add('正文');
    record(opts,saved);
    const before=await archive.open(user);
    await archive.commit(before,{input:{frame:user,sections:{test:'updated'}},summary:{changed:true}});
    await assert.rejects(exportFloorLog({...opts,view:before}),/archive-stale/);
    const file=await exportFloorLog({...opts,view:await archive.open(user)});
    assert.equal(file.requests,0);
    assert.match(file.content,/updated/);
    const other=await exportFloorLog({...opts,view:await archive.open({currentUserId:'other'}),owner:'other'});
    assert.equal(other.requests,0);
    assert.doesNotMatch(other.content,/updated|model-output/);
});
