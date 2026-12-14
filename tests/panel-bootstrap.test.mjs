import test from 'node:test';
import assert from 'node:assert/strict';
import { bindJudgementPanel } from '../src/panel/judgement.js';

function setup(existing = false) {
    const controls = {};
    for (const id of ['judge_preview', 'run_once', 'judge_result', 'judge_cancel', 'judge_attempt', 'chat_init',
        'init_title','init_mode','init_sources','init_anima','init_background','init_background_label','init_apply',
        'init_cancel','init_status','init_anima_label','init_fact_picker','init_fact_list','init_fact','init_rebuild']) {
        const listeners = new Map();
        controls[id] = { value: '', textContent: '', hidden: false, disabled: false,
            replaceChildren(...children) { this.children = children; this.value = children[0]?.value ?? ''; },
            addEventListener(type, fn) { listeners.set(type, fn); }, fire(type) { return listeners.get(type)?.(); } };
    }
    const root = { ownerDocument: { createElement: () => ({}) }, querySelector: selector => controls[selector.slice('#emov2_'.length)] };
    const context = { chatId: '甲聊天', name1: '小青', chatMetadata: {}, chat: [
        { name: '林深', mes: '他把旧书寄还了。' }, { name: '小青', is_user: true, mes: '现在走吗？' },
        { name: '林深', mes: '他推开门看见桌上多了一摞新书，走近看着她亲笔写下的题字。' }] };
    const ids = ['lin'];
    let callbacks, cancellations = 0, view = { roster: { roleIds: ids }, ...(existing && {
        init: { mode: 'quick', roleIds: ids }, known: true, storedInput: {} }) };
    const choices = [], runs = [];
    const pane = bindJudgementPanel(root, {
        getContext: () => context, getConfig: () => ({ contextWindow: 2 }),
        getParticipants: () => [{ kind: 'char', key: 'lin', name: '林深' }],
        makeRuntime(handlers) {
            callbacks = handlers;
            return { async listAnimaBackgrounds(id) { return [{ characterId:id, targetId:'u', sliceId:'2', collection:'甲聊天',
                messageIndex:0, messageRef:'m0', text:'林深和小青是好友。' }]; }, async initialize(mode, roleIds, options) {
                choices.push({ mode, roleIds, options });
                view = { init: { mode, roleIds }, roster: { roleIds } };
                callbacks.onView(view);
                return view;
            }, async run(options) { runs.push(options); return options.bootstrapOverride?.rebuild
                ? { status:'rebuilt',replayedFloors:5 } : { status: 'accepted' }; }, cancel() { cancellations++; } };
        },
    });
    callbacks.onView(view);
    return { controls, callbacks, choices, runs, pane, context, refresh: () => callbacks.onView(view), cancelled: () => cancellations };
}

test('看板可调用真实面板的手动判定接口，不用底层 runtime 冒充', async () => {
    const { pane, runs } = setup(true);
    const response = await pane.runManual({ roleIds: ['lin'], modules: { lin: { emotion: true } }, includeAuthor: false });
    assert.equal(response.status, 'accepted');
    assert.equal(response.message, '已保存到本聊天。');
    assert.equal(typeof pane.runtime.runManual, 'undefined');
    assert.deepEqual(runs[0].selectedIds, new Set(['lin']));
    assert.deepEqual(runs[0].moduleSwitches, { lin: { emotion: true } });
    assert.equal(runs[0].includeAuthorMarkup, false);
});

test('首次普通判定直接用快速建档，已有档案的普通重判不强制重新建档', async () => {
    const { controls, pane, choices, runs } = setup();
    assert.equal(controls.init_mode.value, 'quick');
    assert.equal(controls.chat_init.open, true);
    await pane.runLatest('lin');
    await pane.runLatest('lin');
    assert.equal(choices.length, 1);
    assert.deepEqual(choices[0], { mode: 'quick', roleIds: ['lin'], options: { mode: 'quick', useAnima: false } });
    assert.ok(runs.every(x => !Object.hasOwn(x, 'bootstrapOverride')));
});

test('手动选中一条已核对的 Anima 来源；重建和普通判定都不会把本楼选用的事实带回历史', async () => {
    const { controls: c, runs, pane } = setup(true);
    c.init_anima.checked = true;
    c.init_anima.fire('change');
    assert.equal(c.init_fact_picker.hidden,false);
    await c.init_fact_list.fire('click');
    c.init_fact.value='1';
    c.init_fact.fire('change');
    c.init_background.value='从文字框不应传出的事实';
    assert.equal(c.init_background.disabled,true);
    await c.init_apply.fire('click');
    assert.equal(runs[0].bootstrapOverride.animaFact.messageRef,'m0');
    assert.equal(runs[0].bootstrapOverride.backgroundFact,undefined);
    assert.equal(c.init_rebuild.hidden,false);
    await c.init_rebuild.fire('click');
    assert.deepEqual(runs[1].bootstrapOverride,{mode:'quick',useAnima:true,rebuild:true});
    assert.match(c.init_status.textContent,/回放 5 楼/u);
    await pane.runLatest('lin');
    assert.equal(runs[2].bootstrapOverride,undefined);
    c.init_mode.value='fromNow';
    c.init_mode.fire('change');
    assert.equal(c.init_rebuild.hidden,true);
});

test('显式完整回看可预估，刷新保留输入，背景仅提交给已选单人，普通重判不重复提交覆盖', async () => {
    const { controls: c, refresh, choices, runs, pane } = setup(true);
    c.init_mode.value = 'full';
    c.init_mode.fire('change');
    assert.match(c.init_status.textContent, /可回看 1 楼.*1 次/u);
    c.init_anima.checked = true;
    c.init_background.value = '两人分手后仍然按约定轮流照料小狗。';
    refresh();
    assert.equal(c.init_mode.value, 'full');
    assert.equal(c.init_anima.checked, true);
    assert.match(c.init_background_label.textContent, /林深 → 小青/u);
    await c.init_apply.fire('click');
    assert.deepEqual(runs[0].bootstrapOverride, { mode: 'full', useAnima: false, backgroundFact: c.init_background.value });
    await pane.runLatest('lin');
    assert.equal(choices.length, 0);
    assert.equal(runs[1].bootstrapOverride, undefined);
});

test('从本楼开始不会提交 Anima 或背景，切换聊天会清理草稿；进度支持取消', async () => {
    const { controls: c, callbacks, refresh, choices, pane, context, cancelled } = setup();
    c.init_anima.checked = true;
    c.init_background.value = '只适用于前一个聊天';
    c.init_mode.value = 'fromNow';
    c.init_mode.fire('change');
    assert.equal(c.init_sources.hidden, true);
    await c.init_apply.fire('click');
    assert.deepEqual(choices[0].options, { mode: 'fromNow', useAnima: false });
    callbacks.onBootstrapProgress({ phase: 'review', done: 2, total: 4, floors: 34 });
    assert.match(c.init_status.textContent, /2\/4 批.*34 楼/u);
    assert.equal(c.init_cancel.hidden, false);
    c.init_cancel.fire('click');
    assert.equal(cancelled(), 1);
    assert.equal(c.init_cancel.hidden, true);
    pane.resetChat();
    context.chatId = '其他聊天';
    callbacks.onView({ roster: { roleIds: ['lin'] } });
    assert.equal(c.init_background.value, '');
    assert.equal(c.init_anima.checked, false);
    assert.equal(c.init_mode.value, 'quick');
});

test('重置后角色管理手动判定与重新判定都不替用户保存默认值，明确保存仍可用', async () => {
    const { pane, context, controls, choices, runs } = setup();
    context.chatMetadata.emotion_system_v2 = { archive: { records: [] }, resetBackup: { archive: {} } };
    await pane.runLatest('lin');
    await pane.runManual({ roleIds: ['lin'] });
    assert.equal(choices.length, 0);
    assert.equal(runs.length, 2); // both go through the runtime reset guard
    controls.init_anima.checked = true;
    await controls.init_apply.fire('click');
    assert.equal(choices.length, 1);
    assert.equal(choices[0].options.useAnima, true);
});

test('看板取消覆盖等待初选写盘期间，不在保存结束后启动模型', async () => {
    const { pane, runs, cancelled } = setup();
    const gate = Promise.withResolvers();
    pane.runtime.initialize = () => gate.promise;
    const result = pane.runLatest('lin');
    pane.cancelJudgement();
    gate.resolve({});
    assert.equal((await result).status, 'cancelled');
    assert.equal(cancelled(), 1);
    assert.equal(runs.length, 0);
});
