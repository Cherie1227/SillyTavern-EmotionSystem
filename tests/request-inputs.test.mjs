import test from 'node:test';
import assert from 'node:assert/strict';
import { callDirect, callQuiet, fetchModels } from '../src/api.js';
import { createRequestInputs } from '../src/platform/request-inputs.js';
import { createDashboardCommands } from '../src/panel/dashboard-commands.js';
import { st } from '../src/st.js';

const config = { apiUrl:'https://example.invalid/v1', apiKey:'test-only-secret', model:'judge-fixture', stream:false };
const json = content => ({ role:'user', content:JSON.stringify(content) });

test('表单读取实际发送的模型输入，角色资料、玩家、Anima 和正文独立，凭据从原始 JSON 隐去', async t => {
    const previous = st.getRequestHeaders;
    st.getRequestHeaders = () => ({ 'X-CSRF-Token':'test-csrf' });
    t.after(() => { st.getRequestHeaders = previous; });
    const journal = createRequestInputs({ now:() => 100 });
    const owner = 'chat-a/actor-a/persona-a';
    const messages = [
        { role:'system', content:'示例以前端实际发出的内容为准。' },
        json({ roles:[{characterId:'actor',modules:['emotion'],materials:['角色卡事实','绑定世设']}],
            playerProfile:{ description:'人设' }, worldbookBaselineSources:[{characterId:'actor',materialIndexes:[1]}] }),
        json({ contextOnly:true,context:[{text:'近期聊天'}],
            animaRecall:{recalledMemories:'旧事',immediateHistory:'最近摘要'},
            bootstrapHistory:[{sourceKind:'animaSlice', text:'建档内容'}] }),
        json({ current:[{text:'现实事件'}] }),
    ];
    let actual;
    t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
        assert.equal(journal.list(owner).length,1);
        actual = JSON.parse(body);
        return new Response(JSON.stringify({ choices:[{ message:{content:'{}'}, finish_reason:'stop' }] }));
    });
    await callDirect(config,messages,{stage:'detail',trigger:'manual',floor:204,maxTokens:400,
        onRequest:row=>journal.record(owner,row)});
    const [entry] = journal.list(owner);
    assert.deepEqual(entry,{id:'1',time:100,stage:'detail',mode:'direct',trigger:'manual',floor:204,model:'judge-fixture',stream:false});
    const detail = journal.read(owner,entry.id);
    assert.deepEqual(JSON.parse(detail.raw),{model:actual.model,messages:actual.messages,temperature:actual.temperature,
        max_tokens:actual.max_tokens,stream:actual.stream});
    const categories = Object.fromEntries(detail.groups.map(({label,text})=>[label,text]));
    assert.match(categories['角色卡与手动收录资料'],/角色卡事实/);
    assert.match(categories['角色绑定世界书'],/绑定世设/);
    assert.match(categories['玩家人设与绑定资料'],/人设/);
    assert.equal(categories['Anima 召回记忆'],'旧事');
    assert.equal(categories['Anima 近期语境'],'最近摘要');
    assert.match(categories['Anima 建档切片'],/建档内容/);
    assert.match(categories['本楼正文'],/现实事件/);
    assert.doesNotMatch(detail.raw,/CSRF|test-only-secret|custom_include_headers/i);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(callDirect(config,messages,{signal:controller.signal,onRequest:row=>journal.record(owner,row)}),
        {kind:'abort'});
    assert.equal(journal.list(owner).length,1);
});

test('模型列表的转发和直连逐次记录，酒馆当前连接只记录交给宿主的实际提示词', async t => {
    const previousHeaders = st.getRequestHeaders, previousQuiet = st.generateQuietPrompt;
    st.getRequestHeaders = () => ({});
    let quiet;
    st.generateQuietPrompt = async input => { quiet = input; return 'OK'; };
    t.after(() => { st.getRequestHeaders = previousHeaders; st.generateQuietPrompt = previousQuiet; });
    t.mock.method(globalThis,'fetch',async url=>url.startsWith('/')?new Response('',{status:502}):
        new Response(JSON.stringify({data:[{id:'fixture'}]})));
    const journal = createRequestInputs();
    const owner = 'current';
    const onRequest = row => journal.record(owner,row);
    await fetchModels(config,{onRequest});
    await callQuiet(config,'连接测试 '+config.apiKey,{stage:'connection-test',onRequest});
    assert.match(quiet.quietPrompt,/test-only-secret/);
    const [connection, direct, relay] = journal.list(owner);
    assert.deepEqual(journal.read(owner,direct.id).groups,[{label:'请求参数',text:JSON.stringify({method:'GET',path:'/models'},null,2)}]);
    assert.equal(relay.mode,'relay');
    assert.equal(relay.stage,'model-list');
    assert.match(journal.read(owner,connection.id).raw,/连接测试 \[已隐藏\]/);
});

test('接口只能按当前聊天和玩家查找，超过留存范围移除较早记录并保留完整的最后一条', async () => {
    const journal = createRequestInputs({limit:2,budget:85});
    const record = (owner, text) => journal.record(owner,{stage:'detail',mode:'direct',input:{quietPrompt:text}});
    record('chat/player-a','第一条');
    record('chat/player-a','第二条');
    record('chat/player-b','另一个身份');
    let owner = 'chat/player-a';
    const commands = createDashboardCommands({
        listRequestInputs:()=>journal.list(owner),
        readRequestInput:id=>journal.read(owner,id),
    });
    assert.deepEqual((await commands.handle('request-input-list')).entries.map(row=>row.id),['2']);
    await assert.rejects(commands.handle('request-input-detail',{id:'3'}),/不在当前聊天/);
    await assert.rejects(commands.handle('request-input-detail',{id:'1'}),/不在当前聊天/);
    owner = 'chat/player-b';
    assert.match((await commands.handle('request-input-detail',{id:'3'})).detail.raw,/另一个身份/);
    record('chat/player-b','长'.repeat(200));
    const [only] = journal.list(owner);
    assert.equal(journal.list(owner).length,1);
    assert.match((await commands.handle('request-input-detail',{id:only.id})).detail.raw,/长{200}/);
});
