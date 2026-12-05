import test from 'node:test';
import assert from 'node:assert/strict';
import { bindSt } from '../src/st.js';
import { invalidateAnalysis, ROOT_KEY } from '../src/platform/context.js';
import {
    associatedWorldbookNames, createWorldbookRoleImporter, readWorldbookRoles,
} from '../src/platform/role-import.js';

const loreEntry = (uid, comment, content, extra) => ({ uid, comment, content, ...extra });

function setup({ entries = [], saveMetadata, loadBook, getAssociatedBooks } = {}) {
    const current = {
        characterId: 0,
        groupId: null,
        chatId: 'original-chat',
        chatMetadata: { world_info: '人物书' },
        name1: '当前用户',
        characters: [{ avatar: 'lin.png', name: '林澄', data: { nickname: '阿澄' } }],
    };
    let context = current;
    let saves = 0;
    const books = new Map([['人物书', { entries: Object.fromEntries(entries.map(entry => [entry.uid, entry])) }]]);
    bindSt({
        getContext: () => context,
        saveSettings() {},
        setExtensionPrompt() {},
        getRequestHeaders: () => ({}),
        async generateQuietPrompt() {},
        eventSource: { on() {} },
        eventTypes: {},
    });
    const importer = createWorldbookRoleImporter({
        getAssociatedBooks,
        loadBook: loadBook ?? (name => books.get(name)),
        async saveMetadata(...args) {
            saves++;
            return saveMetadata?.(...args);
        },
    });
    return {
        importer, current, books,
        saves: () => saves,
        switchTo(other) {
            context = other;
            invalidateAnalysis();
        },
    };
}

const confirmed = (entry, characterName = entry.suggestedName) => ({
    book: entry.book,
    entryId: entry.entryId,
    characterName,
    expectedContent: entry.content,
    expectedSourceSignature: entry.sourceSignature,
});

test('关联世界书覆盖聊天、角色卡、全局、人设和群组卡片，不扫描未绑定名称', () => {
    const context = {
        groupId: 0,
        groups: [{ id: 0, members: ['a.png', 'b.png'] }],
        characters: [
            { avatar: 'a.png', data: { extensions: { world: '角色甲' } } },
            { avatar: 'b.png', data: { extensions: { world: '角色乙' } } },
            { avatar: 'c.png', data: { extensions: { world: '路人书' } } },
        ],
        selected_world_info: ['全局书'],
        chatMetadata: { world_info: '聊天书' },
        powerUserSettings: { persona_description_lorebook: '人设书' },
        world_names: ['未绑定备份'],
    };
    const settings = {
        globalSelect: ['全局书', '另一全局'],
        charLore: [{ name: 'a', extraBooks: ['甲补充'] }, { name: 'c', extraBooks: ['路人补充'] }],
    };
    assert.deepEqual(associatedWorldbookNames(context, settings),
        ['聊天书', '全局书', '另一全局', '人设书', '角色甲', '甲补充', '角色乙']);
});

test('确认前只读。明确姓名和已知别名作建议，到处出现的人名与正则词不视为身份', async () => {
    const fixture = setup({ entries: [
        loreEntry(1, '姓名档案', '任职说明\n姓名：钟宁', { key: ['独立角色'] }),
        loreEntry(2, '旧昵称', '档案内容', { key: ['阿澄'] }),
        loreEntry(3, '含有名词的地点', '地点内容', { key: ['阿澄去过'] }),
        loreEntry(4, '正则', '查阅范围', { key: ['阿澄'], use_regex: true }),
        loreEntry(5, '关键词和声明冲突', '角色名：钟宁', { key: ['阿澄'] }),
        loreEntry(6, '日期不算姓名', '姓名：二〇二六年二月三日'),
        loreEntry(7, '两个人物', '姓名：甲\n角色名：乙'),
    ] });
    const { entries, failedBooks } = await fixture.importer.list();
    assert.deepEqual(failedBooks, []);
    assert.deepEqual(entries.map(row => row.suggestedName), ['钟宁', '林澄', '', '', '', '', '']);
    assert.equal(entries[1].matchedKeyword, '阿澄');
    assert.equal(entries[1].existingName, '林澄');
    assert.equal(entries[4].conflicting, true);
    assert.equal(fixture.current.chatMetadata[ROOT_KEY], undefined);
    assert.equal(fixture.saves(), 0);
});

test('书籍读取失败单独反馈，其余条目仍可预览', async () => {
    const fixture = setup({ entries: [loreEntry(1, '城市', '地理资料')],
        getAssociatedBooks: async () => ['缺失世界书', '人物书'] });
    const result = await fixture.importer.list();
    assert.equal(result.entries.length, 1);
    assert.deepEqual(result.failedBooks, ['缺失世界书']);
    assert.equal(fixture.saves(), 0);
});

test('手填名字后才保存且默认暂停，已确认的同一条目不能另名重复收录', async () => {
    const fixture = setup({ entries: [loreEntry(0, '未明确姓名的条目', '她曾是一名勘察员')] });
    fixture.current.chatMetadata[ROOT_KEY] = { inputFrame: { id: 1 } };
    const [row] = (await fixture.importer.list()).entries;
    await assert.rejects(fixture.importer.confirm(confirmed(row)), /填写/);
    const role = await fixture.importer.confirm(confirmed(row, '  夏桥  '));
    assert.equal(role.characterId, 'npc:夏桥');
    assert.equal(role.profile, '她曾是一名勘察员');
    assert.equal(role.trackingEnabled, false);
    assert.ok(Object.values(role.modules).every(module => module.analyze === false && module.inject === false));
    assert.deepEqual(fixture.current.chatMetadata[ROOT_KEY], { inputFrame: { id: 1 }, worldbookRoles: [role] });
    role.modules.emotion.analyze = true;
    assert.equal(readWorldbookRoles()[0].modules.emotion.analyze, false, '收录返回值不能改写聊天存档');
    const roles = readWorldbookRoles();
    roles[0].modules.emotion.inject = true;
    assert.equal(readWorldbookRoles()[0].modules.emotion.inject, false, '对读取副本的改动不能泄漏至存档');
    assert.equal((await fixture.importer.list()).entries[0].imported, true);
    await assert.rejects(fixture.importer.confirm(confirmed(row, '别名收录')), /已收录/);
    assert.equal(fixture.saves(), 1);
});

test('禁用和记忆条目仍显示但不能导入，卡片和用户同名不会被重复创建', async () => {
    const fixture = setup({ entries: [
        loreEntry(1, '禁用姓名条目', '姓名：阿南', { disable: true }),
        loreEntry(2, '历史内容', '<ANIMA_Chat_History_Container>内容</ANIMA_Chat_History_Container>'),
        loreEntry(3, '普通条目', '内容'),
    ] });
    const { entries } = await fixture.importer.list();
    assert.deepEqual(entries.map(row => row.canImport), [false, false, true]);
    for (const row of entries.slice(0, 2)) {
        await assert.rejects(fixture.importer.confirm(confirmed(row, '另一个名字')), /已停用或不能收录/);
    }
    for (const name of ['林澄', '阿澄', '当前用户']) {
        await assert.rejects(fixture.importer.confirm(confirmed(entries[2], name)), /已有同名/);
    }
    assert.equal(fixture.saves(), 0);
});

test('重复 ID、已改动内容和不再关联的书拒绝写入', async () => {
    const fixture = setup({ entries: [loreEntry(1, '公开档案', '姓名：钟宁')] });
    const [row] = (await fixture.importer.list()).entries;
    const source = fixture.books.get('人物书').entries;
    source[1].comment = '已修改的标题';
    await assert.rejects(fixture.importer.confirm(confirmed(row)), /有改动/);
    source[1].comment = '公开档案';
    source[2] = loreEntry(1, '同 ID 档案', '姓名：钟宁');
    await assert.rejects(fixture.importer.confirm(confirmed(row)), /身份不唯一/);
    delete source[2];
    delete fixture.current.chatMetadata.world_info;
    await assert.rejects(fixture.importer.confirm(confirmed(row)), /不关联/);
    assert.equal(fixture.saves(), 0);
});

test('异步读取期间切出又切回，旧确认仍作废且两个聊天都不获写入', async () => {
    let release;
    let loading;
    let entered;
    const enteredLoad = new Promise(resolve => { entered = resolve; });
    const source = { entries: { 1: loreEntry(1, '档案', '姓名：钟宁') } };
    const fixture = setup({ loadBook: () => {
        if (!loading) return source;
        return new Promise(resolve => {
            release = resolve;
            entered();
        });
    } });
    const [row] = (await fixture.importer.list()).entries;
    loading = true;
    const result = fixture.importer.confirm(confirmed(row));
    await enteredLoad;
    const other = { ...fixture.current, chatId: 'separate-chat', chatMetadata: {} };
    fixture.switchTo(other);
    fixture.switchTo(fixture.current);
    release(source);
    await assert.rejects(result, /已切换聊天/);
    assert.equal(fixture.current.chatMetadata[ROOT_KEY], undefined);
    assert.equal(other.chatMetadata[ROOT_KEY], undefined);
    assert.equal(fixture.saves(), 0);
});

test('存档写入失败时回滚，随后可以重试同一确认', async () => {
    let shouldFail = true;
    const fixture = setup({ entries: [loreEntry(1, '档案', '姓名：钟宁')],
        saveMetadata() { if (shouldFail) throw new Error('宿主保存失败'); } });
    const [row] = (await fixture.importer.list()).entries;
    await assert.rejects(fixture.importer.confirm(confirmed(row)), /宿主保存失败/);
    assert.equal(fixture.current.chatMetadata[ROOT_KEY], undefined);
    shouldFail = false;
    await fixture.importer.confirm(confirmed(row));
    assert.equal(readWorldbookRoles().length, 1);
});

test('双击确认也有且只有一个收录记录和一次保存', async () => {
    const fixture = setup({ entries: [loreEntry(1, '档案', '姓名：钟宁')] });
    const [row] = (await fixture.importer.list()).entries;
    const results = await Promise.allSettled([
        fixture.importer.confirm(confirmed(row)),
        fixture.importer.confirm(confirmed(row)),
    ]);
    assert.deepEqual(results.map(result => result.status), ['fulfilled', 'rejected']);
    assert.equal(readWorldbookRoles().length, 1);
    assert.equal(fixture.saves(), 1);
});
