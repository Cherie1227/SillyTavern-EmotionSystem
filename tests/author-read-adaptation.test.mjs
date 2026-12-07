import assert from 'node:assert/strict';
import test from 'node:test';
import { filterJudgeText } from '../src/input/filter.js';
import { readAuthorStatus } from '../src/judge/author-status.js';

const owner = 'character.png';
const keys = ['心动值', '真爱值'];
const board = (tag, lines) => '<' + tag + '>\n' + lines.join('\n') + '\n</' + tag + '>';
const schema = board('daybookstatus', keys.map(key => key + ': {当前数值}/100'));
const fields = keys.map(key => ({key,kind:'number'}));
const source = {characterId:owner,templates:[{sourceId:'card/template',text:schema,fields}]};

function read(markup,declared=source,options={}) {
    const {text,authorMarkup} = filterJudgeText(markup, {includeAuthorMarkup:true});
    const frame = {roles:[{characterId:owner,name:'书中人'}],currentUserId:'persona:user.png',currentUserName:'玩家',
        current:[{isUser:false,speakerId:owner,messageRef:'this-floor',text}]};
    return readAuthorStatus(frame,{sources:[declared],activeText:authorMarkup,...options})[0]?.readings ?? [];
}

test('自定义状态栏保留作者分数的分母和显式零，两项各自有精确引文', () => {
    const markup = board('daybookstatus',['心动值: 4/100','真爱值: ０／１００']);
    const evidence = read(markup);
    assert.deepEqual(evidence.map(x=>[x.key,x.rawText,x.quote]),[
        ['心动值','4/100','心动值: 4/100'], ['真爱值','０／１００','真爱值: ０／１００'],
    ]);
    for (const row of evidence) {
        assert.equal(row.sourceId,'card/template');
        assert.equal(row.messageRef,'this-floor');
        assert.equal(filterJudgeText(markup).text.slice(row.passageStart,row.passageEnd),row.quote);
    }
});

test('拒绝模板引文、重复字段以及其他角色的面板，已核实字段独立保留', () => {
    const valid = board('daybookstatus',['心动值: 4/100','真爱值: 0/100']);
    assert.deepEqual(read('<blockquote>' + valid + '</blockquote>'),[]);
    assert.deepEqual(read(valid, {...source,characterId:'somebody.png'}),[]);
    assert.deepEqual(read(valid + '\n' + valid),[]);
    assert.deepEqual(read(schema),[]);
    const partial = board('daybookstatus',['心动值: 4/100','真爱值: 0/100','真爱值: 9/100']);
    assert.deepEqual(read(partial).map(x=>x.key),['心动值']);
    assert.deepEqual(read(board('guestsheet',['心动值: 4/100','真爱值: 0/100'])),[]);
    const mismatched = board('daybookstatus',['心动值: 4/10','真爱值: 0/0']);
    assert.deepEqual(read(mismatched),[]);
});

test('同一来源中的其他面板不可借用已登记字段，失效记录也限定在对应面板', () => {
    const text = schema + '\n' + board('othersheet',['心动值: {当前数值}/100']);
    const declared = {characterId:owner,templates:[{sourceId:'card/template',text,fields,panelFields:[keys,[]]}]};
    const seenFields = new Set();
    const other = board('othersheet',['心动值: 41/100']);
    assert.deepEqual(read(other,declared,{seenFields}),[]);
    assert.equal(seenFields.size,0);
    const markup = board('daybookstatus',['心动值: 4/100','真爱值: 0/100']) + '\n' + other;
    assert.deepEqual(read(markup,declared).map(x=>x.rawText),['4/100','0/100']);
});

test('纯文本关系栏匹配玩家标题，其他人物同名数值单独保留归属', () => {
    const text = '【与{{user}}的关系】\n潮汐刻度：{当前数值}/80';
    const declared = {characterId:owner,templates:[{sourceId:'card/plain',text,fields:[{key:'潮汐刻度',kind:'number'}]}]};
    const content = '【与访客的关系】\n潮汐刻度：25/80\n\n【与玩家的关系】\n潮汐刻度：9/80';
    const [reading] = read(content,declared);
    assert.equal(reading.rawText,'9/80');
    assert.equal(reading.quote,'潮汐刻度：9/80');
    assert.deepEqual(read('他想过潮汐刻度：25/80，但一句话也没有说。',declared),[]);
});
