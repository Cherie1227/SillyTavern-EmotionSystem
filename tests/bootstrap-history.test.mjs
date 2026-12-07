import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { buildJudgeTurn } from '../src/platform/judge-turn.js';
import { readBootstrapHistory, isBootstrapHistoryCurrent, matchesAnimaBackground, listAnimaBackgrounds, historicalPersonaId } from '../src/platform/bootstrap-history.js';
import { readAnimaMemories } from '../src/platform/anima-memory.js';

const bookName = '春夏_-_2026-11';
const phrase = '愿意替她保管这封未拆的信';
const summary = '林深对小青说，自己' + phrase + '。';
const hiddenPhrase = '这句话只出现在秘密标签';
const rules = [{ format: 'tag', mode: 'exclude', pattern: '秘密', enabled: true }];

function scenario() {
    const chat = [
        { name: '林深', mes: '昨天他说' + phrase + '。' },
        { name: '林深', mes: '这是隐藏楼的证据。', is_system: true },
        { name: '林深', mes: '只在没有被选中的回复中出现。', swipes: [phrase, '现在写下的是另一本书。'], swipe_id: 1 },
        { name: '林深', mes: '<秘密>' + hiddenPhrase + '</秘密>灯光亮起来。' },
        { name: '林深', mes: '这里早已另做新约定。' },
        { name: '林深', mes: '此处只是陪同出门。{{getvar::test}}' },
        { name: '林深', mes: '结案说明双方已归还钥匙。' },
        { name: '小青', is_user: true, mes: '那一封信放在哪里？' },
        { name: '林深', mes: '他指了指前面桌子上的盒子，请小青打开看看里面的东西。' },
    ];
    const context = { chat, chatId: '春夏 - 2026-11.jsonl', name2: '林深', chatMetadata: {
        anima_rag_active_files: ['别的聊天', bookName], anima_last_summarized_id: 5, anima_last_summarized_index: 3 } };
    const turn = buildJudgeTurn({ chat, contextWindow: 3, preprocessRules: rules,
        currentUserId: 'u', currentUserName: '小青', roles: [{ characterId: 'lin', name: '林深',
            modules: { relation: { analyze: true } } }], allowEmptyRoster: true });
    turn.currentMessageIndices = [7, 8];
    return { context, turn, contextWindow: 3, preprocessRules: rules, useAnima: false };
}

function bm25(rows) {
    return Response.json({ success: true, data: { storedFields: Object.fromEntries(rows.map((row, i) => [i, row])) } });
}

function trackedChat(context) {
    const reads = [];
    const chat = context.chat.map((row, i) => new Proxy(row, { get(target, key) {
        if (key === 'mes' || key === 'swipes') reads.push(i);
        return Reflect.get(target, key);
    } }));
    return { context: { ...context, chat }, reads };
}

test('快速只读最近允许的历史楼；本楼接入与未勾选 Anima 不访问记忆服务', async () => {
    const input = scenario();
    const tracked = trackedChat(input.context);
    const options = { ...input, context: tracked.context, fetchImpl: () => assert.fail('unexpected fetch') };
    const recent = await readBootstrapHistory(options);
    assert.deepEqual(recent.history.map(x => x.messageIndex), [5, 6]);
    assert.deepEqual([...new Set(tracked.reads)], [5, 6]);
    assert.ok(recent.history.every(row => row.messageRef && row.speakerId === 'lin'));
    assert.doesNotMatch(recent.history[0].text, /getvar/u);
    tracked.reads.length = 0;
    assert.deepEqual((await readBootstrapHistory({ ...options, mode: 'current', useAnima: true })).history, []);
    assert.deepEqual(tracked.reads, []);
});

test('完整回看保留时间顺序与出处，排除隐藏、非活动、清洗掉的文字及本轮', async () => {
    const options = { ...scenario(), mode: 'full', resolveMessageId: (_, index) => 'archive-' + index };
    const result = await readBootstrapHistory(options);
    assert.deepEqual(result.coverage.floors, [0, 2, 3, 4, 5, 6]);
    assert.deepEqual(result.history.map(x => x.messageRef), [0, 2, 3, 4, 5, 6].map(x => 'archive-' + x));
    assert.equal(result.history[0].text.includes(phrase), true);
    assert.equal(result.history[1].text.includes(phrase), false);
    assert.equal(result.history[2].text.includes(hiddenPhrase), false);
    assert.equal(isBootstrapHistoryCurrent(result, options), true);
    options.context.chat[1].is_system = false;
    assert.equal(isBootstrapHistoryCurrent(result, options), false);
    options.context.chat[1].is_system = true;
    options.context.chat[2].swipe_id = 0;
    assert.equal(isBootstrapHistoryCurrent(result, options), false);
});

test('同名换 persona 时保留历史人物事实，将玩家及连续回复的关系依据限定到正确身份', async () => {
    const input = scenario();
    const player = 'persona:main.png';
    const other = '/thumbnail?type=persona&file=old%20player.png';
    const chat = input.context.chat;
    const relation = '林深和小青是恋人。';
    chat[0] = { name:'小青', is_user:true, force_avatar:other, mes:'我们一向这样。' };
    chat[1] = { name:'林深', mes:relation + '林深一向珍惜摄影底片。' };
    chat[2] = { name:'林深', mes:'他为这张照片保留了原版。' };
    chat[3] = { name:'过去的名字', is_user:true, force_avatar:'/User%20Avatars/main.png', mes:'去看看。' };
    input.turn.frame = { ...input.turn.frame, currentUserId:player };
    const options = { ...input, mode:'full', resolveMessageId:(_,i) => 'm' + i };
    const result = await readBootstrapHistory(options);
    assert.deepEqual(result.history.slice(0,3).map(row => [row.speakerId,row.relationshipEligible]), [
        ['persona:old player.png',false],['lin',false],['lin',false],
    ]);
    assert.ok(result.history[1].text.includes('珍惜摄影底片'));
    assert.equal(result.history[3].speakerId, player);
    assert.ok(result.history.slice(3).every(row => row.relationshipEligible !== false));
    assert.equal(historicalPersonaId({is_user:true,force_avatar:'/thumbnail?type=avatar&file=main.png'}),null);
    const quick = { ...input,useAnima:true,fetchImpl:async () => bm25([{text:relation,batch_id:1,index:'1_1'}]) };
    assert.deepEqual(await listAnimaBackgrounds(quick),[]);
    chat[0].force_avatar = '/thumbnail?type=persona&file=main.png';
    assert.equal(isBootstrapHistoryCurrent(result,options),false);
    const facts = await listAnimaBackgrounds(quick);
    assert.deepEqual(facts.map(fact => [fact.targetId,fact.messageIndex,fact.text]),[[player,1,relation]]);
});

test('直接读取活动聊天库，世界书只有召回时也可定向找到已过滤原句；摘要不得作为证据传出', async () => {
    const input = scenario();
    const tracked = trackedChat(input.context);
    const calls = [];
    const options = { ...input, context: tracked.context, useAnima: true, fetchImpl: async (url, init) => {
        calls.push([url, JSON.parse(init.body)]);
        return bm25([{ text: summary, batch_id: 1, index: '1_1' }, { text: '林深在第九楼绝交。', batch_id: 8 },
            { text: '林深的秘密摘要。', doc_name: '百科全书', source_file: '其他聊天' }]);
    }, tavernHelper: { getChatWorldbookName: () => '本聊天书', getWorldbook: () => [
        { extra: { createdBy: 'anima_rag' }, get content() { assert.fail('recall content was read'); } },
    ] } };
    const result = await readBootstrapHistory(options);
    assert.deepEqual(calls, [['/api/plugins/anima-rag/bm25/export_single', { libName: bookName }]]);
    assert.equal(result.coverage.anima.source, 'bm25');
    assert.deepEqual(result.coverage.anima.matchedFloors, [0]);
    assert.deepEqual(result.coverage.floors, [0, 5, 6]);
    assert.equal(tracked.reads.includes(4), false);
    assert.equal(JSON.stringify(result).includes(summary), false);
    assert.ok(result.history[0].text.includes(phrase));
    assert.equal(isBootstrapHistoryCurrent(result, options), true);
    input.context.chat[0].mes = '他改口说不愿意了。';
    assert.equal(isBootstrapHistoryCurrent(result, options), false);
});

test('分段记录只使用本聊天的清洗后原文，手工 0-0、旧回复、未来或别的聊天均不能作为证据', async () => {
    const options = { ...scenario(), useAnima: true, fetchImpl: async () => new Response('', { status: 404 }) };
    const ranges = [
        ['1_1', 0, 0, '林深说' + phrase, options.context.chatId],
        ['2_1', 0, 1, '林深从别的聊天说' + phrase, '另一个聊天'],
        ['3_1', 2, 3, '林深说' + phrase + hiddenPhrase, options.context.chatId],
        ['4_1', 0, 8, '林深在未来决定' + phrase, options.context.chatId],
    ];
    options.tavernHelper = { getChatWorldbookName: () => bookName, getWorldbook: () => [{
        content: ranges.map(([id, , , text]) => '<' + id + '>' + text + '</' + id + '>').join(''),
        extra: { createdBy: 'anima_summary', history: ranges.map(([unique_id,range_start,range_end,,source_file]) =>
            ({ unique_id, range_start, range_end, source_file })) },
    }] };
    const result = await readBootstrapHistory(options);
    assert.equal(result.coverage.anima.source, 'chapters');
    assert.deepEqual(result.coverage.anima.matchedFloors, []);
    assert.deepEqual(result.coverage.floors, [5, 6]);
});

test('没有本聊天的精确绑定时不访问其他数据库，取消不触发读取', async () => {
    const options = scenario();
    options.context.chatMetadata.anima_rag_active_files = ['别的聊天'];
    const io = { ...options, useAnima: true, fetchImpl: () => assert.fail('foreign fetch') };
    assert.equal((await readBootstrapHistory(io)).coverage.anima.status, 'unavailable');
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(() => readBootstrapHistory({ ...io, signal: controller.signal }), { name: 'AbortError' });
    const inProgress = new AbortController();
    const stuck = readBootstrapHistory({ ...io, signal: inProgress.signal, tavernHelper: {
        getChatWorldbookName: () => new Promise(() => {}), getWorldbook() {},
    } });
    inProgress.abort();
    await assert.rejects(stuck, { name: 'AbortError' });
});

test('选用单条 Anima 背景需同一分支、角色、玩家和可核对的完整原句；筛选变更后原选择失效', async () => {
    const opts = scenario(), text = '林深和小青是恋人。';
    opts.context.chat[0].mes = text + '<秘密>他们去年在港口相识。</秘密>';
    const item = { text: text + '他们去年在港口相识。', index:'1_1', batch_id:1 };
    const input = { ...opts, useAnima:true, fetchImpl:async () => bm25([item]) };
    const [fact] = await listAnimaBackgrounds(input);
    assert.deepEqual([fact.characterId,fact.targetId,fact.messageIndex,fact.collection,fact.sliceId,fact.text],
        ['lin','u',0,bookName,'1_1',text]);
    assert.equal(matchesAnimaBackground(fact,await readBootstrapHistory(input)),true);
    assert.equal(matchesAnimaBackground({...fact,text:'林深和小青是仇人。'},await readBootstrapHistory(input)),false);
    assert.equal((await listAnimaBackgrounds(input)).some(fact => fact.text.includes('港口')),false);
    opts.context.chat[0].mes = '如果' + text;
    assert.deepEqual(await listAnimaBackgrounds(input),[]);
    opts.context.chat[0].is_hidden = true;
    assert.equal(matchesAnimaBackground(fact,await readBootstrapHistory(input)),false);
});

// A minimal AdmZip-compatible archive using real deflate and central-directory offsets.
function vectorZip(records) {
    const entries = [];
    const directory = [];
    let offset = 0;
    for (const [filename, record] of Object.entries(records)) {
        const name = Buffer.from(filename);
        const raw = Buffer.from(JSON.stringify(record));
        const data = deflateRawSync(raw);
        const header = Buffer.alloc(30);
        header.writeUInt32LE(0x04034b50);
        header.writeUInt16LE(8,8);
        header.writeUInt32LE(data.length,18);
        header.writeUInt32LE(raw.length,22);
        header.writeUInt16LE(name.length,26);
        const item = Buffer.alloc(46);
        item.writeUInt32LE(0x02014b50);
        item.writeUInt16LE(8,10);
        item.writeUInt32LE(data.length,20);
        item.writeUInt32LE(raw.length,24);
        item.writeUInt16LE(name.length,28);
        item.writeUInt32LE(offset,42);
        entries.push(header,name,data);
        directory.push(item,name);
        offset += header.length + name.length + data.length;
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50);
    end.writeUInt16LE(directory.length / 2, 8);
    end.writeUInt16LE(directory.length / 2, 10);
    end.writeUInt32LE(Buffer.concat(directory).length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...entries, ...directory, end]);
}

test('纯向量库只读导出，支持真实 deflate 切片，不使用建索引查看接口或过期孤立文件', async () => {
    const opts = scenario();
    const archive = vectorZip({
        'index.json': { items: [{ id: 's1', metadataFile: 'm.json' }] },
        'm.json': { text: summary, index: '1_1', batch_id: 1 },
        'removed.json': { text: '删除的孤立摘要', index: '9_1', batch_id: 9 },
    });
    const paths = [];
    const result = await readAnimaMemories({ ...opts, fetchImpl: async (url, params) => {
        paths.push([url, JSON.parse(params.body)]);
        return url.endsWith('export_collection') ? new Response(archive) : new Response(null, { status: 404 });
    } });
    assert.deepEqual(paths.map(([path]) => path), ['/api/plugins/anima-rag/bm25/export_single','/api/plugins/anima-rag/export_collection']);
    assert.deepEqual(paths[1][1], { collectionId: bookName });
    assert.equal(result.source, 'vector');
    assert.deepEqual(result.items.map(item => item.text), [summary]);
});

test('超出手机读取预算或索引损坏时，保留近楼建档', async () => {
    const opts = { ...scenario(), useAnima: true };
    const badZip = async (url) => url.endsWith('export_single') ? new Response(null, { status: 404 }) : new Response('corrupt archive');
    assert.deepEqual((await readBootstrapHistory({ ...opts, fetchImpl: badZip })).coverage.floors, [5, 6]);
    const tooLarge = () => new Response('oversize', { headers: { 'Content-Length': '999999999' } });
    const result = await readBootstrapHistory({ ...opts, fetchImpl: tooLarge });
    assert.equal(result.coverage.anima.status, 'tooLarge');
    assert.deepEqual(result.coverage.floors, [5, 6]);
});
