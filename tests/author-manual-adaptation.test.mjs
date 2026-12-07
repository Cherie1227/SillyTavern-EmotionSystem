import assert from 'node:assert/strict';
import test from 'node:test';
import { authorEntriesForTurn, readSettings, writeSettings } from '../src/settings.js';
import { parseJudgeResponse } from '../src/judge/response.js';
import { mergeAuthorReadings, reduceAuthorRelationshipTurn } from '../src/domain/author-relationship.js';
import { createChatArchive } from '../src/platform/chat-archive.js';
import { createRoleSwitch } from '../src/domain/roles/index.js';
import { buildJudgeTurn } from '../src/platform/judge-turn.js';
import { settleTurn } from '../src/domain/turn.js';
import { buildDashboardSnapshot } from '../src/panel/dashboard-snapshot.js';

const actor = 'xu.png';
const player = 'persona:lin.png';
const entry = { characterId: actor, targetId: player, key: '星石共鸣', kind: 'number' };
const role = { ...createRoleSwitch({ characterId: actor, role: 'char' }).characterSwitch, characterName: '许秋' };

function interpret(text, rawText, quote = text, mapping = entry) {
    const current = [{ speakerId: actor, speaker: '许秋', isUser: false, messageRef: 'm', text }];
    const frame = { current, currentUserId: player, currentUserName: '林澄', ledgerEntries: [mapping],
        roles: [{ characterId: actor, name: '许秋', modules: ['relationship'] }],
        knownTargets: [{ characterId: 'other', name: '陈冬' }] };
    const observation = { characterId: actor, key: mapping.key, messageRef: 'm', quote, rawText };
    const parsed = parseJudgeResponse(JSON.stringify({ external: { ledgerReadings: [observation] } }), frame);
    return { frame, readings: parsed.sections.external.ledgerReadings };
}

test('手动键名可核验自定义面板的本人读数，保留零与完整分母', () => {
    for (const [quote, value] of [['许秋的星石共鸣：0/100', '0/100'], ['许秋的星石共鸣：０ ／ ５', '０ ／ ５'],
        ['【许秋】\n星石共鸣：4/100', '4/100']]) {
        const { readings } = interpret(quote, value);
        assert.equal(readings.length, 1, quote);
        assert.equal(readings[0].rawText, value);
        assert.equal(readings[0].quote, quote);
    }
    for (const [source, claimed, quote] of [
        ['许秋的星石共鸣：4/100', '4'], ['许秋的星石共鸣：4/100', '100'], ['许秋的星石共鸣：4/0','4'],
        ['许秋的星石共鸣：4/0','4/0'], ['许秋的星石共鸣：4/100/3', '4/100'], ['许秋的星石共鸣：4／\n100', '4'],
        ['陈冬的星石共鸣：4/100', '4/100'], ['【陈冬】\n星石共鸣：4/100', '4/100'],
        ['星石共鸣：4/100', '4/100'], ['假如许秋的星石共鸣：4/100，需要解锁钥匙。','4/100','许秋的星石共鸣：4/100'],
        ['例如【许秋】\n星石共鸣：4/100','4/100','【许秋】\n星石共鸣：4/100'],
        ['示例：\n【许秋】\n星石共鸣：4/100','4/100','【许秋】\n星石共鸣：4/100'],
        ['~~~text\n【许秋】\n星石共鸣：4/100\n~~~','4/100','【许秋】\n星石共鸣：4/100'],
    ]) assert.deepEqual(interpret(source, claimed, quote).readings, [], source);
});

test('不同分母产生冲突，与显式映射值域不一致时仍保存原文、保留通用关系', () => {
    const mapping = { ...entry, mapsTo: 'trust', range: [0,100] };
    const calculate = (value, definition) => {
        const { frame, readings } = interpret('许秋的星石共鸣：' + value, value, undefined, definition);
        return reduceAuthorRelationshipTurn(null, { ...frame, characterId: actor, turnId:'t', ledgerReadings:readings });
    };
    const consistent = calculate('4/100', mapping);
    assert.equal(consistent.state.entries[0].value,4);
    assert.equal(consistent.fields.trust,-92);
    for (const definition of [mapping, { ...entry, mapsTo:'trust' }]) {
        const mismatch = calculate('4/5', definition);
        assert.equal(mismatch.state.entries[0].value,4);
        assert.equal(mismatch.state.entries[0].rawText,'4/5');
        assert.equal(mismatch.state.entries[0].denominator,5);
        assert.deepEqual(mismatch.fields,{});
        assert.deepEqual(mismatch.mappedFields,[]);
    }
    const a = interpret('许秋的星石共鸣：4/100','4/100').readings[0];
    const b = interpret('许秋的星石共鸣：4/10','4/10').readings[0];
    const issues = [];
    assert.deepEqual(mergeAuthorReadings([], [a,b], [], issues), []);
    assert.equal(issues[0].code,'conflicting-author-readings');
});

test('从现有设置登记陌生指标，判定、存档、完整重开后原文仍可核对', async () => {
    const settings = {};
    writeSettings(settings,{authorLedgerEnabled:true, authorLedgerEntries:[entry]});
    const definitions = authorEntriesForTurn(readSettings(JSON.parse(JSON.stringify(settings))),[actor],player);
    let host = { chatId:'manual', characterId:0, chatMetadata:{}, chat:[] };
    const open = () => createChatArchive({getContext:()=>host,save:async()=>{},reduce:settleTurn,rulesVersion:'test-manual'});
    const archive = open();
    for (const value of ['4/100','0/100']) {
        const quote = '许秋的星石共鸣：' + value;
        host.chat.push({name:'许秋',is_user:false,original_avatar:actor,
            mes:'许秋站在长廊尽头的观星台，重新取出那块带裂纹的星石。\n' + quote});
        const view = await archive.open({currentUserId:player});
        const turn = buildJudgeTurn({chat:host.chat,roles:[role],currentUserId:player,currentUserName:'林澄'});
        assert.ok(turn.ok);
        const frame = {...turn.frame,ledgerEntries:definitions};
        const nominated = {characterId:actor,key:entry.key,rawText:value,quote,messageRef:frame.current.at(-1).messageRef};
        const { sections } = parseJudgeResponse(JSON.stringify({external:{ledgerReadings:[nominated]}}),frame);
        assert.equal(sections.external.ledgerReadings.length,1);
        await archive.commit(view,{input:{frame,timing:turn.timing,sections}});
    }
    host = JSON.parse(JSON.stringify(host));
    const reader = await open().open({currentUserId:player});
    const account = reader.state.characters[actor].authorRelationship;
    assert.deepEqual([account.state.entries[0].value, account.state.entries[0].rawText, account.state.entries[0].lastQuote],
        [0,'0/100','许秋的星石共鸣：0/100']);
    assert.deepEqual(account.mappedFields,[]);
    assert.equal(reader.storedInput.sections.external.ledgerReadings[0].rawText,'0/100');
    const people = [{ kind:'char', key:actor, name:'许秋' }];
    const show = (currentUserId, view) => buildDashboardSnapshot({currentUserId, people, view}).relationshipStatuses;
    const [display] = show(player, reader);
    assert.deepEqual(display.author.readings.map(r => [r.key, r.rawText, r.denominator, r.quote]),
        [[entry.key,'0/100',100,'许秋的星石共鸣：0/100']]);
    assert.equal(display.author.readings[0].messageRef, reader.storedInput.sections.external.ledgerReadings[0].messageRef);
    assert.equal(show('persona:other',reader),undefined);
    const live = { characterId:actor, author:{targetId:player, readings:[{key:entry.key,rawText:'7/100'}]} };
    const paired = {...reader,activeHeadInput:{frame:{currentUserId:player},relationshipStatuses:[live]}};
    assert.deepEqual(show(player, paired),[live]);
});

test('读回多个作者键时保留百分比单位、原始阶段名称和证据', () => {
    const percent = { ...entry, key:'共鸣率' };
    const stage = { ...entry, key:'盟约', kind:'stage', stages:[{name:'共契'}] };
    const text = '许秋的共鸣率：0％\n许秋的盟约：共契';
    const { frame } = interpret(text,'0％','许秋的共鸣率：0％',percent);
    frame.ledgerEntries = [percent,stage];
    const nominations = [{key:percent.key,rawText:'0％',quote:'许秋的共鸣率：0％'},
        {key:stage.key,stageName:'共契',quote:'许秋的盟约：共契'}]
        .map(reading => ({...reading,characterId:actor,messageRef:'m'}));
    const response = parseJudgeResponse(JSON.stringify({external:{ledgerReadings:nominations}}),frame);
    const authorRelationship = reduceAuthorRelationshipTurn(null,{...frame,characterId:actor,turnId:'t',
        ledgerReadings:response.sections.external.ledgerReadings});
    const view = {state:{currentUserId:player,characters:{[actor]:{authorRelationship}}}};
    const { relationshipStatuses:statuses } = buildDashboardSnapshot({view,currentUserId:player,people:[{kind:'char',key:actor,name:'许秋'}]});
    assert.deepEqual(statuses[0].author.readings.map(row=>[row.key,row.rawText,row.unit,row.stageName,row.quote]),
        [['共鸣率','0％','%',undefined,'许秋的共鸣率：0％'],['盟约',undefined,undefined,'共契','许秋的盟约：共契']]);
});
