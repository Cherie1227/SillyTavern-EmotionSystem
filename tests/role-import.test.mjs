import test from 'node:test';
import assert from 'node:assert/strict';
import { bindSt } from '../src/st.js';
import { invalidateAnalysis, ROOT_KEY } from '../src/platform/context.js';
import {
    associatedWorldbookNames, createWorldbookRoleImporter, loadCharacterAuthorSources, readWorldbookRoles,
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

const confirmed = (entry, characterName = entry.suggestedName, profileExcerpt) => ({
    book: entry.book,
    entryId: entry.entryId,
    characterName,
    expectedContent: entry.content,
    expectedSourceSignature: entry.sourceSignature,
    profileExcerpt,
});

test('author status loads the selected card bindings and drops a response after the turn changes（R-X-10）', async () => {
    const { current } = setup();
    current.characters[0].data.extensions = { world: '角色玩法' };
    current.characters.push({ avatar: 'other.png', name: '旁人', data: { extensions: { world: '旁人的玩法' } } });
    const roles = [{ characterId: 'lin.png', modules: ['relationship'] }];
    const calls = [];
    let live = true;
    const options = {
        settings: { globalSelect: ['全局玩法'], charLore: [{ name: 'lin', extraBooks: ['专属补充'] }] },
        getContext: () => current, isCurrent: () => live, signal: new AbortController().signal,
        async loadBook(name) {
            calls.push(name);
            return { entries: name === '角色玩法' ? [loreEntry(1, '林澄与当前用户的关系阶段',
                '【阶段一：初遇】\n【阶段二：知己】')] : [] };
        },
    };
    const sources = await loadCharacterAuthorSources(current, roles, options);
    assert.deepEqual(calls, ['角色玩法', '专属补充']);
    assert.deepEqual(sources.map(({ characterId, stages }) => [characterId, stages]), [
        ['lin.png', ['初遇', '知己']],
    ]);
    const pending = loadCharacterAuthorSources(current, roles, options);
    live = false;
    assert.deepEqual(await pending, []);
});

test('关联世界书覆盖聊天、角色卡、全局、人设和群组卡片，不扫描未绑定名称（R-ROLE-06）', () => {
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

test('从当前 SillyTavern 角色主绑定和附加绑定列出条目，与条目标题是否写人名无关（R-ROLE-06）', async () => {
    const fixture = setup({
        getAssociatedBooks: context => associatedWorldbookNames(context, {
            charLore: [{ name: 'lin', extraBooks: ['附加书'] }],
        }),
    });
    delete fixture.current.chatMetadata.world_info;
    fixture.current.characterId = '0';
    fixture.current.characters[0].data.extensions = { world: '主世界书' };
    fixture.current.getWorldInfoNames = () => ['主世界书', '附加书', '未关联书'];
    fixture.books.set('主世界书', { entries: { 7: loreEntry(7, '第七场', '姓名：周远') } });
    fixture.books.set('附加书', { entries: { 7: loreEntry(7, '补充背景', '每天深夜回城。') } });
    fixture.books.set('未关联书', { entries: { 7: loreEntry(7, '无关人物', '姓名：李方') } });

    const { entries, books, loadedBooks, failedBooks } = await fixture.importer.list();
    assert.deepEqual(entries.map(({ book, title, suggestedName }) => [book, title, suggestedName]), [
        ['主世界书', '第七场', '周远'], ['附加书', '补充背景', ''],
    ]);
    assert.deepEqual(books, ['主世界书', '附加书']);
    assert.deepEqual(loadedBooks, books);
    assert.deepEqual(failedBooks, []);
    assert.equal(fixture.saves(), 0);
});

test('主世界书文件不存在时回读角色卡内嵌书，并保留读取失败的文件名（R-ROLE-06）', async () => {
    const fixture = setup();
    delete fixture.current.chatMetadata.world_info;
    fixture.current.characters[0].data.extensions = { world: '没有导入的世界书' };
    fixture.current.characters[0].data.character_book = {
        name: '卡面设定',
        entries: [
            { keys: ['夜班'], enabled: true, comment: '第七场', content: '姓名：周远' },
            { id: 4, keys: [], enabled: false, comment: '禁用项', content: '姓名：程远' },
        ],
    };
    // SillyTavern reports HTTP success with an empty placeholder for a missing file.
    fixture.current.getWorldInfoNames = () => [];
    fixture.books.set('没有导入的世界书', { entries: {} });

    const { entries, books, loadedBooks, failedBooks } = await fixture.importer.list();
    assert.deepEqual(entries.map(({ title, suggestedName, canImport }) => [title, suggestedName, canImport]), [
        ['第七场', '周远', true], ['禁用项', '程远', false],
    ]);
    assert.deepEqual(books, ['没有导入的世界书', entries[0].book]);
    assert.deepEqual(loadedBooks, [entries[0].book]);
    assert.deepEqual(failedBooks, ['没有导入的世界书']);
    const embedded = fixture.current.characters[0].data.character_book;
    assert.equal(Object.hasOwn(embedded.entries[0], 'id'), false);
    assert.equal(fixture.saves(), 0);
    const role = await fixture.importer.confirm(confirmed(entries[0]));
    assert.equal(role.sourceEntryId, entries[0].entryId);
    assert.equal(role.profile, '姓名：周远');
    assert.equal(Object.hasOwn(embedded.entries[0], 'id'), false);

    fixture.current.getWorldInfoNames = () => ['没有导入的世界书'];
    const updated = await fixture.importer.list();
    assert.deepEqual(updated.entries, []);
    assert.deepEqual(updated.loadedBooks, ['没有导入的世界书']);
    await assert.rejects(fixture.importer.confirm(confirmed(entries[0])), /不关联/);
});

test('未绑定独立世界书的群组简略卡片只加载当前成员，内嵌条目不因同名合并（R-ROLE-06）', async () => {
    const fixture = setup();
    const sharedBook = name => ({
        name: '世界书',
        entries: [{ id: 0, keys: [], enabled: true, content: '姓名：' + name }],
    });
    const { current } = fixture;
    current.chatMetadata = {};
    current.characterId = undefined;
    current.groupId = 'group-1';
    current.groups = [{ id: 'group-1', members: ['a.png', 'b.png'] }];
    current.characters = [
        { avatar: 'a.png', name: '聊天角色', shallow: true, data: { extensions: { world: '' } } },
        { avatar: 'b.png', name: '聊天角色', data: { character_book: sharedBook('江遥') } },
        { avatar: 'c.png', name: '未加入角色', shallow: true, data: { extensions: { world: '' } } },
    ];
    const hydrated = [];
    current.unshallowCharacter = async index => {
        hydrated.push(String(index));
        assert.equal(String(index), '0');
        current.characters[index] = { ...current.characters[index], shallow: false,
            data: { character_book: sharedBook('苏星') } };
    };

    const { entries, failedBooks } = await fixture.importer.list();
    assert.deepEqual(hydrated, ['0']);
    assert.deepEqual(failedBooks, []);
    assert.deepEqual(entries.map(({ suggestedName }) => suggestedName), ['苏星', '江遥']);
    assert.notEqual(entries[0].entryId, entries[1].entryId);
    assert.equal((await fixture.importer.confirm(confirmed(entries[1]))).characterName, '江遥');
});

test('确认前只读。明确姓名和已知别名作建议，到处出现的人名与正则词不视为身份（R-ROLE-06）', async () => {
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

test('书籍读取失败单独反馈，其余条目仍可预览（R-ROLE-06）', async () => {
    const fixture = setup({ entries: [loreEntry(1, '城市', '地理资料')],
        getAssociatedBooks: async () => ['缺失世界书', '人物书'] });
    const result = await fixture.importer.list();
    assert.equal(result.entries.length, 1);
    assert.deepEqual(result.failedBooks, ['缺失世界书']);
    assert.equal(fixture.saves(), 0);
});

test('旧版整条收录继续保留，复用条目时必须提供独立摘录（R-ROLE-06）', async () => {
    const fullBody = '她曾是一名勘察员。\n阿城负责城建档案。';
    const fixture = setup({ entries: [loreEntry(0, '未明确姓名的条目', fullBody)] });
    fixture.current.chatMetadata[ROOT_KEY] = { inputFrame: { id: 1 } };
    const [row] = (await fixture.importer.list()).entries;
    await assert.rejects(fixture.importer.confirm(confirmed(row)), /填写/);
    const role = await fixture.importer.confirm(confirmed(row, '  夏桥  '));
    assert.equal(role.characterId, 'npc:夏桥');
    assert.equal(role.profile, fullBody);
    assert.equal(role.trackingEnabled, false);
    assert.ok(Object.values(role.modules).every(module => module.analyze === false && module.inject === false));
    assert.deepEqual(fixture.current.chatMetadata[ROOT_KEY], { inputFrame: { id: 1 }, worldbookRoles: [role] });
    role.modules.emotion.analyze = true;
    assert.equal(readWorldbookRoles()[0].modules.emotion.analyze, false, '收录返回值不能改写聊天存档');
    const roles = readWorldbookRoles();
    roles[0].modules.emotion.inject = true;
    assert.equal(readWorldbookRoles()[0].modules.emotion.inject, false, '对读取副本的改动不能泄漏至存档');
    assert.equal((await fixture.importer.list()).entries[0].imported, true);
    await assert.rejects(fixture.importer.confirm(confirmed(row, '别名收录')), /选取.*原文/);
    assert.equal(fixture.saves(), 1);
    const priorRole = readWorldbookRoles()[0];
    const appended = await fixture.importer.confirm(confirmed(row, '阿城', '阿城负责城建档案。'));
    assert.deepEqual(readWorldbookRoles(), [priorRole, appended]);
    assert.equal(readWorldbookRoles()[0].profile, fullBody);
    assert.equal(fixture.saves(), 2);
});

test('同一条目可为不同角色逐个确认，依序保存各自的摘录（R-ROLE-06）', async () => {
    const firstExcerpt = '姓名：夏桥\n她曾是一名勘察员。';
    const secondExcerpt = '姓名：孙襄\n他在图书馆工作。';
    const fullBody = firstExcerpt + '\n\n' + secondExcerpt;
    const fixture = setup({ entries: [loreEntry(1, '同行者', fullBody)] });
    const [row] = (await fixture.importer.list()).entries;
    const first = confirmed(row, '夏桥', firstExcerpt);
    const second = confirmed(row, '孙襄', secondExcerpt);
    const firstSave = fixture.importer.confirm(first);
    const secondSave = fixture.importer.confirm(second);
    // UI controls can change while the first save finishes; a queued confirmed
    // role must use the name and excerpt captured at its own confirmation.
    second.characterName = '第三人';
    second.profileExcerpt = firstExcerpt;
    const roles = await Promise.all([firstSave, secondSave]);

    assert.deepEqual(roles.map(role => [role.characterName, role.profile, role.sourceEntryId]), [
        ['夏桥', firstExcerpt, row.entryId], ['孙襄', secondExcerpt, row.entryId],
    ]);
    assert.deepEqual(readWorldbookRoles(), roles);
    assert.equal(fixture.books.get('人物书').entries[1].content, fullBody);
    assert.equal(fixture.saves(), 2);
});

test('已收录的名称、别名和相同摘录不能再次收录，新增摘录必须逐字连续（R-ROLE-06）', async () => {
    const fixture = setup({ entries: [loreEntry(1, '同行者', '夏桥在测绘。 \n孙襄在打理图书馆。')] });
    const [row] = (await fixture.importer.list()).entries;
    await fixture.importer.confirm(confirmed(row, '夏桥', '夏桥在测绘。'));
    for (const excerpt of [undefined, '', ' \n ']) {
        await assert.rejects(fixture.importer.confirm(confirmed(row, '孙襄', excerpt)), /选取.*原文/);
    }
    for (const excerpt of ['孙襄在测绘。', '孙襄在工作。', 12]) {
        await assert.rejects(fixture.importer.confirm(confirmed(row, '孙襄', excerpt)), /连续原文/);
    }
    await assert.rejects(fixture.importer.confirm(confirmed(row, '孙襄', '夏桥在测绘。')), /已被.*收录/);
    await assert.rejects(fixture.importer.confirm(confirmed(row, '孙襄', '夏桥在测绘。 ')), /已被.*收录/);
    await assert.rejects(fixture.importer.confirm(confirmed(row, ' 夏桥 ', '孙襄在打理图书馆。')), /已有同名/);
    await assert.rejects(fixture.importer.confirm(confirmed(row, '阿澄', '孙襄在打理图书馆。')), /已有同名/);
    assert.equal(fixture.saves(), 1);

    // A changed entry needs fresh user confirmation even if the selected text survived.
    fixture.books.get('人物书').entries[1].content += '新补充的故事。';
    await assert.rejects(fixture.importer.confirm(confirmed(row, '孙襄', '孙襄在打理图书馆。')), /有改动/);
    const [updatedRow] = (await fixture.importer.list()).entries;
    const role = await fixture.importer.confirm(confirmed(updatedRow, '孙襄', '孙襄在打理图书馆。'));
    assert.equal(role.profile, '孙襄在打理图书馆。');
    assert.equal(fixture.saves(), 2);
});

test('禁用和记忆条目仍显示但不能导入，卡片和用户同名不会被重复创建（R-ROLE-06）', async () => {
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

test('重复 ID、已改动内容和不再关联的书拒绝写入（R-ROLE-06）', async () => {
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

test('异步读取期间切出又切回，旧确认仍作废且两个聊天都不获写入（R-ROLE-06）', async () => {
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

test('存档写入失败时回滚，随后可以重试同一确认（R-ROLE-06）', async () => {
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

test('双击确认也有且只有一个收录记录和一次保存（R-ROLE-06）', async () => {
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
