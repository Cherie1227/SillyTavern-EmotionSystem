import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTurnInjection } from '../../src/domain/injection/index.js';
import { buildGuides } from '../../src/domain/injection/guides.js';
import { lengthOf } from '../../src/domain/injection/xml.js';
import { EMOTION_ROOT_IDS } from '../../src/domain/emotion/index.js';
import { createRoleSwitch } from '../../src/domain/roles/index.js';

const roles = ['星川', '南浦', '白河'].map(characterName => ({
    ...createRoleSwitch({ characterId: characterName, role: 'char' }).characterSwitch, characterName,
}));
const characters = roles.map(({ characterId }) => ({ characterId, emotion: {
    roots: Object.fromEntries(EMOTION_ROOT_IDS.map((rootId, i) => [rootId, { rootId, value: 80 - i,
        sources: [{ evidenceId: '信', quote: '他将那封信放回了原处。' }] }])),
} }));
const current = roles.map(({characterId}) => ({ speakerId: characterId, text: '他还记得。' }));
const render = (settings = {}, options = {}) => buildTurnInjection({
    roles, characters, current, currentUserId: '玩家', currentUserName: '玩家',
    settings: { emotionTopN: EMOTION_ROOT_IDS.length, ...settings }, ...options,
});
const tree = xml => xml.match(/<characters>.*?<\/characters>|<characters\/>/su)?.[0] ?? '';
const blocks = xml => [...xml.matchAll(/<character .*?<\/character>/gsu)].map(match => match[0]);

test('分别放宽单人及全体预算可以超过原默认值；调低一项仍使用另一项', () => {
    const defaults = tree(render().xml);
    assert.ok(lengthOf(defaults) <= 1200);
    assert.ok(blocks(defaults).every(xml => lengthOf(xml) <= 400));
    const largeTotal = tree(render({ injectionTotalChars: 10000 }).xml);
    assert.equal(blocks(largeTotal).length, 3);
    assert.ok(blocks(largeTotal).every(xml => lengthOf(xml) <= 400));

    const largeBoth = tree(render({ injectionRoleChars: 3000, injectionTotalChars: 10000 }).xml);
    assert.ok(lengthOf(largeBoth) > 1200);
    assert.ok(blocks(largeBoth).every(xml => lengthOf(xml) > 400));
    const exact = lengthOf(largeBoth);
    assert.equal(tree(render({ injectionRoleChars: 3000, injectionTotalChars: exact }).xml), largeBoth);
    const shorter = tree(render({ injectionRoleChars: 3000, injectionTotalChars: exact - 1 }).xml);
    assert.ok(lengthOf(shorter) <= exact - 1);
    const smallRoles = tree(render({ injectionRoleChars: 80, injectionTotalChars: 150 }).xml);
    assert.ok(lengthOf(smallRoles) <= 150);
    assert.ok(blocks(smallRoles).every(xml => lengthOf(xml) <= 80));
    assert.equal(tree(render({ injectionRoleChars: -1, injectionTotalChars: 1.5 }).xml), defaults);
});

test('读法仅对实际开启的完整正文段落计字，保留决策及知情规则', () => {
    const guide = {
        brief: '雨🌧风', read_emotion: '请区分情绪。',
        read_desire: '稍后再约。'.repeat(300), read_relationship: '停',
    };
    const settings = { readingGuide: guide, injectDesire: false,
        injectPersonality: false, injectionGuideChars: 4 };
    const small = buildGuides(settings, false, true);
    assert.equal(small.reading, '<how_to_read><brief>雨🌧风</brief><read_relationship>停</read_relationship></how_to_read>');
    assert.match(small.decision, /逐人分清知情范围/u);
    const ample = buildGuides({ ...settings, injectionGuideChars: 5000 }, true, true);
    assert.match(ample.reading, /<read_emotion>请区分情绪。<\/read_emotion>/u);
    assert.doesNotMatch(ample.reading, /<read_desire>/u);
    assert.match(ample.reading, /<read_author_game>/u);
    const largerText = '灯'.repeat(1500);
    assert.ok(buildGuides({ readingGuide: { brief: largerText }, injectionGuideChars: 1500 }, false).reading.includes(largerText));
    const zero = render({ injectionGuideChars: 0 });
    assert.match(zero.xml, /<how_to_read><\/how_to_read>/u);
    assert.match(zero.xml, /逐人分清知情范围/u);
    assert.ok(tree(zero.xml).includes('<character '));
});

test('零额度略过受保护的满值欲望，空字符树也不会造成假超额', () => {
    const character = { characterId: roles[0].characterId,
        desire: { desires: [{ id: '寻灯', type: '寻灯', lifecycle: 'active', drive: 100, urgency: 100 }] },
        desireProjections: [{ id: '寻灯', window: 'forced', rankScore: 100, impulse: 100 }] };
    const options = { characters: [character] };
    assert.equal(render({}, options).forcedDesires.length, 1);
    const positive = render({ injectionRoleChars: 1, injectionTotalChars: 1 }, options);
    assert.equal(positive.forcedDesires.length, 1);
    assert.deepEqual(positive.diagnostics.filter(d => d.code.includes('over-budget')).map(d => d.code),
        ['forced-character-over-budget', 'forced-characters-over-budget']);
    for (const settings of [{ injectionTotalChars: 0 }, { injectionRoleChars: 0 },
        { injectionRoleChars: 0, injectionTotalChars: 1 }]) {
        const { xml, forcedDesires, diagnostics } = render(settings, options);
        assert.deepEqual(forcedDesires, []);
        assert.deepEqual(blocks(xml), []);
        if (settings.injectionTotalChars != null) assert.equal(tree(xml), '');
        assert.ok(!diagnostics.some(d => d.code.includes('over-budget')));
    }
});

test('大量同优先级欲望按原有稳定次序裁剪，分数更高的在紧预算内优先保留', () => {
    const wishes = Array.from({ length: 500 }, (_, i) => ({
        id: 'w' + String(i).padStart(3, '0'), type: i === 499 ? '找到旅伴' : i === 0 ? '打听去处' : '问清来意',
        lifecycle: 'active', drive: i === 499 ? 90 : 80, urgency: 80,
    }));
    const character = { characterId: roles[0].characterId, desire: { desires: wishes },
        desireProjections: wishes.map(w => ({ id: w.id, window: 'now', rankScore: w.drive, impulse: 50 })) };
    const project = (characters, settings) => render(settings, { characters }).xml;
    const leaders = { ...character, desire: { desires: [wishes[499], wishes[0]] } };
    const two = tree(project([leaders], { desireTopN: 500 }));
    assert.equal((two.match(/<desire /gu) ?? []).length, 2);
    const budget = lengthOf(two);
    const below = tree(project([character], { desireTopN: 500, injectionRoleChars: 10000, injectionTotalChars: budget }));
    assert.equal(below, two);
    const defaults = { desireTopN: 500, injectionRoleChars: 10000 };
    const one = tree(project([character], { ...defaults, injectionTotalChars: budget - 1 }));
    assert.match(one, /找到旅伴/u);
    assert.doesNotMatch(one, /打听去处|问清来意/u);
});

test('作者玩法上限按完整 XML 独立核算，精确到一个字符；超额同时移去玩法读法', () => {
    const authorLedger = { enabled: true, characterId: roles[0].characterId,
        entries: ['远山', '潮汐', '花期'].map(key => ({ key, stageName: '初见', behavior: '约好之后出发。'.repeat(5) })) };
    const run = injectionAuthorGameChars => render({ authorGameInject: true, injectionAuthorGameChars,
        injectionRoleChars: 0, injectionTotalChars: 0 }, { authorLedger });
    const large = run(2000).xml.match(/<author_game>.*?<\/author_game>/su)[0];
    const size = lengthOf(large);
    assert.ok(size > 200);
    assert.ok(run(size).xml.includes(large));
    for (const limit of [size - 1, 0]) {
        const { xml, diagnostics } = run(limit);
        assert.doesNotMatch(xml, /<author_game>|<read_author_game>/u);
        assert.ok(diagnostics.some(d => d.code === 'author-game-over-budget' && d.actual === size && d.budget === limit));
    }
    assert.match(run(size).xml, /逐人分清知情范围/u);
});
