import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTurnInjection } from '../../src/domain/injection/index.js';
import { createRoleSwitch } from '../../src/domain/roles/index.js';
import { prepareTurnFrame, settleTurn } from '../../src/domain/turn.js';
import { parseJudgeResponse } from '../../src/judge/response.js';
import { publishTurnInjection } from '../../src/platform/injection.js';

const actor = 'xu.png', player = 'persona:47.png', name = '许秋', playerName = '访客 47';
const role = { characterId: actor, name, modules: ['desire'] };
const injectionRole = { ...createRoleSwitch({ characterId: actor, role: 'char' }).characterSwitch, characterName: name };
const options = { currentUserId: player, currentUserName: playerName, roles: [injectionRole] };
const records = state => state.characters[actor].desire.desires;

function settle(previous, ref, body, observations, oldFrame = false) {
    const frame = prepareTurnFrame(previous, { bootstrapVersion: 1, currentUserId: player, currentUserName: playerName, roles: [role],
        current: [{ messageRef: ref, turnId: ref, speakerId: actor, speaker: name, text: body }] }, {});
    if (oldFrame) delete frame.desireTimingVersion;
    const parsed = parseJudgeResponse(JSON.stringify({ desire: { characters: [{ characterId: actor, desires: observations }] } }), frame);
    assert.deepEqual(parsed.diagnostics, []);
    return settleTurn(previous, { frame, sections: parsed.sections, injectionConfig: { roles: [injectionRole], settings: {} } });
}

function fullGoal(goal) {
    const quote = name + '想' + goal + '。';
    const saved = settle(null, 'goal', quote, [{ type: goal, objective: { name: goal, criterionQuote: goal }, rootCategory: '求证',
        polarity: 0, target: player, messageRef: 'goal', quote }], true);
    const [record] = records(saved);
    // Fix the boundary under test independently of how many earlier observations accumulated it.
    Object.assign(record, { drive: 96.25, urgency: 100, frustration: 42.75 });
    return settle(saved, 'old', '许秋走进大厅。', [], true);
}

function render(state, settings = {}) {
    return buildTurnInjection({ ...options, characters: state.characters, settings,
        current: [{ messageRef: 'now', speakerId: actor, text: '许秋走进大厅。' }] });
}

test('旧档首次续楼：已核对的钟点与进度进入主模型，强制决策、字符预算和关闭一致', () => {
    for (const goal of ['18:30前到场', '傍晚六点半前到场', '把攻略进度提高到 100%', '把攻略进度提高到100%']) {
        const old = fullGoal(goal);
        const saved = JSON.stringify(old);
        if (goal.startsWith('18') || goal.includes(' 100')) {
            assert.doesNotMatch(old.injection, /<desire /u);
            assert.deepEqual(old.forcedDesires, []);
        }
        const now = settle(JSON.parse(saved), 'now', '许秋走进大厅。', []);
        assert.equal(JSON.stringify(old), saved);
        const [record] = records(now);
        const expectedForced = [{ characterId: actor, desireId: record.id }];
        const published = [];
        publishTurnInjection({ xml: now.injection, context: { extensionPromptTypes: { IN_CHAT: 1 }, extensionPromptRoles: { SYSTEM: 0 },
            setExtensionPrompt: (_key, xml) => published.push(xml) } });
        assert.equal(published.length, 1);
        const xml = published[0];
        assert.ok(xml.includes('type="' + goal + '"'));
        assert.match(xml, /intensity="满值"[^>]*must="true"/u);
        assert.match(xml, /<target>访客 47<\/target>/u);
        assert.doesNotMatch(xml, /96\.25|42\.75|persona:47|drive=|urgency=|rankScore=/u);
        assert.deepEqual(now.forcedDesires, expectedForced);
        const reload = JSON.parse(JSON.stringify(now));
        assert.equal(render(reload).xml, xml);
        const overBudget = render(reload, { injectionRoleChars: 1, injectionTotalChars: 1, desireTopN: 0 });
        assert.ok(overBudget.xml.includes('type="' + goal + '"'));
        assert.deepEqual(overBudget.forcedDesires, expectedForced);
        for (const settings of [{ injectionRoleChars: 0 }, { injectionTotalChars: 0 }, { injectDesire: false }]) {
            const disabled = render(reload, settings);
            assert.doesNotMatch(disabled.xml, /<desire /u);
            assert.deepEqual(disabled.forcedDesires, []);
        }
    }
});

test('带数字的行动必须有证据且按 XML 文本写入，未核对标签、内部读数和存储 ID 不进入提示', () => {
    const goal = '确认集合地点', old = fullGoal(goal), [record] = records(old);
    const quote = '我们 18:30 去 <A&B> 厅。';
    const mark = { messageRef: 'action', quote };
    const now = settle(JSON.parse(JSON.stringify(old)), 'action', quote, [{ id: record.id, goalMatch: { goal, ...mark },
        response: 'deferred', actionImpact: 50, responseEvidence: mark }]);
    const action = '<last_action>我们 18:30 去 &lt;A&amp;B&gt; 厅。</last_action>';
    assert.ok(now.injection.includes(action));
    assert.ok(render(JSON.parse(JSON.stringify(now))).xml.includes(action));
    const legacy = settle(old, 'action', quote, [{ id: record.id, goalMatch: { goal, ...mark }, response: 'deferred',
        actionImpact: 50, responseEvidence: mark }], true);
    assert.doesNotMatch(legacy.injection, /<last_action>/u);
    const altered = structuredClone(now), [stored] = records(altered);
    stored.target = 'persona:999.png';
    stored.motivation.lastAction = { messageRef: 'action', quote: '紧迫度: 87.15' };
    const filtered = render(altered).xml;
    assert.match(filtered, /type="确认集合地点"/u);
    assert.doesNotMatch(filtered, /<last_action>|<target>|999|87\.15/u);
    stored.motivation.lastAction = { quote };
    assert.doesNotMatch(render(altered).xml, /<last_action>/u);
    stored.type = '在 19:30前确认地点';
    assert.doesNotMatch(render(altered).xml, /<desire /u);
    delete stored.goalCriterion;
    assert.doesNotMatch(render(altered).xml, /<desire /u);
    stored.anchorQuote = stored.type;
    assert.ok(render(altered).xml.includes('type="' + stored.type + '"'));
    stored.type = stored.anchorQuote = 'urgency: 87';
    assert.doesNotMatch(render(altered).xml, /<desire /u);
});

test('普通剧情目标受字符预算裁剪，有时间的原句与无时间的原句采用同一门槛', () => {
    for (const goal of ['18:30前到场', '傍晚六点半前到场']) {
        const old = fullGoal(goal);
        Object.assign(records(old)[0], { drive: 80, urgency: 79 });
        const next = settle(old, 'quiet', '许秋走进大厅。', []);
        const unrestricted = render(next);
        const tree = unrestricted.xml.match(/<characters>.*?<\/characters>/u)[0];
        assert.ok(tree.includes('type="' + goal + '"'));
        assert.deepEqual(unrestricted.forcedDesires, []);
        assert.equal(render(next, { injectionTotalChars: [...tree].length }).xml, unrestricted.xml);
        assert.doesNotMatch(render(next, { injectionTotalChars: [...tree].length - 1 }).xml, /<desire /u);
    }
});

test('数字姓名重名时，欲望仍指向名单中的正确对象', () => {
    const old = fullGoal('确认集合地点');
    const now = settle(old, 'quiet', '许秋走进大厅。', []);
    const guest = { ...createRoleSwitch({ characterId: 'guest.png', role: 'npc' }).characterSwitch,
        characterName: playerName, aliases: ['向导'] };
    const run = state => buildTurnInjection({ ...options, roles: [injectionRole, guest], characters: state.characters,
        current: [{ speakerId: actor, messageRef: 'quiet', text: '许秋走进大厅。' }] }).xml;
    assert.match(run(now), /<target>访客 47（玩家）<\/target>/u);
    records(now)[0].target = guest.characterId;
    assert.match(run(now), /<target>访客 47（向导）<\/target>/u);
    assert.doesNotMatch(run(old), /<target>/u);
});
