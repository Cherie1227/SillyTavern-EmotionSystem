import test from 'node:test';
import assert from 'node:assert/strict';
import { ROLE_MODULES, createRoleSwitch, findPresentRoleIds, selectRoleQuota, suggestRoleImport } from '../src/domain/roles/index.js';

function role(characterId, modules = { emotion: { analyze: true } }, source = 'char') {
    return { characterId, modules, role: source };
}

function select({ roles, limit = 3, direction = 'analyze', currentUserId = 'player', ...options }) {
    return selectRoleQuota({ roles, limit, direction, currentUserId, ...options });
}

function ids(result) {
    return result.selected.map(({ characterId }) => characterId);
}

function readRelationsById(records) {
    return (characterId, targetId) => {
        assert.equal(targetId, 'player');
        return records[characterId];
    };
}

function relation(characterId, values, targetId = 'player') {
    return { characterId, targetId, values };
}

test('R-ROLE-02 缺失模块与方向按角色类别补齐，保留显式勾选', () => {
    const expectedModules = ['personality', 'relation', 'emotion', 'desire', 'state'];
    for (const [source, enabled] of [['user', false], ['improvised', false], ['char', true], ['npc', true]]) {
        const { characterSwitch, diagnostics } = createRoleSwitch({
            characterId: source,
            role: source,
            modules: { emotion: { analyze: !enabled } },
        });
        assert.equal(characterSwitch.role, source);
        assert.deepEqual(Object.keys(characterSwitch.modules), expectedModules);
        for (const [module, switches] of Object.entries(characterSwitch.modules)) {
            assert.deepEqual(switches, { analyze: module === 'emotion' ? !enabled : enabled, inject: enabled });
        }
        assert.deepEqual(diagnostics, []);
    }
});

test('R-ROLE-05 加载无状态的注入配置逐模块关掉并报告，保留已有状态的仅注入项', () => {
    const saved = Object.freeze({
        characterId: 'newcomer',
        role: 'improvised',
        modules: Object.freeze({
            emotion: Object.freeze({ analyze: true, inject: true }),
            desire: Object.freeze({ analyze: false, inject: true }),
            relation: Object.freeze({ analyze: false, inject: true }),
        }),
    });
    const { characterSwitch, diagnostics } = createRoleSwitch(saved, {
        hasModuleState: (id, module) => id === 'newcomer' && module === 'desire',
    });
    assert.deepEqual(characterSwitch.modules.emotion, { analyze: true, inject: false });
    assert.deepEqual(characterSwitch.modules.desire, { analyze: false, inject: true });
    assert.deepEqual(characterSwitch.modules.relation, { analyze: false, inject: false });
    assert.deepEqual(diagnostics, [
        { reason: 'missingModuleState', characterId: 'newcomer', module: 'relation' },
        { reason: 'missingModuleState', characterId: 'newcomer', module: 'emotion' },
    ]);
    assert.equal(saved.modules.emotion.inject, true);
});

test('无模块配置的名册角色补判定默认值，加载时只启用确有状态的注入（R-ROLE-02）', () => {
    const { characterSwitch, diagnostics } = createRoleSwitch({
        characterId: 'npc',
        role: 'npc',
    }, { hasModuleState: (_id, module) => module === 'state' });
    assert.deepEqual(characterSwitch.modules.personality, { analyze: true, inject: false });
    assert.deepEqual(characterSwitch.modules.state, { analyze: true, inject: true });
    assert.equal(diagnostics.length, 4);
    assert.deepEqual(createRoleSwitch({ role: 'char' }), {
        characterSwitch: null, diagnostics: [{ reason: 'invalidCharacterId' }],
    });
    const unknown = createRoleSwitch({ characterId: 'unknown', role: 'unknown' });
    assert.ok(Object.values(unknown.characterSwitch.modules).every(control => !control.analyze && !control.inject));
});

test('R-ROLE-07 用本轮稳定 speaker、清洗后的名字和已登记别名找在场者', () => {
    const roles = [
        { ...role('speaker'), characterName: '白岚' },
        { ...role('mention'), characterName: '寒舟' },
        { ...role('alias'), characterName: '江临', aliases: ['老江', ''] },
        { ...role('history'), characterName: '游九' },
    ];
    const currentMessages = [
        { speakerId: 'speaker', text: '她请寒舟过来，说老江已经离开了。' },
        { speakerId: 'unregistered', text: '阿九对他们说了最后一句话。' },
    ];
    const presentIds = findPresentRoleIds({ roles, currentMessages });
    assert.deepEqual([...presentIds].sort(), ['alias', 'mention', 'speaker']);
    const result = select({ roles, presentIds });
    assert.deepEqual(ids(result), ['speaker', 'mention', 'alias']);
    assert.deepEqual(result.skippedNotPresent, ['history']);
});

test('两个角色共享名称时文字证据不猜归属，准确 speaker 和唯一别名仍可辨认（R-ROLE-07）', () => {
    const roles = [
        { characterId: 'first', characterName: '阿月', aliases: ['月老师'] },
        { characterId: 'second', characterName: '阿月', aliases: ['红月', '月老师'] },
        { characterId: 'second', characterName: '阿月', aliases: ['红月'] },
    ];
    const ambiguous = findPresentRoleIds({
        roles,
        currentMessages: [{ speakerId: 'missing', text: '听说阿月和月老师在这里。' }],
    });
    assert.deepEqual([...ambiguous], []);
    const identified = findPresentRoleIds({
        roles,
        currentMessages: [{ speakerId: 'first', text: '他看到红月走过，又听见有人问阿月。' }],
    });
    assert.deepEqual([...identified].sort(), ['first', 'second']);
    const onlySpeaker = findPresentRoleIds({
        roles, currentMessages: [{ speakerId: 'first', text: '有人提起阿月。' }],
    });
    assert.deepEqual([...onlySpeaker], ['first']);
});

test('T-ROLE-07 导入候选完整列出，只建议角色卡和已出场的世界书角色（R-ROLE-06）', () => {
    const cards = [
        { characterId: 'card1', characterName: '江蓠' },
        { characterId: 'card2', characterName: '白霜' },
    ];
    const worldEntries = [
        { entryId: 'w1', characterId: 'npc1', characterName: '临照', isCharacter: true },
        { entryId: 'w2', characterId: 'npc2', characterName: '盐沙', aliases: ['盐师傅'], isCharacter: true },
        { entryId: 'w3', characterId: 'npc3', characterName: '柳灯', isCharacter: true },
        { entryId: 'place1', characterName: '南港', isCharacter: false },
        { entryId: 'place2', characterName: '风塔' },
    ];
    const historyMessages = [
        { speakerId: 'card1', text: '盐师傅正在风塔。', messageIndex: 50 },
        { speakerId: 'card1', text: '接下来去南港。', messageIndex: 70 },
    ];
    const result = suggestRoleImport({ cards, worldEntries, historyMessages, limit: 3 });
    assert.deepEqual(result.cards.map(row => [row.characterId, row.suggested]), [['card1', true], ['card2', true]]);
    assert.deepEqual(result.npcs.map(row => [row.entryId, row.suggested]), [['w1', false], ['w2', true], ['w3', false]]);
    assert.deepEqual(result.otherEntries.map(row => [row.entryId, row.suggested]), [['place1', false], ['place2', false]]);
    assert.deepEqual(result.suggestedIds, ['card1', 'card2', 'npc2']);
    assert.equal(result.npcs[1].firstAppearance, 50);
    assert.equal(worldEntries[1].suggested, undefined);
});

test('T-ROLE-08 角色卡超额时先取已出现卡，再按定义顺序填卡，世界书角色不抢名额（R-ROLE-07）', () => {
    const cards = ['card1', 'card2', 'card3', 'card4'].map((id, i) => ({ characterId: id, characterName: `卡片${i + 1}` }));
    const worldEntries = [{ entryId: 'npc', characterId: 'npc', characterName: '灯塔守卫', isCharacter: true }];
    const historyMessages = [
        { text: '灯塔守卫站岗。', messageIndex: 1 },
        { text: '卡片2在走廊。', messageIndex: 7 },
        { speakerId: 'card4', text: '我从长街走过。', messageIndex: 60 },
    ];
    const result = suggestRoleImport({ cards, worldEntries, historyMessages, limit: 3 });
    assert.deepEqual(result.suggestedIds, ['card2', 'card4', 'card1']);
    assert.deepEqual(result.cards.map(row => [row.characterId, row.suggested]), [
        ['card1', true], ['card2', true], ['card3', false], ['card4', true],
    ]);
    assert.equal(result.npcs[0].suggested, false);
});

test('R-ROLE-07 比较原楼位与出现轮数，同一楼的名字和别名只记一次', () => {
    const worldEntries = [
        { entryId: 'w1', characterId: 'first', characterName: '许安', aliases: ['许队'], isCharacter: true },
        { entryId: 'w2', characterId: 'more', characterName: '柳溪', aliases: ['小溪'], isCharacter: true },
        { entryId: 'w3', characterId: 'later', characterName: '午山', isCharacter: true },
    ];
    const historyMessages = [
        { speakerId: 'first', text: '许安说：“许队请柳溪、小溪留下。”', messageIndex: 4 },
        { text: '小溪来了。', messageIndex: 60 },
        { speakerId: 'later', text: '午山后来才到场。', messageIndex: 61 },
        { text: '午山买到了船票。', messageIndex: 63 },
        { text: '午山问能否上船。', messageIndex: 65 },
    ];
    const result = suggestRoleImport({ worldEntries, historyMessages, limit: 2 });
    assert.deepEqual(result.suggestedIds, ['more', 'first']);
    assert.deepEqual(result.npcs.map(row => [row.firstAppearance, row.appearanceCount]), [[4, 1], [4, 2], [61, 3]]);
});

test('保留已存手动角色和开关，已勾选者占一份既有名额，同 ID 来源只建议一次（R-ROLE-06）', () => {
    const savedOn = Object.freeze(role('manual1', Object.freeze({ emotion: Object.freeze({ analyze: true }) }), 'improvised'));
    const savedOff = Object.freeze(role('manual2', Object.freeze({ emotion: Object.freeze({ analyze: false }) }), 'improvised'));
    const cards = [
        { characterId: 'card', characterName: '七乘' },
        { characterId: 'card', characterName: '七乘' },
        { characterId: 'manual2', characterName: '紫萤' },
    ];
    const worldEntries = [
        { entryId: 'w1', characterId: 'card', characterName: '七乘', isCharacter: true },
        { entryId: 'w2', characterId: 'npc', characterName: '渔火', isCharacter: true },
    ];
    const result = suggestRoleImport({
        cards, worldEntries, manualRoles: [savedOn, savedOff], limit: 2,
        historyMessages: [{ text: '渔火见到了七乘。', messageIndex: 8 }],
    });
    assert.deepEqual(result.suggestedIds, ['card']);
    assert.deepEqual(result.cards.map(row => row.suggested), [true, false, false]);
    assert.deepEqual(result.npcs.map(row => row.suggested), [false, false]);
    assert.deepEqual(result.manualRoles, [savedOn, savedOff]);
});

test('世界书逐关键词精确匹配已登记角色，记录命中词且未确认条目不进预选（R-ROLE-06）', () => {
    const cards = [{ characterId: 'card', characterName: 'Éclair', aliases: ['Mira Flint'] }];
    const manualRoles = [{ ...role('manual', {}, 'improvised'), characterName: '暮雨', aliases: ['阿暮'] }];
    const worldEntries = [
        { entryId: 'name', keys: ['无关标签', ' Ｅ\u0301ＣＬＡＩＲ '] },
        { entryId: 'alias', keys: ['mIRA fLINT', 'éclair'] },
        { entryId: 'manual', keys: ['阿暮'] },
        { entryId: 'substring', keys: ['Mira', '关于 Éclair 的故事'] },
        { entryId: 'confirmedNpc', characterId: 'npc', characterName: '长栖', isCharacter: true, keys: ['长栖'] },
    ];
    const result = suggestRoleImport({ cards, worldEntries, manualRoles, limit: 3,
        historyMessages: [{ text: '陌生人在谈论关于 Éclair 的故事。长栖已到场。' }] });
    assert.deepEqual(result.npcs.map(row => row.characterId), ['npc']);
    assert.deepEqual(result.suggestedIds, ['card', 'npc']);
    assert.deepEqual(result.otherEntries.map(row => [row.entryId, row.suggested, row.sourceMatch]), [
        ['name', false, { status: 'matched', characterId: 'card', matchedKeyword: ' Ｅ\u0301ＣＬＡＩＲ ' }],
        ['alias', false, { status: 'matched', characterId: 'card', matchedKeyword: 'mIRA fLINT' }],
        ['manual', false, { status: 'matched', characterId: 'manual', matchedKeyword: '阿暮' }],
        ['substring', false, { status: 'unmatched' }],
    ]);
});

test('共享关键词和不同关键词指向多个已登记身份时都提示歧义（R-ROLE-06）', () => {
    const cards = [
        { characterId: 'a', characterName: 'Mira', aliases: ['Blue'] },
        { characterId: 'b', characterName: 'Grey', aliases: ['ＢＬＵＥ'] },
    ];
    const worldEntries = [
        { entryId: 'shared', keys: ['blue', 'Mira'] },
        { entryId: 'mixed', keys: ['Mira', '未知词', 'Grey'] },
    ];
    const result = suggestRoleImport({ cards, worldEntries, limit: 2 });
    assert.deepEqual(result.otherEntries.map(row => row.sourceMatch), [{ status: 'ambiguous' }, { status: 'ambiguous' }]);
    assert.deepEqual(result.npcs, []);
});

test('聊天中仅认可已知稳定说话者的名字，并排除明确标记的正则关键词（R-ROLE-07）', () => {
    const cards = [{ characterId: 'known', characterName: 'Mira', aliases: ['/月下/u'] }];
    const historyMessages = [
        { speakerId: 'known', speakerName: 'Shade', text: '外面的天暗了。' },
        { speakerId: 'unregistered', speakerName: 'Comet', text: '照明不太亮。' },
    ];
    const worldEntries = [
        { entryId: 'speaker', keys: ['SHADE'] },
        { entryId: 'unregistered', keys: ['Comet'] },
        { entryId: 'regexObject', keys: [{ text: 'Mira', isRegex: true }] },
        { entryId: 'regexString', keys: ['/月下/u'] },
        { entryId: 'regexEntry', keys: ['Mira'], isRegex: true },
        { entryId: 'literalObject', keys: [{ text: 'Mira', isRegex: false }] },
    ];
    const result = suggestRoleImport({ cards, historyMessages, worldEntries, limit: 3 });
    assert.deepEqual(result.otherEntries.map(row => row.sourceMatch), [
        { status: 'matched', characterId: 'known', matchedKeyword: 'SHADE' },
        { status: 'unmatched' },
        { status: 'unmatched' },
        { status: 'unmatched' },
        { status: 'unmatched' },
        { status: 'matched', characterId: 'known', matchedKeyword: 'Mira' },
    ]);
    assert.deepEqual(result.suggestedIds, ['known']);
});

test('T-X-36 仅超额时筛选在场角色，不用缺席角色补名额（R-X-19）', () => {
    const roles = ['a', 'b', 'c', 'd', 'e'].map(id => role(id));
    const result = select({ roles, presentIds: new Set(['c', 'd', 'e']) });
    assert.deepEqual(ids(result), ['c', 'd', 'e']);
    assert.deepEqual(result.skippedNotPresent, ['a', 'b']);
    assert.deepEqual(result.truncatedByQuota, []);

    const fewer = select({ roles, presentIds: new Set(['c', 'e']) });
    assert.deepEqual(ids(fewer), ['c', 'e']);
    assert.deepEqual(fewer.skippedNotPresent, ['a', 'b', 'd']);
    assert.deepEqual(fewer.truncatedByQuota, []);

    const belowLimit = select({ roles: [roles[1], roles[0]], presentIds: new Set() });
    assert.deepEqual(ids(belowLimit), ['b', 'a']);
    assert.deepEqual(belowLimit.skippedNotPresent, []);
});

test('T-X-36 强度为当前 user 六字段的最大绝对值，缺席与受配额淘汰独立（R-X-19）', () => {
    const roles = ['b', 'a', 'c'].map(id => role(id));
    const presentIds = new Set(['a', 'b']);
    for (const sign of [-1, 1]) {
        const getRelationship = readRelationsById({
            a: relation('a', { liking: sign * 90 }),
            b: relation('b', { liking: 60, trust: 60 }),
            c: relation('c', { trust: 100 }),
        });
        const result = select({ roles, limit: 1, presentIds, getRelationship });
        assert.deepEqual(ids(result), ['a']);
        assert.deepEqual(result.skippedNotPresent, ['c']);
        assert.deepEqual(result.truncatedByQuota, ['b']);
    }
});

test('T-X-36 同分按稳定 ID，字段无效、来源错人、目标为 NPC 均不抬高分数（R-X-19）', () => {
    const roles = ['z', 'other', 'invalid', 'a', 'mapped', 'badSubject', 'player'].map(id => role(id));
    const getRelationship = readRelationsById({
        a: relation('a', { trust: -60 }),
        z: relation('z', { resentment: 60 }),
        mapped: relation('mapped', { attachment: 72 }),
        invalid: relation('invalid', { liking: NaN, trust: Infinity, respect: '100', attachment: -99, tension: 101, resentment: null }),
        other: relation('other', { trust: 100 }, 'npc'),
        badSubject: relation('someoneElse', { trust: 100 }),
        player: relation('player', { trust: 100 }),
    });
    const result = select({
        roles,
        limit: 3,
        presentIds: new Set(roles.map(({ characterId }) => characterId)),
        getRelationship,
    });
    assert.deepEqual(ids(result), ['mapped', 'a', 'z']);
    assert.deepEqual(result.truncatedByQuota, ['badSubject', 'invalid', 'other', 'player']);
});

test('T-X-36 没有可唯一定位的 user 时跳过关系读取，按同分规则选人（R-X-19）', () => {
    const result = select({
        roles: [role('z'), role('a')],
        currentUserId: null,
        limit: 1,
        presentIds: new Set(['a', 'z']),
        getRelationship: () => assert.fail('缺少当前 user 时不应读任何关系'),
    });
    assert.deepEqual(ids(result), ['a']);
});

test('T-INT-13 判定与注入各自过滤模块、按角色计数，保留只注入不判定（R-X-19）', () => {
    const bothDirections = Object.fromEntries(ROLE_MODULES.map(module => [module, Object.freeze({ analyze: true, inject: true })]));
    const roles = Object.freeze([
        role('a', Object.freeze(bothDirections)),
        role('b', { desire: { analyze: true }, state: { inject: true } }),
        role('c', { relation: { inject: true } }),
        role('d', { state: { analyze: true, inject: true } }),
        role('e', { emotion: { analyze: false, inject: false } }),
    ]);
    const presentIds = new Set(['a', 'b', 'c', 'd']);
    const hasModuleState = (id, module) => (id === 'a' && module === 'emotion') || (id === 'c' && module === 'relation');
    const judge = select({ roles, direction: 'analyze', limit: 3, presentIds, hasModuleState });
    const inject = select({ roles, direction: 'inject', limit: 2, presentIds, hasModuleState });
    assert.deepEqual(judge.selected, [
        { characterId: 'a', modules: ROLE_MODULES },
        { characterId: 'b', modules: ['desire'] },
        { characterId: 'd', modules: ['state'] },
    ]);
    assert.deepEqual(inject.selected, [
        { characterId: 'a', modules: ['emotion'] },
        { characterId: 'c', modules: ['relation'] },
    ]);
    assert.deepEqual(judge.truncatedByQuota, []);
    assert.deepEqual(inject.truncatedByQuota, []);
    assert.equal(roles[2].modules.relation.inject, true);
});

test('按 ID 去重并沿用已解析的配置，角色来源不改配额（R-ROLE-01）', () => {
    const explicit = Object.freeze({ emotion: { analyze: true } });
    const roles = [
        role('a', explicit, 'improvised'),
        role('a', { personality: { analyze: true } }, 'char'),
        role('b', explicit, 'user'),
        role('c', {}, 'npc'),
        role('c', explicit, 'char'),
    ];
    const result = select({ roles, limit: 2, presentIds: new Set() });
    assert.deepEqual(result.selected, [
        { characterId: 'a', modules: ['emotion'] },
        { characterId: 'b', modules: ['emotion'] },
    ]);
    assert.deepEqual(result.skippedNotPresent, []);
});

test('T-INT-13 两侧各用其配额，同一角色可在一侧淘汰且另一侧入选（R-X-19）', () => {
    const roles = ['c', 'a', 'b', 'd', 'e'].map(id => role(id, { emotion: { analyze: id !== 'e', inject: true } }));
    const presentIds = new Set(['a', 'b', 'c', 'e']);
    const hasModuleState = id => id !== 'b' && id !== 'c';
    const getRelationship = readRelationsById({
        a: relation('a', { trust: 60 }),
        b: relation('b', { trust: 80 }),
        c: relation('c', { trust: 70 }),
        e: relation('e', { trust: 50 }),
    });
    const options = { roles, presentIds, hasModuleState, getRelationship };
    const judge = select({ ...options, direction: 'analyze', limit: 2 });
    const inject = select({ ...options, direction: 'inject', limit: 1 });
    assert.deepEqual(ids(judge), ['b', 'c']);
    assert.deepEqual(judge.skippedNotPresent, ['d']);
    assert.deepEqual(judge.truncatedByQuota, ['a']);
    assert.deepEqual(ids(inject), ['a']);
    assert.deepEqual(inject.skippedNotPresent, ['d']);
    assert.deepEqual(inject.truncatedByQuota, ['e']);
});

test('T-INT-17 手动只取合格的点名角色，超额按强度和 ID 截断且不筛在场（R-X-20）', () => {
    const roles = [
        role('z'), role('c'), role('a'),
        role('o', { emotion: { analyze: false }, desire: { inject: true } }),
        role('b', { relation: { analyze: true }, emotion: { analyze: false } }),
    ];
    const getRelationship = readRelationsById({
        a: relation('a', { respect: 60 }),
        c: relation('c', { liking: 60 }),
        b: relation('b', { liking: -90 }),
        z: relation('z', { trust: 100 }),
    });
    const result = select({
        roles,
        limit: 2,
        selectedIds: new Set(['c', 'b', 'a', 'o', 'unregistered']),
        presentIds: new Set(['z']),
        getRelationship,
    });
    assert.deepEqual(result.selected, [
        { characterId: 'b', modules: ['relation'] },
        { characterId: 'a', modules: ['emotion'] },
    ]);
    assert.deepEqual(result.skippedNotPresent, []);
    assert.deepEqual(result.truncatedByQuota, ['c']);
    assert.deepEqual(ids(select({ roles, selectedIds: new Set(['b']), presentIds: new Set() })), ['b']);
    assert.deepEqual(ids(select({ roles, selectedIds: new Set() })), []);
});
