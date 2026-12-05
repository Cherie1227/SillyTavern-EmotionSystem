import test from 'node:test';
import assert from 'node:assert/strict';
import { worldbookImportCandidates } from '../core/worldbook-import.js';

const known = [{ characterId: 'a.png', characterName: '林澄', characterKind: 'card', aliases: ['阿澄'] }];
const entry = (title, fields = {}) => ({ title, entryId: title, sourceType: 'world', content: '档案内容', ...fields });

test('世界书列出明确姓名候选和其他条目，已登记别名只提示现有身份', () => {
    const [matched, declared, place, unclear] = worldbookImportCandidates([
        entry('旧称呼', { keys: ['阿澄'] }),
        entry('巡夜人档案', { declaredName: '钟宁' }),
        entry('图书馆', { keys: ['港大图书馆'] }),
        entry('线索', { keys: ['林澄去过'] }),
    ], known);
    assert.equal(matched.suggestedName, '林澄');
    assert.equal(matched.existingName, '林澄');
    assert.equal(matched.matchedKeyword, '阿澄');
    assert.equal(declared.suggestedName, '钟宁');
    assert.equal(declared.existingName, undefined);
    assert.equal(place.suggestedName, '');
    assert.equal(unclear.suggestedName, '');
    assert.equal(place.canImport, true);
});

test('声明与关键词冲突时不代填姓名，已收录的条目保留来源状态', () => {
    const [conflict, already, regex] = worldbookImportCandidates([
        entry('名册', { declaredName: '钟宁', keys: ['阿澄'] }),
        entry('角色档案', { declaredName: '林澄' }),
        entry('正则条目', { keys: ['阿澄'], keysAreRegex: true }),
    ], [{ ...known[0], sourceEntryId: '角色档案' }]);
    assert.equal(conflict.suggestedName, '');
    assert.equal(conflict.conflicting, true);
    assert.equal(already.imported, true);
    assert.equal(regex.suggestedName, '');
});
