import assert from 'node:assert/strict';
import test from 'node:test';
import { reduceDesireTurn } from '../../src/domain/desire/index.js';
import { desirePresentation } from '../../src/domain/desire/values.js';
import { reducePersonalityTurn } from '../../src/domain/personality/index.js';
import { buildTurnInjection } from '../../src/domain/injection/index.js';
import { containsNumber, lengthOf } from '../../src/domain/injection/xml.js';
import { createRoleSwitch } from '../../src/domain/roles/index.js';
import { absMinutes } from '../../src/domain/time/index.js';
import { publishTurnInjection } from '../../src/platform/injection.js';

const actor = 'xu.png';
const user = 'persona:lin.png';
const name = '许秋';
const storyMinute = absMinutes({ year: 2026, month: 3, day: 14, hour: 21, minute: 35 });
const role = (characterId = actor, characterName = name, kind = 'char') => ({
    ...createRoleSwitch({ characterId, role: kind }).characterSwitch, characterName,
});
const args = { roles: [role()], currentUserId: user, currentUserName: '林澄', storyMinute,
    current: [{ messageRef: 'm', speakerId: actor, text: '许秋放下了工具。' }] };
const roots = { anxiety: { rootId: 'anxiety', value: 45, sources: [{ value: 45, resolved: false,
    quote: '他听见门外响动。', evidenceId: 'e', messageRef: 'm' }] } };
const character = { characterId: actor, emotion: { roots },
    realtime: { pad: { p: -20, a: 19.9, d: 20 }, load: { stress: 10, fatigue: 55 }, motion: 40 },
    loadChanges: { stress: 2 }, relationship: { targetId: user, fields: { attachment: 50, trust: 29, resentment: 0 } } };
const count = (xml, tag) => [...xml.matchAll(new RegExp('<' + tag + '(?: |>|/>)', 'gu'))].length;
const subtree = (xml, tag) => new RegExp('<' + tag + '(?: [^>]*)?>[\\s\\S]*?</' + tag + '>', 'u').exec(xml)?.[0] ?? '';
const assemble = (changed = {}) => buildTurnInjection({ ...args, characters: [character], ...changed });

test('T-INJ-01/09/15/26/34/35/52 time, module toggles, per-role permission and exact PAD/load gates（R-INJ-01、R-INJ-24、R-INJ-25、R-EMO-11）', () => {
    const { xml } = assemble();
    assert.match(xml, /^<emotion_system><how_to_read>/u);
    assert.match(xml, /<current_time>2026年3月14日 21:35<\/current_time>/u);
    assert.match(xml, /<mood p="偏低" d="中等"\/>/u);
    assert.match(xml, /<load stress="背景" fatigue="中等"\/>/u);
    assert.match(xml, /<relationship target="林澄" field="attachment" level="有依恋"\/>/u);
    assert.doesNotMatch(xml, /[< ](?:motion|heartRate)|field="resentment"| a="/u);
    assert.equal(containsNumber(xml.replace(subtree(xml, 'current_time'), '')), false);
    assert.match(xml, /<\/decision_guide><\/emotion_system>$/u);
    for (let mask = 0; mask < 16; mask++) {
        const settings = Object.fromEntries(['injectEmotion', 'injectDesire', 'injectRelationship', 'injectPersonality']
            .map((key, i) => [key, Boolean(mask & (1 << i))]));
        const other = assemble({ settings: { ...settings, injectBodyState: false } }).xml;
        for (const [flag, tag] of [['injectEmotion', 'read_emotion'], ['injectDesire', 'read_desire'],
            ['injectRelationship', 'read_relationship'], ['injectPersonality', 'read_personality']]) {
            assert.equal(count(other, tag), Number(settings[flag]));
        }
        assert.equal(count(other, 'emotions'), Number(settings.injectEmotion));
        assert.equal(count(other, 'relationship'), 2 * Number(settings.injectRelationship));
        assert.equal(count(other, 'mood') + count(other, 'load'), 0);
    }
    const off = role();
    off.modules.state.inject = false;
    assert.equal(count(assemble({ roles: [off] }).xml, 'load'), 0);
    assert.equal(count(assemble({ settings: { characterModuleOverrides: { [actor]: { injectEmotion: false } } } }).xml, 'emotions'), 0);
    assert.equal(count(assemble({ storyMinute: null }).xml, 'current_time'), 1);
    assert.match(assemble({ storyMinute: null }).xml, /<current_time>时间未知/u);
});

test('T-INJ-04/05/06/13 escaped character attributes and source text, wrong relationship address excluded（R-REL-01、T-INJ-04/05/06 XML 转义与空字段省略）', () => {
    const quote = '他看着<&"\uD800。';
    const verified = { ...roots.anxiety, sources: [{ evidenceId: 'q', quote, value: 45 }] };
    const { xml } = assemble({ roles: [role(actor, '秋<&"')], characters: [{ ...character,
        emotion: { roots: { anxiety: verified } }, relationship: { ...character.relationship, targetId: 'npc.png' } }] });
    assert.match(xml, /name="秋&lt;&amp;&quot;"/u);
    assert.match(xml, /<cause>他看着&lt;&amp;&quot;�。<\/cause>/u);
    assert.equal(count(xml, 'relationship'), 0);
    assert.doesNotMatch(xml, /=\x22\x22/u);
    const ownerMismatch = { ...character, relationship: { ...character.relationship, characterId: 'other' } };
    assert.equal(count(assemble({ characters: [ownerMismatch] }).xml, 'relationship'), 0);
});

function desireCharacter(windows) {
    return { characterId: actor,
        desire: { desires: windows.map(([id, , score]) => ({ id, type: id, lifecycle: 'active', drive: score, urgency: 5 })) },
        desireProjections: windows.map(([id, window, score]) => ({ id, window, rankScore: score, impulse: window === 'forced' ? 100 : 0 })) };
}

test('新版等待窗口按实际决定和已知结果注入，旧楼沿用原措辞', () => {
    const record = { id: 'ask', type: '确认预约', lifecycle: 'active', target: user, rootCategory: '求证',
        polarity: 0, drive: 90, urgency: 100, frustration: 0 };
    const cases = [
        [{ response: 'acted', lastActionEvidence: 'a' }, '已行动，局面变化可再选择'],
        [{ response: 'restrained', lastActionEvidence: 'a' }, '已克制，等待新机会'],
        [{ response: 'deferred', lastActionEvidence: 'a' }, '已暂缓，等待新机会'],
        [{ response: 'deferred', lastActionEvidence: 'a', lastAction: { quote: '下午再去。', messageRef: 'm', dueMinute: 540 } },
            '已暂缓，等待约定时点'],
        [{ response: 'unmet', lastActionEvidence: 'a', lastOutcomeEvidence: 'out', lastOutcomeStatus: 'unknown' }, '等待新机会'],
        [{ response: 'acted', lastOutcomeStatus: 'success', lastOutcomeScope: 'step' }, '这一步已完成，等待新机会'],
        [{ response: 'restrained', lastActionEvidence: 'a', lastOutcomeStatus: 'failure', decisionRefused: true }, '本次机会已关闭'],
        [{ response: 'acted', lastOutcomeStatus: 'success' }, '本次目标已达成'],
    ];
    for (const [motivation, label] of cases) {
        const observed = reduceDesireTurn({ desires: [{ ...record, motivation }] }, { characterId: actor, currentUserId: user,
            desireTimingVersion: 1, deltaMinutes: 0, current: [{ messageRef: 'n', speakerId: actor, text: '他放下了书。' }] });
        const [projection] = observed.projections;
        assert.equal(projection.window, 'waiting');
        const render = p => assemble({ characters: [{ characterId: actor, desire: observed.state, desireProjections: [p] }] });
        const { xml, forcedDesires } = render(projection);
        assert.ok(xml.includes('window="' + label + '"'), xml);
        assert.deepEqual(forcedDesires, []);
        assert.doesNotMatch(xml, /must="true"/u);
        const stored = JSON.parse(JSON.stringify(desirePresentation(observed.state.desires[0], projection)));
        assert.equal(render(stored).xml, xml);
        const { desireTimingVersion, ...legacy } = projection;
        assert.equal(desireTimingVersion, 1);
        const oldXml = render(legacy).xml;
        assert.ok(oldXml.includes('window="已行动，局面变化可再选择"'));
        const oldStored = JSON.parse(JSON.stringify(desirePresentation(observed.state.desires[0], legacy)));
        assert.equal(render(oldStored).xml, oldXml);
    }
});

test('重开旧档不会把未拆清的后续选择变成行动提示，明确的决定类欲望可以照常注入', () => {
    const old = desireCharacter([['攒够旅费然后决定要不要辞职','forced',100],['向主管递交辞呈','forced',100]]);
    const state = structuredClone(old);
    const first = assemble({characters:[state]});
    assert.doesNotMatch(first.xml,/攒够旅费/u);
    assert.match(first.xml,/向主管递交辞呈/u);
    assert.deepEqual(state,old);
    assert.deepEqual(first.forcedDesires.map(row=>row.desireId),['向主管递交辞呈']);
    const reopened = assemble({characters:[JSON.parse(JSON.stringify(state))]});
    assert.deepEqual(reopened,first);
});

test('only settled personality differences enter the prompt, until they return to baseline（§11.3 人格显著偏离基线的用户裁定）', () => {
    const code = '50';
    let settled;
    const read = state => assemble({ characters: [{ characterId: actor, personality: state }] }).xml;
    for (let i = 0; i <= 6; i++) {
        settled = reducePersonalityTurn(settled?.state, { characterId: actor, turnId: 't' + i, storyMinute: i * 480,
            deltaMinutes: i ? 480 : null, consumedKeys: settled?.consumedKeys,
            anchors: i ? [] : [{ code, level: 0, stability: 'local', baselineSource: 'card', evidenceId: 'card', quote: '平时神色自若。' }],
            observations: [{ code, direction: i === 0 || i >= 5 ? -1 : 0, sourceType: 'present', sourceTag: 'nonUser',
                contextId: i > 0 && i < 5 ? '另一件事' : '初始场景', messageRef: 'm' + i, evidenceId: 'e' + i, quote: '他收住了笑意。' }] });
        if (i < 6) assert.equal(count(read(settled.state), 'trait'), 0);
    }
    assert.match(read(settled.state), /<personality><trait name="情绪外显" level="较平常更弱"\/><\/personality>/u);
    assert.equal(count(read({ facets: { [code]: { ...settled.state.facets[code], current: 50 } } }), 'trait'), 0);
    const facets = Object.fromEntries([['13', -3], ['17', .1], ['21', 4], ['22', .01], ['54', 5], ['55', 5]]
        .map(([id, offset]) => [id, { current: 50 + offset, baseline: 50 }]));
    assert.equal(count(read({ facets }), 'trait'), 3);
    assert.match(read({ facets }), /报复倾向" level="较平常更强/u);
    assert.match(read({ facets }), /条理" level="较平常更强/u);
    assert.doesNotMatch(read({ facets }), /求知|感受启动时延|从启动到峰值/u);
    const only = [{ characterId: actor, personality: { facets } }];
    assert.equal(count(assemble({ characters: only, settings: { injectPersonality: false } }).xml, 'trait'), 0);
    const noPersonality = role();
    noPersonality.modules.personality.inject = false;
    assert.equal(count(assemble({ characters: only, roles: [noPersonality] }).xml, 'trait'), 0);
});

test('full desire waits after a decision until a verified player opportunity, preserving last action（R-ACT-03、R-ACT-10）', () => {
    const quote = '他当面问过了。';
    const opportunity = '你现在可以问我了。';
    const prior = { id: 'seek', type: '求证', rootCategory: '求证', polarity: 0, target: user,
        drive: 90, urgency: 100, frustration: 10, lifecycle: 'active',
        motivation: { response: 'acted', lastActionEvidence: 'decision', lastAction: { messageRef: 'old', quote } } };
    const frame = { characterId: actor, currentUserId: user, deltaMinutes: 0,
        current: [{ messageRef: 'u', speakerId: user, isUser: true, text: opportunity }] };
    const render = d => assemble({ characters: [{ characterId: actor, desire: d.state, desireProjections: d.projections }] });
    const event = { messageRef: 'u', quote: opportunity, evidenceId: 'reply', kind: 'opportunityChange',
        before: 'blocked', after: 'available' };
    const noReply = reduceDesireTurn({ desires: [prior] }, frame);
    const invalid = reduceDesireTurn(noReply.state, { ...frame, current: [{ ...frame.current[0], isUser: false }],
        desires: [{ id: prior.id, replySignal: event }] });
    for (const d of [noReply, invalid]) {
        assert.equal(d.projections[0].window, 'waiting');
        assert.equal(render(d).forcedDesires.length, 0);
        assert.match(render(d).xml, /<desire[^>]+intensity="满值"[^>]+><target>/u);
        assert.doesNotMatch(render(d).xml, /must="true"/u);
    }
    const verified = reduceDesireTurn(invalid.state, { ...frame, desires: [{ id: prior.id, replySignal: event }] });
    assert.equal(verified.projections[0].window, 'forced');
    assert.deepEqual(render(verified).forcedDesires, [{ characterId: actor, desireId: prior.id }]);
    assert.match(render(verified).xml, /must="true".*<last_action>他当面问过了。/u);
});

test('an accepted last action survives a saved turn and renders without re-reading the old floor（R-INJ-03、R-ACT-11）', () => {
    const prior = { id: 'verify', type: '求证', rootCategory: '求证', polarity: 0, target: user,
        drive: 75, urgency: 70, frustration: 0, lifecycle: 'active', motivation: { response: 'none' } };
    const quote = '他终于当面问了她。';
    const observed = reduceDesireTurn({ desires: [prior] }, { characterId: actor, currentUserId: user,
        current: [{ messageRef: 'm', speakerId: actor, text: quote }], deltaMinutes: 0,
        desires: [{ id: prior.id, response: 'acted', responseStrength: 50,
            responseEvidence: { evidenceId: 'action', messageRef: 'm', quote } }] });
    const next = reduceDesireTurn(JSON.parse(JSON.stringify(observed.state)), { characterId: actor, currentUserId: user,
        current: [{ messageRef: 'n', speakerId: actor, text: '过了一会儿。' }], deltaMinutes: 0 });
    const result = assemble({ characters: [{ characterId: actor, desire: next.state, desireProjections: next.projections }] });
    assert.match(result.xml, /<last_action>他终于当面问了她。<\/last_action>/u);
    const rejected = reduceDesireTurn({ desires: [prior] }, { characterId: actor, current: [], deltaMinutes: 0,
        desires: [{ id: prior.id, response: 'acted', responseStrength: 50,
            responseEvidence: { evidenceId: 'forged', messageRef: 'elsewhere', quote } }] });
    assert.equal(rejected.state.desires[0].motivation.lastAction, undefined);
});

test('T-INJ-11/23/24/25 keep every forced item in quota across both budgets and one qualifying background when space permits（R-INJ-06、R-INJ-07、R-INJ-17、R-INJ-35）', () => {
    const one = desireCharacter([['赴约', 'forced', 100], ['旅行', 'background', 90], ['相聚', 'background', 80]]);
    const ordinary = assemble({ characters: [one], settings: { desireTopN: 1 } });
    assert.equal(count(ordinary.xml, 'desire'), 2);
    assert.deepEqual(ordinary.forcedDesires, [{ characterId: actor, desireId: '赴约' }]);
    assert.match(ordinary.xml, /window="背景倾向"/u);
    assert.doesNotMatch(ordinary.xml, /type="相聚"/u);
    const dormant = structuredClone(one);
    dormant.desire.desires[1].lifecycle = 'dormant';
    assert.match(assemble({ characters: [dormant] }).xml, /type="相聚"/u);
    const many = '甲乙丙丁戊己庚辛壬癸'.split('').map(name => ['想要与伙伴在书店共同查清当天谜题' + name, 'forced', 100]);
    const overflow = desireCharacter([...many, ['安静', 'background', 80]]);
    const answered = structuredClone(overflow);
    answered.desire.desires[0].motivation = { response: 'acted' };
    const fullButAnswered = assemble({ characters: [answered] });
    assert.equal(count(fullButAnswered.xml, 'desire'), many.length);
    assert.ok(fullButAnswered.xml.includes('type="' + many[0][0] + '"'));
    assert.ok(!fullButAnswered.forcedDesires.some(d => d.desireId === many[0][0]));
    const roles = [role(), role('b', '江'), role('c', '温')];
    const projected = assemble({ roles, characters: roles.map(r => ({ ...overflow, characterId: r.characterId })) });
    assert.equal(count(projected.xml, 'desire'), many.length * roles.length);
    assert.equal(projected.forcedDesires.length, many.length * roles.length);
    assert.equal(projected.diagnostics.filter(d => d.code === 'forced-character-over-budget').length, 3);
    assert.ok(projected.diagnostics.some(d => d.code === 'forced-characters-over-budget'));
    assert.equal(count(projected.xml, 'character'), 3);
});

test('T-INJ-17/18/19/20/21/22 author budget independent, reject numeric markup and preserve valid siblings（R-INJ-13、R-INJ-14、R-INJ-16）', () => {
    const ledger = { enabled: true, entries: [{ key: '攻略值', stageName: '拉扯', stages: [{ name: '拉扯', behavior: '悄悄关心对方&朋友。' }] }],
        hint: ['记得他的习惯', '多看对方'] };
    const enabled = authorLedger => assemble({ settings: { authorGameInject: true }, authorLedger });
    const result = enabled(ledger);
    assert.match(result.xml, /<\/combine><read_author_game>/u);
    assert.match(result.xml, /<\/characters><author_game>.*<\/author_game><decision_guide>/su);
    assert.match(result.xml, /悄悄关心对方&amp;朋友。/u);
    assert.equal(count(result.xml, 'ledger_hint'), 1);
    assert.equal(count(assemble({ authorLedger: ledger }).xml, 'author_game'), 0);
    assert.throws(() => enabled({ ...ledger, enabled: false }), /记账/u);
    const noHint = enabled({ ...ledger, hint: '每次+3' });
    assert.equal(count(noHint.xml, 'ledger_hint'), 0);
    assert.equal(count(noHint.xml, 'ledger'), 1);
    const large = enabled({ ...ledger, entries: Array.from({ length: 4 }, (_, i) => ({
        key: '甲乙丙丁'[i], stageName: '熟悉', behavior: '行为'.repeat(30) })) });
    assert.equal(count(large.xml, 'author_game') + count(large.xml, 'read_author_game'), 0);
    assert.ok(large.diagnostics.some(d => d.code === 'author-game-over-budget' && d.actual > d.budget));
    assert.ok(lengthOf(subtree(result.xml, 'author_game')) <= 200);
});

test('T-INJ-13 quota first selects eligible present roles by strength, then emits authored stage words for mapped fields（R-X-19、R-X-13、R-INJ-05）', () => {
    const roles = [role('weak', '秋'), role('strong', '春'), role('absent', '冬')];
    const record = (characterId, value) => ({ characterId, relationship: { targetId: user, fields: { trust: value } } });
    const strong = record('strong', 15);
    strong.authorRelationship = { state: { characterId: 'strong', targetId: user, entries: [{ field: 'trust', stageName: '托付' }] },
        fields: { trust: 90 }, mappedFields: ['trust'] };
    const options = { roles, settings: { injectionRoleLimit: 1 }, current: [{ text: '秋和春进了书店。' }],
        characters: [record('weak', 50), strong, record('absent', 99)] };
    const result = assemble(options);
    assert.match(result.xml, /<character name="春" role="char"><relationship target="林澄" field="trust" level="托付"\/>/u);
    assert.deepEqual(result.diagnostics.map(({ code, characterId }) => [code, characterId]),
        [['skippedNotPresent', 'absent'], ['truncatedByQuota', 'weak']]);
    assert.equal(count(result.xml, 'relationship'), 1);
    const empty = assemble({ ...options, current: [{ text: '无人回应。' }] });
    assert.equal(count(empty.xml, 'character'), 0);
    assert.equal(empty.diagnostics.filter(d => d.code === 'skippedNotPresent').length, 3);
});

test('T-INJ-53 stress strictly exceeds the ordinary threshold and an observed nonzero change releases only its own field（§11.3 负荷输出条件、P-LOAD-07）', () => {
    const read = (stress, loadChanges = {}) => assemble({
        characters: [{ characterId: actor, realtime: { pad: { p: -19.9 }, load: { stress, fatigue: 0 } }, loadChanges }],
    }).xml;
    assert.equal(count(read(30), 'load'), 0);
    assert.equal(count(read(31), 'load'), 1);
    assert.equal(count(read(29, { stress: 0 }), 'load'), 0);
    assert.match(read(29, { stress: -2 }), /<load stress="背景"\/>/u);
    assert.equal(count(read(80), 'mood'), 0);
});

test('T-INJ-36/48/49/50 fixed guide structure, sentence dependencies, editable text and reset（R-INJ-26、R-INJ-33、R-INJ-34）', () => {
    const base = assemble();
    const custom = assemble({ settings: { readingGuide: { brief: '逐字<阅读>', read_desire: '' } } });
    assert.match(custom.xml, /<brief>逐字&lt;阅读&gt;<\/brief>/u);
    assert.match(custom.xml, /<read_desire><\/read_desire>/u);
    assert.equal(subtree(base.xml, 'characters'), subtree(custom.xml, 'characters'));
    assert.equal(assemble({ settings: { readingGuide: {} } }).xml, base.xml);
    assert.throws(() => assemble({ settings: { readingGuide: { unexpected: 'x' } } }), RangeError);
    const trimmed = assemble({ settings: { readingGuide: { brief: '测'.repeat(1301) } } });
    assert.doesNotMatch(trimmed.xml, /<brief>/u);
    assert.match(trimmed.xml, /<read_emotion>/u);
    assert.deepEqual(subtree(trimmed.xml, 'characters'), subtree(base.xml, 'characters'));
    const desireOnly = assemble({ settings: { injectEmotion: false, injectPersonality: false, injectRelationship: false } });
    assert.match(subtree(desireOnly.xml, 'combine'), /多条欲望并存时全数考量/u);
    assert.doesNotMatch(subtree(desireOnly.xml, 'combine'), /先由情绪|性格解释/u);
});

test('多人私有状态归给实际人物；同场、被提及和看见举止不会分享内情，实际传话后才可知', () => {
    const quiet = {...role('quiet.png','沈安','npc'),aliases:['沈安.png','公子']};
    const guest = {...role('guest.png','沈安','npc'),aliases:['avatar:guest','访客']};
    const privateCause = (id, quote) => ({characterId:id,emotion:{roots:{anxiety:{rootId:'anxiety',value:58,
        sources:[{evidenceId:'proof',value:58,quote}]}}}});
    const one = privateCause(quiet.characterId,'他在空屋里烧掉了手稿。');
    Object.assign(one, desireCharacter([['请对方赴约','forced',90]]), {characterId:quiet.characterId});
    one.desire.desires[0].target = guest.characterId;
    const two = privateCause(guest.characterId,'他收好自己的车票。');
    const xml = assemble({roles:[quiet,guest],characters:[one,two],settings:{readingGuide:{brief:'',decision_guide:''}}}).xml;
    const blocks = [...xml.matchAll(/<character name="([^"]+)" role="npc">(.*?)<\/character>/gsu)];
    assert.deepEqual(blocks.map(match => match[1]),['沈安（公子）','沈安（访客）']);
    assert.match(blocks[0][2],/烧掉了手稿/u);
    assert.match(blocks[0][2],/<target>沈安（访客）<\/target>/u);
    assert.doesNotMatch(blocks[0][2],/车票/u);
    assert.match(blocks[1][2],/车票/u);
    assert.doesNotMatch(blocks[1][2],/手稿|赴约/u);
    assert.doesNotMatch(xml,/quiet\.png|avatar:guest|沈安\.png/u);
    for (const clue of ['私有信息','同处一室','不能读出动机','从收到时起','特殊感知或共享记忆须有明确卡设','在剧情中已生效','该渠道实际传达的内容']) assert.ok(xml.includes(clue));
    assert.match(assemble().xml,/逐人分清知情范围/u);
    assert.equal(assemble({settings:{injectEnabled:false}}).xml,'');
});

test('同名旧档无别名时标识按持有人稳定分配，额度减少后仍保留正确称呼与知情规则', () => {
    const roles = [role('b.png','秋','npc'), role('a.png','秋','npc')];
    const characters = roles.map(({characterId}) => ({...character,characterId}));
    const run = (list,limit) => assemble({roles:list,characters,current:[{speakerId:'b.png',text:'秋走进屋里。'}],
        settings:{injectionRoleLimit:limit,readingGuide:{brief:''}}}).xml;
    const getNames = xml => [...xml.matchAll(/<character name="([^"]+)"/gu)].map(match => match[1]);
    const both = getNames(run(roles,2));
    assert.equal(new Set(both).size,2);
    assert.deepEqual(getNames(run([...roles].reverse(),2)),[...both].reverse());
    assert.deepEqual(getNames(run(roles,1)),[both[0]]);
    assert.match(run(roles,1),/逐人分清知情范围/u);
});

test('多人同名的作者阶段和提示按所属角色绑定，停用角色与无归属值不会混入', () => {
    const roles = [{...role('a','七'),aliases:['友人']},{...role('b','七'),aliases:['船长']},{...role('c','旁人'),paused:true}];
    const ledgerState = (id, stageName) => ({characterId:id,authorRelationship:{state:{characterId:id,targetId:user,
        entries:[{key:'信物',stageName}]},mappedFields:[],fields:{}}});
    const characters = [ledgerState('a','护航'),ledgerState('b','破盟'),ledgerState('c','沉船'),ledgerState('unlisted','停泊')];
    const settings = {authorGameInject:true,authorLedgerEnabled:true,authorHintsByCard:{a:'携印',b:'寻灯',c:'未见'}};
    const run = (extra = {}) => assemble({roles,characters,settings,...extra}).xml;
    const author = subtree(run(),'author_game');
    assert.match(author,/<owner name="七（友人）"><ledger key="信物" stage="护航"\/><ledger_hint>携印<\/ledger_hint><\/owner>/u);
    assert.match(author,/<owner name="七（船长）"><ledger key="信物" stage="破盟"\/><ledger_hint>寻灯<\/ledger_hint><\/owner>/u);
    assert.doesNotMatch(author,/沉船|停泊|未见/u);
    assert.match(run(),/逐人分清知情范围/u);
    assert.doesNotMatch(run({settings:{...settings,characterModuleOverrides:{b:{authorGameInject:false}}}}),/破盟|寻灯/u);
    assert.doesNotMatch(run({authorLedger:{enabled:true,entries:[{key:'信物',stageName:'匿名'}]}}),/匿名|<author_game>/u);
    const authored = {enabled:true,characterId:'a',targetId:user,entries:[{key:'信物',stageName:'返航'}]};
    assert.match(run({authorLedger:authored}),/<owner name="七（友人）"><ledger key="信物" stage="返航"/u);
    assert.doesNotMatch(run({authorLedger:{...authored,targetId:'另一位玩家'}}),/返航/u);
    assert.doesNotMatch(run({settings:{...settings,authorGameInject:false}}),/<author_game>/u);
});

test('host uses single extension key, enums, relative depth and scan=false; disabling clears the same prompt（R-INJ-36）', () => {
    const writes = new Map();
    const context = { extension_prompt_types: { IN_CHAT: 12 }, extension_prompt_roles: { SYSTEM: 14 },
        setExtensionPrompt(key, ...args) { writes.set(key, args); } };
    publishTurnInjection({ context, xml: 'first', depth: 2 });
    publishTurnInjection({ context, xml: 'second', depth: 3 });
    assert.equal(writes.size, 1);
    assert.deepEqual([...writes.values()], [['second', 12, 3, false, 14]]);
    const disabled = assemble({ settings: { injectEnabled: false } });
    publishTurnInjection({ context, xml: disabled.xml, depth: 3 });
    assert.deepEqual([...writes.values()], [['', 12, 3, false, 14]]);
    assert.throws(() => publishTurnInjection({ context: {}, xml: 'x' }), /注入接口/u);
});
