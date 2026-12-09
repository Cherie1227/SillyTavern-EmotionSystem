import assert from 'node:assert/strict';
import test from 'node:test';
import { filterJudgeText } from '../src/input/filter.js';
import { readAuthorStatus } from '../src/judge/author-status.js';
import { buildJudgeTurn } from '../src/platform/judge-turn.js';
import { createRoleSwitch } from '../src/domain/roles/index.js';
import { settleTurn } from '../src/domain/turn.js';
import { parseJudgeResponse } from '../src/judge/response.js';
import { createChatArchive } from '../src/platform/chat-archive.js';
import { authorEntriesForTurn } from '../src/settings.js';
import { buildTurnInjection } from '../src/domain/injection/index.js';
import { authorStagesBefore, bootstrapAuthorStatuses, prepareTurnAuthorStatuses } from '../src/platform/bootstrap-author.js';
import { buildJudgeRequest } from '../src/judge/request.js';
import { reduceAuthorRelationshipTurn } from '../src/domain/author-relationship.js';

const characterId = 'actor';
const player = 'persona:current';
const classes = { heading: 'author-status', title: 'author-title', label: 'author-label', value: 'author-value' };
const cell = (key, value) => `<div><span class="${classes.label}">${key}</span><span class="${classes.value}">${value}</span></div>`;
const panel = (title, cells) => `<details class="${classes.heading}"><summary class="${classes.title}">${title}</summary>${cells.join('')}</details>`;
const stage = '【阶段三：拉扯】（保持阶段三｜累积真实相处进度：第4天/30天）';
const played = panel('小程的进度', [cell('当前阶段', stage), cell('攻略值', '27%'), cell('资源值', '99')]);
const data = `正文有一处说攻略值99%。${played}${panel('表演标题', [cell('攻略值', '0%')])}`;
const source = {
    characterId, stages: ['陌生', '裂缝', '拉扯', '倒退', '真爱'],
    templates: [{ sourceId: 'card/status', text: panel('{{user}}的进度',
        [cell('当前阶段', '[填写阶段]'), cell('攻略值', '[累计数值]%'), cell('资源值', '[资源]')]),
        fields: [{ key: '当前阶段', kind: 'stage' }, { key: '攻略值', kind: 'number' }] }],
};
const current = text => ({ messageRef: 'm', speakerId: characterId, isUser: false, text });
const frame = {
    currentUserId: player, currentUserName: '小程', roles: [{ characterId, name: '小叶' }],
    current: [current(filterJudgeText(data).text)],
};
const read = (activeText, overrides = {}, sources = [source]) => readAuthorStatus({
    ...frame, current: [current(filterJudgeText(activeText).text)], ...overrides,
}, { sources, activeText });

test('作者阶段和登记读数只能作为作者状态，真实反应仍能单独计分', () => {
    const plain = '当前关系阶段：拉扯。';
    const narrative = '小叶看见列车取消，有些担心赶不上与小程的约定。';
    const markup = plain + '\n' + narrative + '\n' + played;
    const text = filterJudgeText(markup).text;
    const input = { ...frame, roles: [{ ...frame.roles[0], modules: ['emotion', 'relationship'] }],
        current: [{ messageRef:'u', speakerId:player, isUser:true, text:plain }, current(text)],
        ledgerEntries: [{ characterId, targetId: player, key:'当前关系阶段', kind:'stage', stages:[{ name:'拉扯' }] }] };
    const [author] = readAuthorStatus(input, { sources:[source], activeText:markup });
    const reading = author.readings.find(row => row.key === '攻略值');
    const stimulus = (quote, factQuote) => ({ rootId:'anxiety',
        stimulus: [{ sourceId:quote, strength:40, messageRef:'m', quote, factQuote }] });
    const response = {
        emotion: { characters:[{ characterId, roots:[stimulus(plain), stimulus(reading.quote),
            stimulus(plain + '\n' + narrative, narrative)] }] },
        external: { ledgerReadings:[{ characterId, messageRef:'u', key:'当前关系阶段', stageName:'拉扯', quote:plain }] },
    };
    const result = parseJudgeResponse(JSON.stringify(response), { ...input, authorReadouts:author.readings });
    const roots = result.sections.emotion.characters[0].roots;
    assert.deepEqual(roots.flatMap(row => row.stimulus.map(value => value.factQuote)), [narrative]);
    assert.equal(result.diagnostics.filter(row => row.code === 'author-readout-is-not-an-observation').length, 2);
    assert.equal(result.sections.external.ledgerReadings[0].stageName, '拉扯');
});

test('建档恢复最后一个可证的作者值，保持历史出处；当前相同或冲突的格子不会重复映射', () => {
    const reply = { mes: '小叶走向车站，查看电子屏上的到站时间。' };
    const context = { chat: [{ mes: played.replace('27%', '11%') }, { mes: played }, reply] };
    const history = context.chat.slice(0, 2).map((row, messageIndex) => ({ ...current(filterJudgeText(row.mes).text),
        messageRef: 'h' + messageIndex, messageIndex }));
    const live = html => ({ frame: { ...frame, roles: [{ ...frame.roles[0], modules: ['relationship'] }],
        current: [{ ...current(filterJudgeText(html).text), messageIndex: 2 }], bootstrapCoverage: { floors: [0,1], cutoff: 2 } }, authorMarkup: html });
    const opts = { sources: [source], enabled: true, history, resolveMessageId: (_, i) => 'h' + i };
    const output = (html, config = opts) => bootstrapAuthorStatuses(context, live(html), config).get(characterId);
    const recovered = output(reply.mes);
    const prior = recovered.author.readings.find(row => row.key === '攻略值');
    assert.deepEqual([prior.rawText, prior.origin, prior.messageRef, prior.messageIndex], ['27%', 'history', 'h1', 1]);
    const wrongPlayer = history.map(row => ({ ...row, relationshipEligible: false }));
    assert.equal(output(reply.mes, { ...opts, history: wrongPlayer, previousStatuses: [{characterId,...recovered}] }), undefined);
    const args = { characterId, currentUserId: player, turnId: 't1', current: live(reply.mes).frame.current,
        bootstrapCoverage: { floors: [0,1], cutoff: 2 }, authorBaseline: recovered.authorBaseline,
        ledgerEntries: [{ characterId, targetId: player, key: '攻略值', kind: 'number', range: [0,100], mapsTo: 'liking' }] };
    const seeded = reduceAuthorRelationshipTurn(undefined, args);
    assert.equal(seeded.state.entries[0].value, 27);
    assert.equal(seeded.fields.liking, -46);
    assert.equal(seeded.changes.length, 0);
    assert.deepEqual(reduceAuthorRelationshipTurn(seeded.state,args).state,seeded.state);
    assert.equal(reduceAuthorRelationshipTurn(undefined, { ...args, bootstrapCoverage: { floors: [], cutoff: 2 } }).state.entries.length, 0);
    const forged = recovered.authorBaseline.map(row => row.key === '攻略值' ? { ...row, rawText: '36%' } : row);
    assert.equal(reduceAuthorRelationshipTurn(undefined, { ...args, authorBaseline: forged }).state.entries.length, 0);
    const now = output(played.replace('27%', '31%'));
    assert.equal(now.author.readings.find(row => row.key === '攻略值').rawText, '31%');
    assert.equal(now.authorBaseline, undefined);
    const invalid = output(panel('小程的进度', [cell('攻略值','27%'),cell('攻略值','31%')]));
    assert.ok(!invalid.author.readings.some(row => row.key === '攻略值'));
    const stale = output(reply.mes, { ...opts, resolveMessageId: () => 'other' });
    assert.equal(stale, undefined);
    const excluded = output(reply.mes, { ...opts, preprocessRules: [{ mode: 'exclude', format: 'tag', pattern: 'details' }] });
    assert.equal(excluded, undefined);
    context.chat[1].is_hidden = true;
    assert.equal(output(reply.mes).author.readings.find(row => row.key === '攻略值').rawText, '11%');
    context.chat[0].is_hidden = true;
    assert.equal(output(reply.mes), undefined);
});

test('普通下一楼只继承同一玩家和同一作者规则的上楼快照，不重放历史读数', () => {
    const owner = { ...frame.roles[0], modules: ['relationship'] };
    const makeTurn = (activeText, i, overrides = {}) => ({ frame: { ...frame, roles: [owner],
        current: [{ ...current(filterJudgeText(activeText).text), messageRef: 'm'+i, messageIndex: i }], ...overrides }, authorMarkup: activeText });
    const options = { sources:[source],enabled:true };
    const first = bootstrapAuthorStatuses({chat:[]},makeTurn(played,0),options).get(characterId);
    const previousStatuses = [{characterId,...first}];
    const second = makeTurn('他在门外等候。',2);
    const carry = opts => bootstrapAuthorStatuses({chat:[]},second,{...options,previousStatuses,...opts}).get(characterId);
    assert.equal(carry({}).author.readings.find(row => row.key === '攻略值').rawText,'27%');
    assert.equal(carry({}).authorBaseline,undefined);
    const stagesBefore = authorStagesBefore(second.frame, [source], previousStatuses, {});
    assert.deepEqual(stagesBefore.map(row=>[row.stageName,row.messageIndex]), [['拉扯',0]]);
    assert.deepEqual(authorStagesBefore(second.frame, [{ ...source, stages:['新作者规则'] }], previousStatuses, {}), []);
    const request = buildJudgeRequest({ ...second.frame, authorStagesBefore:[...stagesBefore,
        { ...stagesBefore[0], targetId:'other' }] });
    assert.deepEqual(JSON.parse(request.at(-3).content).authorStagesBefore, stagesBefore);
    assert.equal(carry({enabled:false}),undefined);
    assert.equal(carry({sources:[{...source,stages:['其他规则']}]}),undefined);
    assert.equal(carry({preprocessRules:[{mode:'exclude',format:'tag',pattern:'details'}]}),undefined);
    second.frame.currentUserId = 'other';
    assert.equal(carry({}),undefined);
    assert.deepEqual(authorStagesBefore(second.frame, [source], previousStatuses, {}), []);
});

test('D8 real turn input carries a verified author cell through settlement without requiring a model to repeat it（R-X-12）', () => {
    const role = { ...createRoleSwitch({ characterId, role: 'char' }).characterSwitch, characterName: '小叶' };
    const entry = { characterId, targetId: player, key: '攻略值', kind: 'number', range: [0, 100], mapsTo: 'liking' };
    const assess = (options = {}) => {
        const turn = buildJudgeTurn({
            chat: [{ is_user: false, name: '小叶', original_avatar: characterId,
                mes: (options.preface ?? '') + '小叶独自回到书店，站在窗前整理起当天采购的各种书籍和物品。' + (options.board ?? data) }],
            currentUserId: player, currentUserName: '小程', roles: [role], includeAuthorMarkup: true,
            preprocessRules: options.exclude ? [{ mode: 'exclude', format: 'tag', pattern: 'details' }] : [],
        });
        assert.equal(turn.ok, true);
        const frame = { ...turn.frame, ledgerEntries: options.entries ?? [entry] };
        const [author] = readAuthorStatus(frame, { sources: [source], activeText: turn.authorMarkup });
        const sections = options.sections?.(frame, author) ?? {};
        return settleTurn(undefined, { frame, timing: turn.timing, sections,
            relationshipStatuses: [{ characterId, author, authorEnabled: true }] });
    };
    const base = assess();
    assert.equal(base.characters[characterId].authorRelationship.state.entries[0].value, 27);
    assert.equal(base.characters[characterId].relationship.fields.liking, -46);
    const independent = assess({ entries: [{ ...entry, mapsTo: undefined }] });
    assert.equal(independent.characters[characterId].authorRelationship.state.entries[0].value, 27);
    assert.deepEqual(Object.values(independent.characters[characterId].relationship.fields), [0, 0, 0, 0, 0, 0]);
    assert.equal(independent.characters[characterId].relationship.stage, null);
    assert.deepEqual(independent.characters[characterId].relationship.changes, []);
    const excluded = assess({ exclude: true });
    assert.deepEqual(excluded.characters[characterId].authorRelationship.state.entries, []);
    assert.equal(excluded.characters[characterId].relationship.fields.liking, 0);
    assert.ok(excluded.characters[characterId].relationship.unobservedFields.includes('liking'));
    const alsoModel = assess({ sections(frame, author) {
        const repeated = author.readings.find(r => r.key === entry.key);
        return { external: { ledgerReadings: [{ ...repeated, characterId }] } };
    } });
    assert.deepEqual(alsoModel.characters[characterId].authorRelationship, base.characters[characterId].authorRelationship);
    const conflict = assess({ preface: '小叶的攻略值：51%\n', board: panel('小程的进度', [cell('攻略值', '27%')]), sections(frame) {
        const reading = { characterId, key: entry.key, rawText: '51%', quote: '小叶的攻略值：51%', messageRef: frame.current.at(-1).messageRef };
        const parsed = parseJudgeResponse(JSON.stringify({ external: { ledgerReadings: [reading] } }), frame);
        assert.equal(parsed.sections.external.ledgerReadings.length, 1, JSON.stringify([frame.current.at(-1).text, parsed.diagnostics]));
        return parsed.sections;
    } });
    assert.ok(conflict.diagnostics.some(row => row.code === 'conflicting-author-readings'));
    assert.deepEqual(conflict.characters[characterId].authorRelationship.state.entries, []);
});

test('自动接管保留 760/1000，停止通用好感计分并按作者阶段注入', () => {
    const metric = '潮痕衡量小叶对小程由衷的喜爱，作者刻度为 0 至 1000，开场潮痕为 75。';
    const materials = [{id:'rule',title:'关系规则',text:'关系阶段依次为纸船、过渡、星港。'}, {id:'score',title:'',text:metric}];
    const authorPlan = {i:0, plan:{scopeQuote:'关系规则',orderQuote:materials[0].text,names:['纸船','过渡','星港'],reason:'作者定义的顺序。'}};
    const authorMetric = {i:1,metrics:[{key:'潮痕',field:'liking',definitionQuote:metric,meaningQuote:'小叶对小程由衷的喜爱',
        reason:'原文明确度量好感。',range:{min:0,max:1000,quote:'0 至 1000'},initial:{rawText:'75',quote:'开场潮痕为 75'}}]};
    const assess = (prior, markup, messageIndex, proposed = []) => {
        const text = filterJudgeText(markup).text;
        const authorityFrame = {...frame,authorScale:true,bootstrapVersion:1,relationshipInputVersion:2,roles:[{...frame.roles[0],modules:['relationship']}],
            current:[{...current(text),messageIndex,messageRef:'m' + messageIndex}]};
        const decision = prepareTurnAuthorStatuses({}, {frame:authorityFrame,authorMarkup:markup},
            [{characterId,materials}],true,{collectReview:true});
        const statuses = decision.finish([{characterId,complete:true,rows:[authorPlan,authorMetric],readouts:proposed}],[characterId]);
        return settleTurn(prior,{frame:authorityFrame,relationshipStatuses:statuses,sections:{relationship:{characters:[{
            characterId,targetId:player, baselines:[{field:'liking',value:40,source:'current',quote:'不能当作者读数'}],effects:[],
        }]}}});
    };
    const initial = assess(undefined,'小叶把借来的几本书放回窗旁架子，又低头核对从图书馆带回来的旧信。',0);
    assert.equal(initial.characters[characterId].relationship.fields.liking,75);
    const status = '小叶【航向:过渡】\n小叶 潮痕760/1000';
    const next = assess(initial,status,1,[
        {key:'航向',kind:'stage',rawText:'过渡',quote:'小叶【航向:过渡】',reason:'当前阶段。'},
        {key:'潮痕',kind:'number',rawText:'760/1000',quote:'小叶 潮痕760/1000',reason:'本楼原值。'},
    ]);
    const actor = next.characters[characterId];
    assert.equal(actor.relationship.fields.liking,760);
    assert.equal(actor.authorRelationship.state.entries[0].denominator,1000);
    assert.equal(actor.relationshipPresentation.author.stageName,'过渡');
    assert.ok(!actor.relationshipState.entries.some(row=>row.field==='liking'));
    const injection = buildTurnInjection({characters:next.characters,currentUserId:player,currentUserName:'小程',current:[],
        roles:[{characterId,role:'char',characterName:'小叶',modules:{relation:{inject:true}}}]});
    assert.ok(injection.xml.includes('过渡'));
    assert.ok(!injection.xml.includes('760'));
    const later = {...frame,authorScale:true,bootstrapVersion:1,relationshipInputVersion:2,roles:[{...frame.roles[0],modules:['relationship']}],
        current:[{...current('小叶整理书架。'),messageRef:'m2',messageIndex:2}]};
    const statuses = prepareTurnAuthorStatuses({}, {frame:later,authorMarkup:later.current[0].text},
        [{characterId,unavailable:true}],true,{previousStatuses:[actor.relationshipPresentation]});
    const paused = settleTurn(next,{frame:later,relationshipStatuses:statuses}).characters[characterId];
    assert.equal(paused.relationship.fields.liking,760);
    assert.equal(paused.relationshipPresentation.author.stageName,'过渡');
    assert.deepEqual(paused.relationship.changes,[]);
});

test('从门槛前分支按本支读数回退，父分支重载按已锁阶段注入作者行为与关系（R-STOR-07、R-X-13、R-INJ-13、§10.7.6 第12项）', async () => {
    const stages = [{ name: '初识', from: 0, to: 29, behavior: '保持礼貌。' },
        { name: '托付', from: 30, to: 69, behavior: '主动关照。' }, { name: '亲近', from: 70, to: 100, behavior: '坦言心事。' }];
    const entry = { characterId, targetId: player, key: '攻略值', kind: 'number', mapsTo: 'liking', stages,
        stageMap: { 初识: 0, 托付: 2, 亲近: 4 }, stageFloorAfter: '托付' };
    const settings = { authorLedgerEnabled: true, authorGameInject: true, authorLedgerEntries: [entry] };
    const roles = [{ ...createRoleSwitch({ characterId, role: 'char' }).characterSwitch, characterName: '小叶' }];
    const currentUserId = player, currentUserName = '小程';
    let chat = { chatId: 'parent', characterId: 1, chat: [], chatMetadata: {} };
    const archive = createChatArchive({ getContext: () => chat, rulesVersion: 'authored-floor-test',
        reduce: settleTurn, save: async () => {}, hotLimit: 1 });
    async function commitReading(amount) {
        const mes = '小叶独自回到书店，站在窗前整理起当天采购的各种书籍和物品。'
            + panel('小程的进度', [cell('攻略值', amount + '%')]);
        chat.chat.push({ is_user: false, name: '小叶', original_avatar: characterId, mes });
        const view = await archive.open({ currentUserId });
        const turn = buildJudgeTurn({ chat: chat.chat, roles, currentUserId, currentUserName, includeAuthorMarkup: true });
        assert.ok(turn.ok);
        const frame = { ...turn.frame, ledgerEntries: authorEntriesForTurn(settings, [characterId], player) };
        const [author] = readAuthorStatus(frame, { sources: [source], activeText: turn.authorMarkup });
        const input = { frame, timing: turn.timing, relationshipStatuses: [{ characterId, author, authorEnabled: true }] };
        const present = state => buildTurnInjection({ characters: state.characters, roles, currentUserId,
            currentUserName, settings, current: frame.current });
        await archive.commit(view, { input, present });
        return (await archive.open({ currentUserId })).state;
    }
    await commitReading(12);
    await commitReading(91);
    const parentResult = await commitReading(11);
    const row = state => state.characters[characterId].authorRelationship.state.entries[0];
    assert.equal(row(parentResult).value, 11);
    assert.match(parentResult.injection, /<ledger key="攻略值" stage="托付"><behavior>主动关照。/u);
    assert.match(parentResult.injection, /field="liking" level="托付"/u);
    const parent = chat;
    chat = { ...structuredClone(parent), chatId: 'child' };
    chat.chat.length = 1;
    assert.equal(row((await archive.sync({ currentUserId })).state).stageName, '初识');
    const child = await commitReading(11);
    assert.equal(row(child).value, 11);
    assert.match(child.injection, /<ledger key="攻略值" stage="初识"><behavior>保持礼貌。/u);
    assert.match(child.injection, /field="liking" level="初识"/u);
    chat = parent;
    assert.deepEqual((await archive.open({ currentUserId })).state, parentResult);
});

test('reads current stage, author score and labeled progress from the registered markup（R-X-12）', () => {
    const [status] = read(data);
    assert.deepEqual([status.characterId, status.stageName, status.stageNumber], [characterId, '拉扯', 3]);
    assert.deepEqual(status.readings.map(({ key, rawText, stageName }) => [key, rawText ?? stageName]), [
        ['当前阶段', '拉扯'], ['累积真实相处进度', '第4天/30天'], ['攻略值', '27%'],
    ]);
    for (const item of status.readings) {
        assert.ok(frame.current[0].text.includes(item.quote));
        assert.equal(item.sourceId, 'card/status');
        assert.equal(item.messageRef, 'm');
        assert.match(item.evidenceId, /^[a-f\d]{64}$/u);
    }
});

test('only the active authorized role can supply a status panel for this persona（R-X-12）', () => {
    assert.deepEqual(read(data, { currentUserName: '另一位玩家' }), []);
    assert.deepEqual(read(data, { roles: [] }), []);
    assert.deepEqual(read(data, { current: [{ ...frame.current[0], speakerId: 'other' }] }), []);
    assert.deepEqual(read(data, { current: [{ ...frame.current[0], isUser: true }] }), []);
    assert.deepEqual(read(data, {}, [{ ...source, characterId: 'other' }]), []);
    assert.deepEqual(readAuthorStatus(frame, { activeText: data }), []);
    assert.deepEqual(readAuthorStatus(frame, { sources: [source], activeText: frame.current[0].text }), []);
});

test('filtered-out boards, template examples and lookalike panel headings cannot produce author readings（R-X-12）', () => {
    const filtered = filterJudgeText(data, { preprocessRules: [{ mode: 'exclude', format: 'tag', pattern: 'details' }] });
    assert.deepEqual(readAuthorStatus({ ...frame, current: [current(filtered.text)] }, {
        sources: [source], activeText: filtered.text + '\n攻略值 27%',
    }), []);
    assert.deepEqual(read(panel('小程的进度', [cell('当前阶段', '[填写阶段]'), cell('攻略值', '[累计数值]%')])), []);
    assert.deepEqual(read(played.replace('小程的进度', '另一条关系')), []);
    assert.deepEqual(read(played.replaceAll(classes.heading, 'unregistered')), []);
});

test('a status template reproduced inside a quoted or example block is not a live author readout（R-X-12）', () => {
    const fence = '\`\`\`';
    for (const markup of [
        '<blockquote><blockquote>玩家引用</blockquote>' + played + '</blockquote>',
        '<pre><code>' + played + '</code></pre>',
        '> ' + played,
        fence + 'html\n' + played + '\n' + fence,
    ]) assert.deepEqual(read(markup), []);
    assert.equal(read(fence + 'html\n示例\n' + fence + '\n' + data)[0].stageName, '拉扯');
});

test('an ambiguous field or mismatched stage does not suppress an independent verified field（R-X-12）', () => {
    const repeated = panel('小程的进度', [cell('当前阶段', stage), cell('攻略值', '27%'), cell('攻略值', '63%')]);
    const [ambiguous] = read(repeated);
    assert.equal(ambiguous.stageName, '拉扯');
    assert.ok(!ambiguous.readings.some(row => row.key === '攻略值'));
    const [badStage] = read(played.replace('阶段三：拉扯', '阶段二：拉扯'));
    assert.equal(badStage.stageName, undefined);
    assert.deepEqual(badStage.readings.map(row => row.rawText), ['27%']);
    assert.deepEqual(read(played + played), []);
});
