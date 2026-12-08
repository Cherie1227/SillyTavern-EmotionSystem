import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareTurnFrame, settleTurn } from '../../src/domain/turn.js';
import { buildJudgeRequest } from '../../src/judge/request.js';
import { parseJudgeResponse } from '../../src/judge/response.js';
import { createChatArchive } from '../../src/platform/chat-archive.js';
import { decisionDeadline } from '../../src/domain/desire/opportunity.js';
import { absMinutes } from '../../src/domain/time/index.js';
import { createRoleSwitch } from '../../src/domain/roles/index.js';
import { buildTurnInjection } from '../../src/domain/injection/index.js';

const actor = 'xu', user = 'lin';
const roles = [{ characterId: actor, name: '许秋', modules: ['desire'] }];
const role = createRoleSwitch({ characterId: actor, role: 'char' }).characterSwitch;
const injectionConfig = { roles: [{ ...role, characterName: '许秋' }], settings: {} };
const quote = '许秋说：“等东桥通了再出发去接林澄。”';
const criterion = '东桥通了';
const current = (ref, text, source = actor) => ({ messageRef: ref, speakerId: source, isUser: source === user, text });
const time = n => ({ absoluteText: '时间：2026年09月04日 ' + n, elapsedText: '' });
const goal = { type: '接林澄回家', rootCategory: '保护', polarity: 0, target: user };
function settle(previous, ref, text, at, rows = [], source = actor, frameOptions = {}) {
    const raw = { ...frameOptions, roles, currentUserId: user, currentUserName: '林澄', current: [current(ref, text, source)] };
    const timing = time(at);
    const frame = prepareTurnFrame(previous, raw, timing);
    const detail = { desire: { characters: [{ characterId: actor, desires: rows }] } };
    const parsed = parseJudgeResponse(JSON.stringify(detail), frame);
    return { frame, parsed, state: settleTurn(previous, { frame, sections: parsed.sections, timing, injectionConfig }) };
}
function initial(text, at = '13:00') {
    const event = { ...goal, quote: text, messageRef: 'old', response: 'deferred', actionImpact: 35,
        responseEvidence: { quote: text, messageRef: 'old' } };
    return settle(undefined, 'old', text, at, [event]).state;
}
const record = s => s.characters[actor].desire.desires[0];
const signal = (d, quote, conditionQuote = criterion) => ({ id: d.id, replySignal: {
    kind: 'opportunityChange', before: 'blocked', after: 'available', actionRef: d.motivation.lastActionEvidence,
    conditionQuote, quote, messageRef: 'new',
} });

test('登记预约的细判请求、逐项原文及实际结算共同区分全部满足和任选其一', () => {
    const options = { desireOpportunityPlanVersion: 1 };
    const fact = '东桥通车';
    const conditions = [{ kind: 'time', quote: '下午五点' }, { kind: 'fact', quote: fact }];
    const read = (previous, ref, text, at, rows) => settle(previous, ref, text, at, rows, actor, options);
    for (const mode of ['all', 'any']) {
        const text = mode === 'all' ? '许秋说：“必须等到下午五点，而且东桥通车才出发去接林澄。”'
            : '许秋说：“到了下午五点或东桥通车，满足任一项我就出发去接林澄。”';
        const plan = { mode, conditions };
        const entry = { ...goal, quote: text, messageRef: 'old', response: 'deferred', actionImpact: 35,
            responseEvidence: { quote: text, messageRef: 'old' }, opportunityPlan: plan };
        const start = read(undefined, 'old', text, '13:00', [entry]);
        assert.deepEqual(start.parsed.diagnostics, []);
        assert.match(JSON.parse(buildJudgeRequest(start.frame).at(-3).content).desirePlanGuide, /conditionUpdates/);
        const saved = record(start.state);
        assert.equal(saved.motivation.lastAction.plan.mode, mode);
        const binding = { actionRef: saved.motivation.lastActionEvidence, conditionQuote: fact };
        const after = (prior, ref, time, quote, status) => read(prior, ref, quote, time, status ? [{
            id: saved.id, conditionUpdates: [{ ...binding, status, messageRef: ref, quote }],
        }] : []);
        const gate = after(start.state, 'gate', '16:00', '东桥已经通车了。', 'met');
        assert.deepEqual(gate.parsed.diagnostics, []);
        const shown = JSON.parse(buildJudgeRequest(gate.frame).at(-3).content).roles[0].unresolvedDesires[0];
        assert.equal(shown.opportunityPlan.mode, mode);
        assert.deepEqual(shown.opportunityPlan.conditions.map(item => item.quote), ['下午五点', fact]);
        assert.equal(record(gate.state).motivation.response, mode === 'all' ? 'deferred' : 'none');
        const byClock = after(start.state, 'clock', '17:00', '东桥仍未通车。', 'blocked');
        assert.deepEqual(byClock.parsed.diagnostics, []);
        assert.equal(record(byClock.state).motivation.response, mode === 'all' ? 'deferred' : 'none');
        const both = after(gate.state, 'both', '17:00', '许秋看了看手表。');
        assert.equal(record(both.state).motivation.response, 'none');
    }
});

test('T-ACT-34 明确的外显安排才记暂缓，模糊打算按是否有收住动作分流（R-ACT-05）', async () => {
    const cases = [
        ['叶秋打算改天再说。', 'none'],
        ['叶秋心想：明天再答你。', 'none', '明天再答你'],
        ['叶秋说：“等有机会再说。”', 'none'],
        ['叶秋回答：“等到时候再说。”', 'none'],
        ['叶秋说：“我一点也不想答，改天再说。”', 'none'],
        ['叶秋说：『等明天单独来，我再答你。』', 'deferred'],
        ['叶秋把时间写在便签上：等这单结了再答复。', 'deferred'],
        ['叶秋轻声说：“等她气消了再去。”', 'deferred'],
        ['叶秋说：“车到我就答复。”', 'deferred'],
        ['叶秋说：“散会我再找你。”', 'deferred'],
        ['叶秋说：“半个小时后再答你。”', 'deferred'],
        ['叶秋想改天再说，话到了嘴边，又咽了回去。', 'restrained'],
    ];
    for (const [text, expected, shortQuote = text] of cases) {
        const host = { chatId: 'defer', characterId: 1, chatMetadata: {}, chat: [{ name: '叶秋', mes: text }] };
        const archive = createChatArchive({ getContext: () => host, rulesVersion: 'v2', reduce: settleTurn, save: async () => {} });
        const options = { currentUserId: user };
        const view = await archive.open(options);
        const timing = time('13:00');
        const frame = prepareTurnFrame(undefined, { ...options, currentUserName: '林澄',
            roles: [{ characterId: actor, name: '叶秋', modules: ['desire'] }], current: [current(view.turnId, text)] }, timing);
        const evidence = { quote: shortQuote, messageRef: view.turnId };
        const response = { ...goal, ...evidence, response: 'deferred', actionImpact: 40, responseEvidence: evidence };
        const parsed = parseJudgeResponse(JSON.stringify({ desire: { characters: [{ characterId: actor, desires: [response] }] } }), frame);
        const observed = parsed.sections.desire.characters[0].desires[0];
        assert.equal(observed.response, expected, text);
        assert.equal(observed.responseStrength, expected === 'deferred' ? 40 : undefined, text);
        await archive.commit(view, { input: { frame, sections: parsed.sections, timing, injectionConfig } });
        const restored = await archive.open(options);
        assert.equal(record(restored.state).motivation.response, expected, text);
        assert.equal(restored.storedInput.sections.desire.characters[0].desires[0].response, expected, text);
        if (expected === 'restrained') {
            const baseline = settleTurn(undefined, { frame, timing, injectionConfig, sections: { desire: {
                characters: [{ characterId: actor, desires: [{ ...observed, response: 'none', reclassifiedFrom: undefined }] }],
            } } });
            const reading = record(restored.state);
            for (const field of ['drive', 'urgency', 'frustration']) assert.equal(reading[field], record(baseline)[field], field);
            assert.equal(reading.motivation.lastAction.quote, shortQuote);
            assert.equal(reading.motivation.lastAction.dueMinute, undefined);
            assert.deepEqual(restored.state.characters[actor].pendingEmotionFeedback, baseline.characters[actor].pendingEmotionFeedback);
        }
    }
});

test('a validated same-goal obstacle can be cleared by the current player, an NPC or an observed event; the old action is preserved（R-ACT-10、R-ACT-11）', () => {
    const prior = initial(quote);
    const old = record(prior);
    assert.equal(old.motivation.response, 'deferred');
    for (const source of [actor, user, 'workman']) {
        const text = '工人移开路障，东桥已经恢复通行了。';
        const after = settle(prior, 'new', text, '14:00', [signal(old, text)], source);
        assert.deepEqual(after.parsed.diagnostics, []);
        const next = record(after.state);
        assert.equal(next.motivation.response, 'none');
        assert.deepEqual(next.motivation.lastAction, old.motivation.lastAction);
        assert.equal(next.motivation.lastActionEvidence, old.motivation.lastActionEvidence);
        assert.equal(next.drive, old.drive);
        assert.equal(next.frustration, old.frustration);
        const scope = JSON.parse(buildJudgeRequest(after.frame)[3].content);
        assert.equal(scope.roles[0].unresolvedDesires[0].lastActionRef, old.motivation.lastActionEvidence);
        assert.ok(scope.desireOpportunityGuide);
        const repeated = settle(after.state, 'new', text, '14:01', [signal(old, text)]);
        assert.equal(repeated.parsed.sections.desire.characters[0].desires[0].replySignal, undefined);
    }
    const permissionText = '许秋请求进门，还在门口等林澄的许可。';
    const request = initial(permissionText);
    const permission = '我现在允许你进门了。';
    assert.equal(record(settle(request, 'new', permission, '14:00', [signal(record(request), permission, '进门')], user).state).motivation.response, 'none');
    const phone = initial('许秋问林澄：“等你方便的时候，我想给你打电话。”');
    const release = '刚才不方便，现在可以打电话了。';
    assert.equal(record(settle(phone, 'new', release, '14:00', [signal(record(phone), release, '打电话')], user).state).motivation.response, 'none');
});

test('negation, a different bridge, speculation, forged action/goal, repeating plans and clipped quotations do not reopen a decision（R-ACT-10）', () => {
    const prior = initial(quote);
    const d = record(prior);
    for (const [text, excerpt] of [
        ['工人说西桥通了。', '工人说西桥通了。'], ['东桥还没有通。', '东桥还没有通。'],
        ['东桥通了？', '东桥通了'], ['如果东桥通了，我们明天再谈。', '东桥通了'],
        ['大家仍在等东桥通了再出发。', '东桥通了'],
        ['东桥通了的消息是假的。', '东桥通了'], ['东桥预计明天恢复通行。', '东桥预计明天恢复通行。'],
    ]) {
        const output = settle(prior, 'new', text, '14:00', [signal(d, excerpt)]);
        assert.equal(record(output.state).motivation.response, 'deferred', text);
    }
    const yes = '东桥已经通了。';
    const wrongBridge = '西桥已经通了。';
    assert.equal(record(settle(prior, 'new', wrongBridge, '14:00', [signal(d, wrongBridge, '桥通了')]).state).motivation.response, 'deferred');
    assert.equal(record(settle(prior, 'new', yes, '14:00', [signal(d, yes, '桥通了')]).state).motivation.response, 'none');
    for (const corrupt of [item => { item.id = 'elsewhere'; }, item => { item.replySignal.actionRef = 'wrong-action'; },
        item => { item.replySignal.conditionQuote = '别处'; }]) {
        const item = signal(d, yes);
        corrupt(item);
        assert.equal(record(settle(prior, 'new', yes, '14:00', [item]).state).motivation.response, 'deferred');
    }
});

test('scheduled time crosses once using an anchored narrative clock, including relative duration and the next day（R-ACT-10、R-TST-02）', () => {
    const base = absMinutes({ year: 2026, month: 9, day: 4, hour: 13, minute: 0 });
    assert.equal(decisionDeadline('五点一刻再接你。', base), base + 255);
    assert.equal(decisionDeadline('两小时后再接你。', base), base + 120);
    assert.equal(decisionDeadline('明天上午九点半再接你。', base), base + 1230);
    assert.equal(decisionDeadline('明天五点再接你。', base), null);
    assert.equal(decisionDeadline('五点再接你。', base - 11 * 60), null);
    assert.equal(decisionDeadline('如果下午五点再接你呢？', base), null);
    assert.equal(decisionDeadline('要我下午五点再接你吗？', base), null);
    assert.equal(decisionDeadline('下午五点再接你。', null), null);
    const before = initial('许秋对林澄说：“下午五点再接你。”');
    assert.equal(record(before).motivation.lastAction.dueMinute, base + 240);
    const early = settle(before, 'prior', '两个人还在整理背包。', '16:59').state;
    assert.equal(record(early).motivation.response, 'deferred');
    const due = settle(early, 'due', '时钟响了，两个人抬头望向门口。', '17:00').state;
    assert.equal(record(due).motivation.response, 'none');
    assert.equal(record(due).frustration, record(before).frustration);
    assert.deepEqual(record(due).motivation.lastAction, record(before).motivation.lastAction);
    const later = settle(due, 'later', '天色渐暗。', '17:13').state;
    assert.equal(later.characters[actor].desireKeys.filter(key => JSON.parse(key)[2] === 'reply').length, 1);
});

test('success, explicit refusal and abandonment suppress the scheduled follow-up, but simply waiting for a reply is not an outcome（R-ACT-10、R-ACT-14、R-ACT-16）', () => {
    const oldQuote = '许秋对林澄说：“下午五点再接你。”';
    for (const [kind, text] of [['success', '许秋已经接到了林澄。'], ['failure', '林澄明确拒绝：“不用来接我。”'],
        ['abandon', '许秋决定放弃去接林澄的打算。']]) {
        const pre = initial(oldQuote);
        const raw = { messageRef: 'verdict', quote: text };
        const row = { id: record(pre).id, ...(kind === 'abandon' ? { abandon: raw } : { outcome: { ...raw, status: kind, strength: 48 } }) };
        const last = settle(pre, 'verdict', text, '16:50', [row]).state;
        const after = settle(last, 'at', '时钟报时。', '17:00').state;
        assert.notEqual(record(after).motivation.response, 'none', kind);
        assert.notEqual(after.characters[actor].desireProjections[0].window, 'forced', kind);
    }
    const pre = initial(oldQuote);
    const text = '许秋仍未收到回复。';
    const unknown = settle(pre, 'waiting', text, '15:00', [{ id: record(pre).id,
        outcome: { status: 'unknown', strength: 35, messageRef: 'waiting', quote: text } }]);
    assert.equal(record(unknown.state).frustration, record(pre).frustration);
    assert.equal(record(unknown.state).motivation.response, 'deferred');
    assert.ok(unknown.parsed.diagnostics.some(item => item.code === 'desire-outcome-still-pending'));
    const delayed = '路障没能移开，许秋未能来接；林澄没有拒绝。';
    const delayedState = settle(pre, 'delayed', delayed, '16:30', [{ id: record(pre).id,
        outcome: { status: 'failure', strength: 35, messageRef: 'delayed', quote: delayed } }]).state;
    assert.equal(record(settle(delayedState, 'at', '时钟响了。', '17:00').state).motivation.response, 'none');
});

test('a rescheduled commitment supersedes its old action and a real forced XML receipt authorizes only its own ignored desire（R-ACT-10、R-ACT-15）', () => {
    const first = initial('许秋说：“下午五点再接你。”');
    const old = record(first);
    const quote = '许秋说：“改为下午六点再接你。”';
    const replacement = { id: old.id, response: 'deferred', actionImpact: 20, responseEvidence: { messageRef: 'new', quote } };
    const changed = settle(first, 'new', quote, '17:00', [replacement]).state;
    assert.equal(record(changed).motivation.response, 'deferred');
    assert.notEqual(record(changed).motivation.lastActionEvidence, old.motivation.lastActionEvidence);
    const later = settle(changed, 'later', '钟声响了。', '18:00').state;
    assert.equal(record(later).motivation.response, 'none');
    const desire = { ...record(later), urgency: 100, drive: 80 };
    const receipt = buildTurnInjection({ ...injectionConfig, currentUserId: user, currentUserName: '林澄',
        current: [current('prompt', '许秋回来了。')], characters: { [actor]: {
            desire: { desires: [desire] }, desireProjections: [{ id: desire.id, window: 'forced', impulse: 0, rankScore: 100 }],
        } } });
    assert.match(receipt.xml, /must="true"/u);
    const target = { id: old.id, silenceKind: 'ignored' };
    const frame = prepareTurnFrame(later, { current: [current('next', '许秋一声不响地整理桌子。')],
        roles, currentUserId: user }, time('18:01'));
    const raw = JSON.stringify({ desire: { characters: [{ characterId: actor, desires: [target] }] } });
    for (const forcedDesires of [receipt.forcedDesires, [{ characterId: actor, id: desire.id }]]) {
        assert.equal(parseJudgeResponse(raw, { ...frame, forcedDesires }).sections.desire.characters[0].desires[0].silenceKind, 'ignored');
    }
    assert.equal(parseJudgeResponse(raw, { ...frame, forcedDesires: [] }).sections.desire.characters[0].desires[0].silenceKind, 'none');
});
