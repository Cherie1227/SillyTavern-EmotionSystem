import test from 'node:test';
import assert from 'node:assert/strict';
import { buildJudgeInput, latestJudgeTargetIndex } from '../src/input/window.js';
import { readHostVariableMacro } from '../src/input/host-macros.js';

const configuredRules = [
    { mode: 'extract', format: 'tag', pattern: 'content', enabled: true },
    { mode: 'exclude', format: 'tag', pattern: 'secrets,pocket_status,摘要', enabled: true },
];

function fixture() {
    return [
        { name: '角色 A', mes: '<content>旧楼刺激</content>', is_user: false },
        { name: '玩家', mes: '玩家回应', is_user: true },
        { name: '角色 A', mes: '<pocket_status>秘密</pocket_status><content><!-- 自检 -->本轮新事件</content><摘要>重复</摘要>', is_user: false },
    ];
}

function options(extra = {}) {
    return {
        chat: fixture(),
        targetMessageIndex: 2,
        contextWindow: 12,
        preprocessRules: configuredRules,
        ...extra,
    };
}

test('目标正文与历史上下文分离，目标不重复出现在上下文（R-CALL-03）', () => {
    const result = buildJudgeInput(options());
    assert.equal(result.targetMessage.messageIndex, 2);
    assert.equal(result.targetMessage.text, '本轮新事件');
    assert.deepEqual(result.contextMessages.map((message) => message.messageIndex), [0, 1]);
    assert.equal(result.contextMessages[0].text, '旧楼刺激');
    assert.equal(result.contextMessages[1].text, '玩家回应');
    assert.equal(result.filterReport.contextCount, 2);
    assert.equal(result.filterReport.fallback, false);
});

test('语境楼数向前数，目标楼单独读取，玩家消息无需 content 标签（R-INP-01）', () => {
    const result = buildJudgeInput(options({ contextWindow: 1 }));
    assert.deepEqual(result.contextMessages.map((message) => message.messageIndex), [1]);
    assert.equal(result.contextMessages[0].text, '玩家回应');
});

test('只计入过滤后有正文的历史楼层，保留原索引与时间顺序（R-INP-01）', () => {
    const [oldest, user, target] = fixture();
    const statusOnly = { name: '角色 A', mes: '<content><secrets>只有秘密</secrets></content>', is_user: false };
    const narrative = { name: '角色 A', mes: '另一条有效正文', is_user: false };
    const hidden = { name: '角色 A', mes: '我已经隐藏这一楼。', is_system: true };
    const chat = [oldest, statusOnly, user, narrative, hidden, statusOnly, target];

    const result = buildJudgeInput(options({ chat, targetMessageIndex: 6, contextWindow: 3 }));
    assert.equal(result.targetMessage.text, '本轮新事件');
    assert.deepEqual(result.contextMessages.map(({ messageIndex, text }) => [messageIndex, text]), [
        [3, '另一条有效正文'],
    ]);
    assert.equal(result.filterReport.contextCount, 1);
    assert.equal(result.filterReport.firstContextMessageIndex, 3);

    const targetOnly = buildJudgeInput(options({ chat, targetMessageIndex: 6, contextWindow: 1 }));
    assert.deepEqual(targetOnly.contextMessages, []);
    assert.equal(targetOnly.filterReport.contextCount, 0);
    assert.equal(targetOnly.filterReport.firstContextMessageIndex, null);
});

test('手动预览定位最近可读的角色楼，从平台活动滑层读取正文（R-STOR-01）', () => {
    const [oldest, user, target] = fixture();
    const chat = [
        { ...oldest, swipes: ['没有选择这条', '<content>早先楼层的活动版本</content>'], swipe_id: 1 },
        { ...target, swipes: ['本轮旧版', '<content>本轮当前活动版</content>'], swipe_id: 1 },
        user,
        { is_system: true, mes: '隐藏后续', swipes: ['隐藏滑层'], swipe_id: 0 },
    ];
    assert.equal(latestJudgeTargetIndex(chat), 1);
    assert.equal(latestJudgeTargetIndex([user, chat[3]]), -1);
    const preview = buildJudgeInput(options({ chat, targetMessageIndex: latestJudgeTargetIndex(chat), contextWindow: 1 }));
    assert.equal(preview.targetMessage.text, '本轮当前活动版');
    assert.equal(preview.contextMessages[0].text, '早先楼层的活动版本');
});

test('目标过滤后为空时保留空文本，由调用方阻止空判定（R-INP-01）', () => {
    const result = buildJudgeInput(options({
        chat: [{ name: '角色 A', mes: '<content><secrets>只有秘密</secrets></content>', is_user: false }],
        targetMessageIndex: 0,
    }));
    assert.equal(result.targetMessage.text, '');
    assert.equal(result.contextMessages.length, 0);
});

test('隐藏消息不参与目标定位，消息索引仍使用原聊天索引（R-INP-01）', () => {
    const result = buildJudgeInput(options({
        chat: [{ is_system: true, mes: '系统隐藏' }, ...fixture()],
        targetMessageIndex: 3,
    }));
    assert.equal(result.targetMessage.messageIndex, 3);
    assert.deepEqual(result.contextMessages.map((message) => message.messageIndex), [1, 2]);
    assert.throws(() => buildJudgeInput(options({ chat: [{ is_system: true, mes: '系统隐藏' }], targetMessageIndex: 0 })),
        /找不到本轮需要判定的角色正文/u);
    assert.throws(() => buildJudgeInput(options({ targetMessageIndex: 10 })), /找不到本轮需要判定的角色正文/u);
});

test('§12.1｜正文资格取清洗后的字数，SDC 时间戳只进入本地时钟输入（R-CLK-01）', () => {
    const tag = '<!-- SDC-start | date=2026-03-14 | time=10:00 -->';
    const vars = new Map([['extra', '乙']]);
    const host = { variables: { local: vars } };
    const build = addon => buildJudgeInput({
        chat: [{ name: '角色 A', mes: tag + '甲'.repeat(19) + addon + '<details>末尾排除词</details>' }],
        targetMessageIndex: 0,
        preprocessRules: [{ mode: 'exclude', format: 'tag', pattern: 'details' }],
        expandReadMacro: expression => readHostVariableMacro(host, expression),
    });
    const below = build('{{getvar::missing}}');
    assert.equal(below.hasMinimumBody, false);
    assert.equal(below.filterReport.unresolvedReadMacros, 1);
    const meets = build('{{getvar::extra}}');
    assert.equal(meets.hasMinimumBody, true);
    assert.equal(meets.targetMessage.text, '甲'.repeat(19) + '乙');
    assert.equal(meets.filterReport.absoluteTimePoints, 1);
    assert.match(meets.storyTimeInput, /SDC-start/u);
    assert.doesNotMatch(JSON.stringify(meets.targetMessage), /SDC-start/u);
});
