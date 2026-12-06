import assert from 'node:assert/strict';
import test from 'node:test';
import { filterJudgeText } from '../src/input/filter.js';
import { readAuthorStatus } from '../src/judge/author-status.js';
import { buildJudgeTurn } from '../src/platform/judge-turn.js';
import { createRoleSwitch } from '../src/domain/roles/index.js';
import { settleTurn } from '../src/domain/turn.js';
import { parseJudgeResponse } from '../src/judge/response.js';
import { createChatArchive } from '../src/platform/chat-archive.js';
import { authorEntriesForTurn } from '../src/settings.js';
import { buildTurnInjection } from '../src/domain/injection/index.js';

const characterId = 'actor';
const player = 'persona:current';
const classes = { heading: 'author-status', title: 'author-title', label: 'author-label', value: 'author-value' };
const cell = (key, value) => `<div><span class="${classes.label}">${key}</span><span class="${classes.value}">${value}</span></div>`;
const panel = (title, cells) => `<details class="${classes.heading}"><summary class="${classes.title}">${title}</summary>${cells.join('')}</details>`;
const stage = '【阶段三：拉扯】（保持阶段三｜累积真实相处进度：第4天/30天）';
const played = panel('小程的进度', [cell('当前阶段', stage), cell('攻略值', '27%'), cell('资源值', '99')]);
const data = `正文有一处说攻略值99%。${played}${panel('表演标题', [cell('攻略值', '0%')])}`;
const source = {
    characterId, stages: ['陌生', '裂缝', '拉扯', '倒退', '真爱'],
    templates: [{ sourceId: 'card/status', text: panel('{{user}}的进度',
        [cell('当前阶段', '[填写阶段]'), cell('攻略值', '[累计数值]%'), cell('资源值', '[资源]')]),
        fields: [{ key: '当前阶段', kind: 'stage' }, { key: '攻略值', kind: 'number' }] }],
};
const current = text => ({ messageRef: 'm', speakerId: characterId, isUser: false, text });
const frame = {
    currentUserId: player, currentUserName: '小程', roles: [{ characterId, name: '小叶' }],
    current: [current(filterJudgeText(data).text)],
};
const read = (activeText, overrides = {}, sources = [source]) => readAuthorStatus({
    ...frame, current: [current(filterJudgeText(activeText).text)], ...overrides,
}, { sources, activeText });

test('D8 real turn input carries a verified author cell through settlement without requiring a model to repeat it（R-X-12）', () => {
    const role = { ...createRoleSwitch({ characterId, role: 'char' }).characterSwitch, characterName: '小叶' };
    const entry = { characterId, targetId: player, key: '攻略值', kind: 'number', range: [0, 100], mapsTo: 'liking' };
    const assess = (options = {}) => {
        const turn = buildJudgeTurn({
            chat: [{ is_user: false, name: '小叶', original_avatar: characterId,
                mes: (options.preface ?? '') + '小叶独自回到书店，站在窗前整理起当天采购的各种书籍和物品。' + (options.board ?? data) }],
            currentUserId: player, currentUserName: '小程', roles: [role], includeAuthorMarkup: true,
            preprocessRules: options.exclude ? [{ mode: 'exclude', format: 'tag', pattern: 'details' }] : [],
        });
        assert.equal(turn.ok, true);
        const frame = { ...turn.frame, ledgerEntries: options.entries ?? [entry] };
        const [author] = readAuthorStatus(frame, { sources: [source], activeText: turn.authorMarkup });
        const sections = options.sections?.(frame, author) ?? {};
        return settleTurn(undefined, { frame, timing: turn.timing, sections,
            relationshipStatuses: [{ characterId, author, authorEnabled: true }] });
    };
    const base = assess();
    assert.equal(base.characters[characterId].authorRelationship.state.entries[0].value, 27);
    assert.equal(base.characters[characterId].relationship.fields.liking, -46);
    const independent = assess({ entries: [{ ...entry, mapsTo: undefined }] });
    assert.equal(independent.characters[characterId].authorRelationship.state.entries[0].value, 27);
    assert.deepEqual(Object.values(independent.characters[characterId].relationship.fields), [0, 0, 0, 0, 0, 0]);
    assert.equal(independent.characters[characterId].relationship.stage, null);
    assert.deepEqual(independent.characters[characterId].relationship.changes, []);
    const excluded = assess({ exclude: true });
    assert.deepEqual(excluded.characters[characterId].authorRelationship.state.entries, []);
    assert.equal(excluded.characters[characterId].relationship.fields.liking, 0);
    assert.ok(excluded.characters[characterId].relationship.unobservedFields.includes('liking'));
    const alsoModel = assess({ sections(frame, author) {
        const repeated = author.readings.find(r => r.key === entry.key);
        return { external: { ledgerReadings: [{ ...repeated, characterId }] } };
    } });
    assert.deepEqual(alsoModel.characters[characterId].authorRelationship, base.characters[characterId].authorRelationship);
    const conflict = assess({ preface: '小叶的攻略值：51%\n', board: panel('小程的进度', [cell('攻略值', '27%')]), sections(frame) {
        const reading = { characterId, key: entry.key, rawText: '51%', quote: '小叶的攻略值：51%', messageRef: frame.current.at(-1).messageRef };
        const parsed = parseJudgeResponse(JSON.stringify({ external: { ledgerReadings: [reading] } }), frame);
        assert.equal(parsed.sections.external.ledgerReadings.length, 1, JSON.stringify([frame.current.at(-1).text, parsed.diagnostics]));
        return parsed.sections;
    } });
    assert.ok(conflict.diagnostics.some(row => row.code === 'conflicting-author-readings'));
    assert.deepEqual(conflict.characters[characterId].authorRelationship.state.entries, []);
});

test('从门槛前分支按本支读数回退，父分支重载按已锁阶段注入作者行为与关系（R-STOR-07、R-X-13、R-INJ-13、§10.7.6 第12项）', async () => {
    const stages = [{ name: '初识', from: 0, to: 29, behavior: '保持礼貌。' },
        { name: '托付', from: 30, to: 69, behavior: '主动关照。' }, { name: '亲近', from: 70, to: 100, behavior: '坦言心事。' }];
    const entry = { characterId, targetId: player, key: '攻略值', kind: 'number', mapsTo: 'liking', stages,
        stageMap: { 初识: 0, 托付: 2, 亲近: 4 }, stageFloorAfter: '托付' };
    const settings = { authorLedgerEnabled: true, authorGameInject: true, authorLedgerEntries: [entry] };
    const roles = [{ ...createRoleSwitch({ characterId, role: 'char' }).characterSwitch, characterName: '小叶' }];
    const currentUserId = player, currentUserName = '小程';
    let chat = { chatId: 'parent', characterId: 1, chat: [], chatMetadata: {} };
    const archive = createChatArchive({ getContext: () => chat, rulesVersion: 'authored-floor-test',
        reduce: settleTurn, save: async () => {}, hotLimit: 1 });
    async function commitReading(amount) {
        const mes = '小叶独自回到书店，站在窗前整理起当天采购的各种书籍和物品。'
            + panel('小程的进度', [cell('攻略值', amount + '%')]);
        chat.chat.push({ is_user: false, name: '小叶', original_avatar: characterId, mes });
        const view = await archive.open({ currentUserId });
        const turn = buildJudgeTurn({ chat: chat.chat, roles, currentUserId, currentUserName, includeAuthorMarkup: true });
        assert.ok(turn.ok);
        const frame = { ...turn.frame, ledgerEntries: authorEntriesForTurn(settings, [characterId], player) };
        const [author] = readAuthorStatus(frame, { sources: [source], activeText: turn.authorMarkup });
        const input = { frame, timing: turn.timing, relationshipStatuses: [{ characterId, author, authorEnabled: true }] };
        const present = state => buildTurnInjection({ characters: state.characters, roles, currentUserId,
            currentUserName, settings, current: frame.current });
        await archive.commit(view, { input, present });
        return (await archive.open({ currentUserId })).state;
    }
    await commitReading(12);
    await commitReading(91);
    const parentResult = await commitReading(11);
    const row = state => state.characters[characterId].authorRelationship.state.entries[0];
    assert.equal(row(parentResult).value, 11);
    assert.match(parentResult.injection, /<ledger key="攻略值" stage="托付"><behavior>主动关照。/u);
    assert.match(parentResult.injection, /field="liking" level="托付"/u);
    const parent = chat;
    chat = { ...structuredClone(parent), chatId: 'child' };
    chat.chat.length = 1;
    assert.equal(row((await archive.sync({ currentUserId })).state).stageName, '初识');
    const child = await commitReading(11);
    assert.equal(row(child).value, 11);
    assert.match(child.injection, /<ledger key="攻略值" stage="初识"><behavior>保持礼貌。/u);
    assert.match(child.injection, /field="liking" level="初识"/u);
    chat = parent;
    assert.deepEqual((await archive.open({ currentUserId })).state, parentResult);
});

test('reads current stage, author score and labeled progress from the registered markup（R-X-12）', () => {
    const [status] = read(data);
    assert.deepEqual([status.characterId, status.stageName, status.stageNumber], [characterId, '拉扯', 3]);
    assert.deepEqual(status.readings.map(({ key, rawText, stageName }) => [key, rawText ?? stageName]), [
        ['当前阶段', '拉扯'], ['累积真实相处进度', '第4天/30天'], ['攻略值', '27%'],
    ]);
    for (const item of status.readings) {
        assert.ok(frame.current[0].text.includes(item.quote));
        assert.equal(item.sourceId, 'card/status');
        assert.equal(item.messageRef, 'm');
        assert.match(item.evidenceId, /^[a-f\d]{64}$/u);
    }
});

test('only the active authorized role can supply a status panel for this persona（R-X-12）', () => {
    assert.deepEqual(read(data, { currentUserName: '另一位玩家' }), []);
    assert.deepEqual(read(data, { roles: [] }), []);
    assert.deepEqual(read(data, { current: [{ ...frame.current[0], speakerId: 'other' }] }), []);
    assert.deepEqual(read(data, { current: [{ ...frame.current[0], isUser: true }] }), []);
    assert.deepEqual(read(data, {}, [{ ...source, characterId: 'other' }]), []);
    assert.deepEqual(readAuthorStatus(frame, { activeText: data }), []);
    assert.deepEqual(readAuthorStatus(frame, { sources: [source], activeText: frame.current[0].text }), []);
});

test('filtered-out boards, template examples and lookalike panel headings cannot produce author readings（R-X-12）', () => {
    const filtered = filterJudgeText(data, { preprocessRules: [{ mode: 'exclude', format: 'tag', pattern: 'details' }] });
    assert.deepEqual(readAuthorStatus({ ...frame, current: [current(filtered.text)] }, {
        sources: [source], activeText: filtered.text + '\n攻略值 27%',
    }), []);
    assert.deepEqual(read(panel('小程的进度', [cell('当前阶段', '[填写阶段]'), cell('攻略值', '[累计数值]%')])), []);
    assert.deepEqual(read(played.replace('小程的进度', '另一条关系')), []);
    assert.deepEqual(read(played.replaceAll(classes.heading, 'unregistered')), []);
});

test('a status template reproduced inside a quoted or example block is not a live author readout（R-X-12）', () => {
    const fence = '\`\`\`';
    for (const markup of [
        '<blockquote><blockquote>玩家引用</blockquote>' + played + '</blockquote>',
        '<pre><code>' + played + '</code></pre>',
        '> ' + played,
        fence + 'html\n' + played + '\n' + fence,
    ]) assert.deepEqual(read(markup), []);
    assert.equal(read(fence + 'html\n示例\n' + fence + '\n' + data)[0].stageName, '拉扯');
});

test('an ambiguous field or mismatched stage does not suppress an independent verified field（R-X-12）', () => {
    const repeated = panel('小程的进度', [cell('当前阶段', stage), cell('攻略值', '27%'), cell('攻略值', '63%')]);
    const [ambiguous] = read(repeated);
    assert.equal(ambiguous.stageName, '拉扯');
    assert.ok(!ambiguous.readings.some(row => row.key === '攻略值'));
    const [badStage] = read(played.replace('阶段三：拉扯', '阶段二：拉扯'));
    assert.equal(badStage.stageName, undefined);
    assert.deepEqual(badStage.readings.map(row => row.rawText), ['27%']);
    assert.deepEqual(read(played + played), []);
});
