import test from 'node:test';
import assert from 'node:assert/strict';
import { buildJudgeInput } from '../core/judge-input.js';
import { DEFAULT_SETTINGS } from '../core/constants.js';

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
        preprocessRules: DEFAULT_SETTINGS.judgePreprocessRules,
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

test('历史消息数包含目标楼，且普通玩家消息不依赖 content 标签', () => {
    const result = buildJudgeInput(options({ historyLength: 2 }));
    assert.deepEqual(result.contextMessages.map((message) => message.messageIndex), [1]);
    assert.equal(result.contextMessages[0].text, '玩家回应');
});

test('只计入过滤后有正文的历史楼层，保留原索引与时间顺序', () => {
    const [oldest, user, target] = fixture();
    const statusOnly = { name: '角色 A', mes: '<content><secrets>只有秘密</secrets></content>', is_user: false };
    const narrative = { name: '角色 A', mes: '另一条有效正文', is_user: false };
    const chat = [oldest, statusOnly, user, narrative, statusOnly, target];

    const result = buildJudgeInput(options({ chat, targetMessageIndex: 5, historyLength: 3 }));
    assert.equal(result.targetMessage.text, '本轮新事件');
    assert.deepEqual(result.contextMessages.map(({ messageIndex, text }) => [messageIndex, text]), [
        [2, '玩家回应'],
        [3, '另一条有效正文'],
    ]);
    assert.equal(result.filterReport.contextCount, 2);
    assert.equal(result.filterReport.firstContextMessageIndex, 2);

    const targetOnly = buildJudgeInput(options({ chat, targetMessageIndex: 5, historyLength: 1 }));
    assert.deepEqual(targetOnly.contextMessages, []);
    assert.equal(targetOnly.filterReport.contextCount, 0);
    assert.equal(targetOnly.filterReport.firstContextMessageIndex, null);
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
