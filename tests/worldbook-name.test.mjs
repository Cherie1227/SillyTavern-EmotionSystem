import test from 'node:test';
import assert from 'node:assert/strict';
import {
    prepareWorldbookRole, worldbookImportCandidates, worldbookRoleRows,
} from '../src/domain/roles/worldbook.js';

function proposals(entries, known = []) {
    return worldbookImportCandidates(worldbookRoleRows('示例人物书', { entries }), known);
}

test('明确的人物小标题、正文首行和字面关键词一致时，可以建议新角色名（R-ROLE-06）', () => {
    const [row] = proposals([{
        comment: '人物｜季宁', keys: ['小季', '季宁'], content: '季宁\n上一轮换班由熟人代替。',
    }]);
    assert.equal(row.suggestedName, '季宁');
    assert.equal(row.imported, false);
    const confirmed = prepareWorldbookRole(row, row.suggestedName, []);
    assert.equal(confirmed.characterName, '季宁');
    assert.equal(confirmed.trackingEnabled, false);
    assert.ok(Object.values(confirmed.modules).every(({ analyze, inject }) => !analyze && !inject));
});

test('无标题或标题与人名无关时，关键词和明确的人物档案字段可共同确认建议（R-ROLE-06）', () => {
    const basic = { key: ['河湾巡查', '程默'], content: '# 程默\n\n- **年龄**：二十九岁\n- **性别：女性**\n工作间在院子背面。' };
    const result = proposals([basic, { ...basic, title: '第十二条补充说明' }]);
    assert.deepEqual(result.map(row => row.suggestedName), ['程默', '程默']);
    assert.ok(result.every(row => row.canImport));
});

test('略改格式的明确姓名字段仍读出，冲突姓名和普通 Name 标签交给用户确认（R-ROLE-06）', () => {
    const result = proposals([
        { content: '- **角色姓名：** 周范' },
        { content: '- **姓名**：**张夏**' },
        { content: '**姓名：周范**\n**角色名**：张夏' },
        { key: ['静明园'], content: '<place>\n<name>静明园</name>\n</place>' },
        { content: '- **角色名**：杜__均' },
    ]);
    assert.deepEqual(result.map(row => row.suggestedName), ['周范', '张夏', '', '', '杜__均']);
    assert.ok(result.every(row => row.canImport));
});

test('词形、地点资料、缺少或冲突的角色依据与正则词都不会被猜成人名（R-ROLE-06）', () => {
    const body = '黎山\n年龄：30岁\n职业：木匠';
    const result = proposals([
        { comment: '黎山', key: ['黎山'], content: '黎山\n这是一处城墙外的废弃哨所。' },
        { comment: '地点|黎山', key: ['黎山'], content: '黎山\n外貌：绿地\n身份：公用地块' },
        { comment: '人物|黎丘', key: ['黎山'], content: body },
        { comment: '人物|黎山', key: ['黎山'], isRegex: true, content: body },
        { comment: '人物|黎山', key: ['黎'], content: body },
        { comment: '黎山', key: ['黎山'], content: '路上见到了黎山。\n年龄：30岁\n职业：木匠' },
        { comment: '黎山', key: ['黎山'], content: '黎山\n年龄：30岁\n年纪：三十岁' },
        { comment: '黎山', key: ['黎山'], content: '黎山\n角色名：\n年龄：30岁\n职业：木匠' },
    ]);
    assert.deepEqual(result.map(row => row.suggestedName), ['', '', '', '', '', '', '', '']);
    assert.ok(result.every(row => row.canImport && !row.imported));
});

test('旧的已登记名字或别名仍可从精确字面关键词里匹配（R-ROLE-06）', () => {
    const [row] = proposals([{ key: ['小范'], content: '额外背景资料。' }], [
        { characterId: 'role-1', characterName: '周范', aliases: ['小范'] },
    ]);
    assert.equal(row.suggestedName, '周范');
    assert.equal(row.existingName, '周范');
});

test('同一条目能逐名收录，分别保存原文中的连续角色片段（R-ROLE-06）', () => {
    const first = '闻溪把观测手记收在船舱。';
    const second = '青未在码头接过封好的信。';
    const source = { 7: { uid: 7, title: '旅团成员', content: `${first}\n${second}` } };
    const [entry] = proposals(source);
    const firstRole = prepareWorldbookRole(entry, '闻溪', [], [], { profileExcerpt: first });
    const secondRole = prepareWorldbookRole(entry, '青未', [], [firstRole], { profileExcerpt: second });
    assert.equal(firstRole.profile, first);
    assert.equal(secondRole.profile, second);
    assert.equal(firstRole.sourceEntryId, secondRole.sourceEntryId);
    assert.notEqual(firstRole.characterId, secondRole.characterId);
    assert.equal(prepareWorldbookRole(entry, '闻溪', []).profile, entry.content);
    const [updated] = worldbookImportCandidates(worldbookRoleRows('示例人物书', { entries: source }), [], [firstRole, secondRole]);
    assert.equal(updated.canImport, true);
    assert.equal(updated.imported, true);
    assert.deepEqual(updated.importedRoles, [
        { characterId: firstRole.characterId, characterName: '闻溪' },
        { characterId: secondRole.characterId, characterName: '青未' },
    ]);
});

test('同一条目第二个角色必须另选原文，拒绝重用、拼接、改写与已有角色名（R-ROLE-06）', () => {
    const first = '闻溪把观测手记收在船舱。';
    const second = '青未在码头接过封好的信。';
    const [entry] = proposals([{ content: `${first}\n${second}` }]);
    const imported = [prepareWorldbookRole(entry, '闻溪', [], [], { profileExcerpt: first })];
    assert.throws(() => prepareWorldbookRole(entry, '青未', [], imported), /已收录.*原文/);
    assert.throws(() => prepareWorldbookRole(entry, '青未', [], imported, { profileExcerpt: `${first}\n` }), /其他角色收录/);
    assert.throws(() => prepareWorldbookRole(entry, '青未', [], imported, { profileExcerpt: `船舱。${second}` }), /连续原文/);
    assert.throws(() => prepareWorldbookRole(entry, '青未', [], imported, { profileExcerpt: 14 }), /连续原文/);
    assert.throws(() => prepareWorldbookRole(entry, '闻溪', [], imported, { profileExcerpt: second }), /名单中已有/);
});

test('摘录跨行时保存原条目的换行与空白，折算后仍需是原文连续片段（R-ROLE-06）', () => {
    const [entry] = proposals([{ content: '航海记录\r\n闻溪\r\n  甲板上值夜\r在前舱换班\r\n青未负责点灯' }]);
    const editorExcerpt = '\n闻溪\n  甲板上值夜\n在前舱换班\n';
    const role = prepareWorldbookRole(entry, '闻溪', [], [], { profileExcerpt: editorExcerpt });
    assert.equal(role.profile, '\r\n闻溪\r\n  甲板上值夜\r在前舱换班\r\n');
    assert.throws(() => prepareWorldbookRole(entry, '青未', [], [role], {
        profileExcerpt: editorExcerpt.trim(),
    }), /其他角色收录/);
    assert.throws(() => prepareWorldbookRole(entry, '青未', [], [role], {
        profileExcerpt: '闻溪\n甲板上值夜',
    }), /连续原文/);
});
