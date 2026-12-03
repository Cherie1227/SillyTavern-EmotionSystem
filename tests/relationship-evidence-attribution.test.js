import test from 'node:test';
import assert from 'node:assert/strict';
import { readRelationshipResponse } from '../core/relationship-analysis.js';
import { applyRelationship, getRelationshipView } from '../core/relationship.js';

const characterId = 'keeper';
const characterName = '简仪';
const player = { key: 'traveler', name: '晚秋' };
const turnId = 'm23-s0-evidence';
const cardKey = 'grounded-evidence';
const world = 'world:active-author-entry';
const fields = ['liking', 'trust', 'care', 'romance', 'resentment'];
const names = ['好感', '信任', '牵挂', '恋慕', '怨恨'];
const context = { characterId, characterName, player, actorName: characterName, playerName: player.name,
    playerKey: player.key, actor: characterId, target: player.key, directPair: true, messageName: characterName };
const metric = (field, quote, value = 67, extras = {}) => ({ actor: characterId, target: player.key,
    field, quote, value, estimated: true, direction: 1, subjectSide: 'actor', ...extras });

function baseline(text, rows) {
    const profileFields = { [world]: text };
    const source = { ...context, cardKey, profileFields, requireMetricSubject: true };
    const report = readRelationshipResponse({ characterId, cardKey,
        baselines: rows.map(row => ({ source: world, owner: 'generic', scale: 'signed', ...row })),
        facts: [], stages: [], stageDefinitions: [], rules: [] }, source, true);
    return { report, view: getRelationshipView(applyRelationship(null, report, source), player.key) };
}

function observation(text, rows, history = [], { previous, ...sourceOverrides } = {}) {
    const source = { ...context, turnId, bodyText: text, backgroundTexts: history, profileFields: {}, ...sourceOverrides };
    const report = readRelationshipResponse({ characterId, turnId: source.turnId, effects: rows.map((row, index) => ({
        eventId: `${source.turnId}-evidence-${index}`, source: 'story', sourceType: 'present', current: true, kind: 'absolute', ...row,
    })), facts: [], stages: [] }, { ...source, targetMessage: { name: characterName, text },
        contextMessages: history.map(text => ({ text })) }, false);
    const saved = applyRelationship(previous, report, source);
    return { report, saved, view: getRelationshipView(saved, player.key) };
}

test('五项同人设读数分别核验分项，照章及当场情绪均不能写分', () => {
    const quotes = ['简仪对晚秋说，她的雨伞掉了。', '简仪对晚秋说，她只是刚才一时生气。',
        '简仪对晚秋说，这一刻替她担心是职责。', '简仪对晚秋说，她只是被炉子烤得脸红。',
        '简仪照章向晚秋问好。', '简仪很喜欢晚秋的雨伞。'];
    for (const evaluate of [baseline, observation]) {
        const rows = quotes.flatMap(quote => fields.map(field => metric(field, quote)));
        const { view } = evaluate(quotes.join('\n'), rows);
        assert.ok(view.fields.every(row => row.value === 0 && row.initialDefault));
        assert.deepEqual(view.changes, []);
    }
    const quote = '简仪对晚秋说，她忘了拿门票。';
    assert.equal(baseline(quote, [metric('liking', quote, 67, { owner: 'card', estimated: false })]).report.baselines.length, 0);
});

test('作者条目按同句占位角色及显式叙事视角取证，离开段落与多人同角色均不补猜', () => {
    const frame = '{{char}}的执念是从不愿失去{{user}}，这些年积怨仍像潮水一样反复涌来。';
    const fragment = '这些年积怨仍像潮水一样反复涌来。';
    const anchored = baseline(frame, [metric('resentment', fragment)]);
    assert.equal(anchored.report.baselines[0]?.subjectSide, 'actor');
    assert.equal(anchored.view.fields.find(row => row.field === 'resentment').value, 67);

    const named = '简仪在岛上守塔，晚秋乘另一艘船远行。叙事始终跟着岛上的简仪。';
    const quotes = ['第二年入冬，她频频惦记那位远行者的安危。',
        '每听到海防的消息，她都希望能和那位远行者约会，却把自己的心动误当成旧友之间的在意。',
        '旧争执过去以后，她对远行者的积怨至今未消。'];
    const rows = ['care', 'romance', 'resentment'].map((field, index) => metric(field, quotes[index], [67, 50, 67][index]));
    const proven = baseline(`${named}\n${quotes.join('\n')}`, rows);
    assert.deepEqual(proven.report.baselines.map(row => row.value), [67, 50, 67]);
    assert.equal(proven.view.fields.find(row => row.field === 'romance').awareness, 'unaware');
    assert.equal(baseline(`${named}\n\n${quotes.join('\n')}`, rows).report.baselines.length, 0);
    assert.equal(baseline(`${named}另一位领航员也远行。\n${quotes.join('\n')}`, rows).report.baselines.length, 0);
});

test('对白中的自怨或第三人积怨不会改写当前人设，肯定与明确无须分别结算', () => {
    const misdirected = ['简仪对晚秋说，自己一直记恨沈亭。', '简仪对晚秋说，自己怨恨命运。',
        '简仪对晚秋说，自己多年怨恨自己。'];
    for (const quote of misdirected) assert.equal(baseline(quote, [metric('resentment', quote)]).report.baselines.length, 0);
    const liking = '简仪确实对晚秋有好感。';
    const release = '简仪已经不再怨恨晚秋。';
    const text = `${liking}\n${release}`;
    const { report } = observation(text, [metric('liking', liking, 95), metric('romance', liking, 67),
        metric('resentment', release, 67), metric('resentment', release, 0)]);
    assert.deepEqual(report.effects.map(row => [row.field, row.value, row.estimated]), [['liking', 34, true], ['resentment', 0, false]]);
    const unresolved = '简仪对晚秋仍抱有怨恨，从未忘记这份怨恨。';
    const ongoing = '简仪对晚秋很牵挂，没有停止挂念她。';
    const neutral = '简仪并不厌恶晚秋。';
    assert.equal(observation([unresolved, ongoing, neutral].join('\n'), [metric('resentment', unresolved, 0),
        metric('care', ongoing, 0), metric('liking', neutral, -67)]).report.effects.length, 0);
});

test('五项直接当楼原句各自可作现时锚点，历史复述与回忆缺失锚点继续拒绝', () => {
    const quotes = names.map(name => `简仪对晚秋的${name}为67。`);
    const text = quotes.join('\n');
    const rows = fields.map((field, index) => metric(field, quotes[index], 67,
        index % 2 ? { currentQuote: '', estimated: false } : { estimated: false }));
    const current = observation(text, rows);
    assert.deepEqual(current.report.effects.map(row => row.currentQuote), quotes);
    assert.deepEqual(current.view.fields.map(row => row.value), [67, 67, 67, 67, 67]);
    assert.equal(observation(text, rows, [text]).report.effects.length, 0);
    for (const sourceType of ['recall', 'reinterpretation', 'first_learning']) {
        assert.equal(observation(text, rows.map(row => ({ ...row, sourceType }))).report.effects.length, 0);
    }
    const attachment = '简仪记得自己这段时间会反复惦记晚秋，连她是否安顿好也常常挂在心上。';
    assert.equal(observation(attachment, [metric('care', attachment)]).view.fields.find(row => row.field === 'care').value, 67);
    const less = '她发现，如今只是偶尔惦记晚秋是否顺利抵达。';
    const before = '简仪读完纸条，把书页翻过去。';
    assert.equal(observation(before + less, [metric('care', less, 30)]).view.fields.find(row => row.field === 'care').value, 30);
    assert.equal(observation(`另一位船员读完纸条，简仪在门口等候。${less}`, [metric('care', less, 30)]).report.effects.length, 0);
});

test('反向数值遵循正文明示的分项和方向，内心估值不从人设侧代算', () => {
    const number = '晚秋对简仪的信任明确为80。';
    const opinion = '晚秋非常信任简仪。';
    const wrong = '简仪对晚秋的信任为22。';
    const conditional = '简仪对晚秋的信任为67时才会给她钥匙。';
    const { report, view } = baseline([number, opinion, wrong, conditional].join('\n'), [
        metric('trust', number, 80), metric('trust', opinion, 64), metric('trust', wrong, 67), metric('trust', conditional, 67),
    ]);
    assert.deepEqual(report.baselines.map(row => [row.subjectSide, row.value, row.estimated]), [['user', 80, false]]);
    assert.equal(view.fields.find(row => row.field === 'trust' && row.subjectSide === 'user').value, 80);
    assert.equal(view.fields.find(row => row.field === 'trust' && !row.subjectSide).initialDefault, true);
});

test('分句对白沿用已辨认的说话人与听者，递物、轮换说话及第三方引语各自核验', () => {
    const passage = '简仪把票据往晚秋那边挪了挪，说：“可以。一起值夜这些天，我确实对你有好感。慢慢来也好。”';
    const short = '我确实对你有好感。';
    const group = { directPair: false };
    assert.equal(observation(passage, [metric('liking', passage, 34)], [], group).report.effects[0]?.value, 34);
    assert.equal(observation(passage, [metric('liking', short, 34)], [], group).report.effects[0]?.value, 34);
    const unspecified = '简仪停了停，终于开口：“这几天不见，我还是会偶尔惦记你。”';
    assert.equal(observation(unspecified, [metric('care', unspecified, 30)]).report.effects[0]?.value, 30);
    assert.equal(observation(unspecified, [metric('care', unspecified, 30)], [], group).report.effects.length, 0);
    const wrongPerson = '简仪望向沈亭，说：“可以。我确实对你有好感。”';
    const reporting = '简仪对晚秋说：“我只是把话带到，沈亭说自己很信任你。”';
    const turnChange = '简仪把票据递到晚秋手边，沈亭抢先说：“可以。我确实对你有好感。”';
    assert.equal(observation(wrongPerson, [metric('liking', wrongPerson, 34)]).report.effects.length, 0);
    assert.equal(observation(reporting, [metric('trust', reporting, 64)]).report.effects.length, 0);
    assert.equal(observation(turnChange, [metric('liking', turnChange, 34)]).report.effects.length, 0);
});

test('已核实的方向保留真正的限定事务，同名人物不会产生额外的人名范围', () => {
    const forward = '简仪对晚秋的好感为-34。';
    const reverse = '晚秋对简仪的信任为80。';
    const item = '简仪对晚秋在《晚秋》展品保管上的信任为34。';
    const { report } = baseline([forward, reverse, item].join('\n'), [metric('liking', forward, -34, { scope: '晚秋' }),
        metric('trust', reverse, 80, { scope: '简仪', owner: 'card' }), metric('trust', item, 34, { scope: '晚秋' })]);
    assert.deepEqual(report.baselines.map(row => [row.field, row.scope, row.subjectSide]),
        [['liking', '', 'actor'], ['trust', '', 'user'], ['trust', '晚秋', 'actor']]);
});

test('相邻旁白中的人物意向可提供读数方向，情节意向本身不当作关系证据', () => {
    const prefix = '简仪尚未察觉自己已经心动。';
    const imagined = '她想象有一天能以恋人的身份走在晚秋身边。';
    const thought = '她希望下次能和晚秋正式约会。';
    for (const quote of [imagined, thought]) {
        const body = prefix + quote;
        const full = observation(body, [metric('romance', body, 95)]).report.effects[0];
        assert.equal(full?.value, 50);
        assert.equal(full?.awareness, 'unaware');
        assert.equal(observation(body, [metric('romance', quote, 50)]).report.effects[0]?.value, 50);
        const shifted = `简仪继续读信，沈亭走进门。${quote}`;
        assert.equal(observation(shifted, [metric('romance', quote, 50)]).report.effects.length, 0);
        const intervening = `${prefix}沈亭开口说起海上的事。${quote}`;
        assert.equal(observation(intervening, [metric('romance', quote, 50)]).report.effects.length, 0);
        assert.equal(observation(`${prefix}\n\n${quote}`, [metric('romance', quote, 50)]).report.effects.length, 0);
    }
    const administrative = '简仪放下便签。她打算和晚秋换班。';
    assert.equal(observation(administrative, [metric('trust', administrative)]).report.effects.length, 0);
});

test('角色现在意识到自己早已动心时，同一对象的恋慕从未自知更新至自知', () => {
    const privateFeeling = '简仪对晚秋早有了恋心，只是还没意识到自己喜欢她。';
    const start = observation(privateFeeling, [metric('romance', privateFeeling, 50)]);
    assert.equal(start.view.fields.find(row => row.field === 'romance').awareness, 'unaware');

    const awareness = '简仪现在意识到自己早已对晚秋动心。';
    const updated = observation(awareness, [metric('romance', awareness, 50, { awareness: 'unaware' })],
        [privateFeeling], { previous: start.saved, turnId: 'm24-s0-evidence' });
    assert.equal(updated.report.effects[0]?.awareness, 'aware');
    assert.equal(updated.view.fields.find(row => row.field === 'romance').awareness, 'aware');

    const other = '简仪现在意识到自己早已对沈亭动心。';
    const differentPair = observation(other, [metric('romance', other, 50)], [privateFeeling],
        { previous: start.saved, turnId: 'm24-s0-evidence' });
    assert.equal(differentPair.report.effects.length, 0);
    assert.equal(differentPair.view.fields.find(row => row.field === 'romance').awareness, 'unaware');
});
