import assert from 'node:assert/strict';
import test from 'node:test';
import { settleTurn } from '../src/domain/turn.js';
import { createRoleSwitch } from '../src/domain/roles/index.js';
import { roleProfileMaterials } from '../src/input/profile-materials.js';
import { createChatArchive } from '../src/platform/chat-archive.js';
import { currentPersonaMaterial, loadCharacterAuthorSources, loadPersonaMaterial } from '../src/platform/role-import.js';
import { createTurnRuntime } from '../src/platform/turn-runtime.js';

const actor = 'chuan.png';
const player = 'persona:jin.png';
const mainText = '贺川一向耐心细致，反复核对账册也不会烦躁。';
const extraText = '贺川遵守承诺，从不轻易更改约定。';
const foreignText = '姓名：沈岑\n总是毫无耐心地打断别人。';
const personaText = '负责调度船队，伙伴称她为阿瑾。';
const entry = (uid, content, comment, extra) => ({ uid, comment, content, ...extra });

test('未建档角色的明确署名不归给卡主，只有明确别名或本人资料能通过', () => {
    const people = [{ characterId:actor, characterName:'贺川' }, { characterId:'nan.png', characterName:'沈南' }];
    const mine = people[0];
    const publicText = '【公共背景】\n所有人使用同一张计划表。';
    const withAlias = '姓名：川舟\n别名：贺川\n面对复杂工作格外耐心。';
    assert.deepEqual(roleProfileMaterials([foreignText, withAlias, mainText], mine, people), [withAlias, mainText]);
    assert.deepEqual(roleProfileMaterials([{ text:'她习惯逐条核对规则。', title:'人物档案：沈岑' }], mine, people), []);
    assert.deepEqual(roleProfileMaterials([{ text:foreignText + '\n' + publicText, sharedBook:true }], mine, people), [publicText]);
    assert.deepEqual(roleProfileMaterials([{ text:mainText, sharedBook:true }], mine, people), []);
});

test('作者规则中的嵌套指标名称保留，明确标成另一角色档案的资料隔离', () => {
    const people = [{characterId:actor,characterName:'贺川'},{characterId:'nan.png',characterName:'沈南'}];
    const rules = '关系指标：\n  first:\n    name: 潮痕\n    range: 0～160\n  second:\n    name: 星火\n    range: 0～100';
    const block = rules + '\n人物档案：沈南\n   name: 沈南\n另一位角色。';
    const actual = roleProfileMaterials([block],people[0],people,{authorRules:true});
    assert.equal(actual.join('').trim(),rules);
});

test('只读取当前玩家人设，切换头像与旧人设描述冲突时使用已绑定的玩家档案', () => {
    const ctx = { name1:'顾瑾', userAvatar:'jin.png', powerUserSettings:{
        persona_description:'旧头像不该保留的假内容',
        persona_descriptions:{ 'jin.png':{ description:personaText }, 'other.png':{ description:'另一套人设' } },
    } };
    assert.deepEqual(currentPersonaMaterial(ctx, player), { playerId:player, name:'顾瑾', description:personaText });
    assert.equal(currentPersonaMaterial(ctx, 'persona:no-owner.png'), null);
    assert.equal(currentPersonaMaterial(ctx, null), null);
});

test('当前头像的常驻人设世界书用作前情，不读取旧玩家绑定和未激活的关键词条目', async () => {
    const ctx = { name1:'顾瑾', userAvatar:'jin.png', powerUserSettings:{
        persona_description_lorebook:'过时的活动页面',
        persona_descriptions:{
            'jin.png': { lorebook:'调度员资料' },
            'other.png': { lorebook:'别人的绑定资料' },
        },
    } };
    const reads = [];
    const result = await loadPersonaMaterial(ctx, player, async name => {
        reads.push(name);
        return { entries:[
            entry(1, '在渡口有自己的工位。', '常驻设定', { constant:true }),
            entry(2, '仅对话中检索到时才启用。', '动态资料', { constant:false }),
            entry(3, '已禁用。', '禁用定义', { constant:true, disable:true }),
            entry(4, '<recalledMemories>旧事</recalledMemories>', '[ANIMA_Chat_History_Container]', { constant:true }),
        ] };
    });
    assert.deepEqual(reads, ['调度员资料']);
    assert.deepEqual(result, { playerId:player, name:'顾瑾', materials:['在渡口有自己的工位。'] });
});

function host({ short = false } = {}) {
    const text = short ? '回来了。' : '贺川抬起头，看见顾瑾拿着花名册进门，两人把今日核查的顺序又对了一遍。';
    const ctx = {
        chatId:'chat-1', characterId:0, name1:'顾瑾', userAvatar:'jin.png',
        chatMetadata:{ world_info:'另一本聊天世界书' },
        chat:[{ name:'贺川', original_avatar:actor, mes:text }],
        powerUserSettings:{ persona_descriptions:{ 'jin.png':{ description:personaText }, 'y.png':{ description:'另一个人设' } } },
        characters:[{ avatar:actor, name:'贺川', shallow:true, data:{}, }, { avatar:'wan.png', name:'王维',
            data:{ extensions:{ world:'候选人所绑定的资料' } } }],
    };
    ctx.unshallowCharacter = async index => {
        ctx.characters[index] = { ...ctx.characters[index], shallow:false, data:{
            description:'工作习惯严谨', extensions:{ world:'贺川主书' },
            character_book:{ entries:[entry(5, mainText, '详细资料'), entry(6, '贺川做事不急不躁。', '内嵌补充')] },
        } };
    };
    const snapshots = [], sent = [], reads = [];
    const getWorldbookSources = (context, roles, signal, isCurrent) => loadCharacterAuthorSources(context, roles, {
        settings:{ globalSelect:['全局书'], charLore:[{ name:'chuan', extraBooks:['补充书'] }] },
        includeProfiles:true, includeMaterials:true, getContext:() => ctx, signal, isCurrent,
        loadBook(name) {
            reads.push(name);
            return { entries:name === '贺川主书' ? [entry(1, mainText, '详细资料'), entry(2, foreignText, '配角'),
                entry(3, 'disabled marker', '关闭资料', { disable:true }),
                entry(4, '<recalledMemories>召回不算角色基线</recalledMemories>', '[ANIMA_Chat_History_Container]')]
                : [entry(1, extraText, '补充条目')] };
        },
    });
    const cfg = { enabled:true, apiMode:'direct', apiUrl:'https://example.invalid', apiKey:'fixture', model:'fixture',
        judgeMode:'single', contextWindow:12, maxTokens:2000 };
    const roles = [{ ...createRoleSwitch({ characterId:actor, role:'char' }).characterSwitch, characterName:'贺川' }];
    if (short) {
        roles[0].modules.relation.analyze = false;
    }
    const archive = createChatArchive({ getContext:() => ctx, rulesVersion:'test', reduce:settleTurn, save:async () => {} });
    const runtime = createTurnRuntime({ archive, getContext:() => ctx, getConfig:() => cfg, getRoles:() => roles,
        getCurrentUserId:async () => player, getGuard:() => ({ isValid:() => true }), getWorldbookSources,
        authorStatuses(_context, _turn, _signal, _isCurrent, _markup, historyOptions) {
            snapshots.push(historyOptions.worldbookSources);
            return [];
        },
        publish() {},
        call:async (_cfg, messages) => {
            sent.push(messages);
            const roster = messages.map(({ content }) => {
                try { return JSON.parse(content); } catch { return null; }
            }).find(row => row?.roles);
            const index = roster.roles[0].materials.indexOf(mainText);
            const quote = ctx.chat.at(-1).mes;
            const current = messages.map(({ content }) => {
                try { return JSON.parse(content); } catch { return null; }
            }).find(row => row?.current)?.current.at(-1);
            return { content:JSON.stringify({
                ...(!short && { opening:{ characters:[{
                    characterId:actor, emotion:[{ rootId:'anger', sourceId:'错误即刻读数', value:100,
                        basis:{ materialIndex:index, quote:mainText }, still:{ messageRef:current.messageRef, quote } }],
                }] } }),
                personality:{ characters:[{
                characterId:actor, anchors:[{ code:'16', level:3, stability:'general', scope:'shared', materialIndex:index, quote:mainText }],
            }] } }) };
        } });
    return { runtime, ctx, archive, sent, snapshots, reads };
}

for (const short of [false, true]) test(short ? '只有世界书时短楼可建人格基线' : '正式判定实际传出角色绑定书与玩家人设', async () => {
    const { runtime, archive, sent, snapshots, reads } = host({ short });
    await runtime.initialize('fromNow', [actor]);
    const run = await runtime.run({ trigger:'manual', selectedIds:new Set([actor]) });
    assert.equal(run.status,'accepted');
    assert.deepEqual(reads,['贺川主书','补充书']);
    // This fixture's long reply names both people. Its model omits the entire
    // requested relationship section, so only that pair gets one follow-up.
    assert.equal(sent.length,short ? 1 : 2);
    const messages = sent[0];
    const serialized = messages.map(message => message.content).join('\n');
    assert.equal(serialized.split(mainText).length - 1, 1);
    assert.equal(serialized.split(personaText).length - 1, 1);
    for (const absent of [foreignText, '另一个人设', 'disabled marker', '召回不算角色基线']) assert.ok(!serialized.includes(absent));
    if (!short) {
        const supplement = JSON.parse(sent[1].at(-3).content);
        assert.deepEqual(supplement.relationshipStageInitIds,[actor]);
        assert.ok(supplement.relationshipRepairIssues.every(row=>row.characterId===actor && row.reason==='omitted'));
        assert.ok(sent[1].every(row=>![foreignText,'另一个人设','disabled marker','召回不算角色基线'].some(text=>row.content.includes(text))));
    }
    assert.ok(serialized.includes(extraText) && serialized.includes('贺川做事不急不躁。'));
    assert.ok(snapshots[0][0].profiles.includes(mainText));
    const view = await archive.open({ currentUserId:player });
    assert.ok(view.storedInput.sections.personality.characters[0].anchors[0].quote.includes(mainText));
    assert.equal(view.storedInput.opening, undefined);
});
