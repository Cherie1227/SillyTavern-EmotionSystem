import test from 'node:test';
import assert from 'node:assert/strict';
import { bindInputPanel } from '../src/panel/intake.js';
import { listParticipants, resolveSwitch } from '../src/panel/roster.js';
import { bindWorldbookRolePanel } from '../src/panel/worldbook-roles.js';
import { makeGuard } from '../src/platform/context.js';
import { installEventHooks } from '../src/platform/events.js';
import { bindSt } from '../src/st.js';

function panel(ids) {
    const elements = new Map();
    function make(tag) {
        const listeners = new Map();
        return {
            tag, children: [], value: '', textContent: '', disabled: false, hidden: false,
            append(...children) { this.children.push(...children); },
            replaceChildren(...children) { this.children = children; },
            setAttribute() {},
            addEventListener(event, callback) { listeners.set(event, callback); },
            fire(event) { return listeners.get(event)?.(); },
        };
    }
    for (const id of ids) elements.set(id, make(id));
    return { ownerDocument: { createElement: make }, querySelector: id => elements.get(id.slice(1)) };
}

function childMatching(node, predicate) {
    if (predicate(node)) return node;
    for (const child of node.children) {
        const match = childMatching(child, predicate);
        if (match) return match;
    }
    return undefined;
}

test('试读面板用实楼窗口和暂存规则，并把明确保存与试读分开（v2 §12.1 正文预处理，自包含用例 R-TST-05）', () => {
    const root = panel(['emov2_input_rules', 'emov2_input_status', 'emov2_input_body', 'emov2_input_rule_add',
        'emov2_input_rules_save', 'emov2_input_preview']);
    const get = id => root.querySelector(`#emov2_${id}`);
    const chat = [
        { mes: '更早的正文', is_user: true },
        { mes: '已经隐藏', is_system: true },
        { mes: '只有变量块<updatevariable>删除</updatevariable>', is_user: true },
        { mes: '<!-- SDC-start | date=2026-12-05 | time=10:00 -->' + '甲'.repeat(19) + '{{getvar::tail}}<details>折叠</details>' },
    ];
    let saved;
    bindInputPanel(root, {
        getConfig: () => ({ contextWindow: 2, preprocessRules: [], excludeVariableUpdates: true }),
        getContext: () => ({ chat, variables: { local: new Map([['tail', '乙']]) } }),
        saveRules(value) { saved = value; },
    });
    get('input_rule_add').fire('click');
    const [toggle, , , pattern] = get('input_rules').children[0].children;
    toggle.checked = true;
    toggle.fire('change');
    pattern.value = 'details';
    pattern.fire('input');
    get('input_preview').fire('click');
    assert.equal(saved, undefined);
    assert.equal(get('input_body').textContent, '甲'.repeat(19) + '乙');
    assert.match(get('input_status').textContent, /语境 1 条 · 时间点 1 · 未展开读宏 0/u);
    get('input_rules_save').fire('click');
    assert.equal(saved[0].pattern, 'details');
});

test('世界书候选面板只在确认后提交用户填的姓名和看到的版本（R-ROLE-06）', async () => {
    const root = panel(['emov2_role_import', 'emov2_role_import_refresh', 'emov2_role_status', 'emov2_role_entries']);
    const get = id => root.querySelector(`#emov2_${id}`);
    const calls = [];
    let listReads = 0;
    let completeConfirmation;
    bindWorldbookRolePanel(root, {
        importer: {
            async list() {
                listReads++;
                return { entries: [{
                    entryId: '夜巡档案', book: '测试书', title: '夜巡档案', suggestedName: '',
                    content: '条目正文', sourceSignature: 'rev1', canImport: true,
                }], failedBooks: [] };
            },
            async confirm(request) {
                calls.push(request);
                await new Promise(resolve => { completeConfirmation = resolve; });
                return { characterName: request.characterName };
            },
        },
        getKnownCharacters: () => [],
        onImported() {},
    });
    await get('role_import_refresh').fire('click');
    assert.equal(calls.length, 0);
    const others = get('role_entries').children.find(node => node.tag === 'details');
    const input = childMatching(others, node => node.tag === 'input');
    const confirm = childMatching(others, node => node.textContent === '确认收录');
    assert.equal(confirm.disabled, true);
    input.value = '唐宁';
    input.fire('input');
    const saving = confirm.fire('click');
    await get('role_import_refresh').fire('click');
    assert.equal(listReads, 1, '确认保存期间的重读不能覆盖当前操作');
    completeConfirmation();
    await saving;
    assert.deepEqual(calls, [{ entryId: '夜巡档案', book: '测试书', characterName: '唐宁',
        expectedContent: '条目正文', expectedSourceSignature: 'rev1' }]);
    assert.match(get('role_status').textContent, /待首次判定/u);
});

test('角色名单仅包括登记角色和已确认收录的角色（R-ROLE-06）', () => {
    bindSt({ getContext: () => ({
        name1: '玩家', characterId: 0, characters: [{ avatar: 'actor.png', name: '杨芮' }],
        chat: [{ name: '临时旁白', mes: '未登记的角色。' }],
    }) });
    const people = listParticipants({ importedRoles: [
        { characterId: 'known:npc', characterName: '唐宁', trackingEnabled: false },
    ] });
    assert.deepEqual(people.map(person => person.name), ['玩家', '杨芮', '唐宁']);
    assert.equal(people[2].paused, true);
    assert.equal(resolveSwitch({ injectEmotion: true }, '__user__', 'injectEmotion'), false);
});

test('切聊天事件使旧候选失效，即使切回同一个聊天标识（R-STOR-06）', () => {
    const listeners = new Map();
    bindSt({
        getContext: () => ({ chatId: 'a' }),
        eventTypes: { CHAT_CHANGED: 'chat_changed' },
        eventSource: { on(key, listener) { listeners.set(key, listener); } },
    });
    const guard = makeGuard();
    installEventHooks({ CHAT_CHANGED() {} });
    listeners.get('chat_changed')();
    assert.equal(guard.isValid(), false);
});
