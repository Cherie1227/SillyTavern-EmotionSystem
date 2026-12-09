import assert from 'node:assert/strict';
import test from 'node:test';
import { turnEventHandlers } from '../src/platform/events.js';
import { replyRecall } from '../src/platform/anima-recall.js';
import { claimReplyFinalization, waitForVeridisReply } from '../src/platform/reply-finalization.js';
import { buildJudgeRequest } from '../src/judge/request.js';
import { buildJudgeTurn } from '../src/platform/judge-turn.js';
import { runJudgement } from '../src/judge/run.js';
import { collectBootstrapHistory } from '../src/platform/bootstrap-history.js';

const entryName = '[ANIMA_Chat_History_Container]';
const template = '<recalledMemories>固定说明\n{{chatHistory}}</recalledMemories>\n<immediateHistory>{{recent_history}}</immediateHistory>';
const past = '远行之前他托人寄过一张车票。';
const recent = '双方约定在山脚见面。';
const today = '林深看见雨从窗外落下，想起当时没有赶到车站，此刻感到内疚。';
function fixture(options = {}) {
    const context = {chatId:'聊天一',characterId:'1',chatMetadata:{world_info:'本聊天书'},chat:[],
        extensionSettings:{anima_memory_system:{rag:{injection_settings:{template}}}}};
    const runtime = {run:async () => {},refresh() {},pending() {}};
    const live = turnEventHandlers({getContext:()=>context,getCurrentUserId:async ()=>'persona:a',
        getConfig:()=>({enabled:true}),runtime,onGeneration(){},onHistoryChanged(){},resetChat(){},report:assert.fail,...options});
    const entry = (a,b,world='本聊天书') => Object.freeze({comment:entryName,world,
        content:template.replace('{{chatHistory}}',a).replace('{{recent_history}}',b)});
    return {context,live,entry};
}

test('当前聊天真实激活的两个填充值分开保留，流式渲染和清空世界书不丢失；正文没有历史引文权', async () => {
    const {context,live,entry} = fixture();
    await live.GENERATION_STARTED('normal',{},false);
    const activated = [entry('其他聊天',recent,'其他书'),entry(past,recent)];
    const before = structuredClone(activated);
    live.WORLD_INFO_ACTIVATED(activated);
    live.CHAT_COMPLETION_PROMPT_READY({chat:[{role:'system',content:activated[1].content}],dryRun:false});
    context.chat.push({name:'林深',mes:today + '<immediateHistory>'+recent+'</immediateHistory>'});
    // Native streamed replies close the generation UI before reporting the finished message.
    live.GENERATION_ENDED?.();
    live.MESSAGE_RECEIVED(0,'normal');
    live.CHARACTER_MESSAGE_RENDERED();
    assert.deepEqual(activated,before);
    const recall = replyRecall(context,0,'persona:a');
    assert.deepEqual(recall,{recalledMemories:past,immediateHistory:recent});
    const {frame} = buildJudgeTurn({chat:context.chat,currentUserId:'persona:a',roles:[{characterId:'lin',name:'林深',
        modules:{emotion:{analyze:true}}}]});
    const withRecall = {...frame,animaRecall:recall};
    for (const stage of ['scout','detail']) {
        const request = buildJudgeRequest(withRecall,{stage});
        assert.deepEqual(JSON.parse(request.at(-2).content).animaRecall,recall);
        const evidence = JSON.parse(request.at(-1).content).current;
        assert.deepEqual(evidence.map(row=>row.text),[today]);
    }
    const messageRef = frame.current.at(-1).messageRef;
    const judged = await runJudgement(withRecall,{mode:'single',call:async()=>({content:JSON.stringify({
        emotion:{characters:[{characterId:'lin',roots:[
            {rootId:'anxiety',stimulus:[{sourceId:'旧约定',quote:recent,messageRef,strength:41,relevance:1}]},
            {rootId:'guilt',stimulus:[{sourceId:'此刻的反应',quote:today,messageRef,strength:27,relevance:1}]},
        ]}]},
    })})});
    const roots = judged.parsed.sections.emotion.characters[0].roots;
    assert.deepEqual(roots.map(root=>root.rootId),['guilt']);
    assert.equal(replyRecall(context,0,'persona:b'),null);
    assert.equal(replyRecall({...context,chatId:'另一个分支'},0,'persona:a'),null);
    context.chat[0].mes='已编辑';
    assert.equal(replyRecall(context,0,'persona:a'),null);
});

test('取消、模板空值、异书和跳回复不会串前情；自定义模板依据两个占位位置提取', async () => {
    const {context,live,entry} = fixture();
    context.chat.push({name:'林深',mes:today,swipes:[today,'另一个回复'],swipe_id:0});
    const run = async entries => {
        await live.GENERATION_STARTED('swipe',{},false);
        live.WORLD_INFO_ACTIVATED(entries);
        live.CHAT_COMPLETION_PROMPT_READY({chat:entries.map(({content})=>({role:'system',content})),dryRun:false});
    };
    await run([entry(past,recent)]);
    live.GENERATION_STOPPED();
    live.MESSAGE_RECEIVED(0,'normal');
    assert.equal(replyRecall(context,0,'persona:a'),null);
    for (const entries of [[entry('','')],[entry(past,recent,'外书')],[]]) {
        await run(entries);
        live.MESSAGE_RECEIVED(0,'normal');
        assert.equal(replyRecall(context,0,'persona:a'),null);
    }
    context.extensionSettings.anima_memory_system.rag.injection_settings.template = '近日{{recent_history}}【回忆】{{rag}}完';
    await run([{world:'本聊天书',comment:entryName,content:'近日'+recent+'【回忆】完'}]);
    live.MESSAGE_RECEIVED(0,'normal');
    assert.deepEqual(replyRecall(context,0,'persona:a'),{immediateHistory:recent});
    context.chat[0].swipe_id=1;
    assert.equal(replyRecall(context,0,'persona:a'),null);
    context.chat[0].swipe_id=0;
    assert.deepEqual(replyRecall(context,0,'persona:a'),{immediateHistory:recent});
});

test('只快照主模型实际收到的召回段，原条目删除后重判与切换回复仍用各自记录', async () => {
    const {context,live,entry} = fixture();
    context.mainApi = 'openai';
    await live.GENERATION_STARTED('normal',{},false);
    const [active] = [entry(past,recent)];
    live.WORLD_INFO_ACTIVATED([active]);
    // OpenAI's intermediate string is not the final JSON request. The first field got removed.
    live.GENERATE_AFTER_COMBINE_PROMPTS({prompt:active.content,dryRun:false});
    live.CHAT_COMPLETION_PROMPT_READY({chat:[{role:'system',content:'<immediateHistory>'+recent+'</immediateHistory>'}],dryRun:false});
    const newer = '林深拿起钟表，核对两小时前刚刚写下的到站时间。';
    const message = {name:'林深',mes:today,swipes:[today,newer],swipe_id:0,swipe_info:[{extra:{}},{extra:{}}]};
    context.chat.push(message);
    live.MESSAGE_RECEIVED(0,'normal');
    message.extra = message.swipe_info[0].extra;
    assert.deepEqual(replyRecall(context,0,'persona:a'),{immediateHistory:recent});
    message.swipe_id = 1;
    message.mes = newer;
    message.extra = message.swipe_info[1].extra;
    assert.equal(replyRecall(context,0,'persona:a'),null);
    await live.GENERATION_STARTED('swipe',{},false);
    live.WORLD_INFO_ACTIVATED([entry('第二轮回忆',recent)]);
    live.CHAT_COMPLETION_PROMPT_READY({chat:[{role:'system',content:'这次容器未进入主模型提示。'}],dryRun:false});
    live.MESSAGE_RECEIVED(0,'swipe');
    assert.equal(replyRecall(context,0,'persona:a'),null);
    message.swipe_id = 0;
    message.mes = today;
    message.extra = message.swipe_info[0].extra;
    assert.deepEqual(replyRecall(context,0,'persona:a'),{immediateHistory:recent});
});

test('等待实际改写后手动与自动共用同一回复，保留原召回，原生改字后只更新该变体', async () => {
    let finish;
    const runs = [];
    const pending = new Promise(resolve => { finish = resolve; });
    const { context, live, entry } = fixture({
        waitForRewrite: () => pending,
        runtime: { run: async () => runs.push(context.chat.at(-1).mes), refresh() {}, pending() {} },
    });
    await live.GENERATION_STARTED('normal',{},false);
    const active = entry(past, recent);
    live.WORLD_INFO_ACTIVATED([active]);
    live.CHAT_COMPLETION_PROMPT_READY({ chat: [{ role:'system', content:active.content }] });
    const reply = { name:'林深', mes:today, swipe_id:0, swipes:[today,'另一变体'], swipe_info:[{ extra:{} },{ extra:{} }] };
    context.chat.push(reply);
    live.MESSAGE_RECEIVED(0, 'normal');
    live.MESSAGE_RECEIVED(0, 'normal');
    const manual = claimReplyFinalization(reply);
    assert.ok(manual);
    assert.deepEqual(runs, []);
    reply.mes = today.replace('窗外', '屋檐');
    reply.swipes[0] = reply.mes;
    finish(true);
    assert.equal(await manual, true);
    assert.deepEqual(runs, []);
    assert.deepEqual(replyRecall(context, 0, 'persona:a'), { recalledMemories:past, immediateHistory:recent });
    reply.mes = reply.mes.replace('屋檐', '檐下');
    reply.swipes[0] = reply.mes;
    assert.equal(replyRecall(context, 0, 'persona:a'), null);
    await live.MESSAGE_EDITED(0);
    assert.deepEqual(replyRecall(context, 0, 'persona:a'), { recalledMemories:past, immediateHistory:recent });
    reply.swipe_id = 1;
    await live.MESSAGE_EDITED(0);
    assert.equal(replyRecall(context, 0, 'persona:a'), null);
});

test('等待改写队列真实完成，另一楼或其他聊天的任务不会阻塞；终止后可继续', async () => {
    const message = { name:'林深', mes:today };
    const chat = [message], controller = new AbortController();
    const target = { chat, message, index:0, signal:controller.signal };
    const session = { generationId:'g', chatRef:chat, messageRef:message, messageId:0,
        finalSource:'message', phase:'direct', requestState:'succeeded' };
    const lifecycle = { getActive:() => session, getSession:() => session };
    const state = { pendingApply:{ task:{ generationId:'g', messageRef:message } } };
    const load = async () => ({ lifecycle, state });
    assert.equal(await waitForVeridisReply(load, { ...target, chat:[] }), false);
    assert.equal(await waitForVeridisReply(load, { ...target, index:1 }), false);
    let settled = false;
    const ready = waitForVeridisReply(load, target).then(result => { settled = true; return result; });
    await Promise.resolve();
    assert.equal(settled, false);
    delete state.pendingApply;
    assert.equal(await ready, true);
    session.requestState = 'cancelled';
    state.runningTask = { generationId:'g', messageRef:message };
    assert.equal(await waitForVeridisReply(load, target), true);
    delete state.runningTask;
    session.phase = 'cancelled';
    assert.equal(await waitForVeridisReply(load, target), false);
    assert.equal(await waitForVeridisReply(async () => null, target), false);
});

test('接入楼很短时仍可用切片建档，短楼不领取当轮观察证据', async () => {
    const chat = [{is_hidden:true,get mes(){throw Error('读取了隐藏正文');}}, {name:'林深',mes:'知道了。'}];
    const context = {chatId:'main',chatMetadata:{anima_last_summarized_id:0},chat};
    const turn = buildJudgeTurn({chat,sliceOrigin:true,currentUserId:'u',currentUserName:'小青',
        roles:[{characterId:'lin',name:'林深',modules:{state:{analyze:true}}}]});
    const text = '林深在清点库存时一直坐立不安。';
    const {history} = collectBootstrapHistory({turn,context,useAnima:true},{status:'available',items:[{id:'a',text}]});
    const frame = {...turn.frame,bootstrapHistory:history,openingActors:{lin:['state']}};
    let calls = 0;
    const judged = await runJudgement(frame,{mode:'single',call:async messages=>{
        calls++;
        assert.deepEqual(JSON.parse(messages.at(-1).content).current,[]);
        const [slice] = JSON.parse(messages.at(-2).content).bootstrapHistory;
        const basis = {messageRef:slice.messageRef,quote:text};
        return {content:JSON.stringify({opening:{characters:[{characterId:'lin',state:[{field:'stress',value:28,basis,still:basis}]}]},
            state:{characters:[{characterId:'lin',stressDelta:{amount:5,quote:'知道了。',messageRef:turn.frame.current[0].messageRef}}]}})};
    }});
    assert.equal(calls,1);
    assert.equal(judged.parsed.opening[0].state[0].value,28);
    assert.equal(judged.parsed.sections.state?.characters?.[0]?.stressDelta,undefined);
});
