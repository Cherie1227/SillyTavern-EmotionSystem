import assert from 'node:assert/strict';
import test from 'node:test';
import { parseJudgeResponse } from '../src/judge/response.js';
import { mergeJudgedTurn } from '../src/platform/turn-runtime.js';
import { reduceRelationshipTurn } from '../src/domain/relationship/index.js';
import { settleTurn } from '../src/domain/turn.js';
import { createChatArchive } from '../src/platform/chat-archive.js';
import { ROOT_KEY } from '../src/platform/context.js';
import { CURRENT_RELATIONSHIP_INPUT_VERSION } from '../src/domain/relationship/values.js';

const characterId = 'xu.png';
const targetId = 'persona:lin';
const quote = '与{{user}}的关系：十分亲近。';
const reading = { characterId, key: '攻略值', rawText: '27%', messageRef: 'reply', quote: '许秋的攻略值：27%' };
const initial = { source: 'card', stage: 3, position: 0.6, materialIndex: 0, quote };

function frame(materials = [quote]) {
    return { relationshipInputVersion: CURRENT_RELATIONSHIP_INPUT_VERSION,
        currentUserId: targetId, currentUserName: '林澄', roles: [{ characterId, name: '许秋', modules: ['relationship'], materials }],
        allowRelationshipInitialization: true, relationshipInitIds: [characterId],
        current: [{ messageRef: 'reply', turnId: '204', speaker: '许秋', speakerId: characterId, isUser: false,
            text: '许秋和林澄是熟人。许秋的攻略值：27%。许秋对林澄多了一分好感。' }],
        ledgerEntries: [{ characterId, targetId, key: '攻略值', mapsTo: 'liking' }] };
}

function judged(frozen, relationship, readings = []) {
    const result = parseJudgeResponse(JSON.stringify({ relationship: { characters: relationship },
        ...(frozen.ledgerEntries.length && { external: { ledgerReadings: readings } }) }), frozen);
    assert.deepEqual(result.diagnostics, []);
    return { frame: frozen, sections: result.sections, failedSections: result.failedSections, evaluatedRoles: frozen.roles };
}

const actor = values => ({ characterId, targetId, effects: [], ...values });
const rows = input => input.sections.relationship.characters;
const external = input => input.sections.external.ledgerReadings;

function repeatTrustReading(text, basis, fieldEvidence) {
    const frozen = frame();
    frozen.current[0].text = text;
    const original = judged(frozen, [actor({ baselines: [{ field: 'trust', value: 37, source: 'current',
        messageRef: 'reply', quote: basis, ...(fieldEvidence && { fieldEvidence }) }] })]);
    const rerun = judged(frozen, [actor({ effects: [{ field: 'trust', direction: 1, grade: 'light', strength: 30,
        matter: '对林澄的信任', messageRef: 'reply', quote: text }] })]);
    assert.equal(rows(original)[0].baselines[0].value, 37);
    const originalOutput = structuredClone(rerun);
    const merged = mergeJudgedTurn(original, rerun);
    assert.deepEqual(rerun, originalOutput);
    return { row: rows(merged)[0], relation: settleTurn(undefined, merged).characters[characterId].relationship };
}

test('同楼重判把原有信任复述成普通观察，保留37分并消除该句的重复事件', () => {
    const text = '许秋信任林澄。';
    const { row, relation } = repeatTrustReading(text, text);
    assert.equal(row.baselines[0].value, 37);
    assert.deepEqual(row.effects, []);
    assert.equal(relation.fields.trust, 37);
    assert.deepEqual(relation.changes, []);
});

test('同楼重判在重叠引文中核实明确变化，优先保留变化且不会叠加旧基线', () => {
    const basis = '同时许秋也一直信得过林澄';
    const text = '许秋对林澄多了一分信任，' + basis + '。';
    const { row, relation } = repeatTrustReading(text, basis, { actorQuote: '许秋', targetQuote: '林澄', predicateQuote: '一直信得过' });
    assert.equal(row.baselines, undefined);
    assert.equal(row.effects.length, 1);
    assert.equal(row.effects[0].explicitShift, true);
    assert.equal(relation.changes.length, 1);
    assert.equal(relation.changes[0].before, 0);
    assert.ok(relation.fields.trust > 0 && relation.fields.trust < 1);
});

test('同楼重判漏报有效角色卡关系起点与作者读数时仍可复核，不累计旧关系事件', () => {
    const frozen = frame();
    const old = judged(frozen, [actor({ initialization: initial, effects: [{ field: 'liking', direction: 1, strength: 32,
        grade: 'light', matter: '好感提升', messageRef: 'reply', quote: '许秋对林澄多了一分好感。' }] })], [reading]);
    assert.equal(rows(old)[0].effects.length, 1);
    const skipped = judged(frozen, []);
    const first = mergeJudgedTurn(old, skipped);
    assert.deepEqual(rows(first), [actor({ initialization: rows(old)[0].initialization })]);
    assert.deepEqual(external(first), external(old));
    const replay = mergeJudgedTurn(first, skipped);
    assert.deepEqual(replay.sections, first.sections);
    assert.deepEqual(rows(skipped), []);
    assert.equal(rows(old)[0].effects.length, 1);
    const settled = reduceRelationshipTurn(undefined, { characterId, targetId, currentUserId: targetId, turnId: '204',
        storyMinute: 60, deltaMinutes: 0, initialization: rows(first)[0].initialization, effects: rows(first)[0].effects });
    assert.equal(settled.state.stage, 3);
    assert.deepEqual(settled.changes, []);
});

test('关系起点跟随角色卡资料移动，失效引句被剔除，新核验的起点取代旧项', () => {
    const old = judged(frame(), [actor({ initialization: initial })]);
    const moved = mergeJudgedTurn(old, judged(frame(['与角色无关的资料。', quote]), [actor({})]));
    assert.equal(rows(moved)[0].initialization.materialIndex, 1);
    assert.notEqual(rows(moved)[0].initialization.evidenceId, rows(old)[0].initialization.evidenceId);
    const stale = mergeJudgedTurn(old, judged(frame(['如果与{{user}}的关系：十分亲近。']), []));
    assert.equal(rows(stale).length, 0);
    const updated = mergeJudgedTurn(old, judged(frame(), [actor({ initialization: { ...initial, position: 0.8 } })]));
    assert.equal(rows(updated)[0].initialization.position, 0.8);
    assert.equal(rows(updated).length, 1);
});

test('同楼重判不会将当前正文的关系起点或失效的作者读数当作永久建档', () => {
    const frozen = frame();
    const old = judged(frozen, [actor({ initialization: { source: 'current', stage: 2, position: 0.5,
        quote: '许秋和林澄是熟人。', messageRef: 'reply' } })], [reading]);
    const cleared = structuredClone(frozen);
    cleared.current[0].text = '许秋回家了。';
    const result = mergeJudgedTurn(old, judged(cleared, [actor({})]));
    assert.deepEqual(rows(result), [actor({})]);
    assert.deepEqual(external(result), []);
});

test('同楼相同原文漏报的关系起点可复核；替换正文、发言人或变体须重新判定', () => {
    const frozen = frame();
    const old = judged(frozen, [actor({ initialization: { source: 'current', stage: 2, position: 0.37,
        quote: '许秋和林澄是熟人。', messageRef: 'reply' } })]);
    assert.deepEqual(rows(mergeJudgedTurn(old, judged(frozen, []))), rows(old));
    for (const change of [{ text: frozen.current[0].text + '关系后来变了。' }, { speakerId: 'other' }, { turnId: 'different-swipe' }]) {
        const next = structuredClone(frozen);
        Object.assign(next.current[0], change);
        assert.deepEqual(rows(mergeJudgedTurn(old, judged(next, []))), []);
    }
});

test('same-floor replacement rechecks a missing native field separately from a new stage or a different field', () => {
    const trust = '许秋一直信任林澄。', liking = '许秋一直很喜欢林澄。';
    const fixture = frame([quote, trust, liking]);
    const field = (field, value, quote, materialIndex) => ({ field, value, source: 'card', quote, materialIndex });
    const first = judged(fixture, [actor({ baselines: [field('trust', 67, trust, 1)] })]);
    const changed = frame([liking, quote, trust]);
    const replacement = judged(changed, [actor({ initialization: { ...initial, materialIndex: 1 },
        baselines: [field('liking', 59.5, liking, 0)] })]);
    const merged = mergeJudgedTurn(first, replacement);
    assert.deepEqual(rows(merged).flatMap(row => row.baselines ?? []).map(row => [row.field, row.value, row.materialIndex]),
        [['liking', 59.5, 0], ['trust', 67, 2]]);
    assert.deepEqual(mergeJudgedTurn(merged, replacement).sections, merged.sections);
    const gone = mergeJudgedTurn(first, judged(frame([quote]), []));
    assert.deepEqual(rows(gone), []);
    const updated = mergeJudgedTurn(first, judged(fixture, [actor({ baselines: [field('trust', 53, trust, 1)] })]));
    assert.deepEqual(rows(updated)[0].baselines.map(item => item.value), [53]);
    assert.equal(rows(first)[0].baselines[0].value, 67);
});

test('0.8.2 signed input preserves its scores on direct read, mixed-rule rerun and fork before a cold checkpoint', async () => {
    const nativeFrame = () => ({ ...frame(), ledgerEntries: [] });
    const original = nativeFrame();
    delete original.relationshipInputVersion;
    const legacy = judged(original, [actor({ initialization: initial })]);
    const expected = { liking: 75, trust: 75, respect: 75, attachment: 72, tension: 72, resentment: 0 };
    const player = { currentUserId: targetId };
    const stateOf = state => state.characters[characterId].relationship;
    let ctx = { chatId: 'parent', characterId: 1, chat: [], chatMetadata: {} };
    const api = createChatArchive({ getContext: () => ctx, rulesVersion: 'four-modules-v2-d8.1',
        hotLimit: 2, save: async () => {}, reduce: settleTurn });
    const push = async (text, input) => {
        ctx.chat.push({ name: '许秋', mes: text });
        return api.commit(await api.open(player), { input });
    };
    const old = await push('这是旧规则下的开场。', legacy);
    assert.deepEqual(stateOf(old.state).fields, expected);
    assert.deepEqual(stateOf((await api.open(player)).state).fields, expected);
    const second = nativeFrame();
    second.current[0].turnId = '205';
    const third = nativeFrame();
    third.current[0].turnId = '206';
    await push('这是第二楼。', judged(second, []));
    await push('这是第三楼。', judged(third, []));
    const parent = ctx;
    const originalArchive = JSON.stringify(parent.chatMetadata);
    assert.ok(parent.chatMetadata[ROOT_KEY].archive.records[0].packed);
    ctx = { ...structuredClone(parent), chatId: 'branch' };
    ctx.chat.length = 1;
    const fork = await api.open(player);
    assert.equal(fork.known, true);
    assert.deepEqual(stateOf(fork.state).fields, expected);
    assert.equal(fork.storedInput.frame.relationshipInputVersion, undefined);
    const replacement = judged(nativeFrame(), [actor({ initialization: { ...initial, position: 0.1 } })]);
    const unrelated = { ...replacement, evaluatedRoles: [], sections: {} };
    for (const fresh of [unrelated, replacement]) {
        const mixed = mergeJudgedTurn(fork.storedInput, fresh);
        if (fresh === unrelated) assert.equal(rows(mixed)[0].relationshipInputVersion, 1);
        else assert.equal(rows(mixed)[0].legacyInitialization.position, 0.6);
        assert.equal(mixed.frame.relationshipInputVersion, CURRENT_RELATIONSHIP_INPUT_VERSION);
        assert.deepEqual(stateOf(settleTurn(fork.beforeState, mixed)).fields, expected);
    }
    const saved = await api.commit(fork, { input: mergeJudgedTurn(fork.storedInput, replacement) });
    assert.deepEqual(stateOf(saved.state).fields, expected);
    assert.deepEqual(stateOf(saved.state).changes, []);
    assert.deepEqual(stateOf((await api.open(player)).state).fields, expected);
    assert.equal(JSON.stringify(parent.chatMetadata), originalArchive);
    const fresh = stateOf(settleTurn(undefined, replacement));
    assert.deepEqual(Object.values(fresh.fields), [0, 0, 0, 0, 0, 0]);
    assert.equal(fresh.stage, 3);
});

test('legacy replay uses the committed relationship speed and keeps a formerly unscored observation dormant on selective reruns', async () => {
    const stage = '与{{user}}的关系：十分亲密。';
    const oldFrame = ref => {
        const args = { ...frame([stage]), ledgerEntries: [] };
        delete args.relationshipInputVersion;
        args.current[0].turnId = ref;
        args.roles[0].modules.push('personality');
        return args;
    };
    const effect = { field: 'liking', direction: 1, strength: 30, grade: 'light', matter: '好感增加',
        messageRef: 'reply', quote: '许秋对林澄多了一分好感。' };
    const first = judged(oldFrame('204'), [actor({ initialization: { ...initial, stage: 4, position: 0.9, quote: stage } })]);
    const second = judged(oldFrame('205'), [actor({ effects: [effect] })]);
    const player = { currentUserId: targetId };
    const ctx = { chatId: 'cold', characterId: 1, chat: [], chatMetadata: {} };
    const api = createChatArchive({ getContext: () => ctx, rulesVersion: 'four-modules-v2-d8.1', hotLimit: 3,
        save: async () => {}, reduce: settleTurn });
    for (const input of [first, second, judged(oldFrame('206'), [])]) {
        ctx.chat.push({ name: '许秋', mes: input.frame.current[0].turnId });
        await api.commit(await api.open(player), { input });
    }
    ctx.chat.pop();
    const cold = await api.open(player);
    const relation = cold.state.characters[characterId].relationship;
    assert.equal(relation.changes[0].speed, 1);
    // Published 0.8.2: start 98.5, light step 2.9 at strength 30, no preceding personality profile.
    assert.ok(Math.abs(relation.fields.liking - (98.5 + 1.5 * (1 - Math.exp(-0.029)))) < 1e-9);

    const newer = { ...frame(), ledgerEntries: [] };
    const unrelated = { ...judged(newer, []), sections: {}, evaluatedRoles: [] };
    const dormant = mergeJudgedTurn(second, unrelated);
    assert.equal(rows(dormant)[0].relationshipInputVersion, 1);
    const untouched = settleTurn(undefined, dormant).characters[characterId];
    assert.equal(untouched?.relationshipState, undefined);
    const replaced = mergeJudgedTurn(dormant, judged(newer, [actor({ effects: [effect] })]));
    assert.equal(rows(replaced)[0].relationshipInputVersion, undefined);
    assert.ok(settleTurn(undefined, replaced).characters[characterId].relationship.fields.liking > 0);
});

const independentQuotes = ['许秋一直很喜欢林澄。', '许秋一向喜欢林澄。'];
const likingFacts = (materials, selected) => {
    const frozen = { ...frame(materials), ledgerEntries: [], relationshipBasisVersion: 1,
        relationshipBaselineFields: { [characterId]: ['liking'] } };
    return judged(frozen, [actor({ baselines: selected.map(materialIndex => ({
        field: 'liking', value: 33, source: 'card', materialIndex, quote: materials[materialIndex],
    })) })]);
};

test('同轴同值的多条独立原文都可追溯，重复提报只计一次，数值不叠加', async () => {
    const { buildDashboardSnapshot } = await import('../src/panel/dashboard-snapshot.js');
    const initial = likingFacts(independentQuotes, [0, 1, 1]);
    const state = settleTurn(undefined, initial);
    const saved = state.characters[characterId];
    assert.equal(saved.relationship.fields.liking, 33);
    assert.equal(saved.relationshipState.entries.filter(item => item.kind === 'baseline').length, 1);
    const dashboard = id => buildDashboardSnapshot({ view: { state }, currentUserId: id,
        people: [{ key: characterId, name: '许秋', kind: 'char' }] });
    assert.deepEqual(dashboard(targetId).sections.relationship.characters[0].effects.map(e => e.quote), independentQuotes);
    assert.equal(dashboard('other').sections?.relationship, undefined);
});

test('重判逐条重新核实独立原文，移除一条不丢另一条，重报单条不丢仍有效的旧依据', () => {
    const previous = likingFacts(independentQuotes, [0, 1]);
    const reduced = mergeJudgedTurn(previous, likingFacts(independentQuotes.slice(1), []));
    assert.equal(rows(reduced)[0].baselines?.[0]?.quote, independentQuotes[1]);
    assert.equal(rows(reduced)[0].baselines[0].sameValueEvidence, undefined);
    const repeated = mergeJudgedTurn(previous, likingFacts(independentQuotes, [1]));
    assert.deepEqual(rows(repeated)[0].baselines[0].sameValueEvidence.map(item => item.quote), [independentQuotes[0]]);
    assert.equal(settleTurn(undefined, repeated).characters[characterId].relationship.fields.liking, 33);
});
