import assert from 'node:assert/strict';
import test from 'node:test';
import { parseJudgeResponse } from '../src/judge/response.js';
import { buildJudgeRequest } from '../src/judge/request.js';
import { reconcileRelationshipBaselines } from '../src/judge/relationship-baselines.js';

const actor = 'one.png', target = 'persona:lin';
function frame(text, extra = {}) {
    return { currentUserId: target, currentUserName: '林澄', relationshipInitIds: [actor], allowRelationshipInitialization: true,
        roles: [{ characterId: actor, name: '许秋', aliases: ['Qiu'], modules: ['relationship'],
            materials: ['{{char}}对{{user}}一直心存积怨。'], relationshipMaterials: ['许秋和林澄是夫妻。'] }],
        knownTargets: [{ characterId: 'third', name: '叶可' }],
        current: [{ messageRef: 'm', speaker: '许秋', speakerId: actor, text }], ...extra };
}
const input = (field, value, quote) => ({ source: 'current', field, value, quote, messageRef: 'm' });
const row = (baselines, extra = {}) => ({ characterId: actor, targetId: target, baselines, ...extra });
function parse(frame, rows) { return parseJudgeResponse(JSON.stringify({ relationship: { characters: rows } }), frame); }
const readings = result => result.sections.relationship?.characters.flatMap(row => row.baselines ?? []) ?? [];

test('实名同场不能填六维，开放表达可用人物、对象、谓词及其理由独立建立一维', () => {
    const score = (quote, fieldEvidence) => readings(parse(frame(quote, {relationshipBasisVersion:1}), [row([
        {...input('trust',31,quote),fieldEvidence},
    ])])).map(r=>r.value);
    assert.deepEqual(score('许秋和林澄一起看钟。'),[]);
    const quote='许秋历年来只让林澄保管星港的航线母盘。';
    const fieldEvidence={actorQuote:'许秋',targetQuote:'林澄',predicateQuote:'只让林澄保管星港的航线母盘',
        reason:'常年只将航线命脉交给该玩家，表明已形成信任。'};
    assert.deepEqual(score(quote,fieldEvidence),[31]);
    assert.deepEqual(score(quote,{...fieldEvidence,observed:false}),[]);
    assert.deepEqual(score(quote,{...fieldEvidence,targetQuote:'叶可'}),[]);
    assert.deepEqual(score('许秋一直信任林澄。'),[31]);
});

test('独立角色卡关系条目的省略主语由卡主承担，玩家珍视的第三人和未绑定世界书不具备这一归属', () => {
    const quote='{{user}}，最珍视的队员兼接班人';
    const run=(fieldEvidence, primary=true)=>{
        const f=frame('天气晴朗。',{relationshipBasisVersion:1});
        f.roles[0].materials=primary?[quote]:[];
        f.roles[0].relationshipMaterials=primary?[]:[quote];
        const spec={source:'card',materialIndex:0,field:'liking',value:82,quote,fieldEvidence};
        return readings(parse(f,[row([spec])])).map(x=>x.value);
    };
    assert.deepEqual(run(),[82]);
    assert.deepEqual(run({actorQuote:'许秋',targetQuote:'{{user}}',predicateQuote:'最珍视',reason:'卡主对玩家表达偏爱。'}),[82]);
    assert.deepEqual(run({actorQuote:'叶可',targetQuote:'{{user}}',predicateQuote:'最珍视',reason:'另一人的看法。'}),[]);
    assert.deepEqual(run(undefined,false),[]);
});

test('专属角色卡的人格条目可用独立的 user 写玩家，保留主语和字段归属', () => {
    const quote = '相处：性格谨慎，对user一向心存戒备。';
    const f = frame('夜色沉静。');
    const basis = { source: 'card', materialIndex: 0, quote, field: 'trust', value: -24 };
    f.roles[0].materials = ['角色资料。\n' + quote];
    assert.equal(readings(parse(f, [row([basis])]))[0]?.value, -24);
    for (const other of [quote.replace('user', 'userName'), quote.replace('user', 'enduser'), quote.replace('user', '叶可')]) {
        f.roles[0].materials = ['角色资料。\n' + other];
        assert.deepEqual(readings(parse(f, [row([{ ...basis, quote: other }])])), []);
    }
});

test('本人确认的背景只能为指定人物对建档，其原文和来源都须核对', () => {
    const quote = '许秋一向很喜欢林澄。', stage = '许秋和林澄是熟人。';
    const confirmedBackground = { characterId: actor, targetId: target, originRef: 'confirmed-1', text: stage + quote };
    const f = frame('晴天。', { confirmedBackground });
    const src = { source: 'userBackground', originRef: confirmedBackground.originRef };
    const base = { ...src, field: 'liking', value: 36, quote };
    const result = parse(f, [row([base], { initialization: { ...src, quote: stage, stage: 2, position: 0.34 } })]);
    assert.equal(readings(result)[0]?.originRef, src.originRef);
    assert.equal(result.sections.relationship.characters[0]?.initialization?.stage, 2);
    assert.deepEqual(JSON.parse(buildJudgeRequest(f).at(-3).content).confirmedBackground, confirmedBackground);
    for (const profile of [null, { ...confirmedBackground, characterId: 'third' }, { ...confirmedBackground, targetId: 'third' }]) {
        const other = { ...f, confirmedBackground: profile };
        assert.deepEqual(readings(parse(other, [row([base])])), []);
        assert.equal(JSON.parse(buildJudgeRequest(other).at(-3).content).confirmedBackground, undefined);
    }
    for (const invalid of [{ quote: '许秋喜欢林澄。' }, { originRef: 'other' }, { messageRef: 'm' }, { source: 'current' }]) {
        assert.deepEqual(readings(parse(f, [row([{ ...base, ...invalid }])])), []);
    }
});

test('只有获准的早期建档出处可为当前玩家建档，普通观察不可借用旧楼', () => {
    const quote = '许秋一直很喜欢林澄。';
    const history = { messageIndex: 40, messageRef: 'older', text: quote, speakerId: actor, isUser: false };
    const f = frame('许秋坐回桌边。', { bootstrapHistory: [history, { ...history, messageIndex: 100, messageRef: 'future' }] });
    f.current[0].messageIndex = 90;
    const basis = { ...input('liking', 34, quote), source: 'history', messageRef: 'older' };
    const effect = { field: 'liking', direction: 1, strength: 30, matter: '已有好感', messageRef: 'older', quote };
    const result = parse(f, [row([basis], { effects: [effect] })]);
    assert.equal(readings(result)[0]?.messageIndex, 40);
    assert.deepEqual(result.sections.relationship.characters[0].effects, []);
    const payload = JSON.parse(buildJudgeRequest(f).at(-2).content);
    assert.deepEqual(payload.bootstrapHistory.map(item => item.messageRef), ['older']);
    for (const replace of [{ source: 'current' }, { messageRef: 'future' }, { messageRef: 'm' }]) {
        assert.deepEqual(readings(parse(f, [row([{ ...basis, ...replace }])])), []);
    }
    assert.deepEqual(readings(parse({ ...f, bootstrapHistory: [] }, [row([basis])])), []);
    const stripped = { ...f, bootstrapHistory: [{ ...history, excerpts: ['许秋一直', '喜欢林澄。'] }] };
    assert.deepEqual(readings(parse(stripped, [row([basis])])), []);
});

test('带作者刻度的同段内心可以引用，其他人物的行动和游戏数不能充当态度出处', () => {
    const quote = '许秋: 1.接近林澄起初是为了替叶可传话（相处局面复杂，始终藏着爱意，攻略值27%）；';
    const witness = { actorQuote: '许秋', targetQuote: '林澄', predicateQuote: '始终藏着爱意' };
    const basis = { ...input('liking', 38, quote), fieldEvidence: witness };
    assert.equal(readings(parse(frame(quote), [row([basis])]))[0]?.value, 38);
    assert.deepEqual(readings(parse(frame(quote), [row([{ ...basis, fieldEvidence: { ...witness, predicateQuote: '攻略值27%' } }])])), []);
});

test('同条人物档中各分号事项独立核对，作者阶段、错人、疑问、假设和事后否认都不支持取值', () => {
    const first = '许秋: 1.接近林澄初衷是为帮叶可（当前阶段三：拉扯，始终藏着爱意，攻略值27%）；';
    const other = '2.误以为叶可是林澄的朋友。';
    const run = (text, predicateQuote) => {
        const basis = { ...input('liking', 41, text), fieldEvidence: { actorQuote: '许秋', targetQuote: '林澄', predicateQuote } };
        return readings(parse(frame(text), [row([basis])]))[0];
    };
    assert.equal(run(first + other, '当前阶段三：拉扯，始终藏着爱意')?.value, 41);
    assert.equal(run(first.replace('攻略值27%', '林澄好感度0') + other, '始终藏着爱意')?.value, 41);
    for (const [sentence, predicate] of [
        [first + other, '当前阶段三：拉扯'], [first + other, '攻略值27%'],
        [first + '2.叶可对另一个人始终藏着眷恋。', '始终藏着眷恋'],
        [first.replace('始终藏着爱意', '假如始终藏着爱意'), '始终藏着爱意'],
        [first.replace('始终藏着爱意', '始终藏着爱意吗？'), '始终藏着爱意'],
        ['许秋否认：“许秋对林澄始终藏着爱意”；' + other, '始终藏着爱意'],
    ]) assert.equal(run(sentence, predicate), undefined, sentence);
});

test('经确认的 Anima 单句保留库、切片与原楼，跨片段拼接、错楼、错人无效', () => {
    const quote = '许秋始终喜欢林澄。';
    const h = { messageIndex: 2, messageRef: 'old', text: quote, excerpts: [quote] };
    const fact = { characterId: actor, targetId: target, collection: 'book', sliceId: 's1', messageIndex: 2, messageRef: 'old', text: quote };
    const note = { characterId: actor, targetId: target, originRef: 'seed', text: quote, animaFact: fact };
    const f = frame('下雨了。', { confirmedBackground: note, bootstrapHistory: [h] });
    const basis = { source: 'userBackground', quote, field: 'liking', value: 32 };
    const accepted = readings(parse(f, [row([basis])]))[0];
    assert.deepEqual([accepted.backgroundSource, accepted.collection, accepted.sliceId, accepted.sourceMessageIndex, accepted.sourceMessageRef],
        ['anima','book','s1',2,'old']);
    for (const modified of [
        { ...f, bootstrapHistory: [{ ...h, excerpts: ['许秋始终', '喜欢林澄。'] }] },
        { ...f, confirmedBackground: { ...note, animaFact: { ...fact, messageIndex: 3 } } },
        { ...f, confirmedBackground: { ...note, animaFact: { ...fact, characterId: 'third' } } },
        { ...f, bootstrapHistory: [] },
    ]) {
        assert.deepEqual(readings(parse(modified, [row([basis])])), []);
        assert.equal(JSON.parse(buildJudgeRequest(modified).at(-3).content).confirmedBackground, undefined);
    }
});

test('嫉妒语境中的明确偏爱仍可建档；第三人的受挫或假设中的偏爱无法支持高好感', () => {
    const parseOne = (quote, actorQuote, targetQuote, predicateQuote) => readings(parse(frame(quote), [row([{
        ...input('liking', 71, quote), fieldEvidence: { actorQuote, targetQuote, predicateQuote },
    }])]))[0];
    const good = '许秋一直都非常喜欢林澄，今天想到旁人和林澄一起去看花，心里有点吃醋。';
    assert.equal(parseOne(good, '许秋', '林澄', '一直都非常喜欢林澄')?.value, 71);
    const wrong = '许秋看见叶可因林澄离开而感到挫败。';
    assert.equal(parseOne(wrong, '叶可', '林澄', '感到挫败'), undefined);
    const imagined = '如果许秋真的喜欢林澄，他也许就会因为她离开而挫败。';
    assert.equal(parseOne(imagined, '许秋', '林澄', '真的喜欢林澄'), undefined);
});

test('综合旧楼与当轮证据时保留核准出处，一段证据被过滤后不能保留依赖它的估计', () => {
    const old = '许秋总是很喜欢林澄。', quote = '许秋约林澄去看电影。';
    const f = frame(quote, { bootstrapHistory: [{ messageRef: 'o', messageIndex: 1, speakerId: actor, text: old }] });
    const basis = { ...input('liking', 36, quote), supportingEvidence: [{ source: 'history', messageRef: 'o', quote: old }] };
    const [record] = readings(parse(f, [row([basis])]));
    assert.equal(record.supportingEvidence[0].messageRef, 'o');
    assert.deepEqual(readings(parse({ ...f, bootstrapHistory: [] }, [row([basis])])), []);
});

test('失效的辅助引文不撤销可以独立成立的关系初值', () => {
    const primary = '许秋一向喜欢林澄。';
    const retained = '许秋一直很珍惜林澄。';
    const evidence = [{source:'history',messageRef:'valid',quote:retained},
        {source:'history',messageRef:'not-in-chat',quote:'不存在的来源'}];
    const result = parse(frame(primary,{bootstrapHistory:[{messageRef:'valid',messageIndex:1,speakerId:actor,text:retained}]}),
        [row([{ ...input('liking', 36, primary), supportingEvidence:evidence }])]);
    assert.deepEqual(readings(result).map(reading=>[reading.value,reading.quote,reading.supportingEvidence.map(item=>item.quote)]),
        [[36, primary, [retained]]]);
    assert.ok(result.diagnostics.some(item=>item.code==='unverified-relationship-baseline'));
});

test('通用熟悉度的引文独立明示阶段时，附带的复述不会使其失效', () => {
    const quote = '许秋和林澄是熟人。';
    const initialization = { source:'current', messageRef:'m', quote, stage:2, position:0.4,
        stageBasis:{ owner:'许秋',target:'林澄',observed:true,fact:quote,indicator:'长期认识',reason:'两人明确是熟人。' } };
    const result = nomination => parse(frame(quote), [row([], {initialization:nomination})]).sections.relationship.characters[0];
    assert.equal(result(initialization).initialization.stage, 2);
    assert.equal(result({ ...initialization,stageBasis:{ ...initialization.stageBasis,target:'另一位玩家' } }).initialization, undefined);
});

test('好感可借紧邻具名叙述解析双人指代，其他角色进入当前叙述后须有独立归属', () => {
    const quote = '他始终把她放在心上，也曾设想不再见面。';
    const evidence = { actorQuote:'他', targetQuote:'她', predicateQuote:'始终把她放在心上',
        reason:'这一分句写已有的偏爱，后半句写过往设想。' };
    const check = text => readings(parse(frame(text, {relationshipBasisVersion:1}), [
        row([{ ...input('liking',35,quote), fieldEvidence:evidence }]),
    ]));
    assert.equal(check('许秋与林澄一起离开工坊。' + quote)[0]?.value, 35);
    assert.deepEqual(check('许秋与林澄一起离开工坊。叶可刚回来，' + quote), []);
});

test('熟悉度可引用完整事实分句及紧邻归属，摘要与超出送审范围的指代无效', () => {
    const quote = '他们每天都把材料一同搬回工作台';
    const text = '许秋与林澄一起停下。熄灯后，' + quote + '，早已熟悉上下工的时刻。';
    const initialization = { source:'current',messageRef:'m',quote,stage:2,position:0.4,
        stageBasis:{ owner:'许秋',target:'林澄',observed:true,fact:quote,
            indicator:'每天都把材料一同搬回工作台',reason:'同一对人在多日实际共同收工。' } };
    const read = (f, nomination = initialization) => parse(f,[row([], {initialization:nomination})])
        .sections.relationship.characters[0]?.initialization;
    assert.equal(read(frame(text))?.stage, 2);
    assert.equal(read(frame(text),{ ...initialization, stageBasis:{ ...initialization.stageBasis, indicator:'两人长期合作' } }),undefined);
    const [current] = frame(text).current;
    assert.equal(read(frame(text, {current:[{ ...current, excerpts:[quote] }]})),undefined);
});

test('熟悉度可用另一条已获准的原文澄清同一往来的指代，保留两处出处', () => {
    const quote = '最近确实经常同他沿着岸堤遛狗。';
    const past = '许秋和林澄当天刚在岸堤遛狗。';
    const f = frame(quote, { bootstrapHistory:[{messageRef:'o',messageIndex:1,speakerId:actor,text:past}] });
    const reference = {source:'history',messageRef:'o',quote:past,detail:'岸堤遛狗',reason:'两处说的是这对人物反复参与的同一活动。'};
    const initialization = {source:'current',messageRef:'m',quote,stage:2,position:0.45,
        stageBasis:{owner:'许秋',target:'林澄',observed:true,reason:'角色与玩家已有经常来往的事实。',reference}};
    const read = (source, nomination=initialization) =>
        parse(source,[row([], {initialization:nomination})]).sections.relationship.characters[0]?.initialization;
    assert.equal(read(f)?.stageBasis.reference.messageRef,'o');
    assert.equal(read({...f,bootstrapHistory:[]}),undefined);
    assert.equal(read(f,{...initialization,stageBasis:{...initialization.stageBasis,reference:{...reference,detail:'另一件事'}}}),undefined);
});

test('角色条目明确表述珍视时建好感，身份与该形容不能单独证实信任', () => {
    const entry = '{{user}}，最珍视的弟子兼继承人';
    const proof = { source:'card', materialIndex:0, quote:entry, fieldEvidence:{targetQuote:'{{user}}',
        predicateQuote:'最珍视的弟子兼继承人',reason:'称为继承人，推断有较高信任。'} };
    const f = frame('天气晴朗。', { relationshipBasisVersion:1 });
    f.roles[0].materials = [entry];
    const result = parse(f, [row([{ ...proof, field:'liking', value:75 }, { ...proof, field:'trust', value:75 }])]);
    assert.deepEqual(readings(result).map(item=>[item.field,item.value]), [['liking',75]]);
    assert.ok(result.diagnostics.some(item=>item.code==='unverified-relationship-baseline'&&item.fields?.includes('trust')));
});

test('独占角色档案里的完整玩家条目采纳已有好感，通用资料和截断条目沿原规则复核', () => {
    const quote = '{{user}}，最珍视的学生';
    const text = '工作：抄录远方来信\n与玩家的关系：\n  - "' + quote + '"\n其他设定：天气已转晴。';
    const nomination = {field:'liking',value:72,source:'card',materialIndex:0,quote,
        fieldEvidence:{actorQuote:'许秋',targetQuote:'{{user}}',predicateQuote:'最珍视',reason:'角色自己的资料明确写出珍视。'}};
    const source = frame('许秋坐在书桌旁。');
    const read = (material, shared, value = nomination) => readings(parse({...source,roles:[{...source.roles[0],materials:[material],
        ...(shared && {baselineOnlyMaterialIndexes:[0]})}]},[row([value])]));
    assert.equal(read(text,false)[0]?.value,72);
    assert.deepEqual(read(text,true),[]);
    assert.deepEqual(read(text,false,{...nomination,quote:'{{user}}，最珍视的'}),[]);
    assert.deepEqual(read(text,false,{...nomination,field:'trust'}),[]);
});

test('六项原有态度逐项归属、保留区间内数值，积怨和英文都可单独取证', () => {
    const facts = [
        input('liking', 34.7, '许秋一直很喜欢林澄。'), input('trust', -42.3, '许秋对林澄一向心存戒备。'),
        input('respect', 66.1, '许秋敬重林澄。'), input('attachment', 43, '许秋一直很依赖林澄。'),
        input('tension', 26, '许秋与林澄相处时总是感到不自在。'),
        { source: 'card', materialIndex: 0, field: 'resentment', value: 51, quote: '{{char}}对{{user}}一直心存积怨。' },
    ];
    const result = parse(frame(facts.slice(0, -1).map(x => x.quote).join('')), [row(facts)]);
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(readings(result).map(({ field, value }) => [field, value]), facts.map(({ field, value }) => [field, value]));
    assert.ok(readings(result).every(x => x.evidenceId.length === 64));
    assert.equal(result.sections.relationship.characters[0].initialization, undefined);
    for (const [field, value, quote] of [
        ['trust', 86, 'Qiu has always trusted Lin.'], ['respect', -48, 'Qiu looks down on Lin.'],
        ['attachment', 61, 'Qiu is deeply attached to Lin.'], ['resentment', 0, 'Qiu holds no grudge against Lin.'],
        ['trust', 100, 'Qiu trusts Lin completely.'],
    ]) assert.equal(readings(parse(frame(quote, { currentUserName: 'Lin' }), [row([input(field, value, quote)])]))[0]?.value, value, quote);
});

test('只采有依据的字段和方向，不将单次事件、角色身份、作者值或别人的态度作基线', () => {
    for (const [field, value, quote] of [
        ['liking', 80, '许秋约林澄去看电影。'], ['attachment', 60, '许秋和林澄是恋人。'], ['trust', 23, '许秋的攻略值：23%。'],
        ['trust', 55, '林澄很信任许秋。'], ['trust', 55, '许秋很信任叶可。'], ['trust', 55, '如果许秋信任林澄，他就会留下。'],
        ['trust', -54, '许秋非常信任林澄。'], ['trust', 72, '许秋对林澄毫无信任。'], ['respect', 50, '许秋敬重林澄的老师。'], ['resentment', 23, '许秋对林澄很生气。'],
        ['liking', 101, '许秋有些喜欢林澄。'], ['trust', -101, '许秋完全不信任林澄。'], ['tension', -1, '许秋对林澄很紧张。'],
        ['trust', 36, '许秋对林澄多了一分信任。'], ['trust', 36, '据说许秋很信任林澄。'],
    ]) assert.deepEqual(readings(parse(frame(quote), [row([input(field, value, quote)])])), [], quote);
    const quote = '许秋非常信任林澄。';
    assert.deepEqual(readings(parse(frame('叶可否认' + quote), [row([input('trust', 65, quote)])])), []);
    assert.deepEqual(readings(parse(frame(quote), [row([{ ...input('trust', 65, quote), messageRef: 'another' }])])), []);
    const fleeting = '许秋对林澄很紧张，这一刻她说不出话。';
    assert.deepEqual(readings(parse(frame(fleeting), [row([input('tension', 52, fleeting)])])), []);
});

test('自由叙述和日文可凭精确引文取证，模型在量表中取值，复杂句证据片段可选并复核', () => {
    const long = '许秋从来只敢把备用钥匙交给林澄保管，常说她是自己唯一信得过的人。';
    const japanese = '許秋は林澄になら、何年も守り続けた秘密さえ迷わず預けられる。';
    const jp = frame(japanese);
    jp.roles[0].aliases.push('許秋');
    for (const [f, quote, value] of [[frame(long), long, 73.9], [jp, japanese, 91.4], [frame('许秋信任林澄。'), '许秋信任林澄。', 100]]) {
        assert.equal(readings(parse(f, [row([input('trust', value, quote)])]))[0].value, value);
    }
    const witness = { actorQuote: '许秋', targetQuote: '林澄', predicateQuote: '她是自己唯一信得过的人', reason: '长期把重要物品交付给同一人。' };
    const value = { ...input('trust', 79, long), fieldEvidence: witness };
    assert.equal(readings(parse(frame(long), [row([value])]))[0].fieldEvidence.predicateQuote, witness.predicateQuote);
    assert.deepEqual(readings(parse(frame(long), [row([{ ...value, fieldEvidence: { ...witness, predicateQuote: '编造的依据' } }])])), []);
    const pronouns = '他那些绝不示人的旧信，多年来也只有她能读。';
    const bound = { ...input('trust', 77, pronouns), fieldEvidence: { actorQuote: '他', targetQuote: '她', predicateQuote: '多年来也只有她能读' } };
    assert.equal(readings(parse(frame('许秋和林澄坐在屋里。' + pronouns), [row([bound])]))[0]?.value, 77);
    assert.deepEqual(readings(parse(frame('许秋、林澄和叶可都坐在屋里。' + pronouns), [row([bound])])), []);
});

test('相互矛盾的原有态度不任取，重复基线只记一次；相同引句不能再作同项事件', () => {
    const like = input('liking', 42, '许秋喜欢林澄。'), dislike = input('liking', -42, '许秋不喜欢林澄。');
    const trust = input('trust', 47, '许秋信任林澄。');
    const effect = { field: 'trust', direction: 1, strength: 36, matter: '原有的信任', messageRef: 'm', quote: trust.quote };
    const change = { ...effect, quote: '许秋对林澄多了一分信任。' };
    const result = parse(frame(like.quote + dislike.quote + trust.quote + change.quote),
        [row([like, trust]), row([dislike, trust], { effects: [effect, change] })]);
    assert.deepEqual(readings(result).map(x => x.field), ['trust']);
    assert.deepEqual(result.sections.relationship.characters.flatMap(x => x.effects).map(x => x.quote), [change.quote]);
    assert.ok(result.diagnostics.some(x => x.code === 'conflicting-relationship-baseline'));
    const source = frame(trust.quote);
    source.roles[0].materials = [trust.quote];
    const repeated = parse(source, [row([{ source: 'card', materialIndex: 0, field: 'trust', value: 47, quote: trust.quote }], { effects: [effect] })]);
    assert.equal(readings(repeated).length, 1);
    assert.deepEqual(repeated.sections.relationship.characters[0].effects, []);
    for (const proof of [{ explicitShift: true }, { proof: { reaction: { evidenceId: 'same' } } }, { factKind: 'actor:key-entrustment' }]) {
        const action = { field: 'trust', evidenceId: 'same', ...proof };
        const matches = [row([{ field: 'trust', value: 47, evidenceId: 'same' }], { effects: [action] })];
        reconcileRelationshipBaselines(matches, assert.fail);
        assert.equal(matches[0].baselines, undefined);
        assert.deepEqual(matches[0].effects, [action]);
    }
});

test('已有阶段仍可只补尚无来源的字段；侦察、细判与接收使用相同范围', () => {
    const quote = '许秋信任林澄。';
    const f = frame(quote, { relationshipStageInitIds: [], relationshipBaselineFields: { [actor]: ['trust'] } });
    for (const stage of ['scout','detail']) {
        const roster = JSON.parse(buildJudgeRequest(f, { stage })[3].content);
        assert.deepEqual(roster.relationshipBaselineFields[actor], ['trust']);
        assert.deepEqual(roster.relationshipStageInitIds, []);
        const complete = JSON.parse(buildJudgeRequest({ ...f, relationshipBaselineFields: { [actor]: [] } }, { stage })[3].content);
        assert.equal(complete.relationshipInitIds, undefined);
        assert.equal(complete.relationshipMaterials, undefined);
    }
    const blocked = { source: 'card', materialIndex: 0, field: 'resentment', value: 20, quote: '{{char}}对{{user}}一直心存积怨。' };
    const result = parse(f, [row([blocked, input('trust', 37, quote)],
        { initialization: { source: 'card', materialIndex: 1, stage: 4, position: 0.4, quote: '许秋和林澄是夫妻。' } })]);
    assert.deepEqual(readings(result).map(x => x.field), ['trust']);
    assert.equal(result.sections.relationship.characters[0].initialization, undefined);
});
