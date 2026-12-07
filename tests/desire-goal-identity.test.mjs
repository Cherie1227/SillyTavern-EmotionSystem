import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareTurnFrame, settleTurn } from '../src/domain/turn.js';
import { createDesire } from '../src/domain/desire/records.js';
import { parseJudgeResponse } from '../src/judge/response.js';
import { buildJudgeRequest } from '../src/judge/request.js';

const characterId = 'actor', currentUserId = 'player';
const scope = { rootCategory: '亲近／融合', target: currentUserId, polarity: 0 };
const role = { characterId, name: '卓棠', modules: ['desire'] };
const longGoal = '建立长期搭档关系', visit = '傍晚一起排练';
const history = '卓棠希望和她建立长期搭档关系。';
const activeRecords = state => state.characters[characterId].desire.desires;
const ref = (messageRef, quote) => ({ messageRef, quote });
function turn(before, messageRef, text, desires, opening, extras = {}) {
    const frame = prepareTurnFrame(before, { bootstrapVersion: 1, currentUserId, currentUserName: '林禾',
        roles: [role], current: [{ messageRef, messageIndex: 14, speakerId: characterId, speaker: role.name, text }],
        ...(opening && { openingActors: { [characterId]: ['desire'] }, bootstrapHistory: [
            { messageRef: '13', messageIndex: 13, speakerId: characterId, text: history }] }) }, {});
    const raw = { desire: { characters: [{ characterId, desires, ...extras }] },
        ...(opening && { opening: { characters: [{ characterId, desire: opening }] } }) };
    const result = parseJudgeResponse(JSON.stringify(raw), frame);
    const input = { frame, sections: result.sections, opening: result.opening };
    return { frame, result, state: settleTurn(before, input), input };
}
function initial() {
    const still = '卓棠仍想和她建立长期搭档关系。', now = '卓棠发了消息约她傍晚一起排练。';
    const evidence = ref('14', now);
    return turn(undefined, '14', still + now, [{ ...scope, type: visit, ...evidence, response: 'acted',
        responseEvidence: evidence, actionImpact: 50 }], [{ ...scope, type: longGoal, drive: 100, urgency: 100,
        frustration: 24, basis: ref('13',history), still: ref('14',still) }]);
}

test('内心明示的愿望可独立建档；愿付的假设代价和只有情绪支持的猜测各按自己的证据处理', () => {
    const text = '他心想，只要母亲平安，就算走遍全城找药，他也愿意。';
    const e = ref('14',text);
    const goal = {...scope,type:'母亲平安',rootCategory:'保护',target:'',...e};
    const {state, frame} = turn(undefined,'14',text,[goal]);
    const guide = JSON.parse(buildJudgeRequest(frame).at(-3).content).desireGoalGuide;
    assert.match(guide,/明示.*直接填 desires/u);
    assert.match(guide,/仅从情绪推测动机才填 inferredCandidates/u);
    assert.match(guide,/普通条件句本身不证明愿望/u);
    assert.match(guide,/手段若仅设想过，不另立目标或登记行动/u);
    assert.deepEqual(activeRecords(state).map(item => [item.type,item.motivation.response]),[['母亲平安','none']]);
    const candidate = {...scope,type:'留在对方身边',rootId:'joy',...ref('15','他看到她，忍不住笑了。')};
    const guessed = turn(undefined,'15',candidate.quote,[],undefined,{inferredCandidates:[candidate]});
    assert.equal(activeRecords(guessed.state).length,0);
});

test('第14楼：相同人物、对象及类别的长期愿望与本次约见各自保存，旧动机和反馈归属不串', () => {
    const { state, input } = initial();
    const [long, short] = activeRecords(state);
    assert.notEqual(long.id, short.id);
    assert.deepEqual([long.type,long.drive,long.urgency,long.frustration,long.motivation.response], [longGoal,100,100,24,'none']);
    assert.deepEqual([short.type,short.motivation.response], [visit,'acted']);
    assert.ok(state.characters[characterId].pendingEmotionFeedback.every(event => event.sourceId === short.id));
    assert.deepEqual(settleTurn(undefined,structuredClone(input)),state);
});

test('同一具体目标换说法续写、结果独立，近似或互相矛盾的目标引用不消耗另一记录', () => {
    const base = initial().state, [long, short] = activeRecords(base);
    const quote = '卓棠携带乐谱，和她一起去剧场排练了。', e = ref('15',quote);
    const claim = { id: short.id, goalMatch: { goal: visit, priorQuote: '排练', ...e },
        outcome: { status:'success', strength:80, ...e } };
    const settled = turn(base,'15',quote,[claim]).state;
    assert.deepEqual(activeRecords(settled).map(r=>r.id),[long.id,short.id]);
    assert.equal(activeRecords(settled)[1].motivation.lastOutcomeStatus,'success');
    assert.equal(activeRecords(settled)[0].motivation.lastOutcomeStatus,undefined);
    for (const bad of [{...claim,id:long.id}, {...claim,goalMatch:{...claim.goalMatch,priorQuote:'搭档'}},
        {...claim,target:'wrong'}, {...claim,goalMatch:undefined}]) {
        const { state } = turn(base,'15',quote,[bad]);
        assert.ok(activeRecords(state).every(r=>!r.motivation.lastOutcomeStatus));
    }
    const rival = { ...claim,id:long.id,goalMatch:{goal:longGoal,priorQuote:'搭档关系',...e} };
    const ambiguous = turn(base,'15',quote,[rival,claim]);
    assert.ok(ambiguous.result.diagnostics.some(r=>r.code==='ambiguous-desire-event'));
    assert.ok(activeRecords(ambiguous.state).every(r=>!r.motivation.lastOutcomeStatus));
});

test('放弃仅在当事角色确实决定放弃同一目标时生效；同名但已退役的目标有新的首证才重新建档', () => {
    const base = initial().state, [long, short] = activeRecords(base);
    function abandon(text, quote = text, subject = '长期搭档关系') {
        const e = ref('15',quote);
        return turn(base,'15',text,[{ id:long.id,goalMatch:{goal:longGoal,priorQuote:'搭档关系',...e},
            abandon:{goalQuote:subject,...e} }]);
    }
    for (const [text, quote] of [['卓棠整理了桌上的画具。'], ['卓棠没有放弃建立长期搭档关系。','放弃建立长期搭档关系'],
        ['如果卓棠放弃建立长期搭档关系，她会意外。'], ['卓棠暂时放弃建立长期搭档关系。'],
        ['卓棠咽下了那句话。'], ['卓棠决定放弃傍晚一起排练。']]) {
        assert.equal(activeRecords(abandon(text,quote).state)[0].lifecycle,'active',text);
    }
    const ended = abandon('卓棠明确决定放弃建立长期搭档关系。').state;
    assert.deepEqual(activeRecords(ended).map(r=>r.lifecycle),['abandoned','active']);
    const text = '卓棠有了新的打算，他又想试着建立长期搭档关系。';
    const again = turn(ended,'16',text,[{...scope,type:longGoal,...ref('16',text)}]).state;
    assert.equal(activeRecords(again).length,3);
    assert.deepEqual(activeRecords(again).slice(0,2).map(r=>r.id),[long.id,short.id]);
    assert.notEqual(activeRecords(again)[2].id,long.id);
});

test('开场同目标可直接续写；旧档原 ID 及行动引用保持，后续仅新目标使用新 ID', () => {
    const quote = '卓棠很在意他们能否长久相处，想为此多花一些时间。', e = ref('14',quote);
    const match = {openingGoal:longGoal,goalMatch:{goal:longGoal,...e},driveDelta:{direction:1,strength:20,...e}};
    const restored = turn(undefined,'14',quote,[match],[{...scope,type:longGoal,drive:40,basis:ref('13',history),still:e}]);
    assert.equal(activeRecords(restored.state).length,1);
    assert.ok(activeRecords(restored.state)[0].drive>40);
    const legacy = createDesire(characterId,{...scope,type:longGoal,quote:history});
    const old = { currentUserId,characters:{[characterId]:{desire:{desires:[legacy]}}} };
    const continued = turn(old,'14',quote,[{...match,openingGoal:undefined,id:legacy.id}]);
    assert.equal(activeRecords(continued.state)[0].id,legacy.id);
    assert.ok(activeRecords(continued.state)[0].drive>0);
    const hint = continued.frame.roles[0].unresolvedDesires[0];
    assert.equal(hint.anchorQuote,history);
});

test('当前目标与后续决定分别归属，独立想分手、持续陪伴以及完整时间条件均能收录', () => {
    const story = '我先攒满旅费，再决定要不要搬家。我其实一直渴望被家人接纳。这与搬家无关，我现在想分手。';
    const e = ref('11',story);
    const results = turn(undefined, '11', story, [
        {...scope,type:'攒满旅费再决定要不要搬家',...e,
            objective:{name:'攒满旅费',criterionQuote:'攒满旅费',afterwardQuote:'决定要不要搬家'}},
        {...scope,type:'被家人接纳',...e}, {...scope,type:'分手',...e},
    ]);
    assert.deepEqual(activeRecords(results.state).map(x=>x.type), ['攒满旅费','被家人接纳','分手']);
    assert.equal(results.state.characters[characterId].desire.desires[0].goalCriterion.afterwardQuote,'决定要不要搬家');
    const conditional = '本周六闭馆前亲自把最后一份有署名的申请原件交给管理员';
    const qualified = turn(undefined,'11',conditional,[{...scope,...ref('11',conditional),
        objective:{name:conditional,criterionQuote:conditional}}]);
    assert.equal(activeRecords(qualified.state)[0].type,conditional);
    for (const truncated of ['申请原件','亲自把最后一份有署名的申请原件交给管理员']) {
        const broken=turn(undefined,'11',conditional,[{...scope,...ref('11',conditional),
            objective:{name:truncated,criterionQuote:conditional}}]);
        assert.equal(activeRecords(broken.state).length,0);
    }
    const mistaken = turn(undefined,'11',story,[{...scope,...e,type:'攒满旅费再决定要不要搬家'}]);
    assert.equal(activeRecords(mistaken.state).length,0);
});

test('卓棠的协作值达到目标即可命名，后续换队在原文明确独立追求时另列', () => {
    const story = '他想把林禾的协作值提高到100%，等到那时再考虑换队。';
    const e = ref('11',story), name = '把林禾的协作值提高到100%';
    const objective = {name,criterionQuote:name,afterwardQuote:'再考虑换队'};
    const accepted = turn(undefined,'11',story,[{...scope,...e,objective},{...scope,...e,type:'换队'}]);
    assert.deepEqual(activeRecords(accepted.state).map(x=>x.type),[name]);
    const bad = turn(undefined,'11',story,[{...scope,...e,objective:{...objective,name:name+'再考虑换队'}}]);
    assert.equal(activeRecords(bad.state).length,0);
    const reason = turn(undefined,'11',story,[],undefined,{ inferredCandidates:[{...scope,rootId:'hope',...e,objective}] });
    assert.equal(reason.result.sections.desire.characters[0].inferredCandidates[0].type,name);
});

test('只在原锚同时证实旧名中的当前目标和旧计划时改名；保持 ID、数值和旧快照，拒绝挪用克制', () => {
    const name = '攒满旅费', after = '决定要不要搬家', oldName = name+'再'+after;
    const anchorQuote = '我只想攒满旅费，之后才能决定要不要搬家。';
    const r = {...createDesire(characterId,{...scope,type:oldName,quote:anchorQuote}),drive:74,urgency:90,frustration:23};
    const prior = {currentUserId,characters:{[characterId]:{desire:{desires:[r]}}}};
    const correction = {id:r.id,previousName:oldName,anchorQuote,
        objective:{name,criterionQuote:name,afterwardQuote:after}};
    const correct = turn(prior,'15','他走到门边。',[],undefined,{goalCorrections:[correction]});
    const [changed] = activeRecords(correct.state);
    assert.deepEqual([changed.id,changed.type,changed.drive,changed.urgency,changed.frustration],[r.id,name,74,90,23]);
    assert.equal(activeRecords(prior)[0].type,oldName);
    assert.equal(activeRecords(settleTurn(prior,structuredClone(correct.input)))[0].type,name);
    for (const damaged of [{...correction,anchorQuote:'我想搬家。'},
        {...correction,objective:{...correction.objective,name:after,criterionQuote:after,afterwardQuote:name}}]) {
        assert.equal(activeRecords(turn(prior,'15','天色暗了。',[],undefined,{goalCorrections:[damaged]}).state)[0].type,oldName);
    }
    const oldAction = {response:'restrained',lastActionEvidence:'old',lastAction:{quote:'他咽下了关于搬家的话。',messageRef:'old'}};
    const ambiguous = {currentUserId,characters:{[characterId]:{desire:{desires:[{...r,motivation:oldAction}]}}}};
    assert.equal(activeRecords(turn(ambiguous,'15','他走到门边。',[],undefined,{goalCorrections:[correction]}).state)[0].type,oldName);
});

test('旧档的 user、当前玩家姓名与有先行指代的她可核对；拟议新名不能越过目的子句或删去否定', () => {
    const oldName='提升林禾的协作值到100%然后请她当裁判', anchorQuote='1.提升user的协作值到100%然后请user当裁判';
    const baseRecord={...createDesire(characterId,{...scope,type:oldName,quote:anchorQuote}),drive:72};
    const prior={currentUserId,characters:{[characterId]:{desire:{desires:[baseRecord]}}}};
    const name='提升林禾的协作值到100%', objective={name,criterionQuote:'提升user的协作值到100%',afterwardQuote:'请user当裁判'};
    const correction={id:baseRecord.id,previousName:oldName,anchorQuote,objective};
    const fixed=turn(prior,'15','他倒了一杯茶。',[],undefined,{goalCorrections:[correction]});
    assert.equal(activeRecords(fixed.state)[0].type,name);
    assert.equal(activeRecords(fixed.state)[0].drive,72);
    for (const wrong of ['现在和林禾分手','提升目标后换队','去意大利旅行','提升江桐的协作值到100%']) {
        assert.equal(activeRecords(turn(undefined,'14',anchorQuote,[{...scope,...ref('14',anchorQuote),
            objective:{...objective,name:wrong}}]).state).length,0,wrong);
    }
    const denied='我并不想分手。';
    for (const short of ['我并不想分手。','想分手','分手']) {
        const rejected=turn(undefined,'14',denied,[{...scope,...ref('14',short),objective:{name:'分手',criterionQuote:'分手'}}]);
        assert.equal(activeRecords(rejected.state).length,0,short);
    }
    const present='我现在确实想分手。';
    assert.equal(activeRecords(turn(undefined,'14',present,[{...scope,...ref('14',present),
        objective:{name:'分手',criterionQuote:'想分手'}}]).state)[0].type,'分手');
});

test('同句误填两个字段只恢复经过完整标题核对的原文，保留否定、限定与后续决定边界', () => {
    function assess(source,name,legacy) {
        const record={...scope,...ref('11',source),objective:{name,criterionQuote:source,afterwardQuote:source},...(legacy && {type:legacy})};
        return activeRecords(turn(undefined,'11',source,[record]).state);
    }
    const source='1.把user的备用电池充到100%然后决定是否送修';
    const [recovered]=assess(source,'把林禾的备用电池充满到100%');
    assert.equal(recovered.type,'把林禾的备用电池充到100%');
    assert.deepEqual(recovered.goalCriterion,{quote:'把user的备用电池充到100%',afterwardQuote:'决定是否送修'});
    assert.equal(recovered.anchorQuote,source);
    const plain='我想核实录取名单，然后决定要不要申请复查。';
    assert.equal(assess(plain,'决定要不要复查','核实录取名单')[0].type,'核实录取名单');
    for (const [body,title] of [[source,'把林禾的备用电池换到100%'],[source,'把别人的备用电池充到100%'],
        [source,'充到100%'],[source,'决定是否送修'],[source.replace('100%','80%'),'把林禾的备用电池充满到80%'],
        ['我不想核实录取名单，然后决定是否申请复查。','核实录取名单'],
        ['核实名单然后盖章然后存档','核实名单']]) assert.equal(assess(body,title).length,0,body+' / '+title);
});
