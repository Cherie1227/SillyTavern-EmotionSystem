import test from 'node:test';
import assert from 'node:assert/strict';
import { buildJudgeInput } from '../core/judge-input.js';
import { readHostVariableMacro } from '../core/host-macros.js';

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
        historyLength: 12,
        preprocessRules: configuredRules,
        ...extra,
    };
}

test('目标正文与历史上下文分离，目标不重复出现在上下文', () => {
    const result = buildJudgeInput(options());
    assert.equal(result.targetMessage.messageIndex, 2);
    assert.equal(result.targetMessage.text, '本轮新事件');
    assert.deepEqual(result.contextMessages.map((message) => message.messageIndex), [0, 1]);
    assert.equal(result.contextMessages[0].text, '旧楼刺激');
    assert.equal(result.contextMessages[1].text, '玩家回应');
    assert.equal(result.filterReport.contextCount, 2);
    assert.equal(result.filterReport.fallback, false);
});

test('语境楼数向前数，目标楼单独读取，玩家消息无需 content 标签', () => {
    const result = buildJudgeInput(options({ historyLength: 1 }));
    assert.deepEqual(result.contextMessages.map((message) => message.messageIndex), [1]);
    assert.equal(result.contextMessages[0].text, '玩家回应');
});

test('只计入过滤后有正文的历史楼层，保留原索引与时间顺序', () => {
    const [oldest, user, target] = fixture();
    const statusOnly = { name: '角色 A', mes: '<content><secrets>只有秘密</secrets></content>', is_user: false };
    const narrative = { name: '角色 A', mes: '另一条有效正文', is_user: false };
    const hidden = { name: '角色 A', mes: '我已经隐藏这一楼。', is_system: true };
    const chat = [oldest, statusOnly, user, narrative, hidden, statusOnly, target];

    const result = buildJudgeInput(options({ chat, targetMessageIndex: 6, historyLength: 3 }));
    assert.equal(result.targetMessage.text, '本轮新事件');
    assert.deepEqual(result.contextMessages.map(({ messageIndex, text }) => [messageIndex, text]), [
        [3, '另一条有效正文'],
    ]);
    assert.equal(result.filterReport.contextCount, 1);
    assert.equal(result.filterReport.firstContextMessageIndex, 3);

    const targetOnly = buildJudgeInput(options({ chat, targetMessageIndex: 6, historyLength: 1 }));
    assert.deepEqual(targetOnly.contextMessages, []);
    assert.equal(targetOnly.filterReport.contextCount, 0);
    assert.equal(targetOnly.filterReport.firstContextMessageIndex, null);
});

test('旧帧沿用保存时的可读窗口，当前重算使用楼位窗口', () => {
    const [oldest, user, target] = fixture();
    const disabled = { name: '角色 A', mes: '一行已隐藏的话', is_system: true };
    const chat = [oldest, user, disabled, target];
    const shared = options({ chat, targetMessageIndex: 3, historyLength: 2 });
    const restored = buildJudgeInput({ ...shared, historyMode: 'readable-v1' });
    assert.deepEqual(restored.contextMessages.map(message => message.messageIndex), [1]);
    const recomputed = buildJudgeInput({ ...shared, historyLength: 1 });
    assert.deepEqual(recomputed.contextMessages, []);
});

test('目标过滤后为空时保留空文本，由调用方阻止空判定', () => {
    const result = buildJudgeInput(options({
        chat: [{ name: '角色 A', mes: '<content><secrets>只有秘密</secrets></content>', is_user: false }],
        targetMessageIndex: 0,
    }));
    assert.equal(result.targetMessage.text, '');
    assert.equal(result.contextMessages.length, 0);
});

test('隐藏消息不参与目标定位，消息索引仍使用原聊天索引', () => {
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

test('§12.1｜正文资格取清洗后的字数，SDC 时间戳只进入本地时钟输入', () => {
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
