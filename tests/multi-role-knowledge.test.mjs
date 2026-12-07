import assert from 'node:assert/strict';
import test from 'node:test';
import { buildJudgeTurn } from '../src/platform/judge-turn.js';
import { buildJudgeRequest } from '../src/judge/request.js';
import { parseJudgeResponse } from '../src/judge/response.js';
import { roleProfileMaterials } from '../src/input/profile-materials.js';
import { createPrivateEvidenceCheck } from '../src/domain/private-evidence.js';
import { normalizeOpening } from '../src/domain/bootstrap-conditions.js';
import { importedProfileMaterials } from '../src/domain/roles/worldbook.js';
import { sha256 } from '../src/domain/history/digest.js';

const [a,b,c] = ['程砚','沈杉','顾仪'];
const shared = '【共同背景】\n三人都在市政档案馆工作。';
const own = '遇到突变仍然十分耐心。', other = '对修船之外的委托缺乏耐心。';
const both = ['姓名：' + a,own,'姓名：' + b,other,shared].join('\n');
const people = [a,b,c].map(name => ({ characterId:name,characterName:name, materials:[both],
    modules:Object.fromEntries(['emotion','desire','state','relation','personality'].map(key=>[key,{analyze:true}])) }));
const turn = text => buildJudgeTurn({ currentUserId:'user',currentUserName:'玩家', limit:3,selectedIds:new Set([a,b,c]),
    roles:people,chat:[{name:a,original_avatar:a,mes:text}] }).frame;
const payload = (frame, key, record) => parseJudgeResponse(JSON.stringify({ [key]:{characters:[record]} }),frame);

test('从旧的整条导入中剥离后来给同条目另一人手选的段，保留公共原文和原档', () => {
    const full = '他们都住在档案馆。\r\n' + own + '\r\n' + other;
    const roles = [{characterId:a,sourceEntryId:'book.1',profile:full},
        {characterId:b,sourceEntryId:'book.1',profile:other,profileSelection:'excerpt',sourceEntryDigest:sha256(full)},
        {characterId:c,sourceEntryId:'book.2',profile:own,profileSelection:'excerpt'}];
    assert.deepEqual(importedProfileMaterials(a,roles),[full.slice(0,full.indexOf(other))]);
    assert.deepEqual(importedProfileMaterials(b,roles),[other]);
    assert.equal(roles[0].profile,full);
    assert.deepEqual(importedProfileMaterials(a,[{...roles[0],profileSelection:'excerpt'},roles[1]]),[full]);
    const partial=own+'\r\n'+other;
    assert.deepEqual(importedProfileMaterials(a,[{...roles[0],profile:partial},roles[1]]),[partial]);
    assert.deepEqual(importedProfileMaterials(a,[roles[0],{...roles[1],sourceEntryDigest:undefined}]),[full]);
});

test('同一张卡的两个档案分配到各自主体，共同背景保留；甲不能借乙的原文建档', () => {
    const frame = {...turn('程砚抬头看见沈杉和顾仪先后走进档案馆，在窗边的桌旁坐下。'), initializePersonality:true};
    const roleA = frame.roles.find(role=>role.characterId===a), roleB=frame.roles.find(role=>role.characterId===b);
    assert.ok(roleA.materials.join('').includes(own) && roleB.materials.join('').includes(other));
    assert.ok(!roleA.materials.join('').includes(other) && !roleB.materials.join('').includes(own));
    assert.ok(roleA.materials.join('').includes(shared) && roleB.materials.join('').includes(shared));
    assert.deepEqual(JSON.parse(buildJudgeRequest(frame)[3].content).roles.find(role=>role.characterId===a).materials, roleA.materials);
    function read(id,quote,index) {
        const result = payload(frame,'personality',{characterId:id,anchors:[{code:'16',materialIndex:index,level:-3,
            stability:'general',scope:'conditional',contextId:'修船之外的委托',quote}]});
        return result.sections.personality.characters[0]?.anchors?.length ?? 0;
    }
    assert.equal(read(a,other,0),0);
    assert.equal(read(b,other,roleB.materials.findIndex(text=>text.includes(other))),1);
    assert.deepEqual(roleProfileMaterials([own],people[0],people),[own]);
    assert.deepEqual(roleProfileMaterials(['程砚和沈杉都是同事。'],people[0],people),['程砚和沈杉都是同事。']);
    const nested = '姓名：程砚\n性格：从容\n家人：\n  姓名：沈杉\n  性格：焦虑\n职业：编剧';
    const byActor = roleProfileMaterials([nested],people[0],people).join('\n');
    assert.ok(byActor.includes('从容') && byActor.includes('编剧') && !byActor.includes('焦虑'));
});

test('共用叙事段中的明确他人人设不能提给自己，即使提名裁掉了自己的证据主语', () => {
    const line=a+'一向谨慎。'+b+'一向不肯等待。';
    const frame={...turn(a+b+'在档案馆门口等了很久，才看见顾仪回来开门。'),initializePersonality:true};
    frame.roles=frame.roles.map(role=>({...role,materials:[line]}));
    const claims=id=>payload(frame,'personality',{characterId:id,anchors:[{code:'16',scope:'shared',stability:'general',
        materialIndex:0,quote:'一向不肯等待。',level:-3}]});
    assert.ok(claims(a).diagnostics.some(issue=>issue.code==='foreign-personality-material'));
    assert.equal(claims(b).sections.personality.characters[0].anchors[0].level,-3);
});

test('同楼私念、结构化内心、定向私聊只给获知者；公开线索或事后明确告知可以引用', () => {
    const secret='钥匙藏在北窗下面';
    const thought=a+'心想：“'+secret+'。”';
    const publicLine=b+'看见'+a+'收起了钥匙。';
    const told=a+'私下告诉'+b+'：“钥匙在北窗下面。”';
    const whispered='钥匙在北窗下面。';
    const header='\n【'+b+'】\n';
    const inner='<private_inner>他担心档案会丢失</private_inner>';
    const frame=turn(thought+publicLine+told+header+inner);
    const msg=frame.current.at(-1);
    function judged(id,quote) {
        const out=payload(frame,'emotion',{ characterId:id,roots:[{rootId:'anxiety',stimulus:[
            {messageRef:msg.messageRef,quote,sourceId:'担心',strength:20,relevance:1}]}] });
        return out.sections.emotion.characters[0]?.roots?.[0]?.stimulus?.length ?? 0;
    }
    assert.equal(judged(a,secret),1);
    assert.equal(judged(b,secret),0);
    assert.equal(judged(c,secret),0);
    assert.equal(judged(b,publicLine),1);
    assert.equal(judged(b,whispered),1);
    assert.equal(judged(c,whispered),0);
    assert.equal(judged(b,'他担心档案会丢失'),1);
    assert.equal(judged(a,'他担心档案会丢失'),0);
    const who = createPrivateEvidenceCheck(frame);
    const ambiguous={text:'他心想，钥匙丢了怎么办。',speakerId:a};
    assert.equal(who(a,ambiguous,4,8),false);
    assert.equal(who(b,ambiguous,4,8),false);
    const special={text:b+'用读心术清楚地听见'+a+'心想：“明天就走。”',speakerId:a};
    const at=special.text.indexOf('明天');
    assert.equal(who(b,special,at,at+2),true);
    assert.equal(who(c,special,at,at+2),false);
    const statement={text:a+'的内心独白：“藏好钥匙。”随后'+b+'亲眼读到他公开留下的字条：“钥匙放在门口。”'};
    const visible=statement.text.indexOf('钥匙放在门口');
    assert.equal(who(b,statement,visible,visible+5),true);
});

test('中途建档的历史证据沿用可知范围；本人的私念可作为本人起点，接收人可引用后来传达的事实', () => {
    const heard=b+'看到程砚公开留下的信：“钥匙落在北窗。”';
    const frame={...turn(a+'和'+b+'仍为钥匙的下落感到焦虑，决定找个安静的地方商量。'),
        openingActors:{[a]:['emotion'],[b]:['emotion']},
        bootstrapHistory:[{messageRef:'older',messageIndex:0,text:a+'心想：“丢了钥匙怎么办？”'+heard,speakerId:a}]};
    const [current]=frame.current;
    const row=(id,quote)=>({characterId:id,emotion:[{rootId:'anxiety',sourceId:'钥匙的下落',value:24,
        basis:{messageRef:'older',quote},still:{messageRef:current.messageRef,quote:current.text}}]});
    assert.equal(normalizeOpening({characters:[row(b,'丢了钥匙怎么办')]},frame),undefined);
    assert.equal(normalizeOpening({characters:[row(a,'丢了钥匙怎么办')]},frame)[0].emotion[0].value,24);
    assert.equal(normalizeOpening({characters:[row(b,heard)]},frame)[0].emotion[0].value,24);
});
