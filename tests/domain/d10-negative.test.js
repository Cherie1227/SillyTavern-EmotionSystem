import assert from 'node:assert/strict';
import { assertNear } from '../support/numeric.js';
import test from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { approach } from '../../src/domain/primitives/index.js';
import { settleTurn } from '../../src/domain/turn.js';
import { CURRENT_RELATIONSHIP_INPUT_VERSION } from '../../src/domain/relationship/values.js';
import { buildTurnInjection } from '../../src/domain/injection/index.js';
import { createRoleSwitch } from '../../src/domain/roles/index.js';
import { createDesire } from '../../src/domain/desire/records.js';
import { computeImpulse, decideWindow } from '../../src/domain/desire/values.js';
import { reduceEmotionTurn } from '../../src/domain/emotion/index.js';
import { createChatArchive } from '../../src/platform/chat-archive.js';

const role = { characterId: 'a', name: '小秋', modules: ['emotion', 'desire', 'relationship'] };
const uiRole = { ...createRoleSwitch({ characterId: 'a', role: 'char' }).characterSwitch, characterName: '小秋' };
const currentUserId = 'u';
const query = '他想弄明白事情的经过。';
const desire = { ...createDesire('a', { type: '弄清经过', rootCategory: '求证', target: 'u', polarity: 0, quote: query }),
    drive: 60, urgency: 50 };
const frame = ref => ({ roles: [role], currentUserId, relationshipInputVersion: CURRENT_RELATIONSHIP_INPUT_VERSION,
    current: [{ messageRef: ref, text: '小秋回到屋内。', speakerId: 'a' }] });

test('T-NEG-03/19 only the destination calculator may write drive or relationship fields (A2, R-X-04)', () => {
    const base = new URL('../../src/domain/emotion/', import.meta.url);
    for (const file of readdirSync(base).filter(f => f.endsWith('.js'))) {
        const text = readFileSync(new URL(file, base), 'utf8');
        assert.doesNotMatch(text, /from\s+['"][^'"]*\/(?:relationship|desire)\/(?:index|values)\.js['"]/u, file);
        assert.doesNotMatch(text, /\.drive\s*(?:[+\-*/]?=(?!=)|\+\+|--)|\.fields\[[^\]]+\]\s*=(?!=)/u, file);
    }
    const init = settleTurn(undefined, { frame: frame('init'), sections: { relationship: { characters: [
        { characterId: 'a', targetId: 'u', initialization: { stage: 2, position: 0.5, evidenceId: 'init', quote: '原已熟识。' } },
    ] } } });
    init.characters.a.desire = { desires: [desire] };
    const emotion = { characters: [{ characterId: 'a', roots: [{ rootId: 'anger', stimulus: [
        { sourceId: '争执', quote: '原文', messageRef: 'next', evidenceId: 'e', strength: 90, relevance: 1 },
    ] }] }] };
    const control = settleTurn(init, { frame: frame('next'), sections: {} });
    const added = settleTurn(init, { frame: frame('next'), sections: { emotion } });
    assert.ok(added.characters.a.emotion.roots.anger.value > 0);
    assert.equal(added.characters.a.desire.desires[0].drive, 60);
    assert.deepEqual(added.characters.a.relationship.fields, control.characters.a.relationship.fields);
});

test('T-NEG-05 approach shape alone cannot ensure a sub-five step (R-NUM-04)', () => {
    const raw = b => approach(20, 100, b, 1, 1, 100, 1) - 20;
    assert.ok(raw(16) > raw(8));
    assert.ok(raw(8) > 5);
    assert.equal(approach(20, 100, 16, 1, 1, 2, 1), 22);
});

test('T-NEG-06/08/10 fixed story time does not age state, an epoch ages emotion and relationship together (A3/R-REL-06)', () => {
    for (const [file, name, unit] of [
        ['primitives/index.js', 'decay', 'minutes'], ['time/index.js', 'spanTierFor', 'delta'],
        ['relationship/values.js', 'relationshipDecay', 'deltaMinutes'],
        ['relationship/values.js', 'relationshipNovelty', 'elapsedMinutes'],
    ]) {
        const source = readFileSync(new URL('../../src/domain/' + file, import.meta.url), 'utf8');
        const signature = source.match(new RegExp('export function ' + name + '\\(([^)]*)\\)'))?.[1];
        assert.ok(signature?.includes(unit), name);
        assert.doesNotMatch(signature, /\b(?:turn|round)(?:Id|s|Count)?\b/iu, name);
    }
    const time = date => ({ absoluteText: '<!-- SDC-start | date=' + date + ' | time=10:00 -->' });
    const initial = settleTurn(undefined, { frame: frame('first'), timing: time('2026-01-01'), sections: {
        emotion: { characters: [{ characterId: 'a', roots: [{ rootId: 'anger', stimulus: [
            { sourceId: '争执', strength: 90, relevance: 1, evidenceId: 'e', quote: '争执', messageRef: 'first' },
        ] }] }] },
        relationship: { characters: [{ characterId: 'a', targetId: 'u', baselines: [{
            source: 'card', field: 'tension', value: 74, materialIndex: 0, evidenceId: 'tension-card',
            quote: '小秋一直在玩家面前紧张不安。',
        }], initialization: {
            stage: 3, position: 0.8, evidenceId: 'init', quote: '原已熟悉',
        } }] },
    } });
    let same = initial;
    for (const id of ['next', 'again', 'much-later-number-999']) {
        same = settleTurn(same, { frame: frame(id), timing: time('2026-01-01') });
    }
    assert.equal(same.characters.a.emotion.roots.anger.value, initial.characters.a.emotion.roots.anger.value);
    assert.deepEqual(same.characters.a.relationship.fields, initial.characters.a.relationship.fields);
    const later = settleTurn(same, { frame: frame('epoch'), timing: time('2026-02-20') });
    assert.equal(later.clock.tier, 'epoch');
    assert.ok(later.characters.a.emotion.roots.anger.value < initial.characters.a.emotion.roots.anger.value);
    assert.ok(later.characters.a.relationship.fields.tension < initial.characters.a.relationship.fields.tension);
});

test('T-NEG-02/21 anger and joy have independent sources, two forties yield 64 (R-EMO-01/09)', () => {
    const source = (sourceId, value) => ({ sourceId, value, relevance: 1, evidenceId: sourceId,
        quote: '已核实的原文', resolved: false, lastTouchedAbsMinutes: 0 });
    const previous = { roots: { anger: { rootId: 'anger', sources: [source('a', 40), source('b', 40)] },
        joy: { rootId: 'joy', sources: [source('c', 10)] } } };
    const { state } = reduceEmotionTurn(previous, {});
    assertNear(state.roots.anger.value, 64);
    assert.ok(Math.abs(state.roots.joy.value - 10) < 1e-9);
    assert.deepEqual(Object.values(state.roots).filter(root => root.value > 0).map(root => root.rootId), ['anger', 'joy']);
});

test('T-NEG-18/22 ranking and serializing a long-standing low-urgency desire cannot force or mutate it (R-NUM-03/R-X-15)', () => {
    const record = { ...desire, drive: 100, urgency: 5, motivation: { response: 'unmet' } };
    const impulse = computeImpulse(0, 1);
    const window = decideWindow(record, impulse);
    assert.deepEqual([impulse, window], [0, 'background']);
    const characters = { a: { desire: { desires: [record] }, desireProjections: [{ id: record.id, impulse, window, rankScore: 100 }] } };
    const original = structuredClone(characters);
    const args = { roles: [uiRole], characters, current: frame('m').current, currentUserId, currentUserName: '小舟' };
    const first = buildTurnInjection(args);
    assert.match(first.xml, /<desire\b[^>]*window="背景倾向"/u);
    assert.doesNotMatch(first.xml, /<desire\b[^>]*must=/u);
    assert.deepEqual(characters, original);
    assert.deepEqual(buildTurnInjection(args), first);
});

test('T-NEG-18 field writes belong to their calculators; views and injection can only project (A1/R-NUM-03)', () => {
    const root = new URL('../../src/', import.meta.url);
    const allow = new Map([
        ['domain/emotion/index.js', ['value']],
        ['domain/desire/index.js', ['drive', 'urgency']], ['domain/desire/feedback.js', ['drive', 'urgency', 'frustration']],
        ['domain/personality/index.js', ['current']], ['domain/realtime/index.js', ['heartRate']],
        ['domain/relationship/index.js', ['fields']], ['domain/author-relationship.js', ['fields']],
    ]);
    const fieldWrites = /\.(value|level|baseline|current|drive|urgency|frustration|p|a|d|motion|stress|fatigue|heartRate|breathingRate|bloodPressure|bodyTemperature|liking|trust|respect|attachment|tension|resentment)\s*(?:[+\-*/]?=(?!=)|\+\+|--)|\b(fields)\s*\[[^\]]+\]\s*(?:[+\-*/]?=(?!=)|\+\+|--)/gu;
    const files = [];
    function collect(dir) {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            if (entry.isDirectory()) collect(new URL(entry.name + '/', dir));
            else if (entry.name.endsWith('.js')) files.push(new URL(entry.name, dir));
        }
    }
    for (const directory of ['domain/', 'panel/']) collect(new URL(directory, root));
    for (const file of files) {
        const name = relative(fileURLToPath(root), fileURLToPath(file)).split(sep).join('/');
        const src = readFileSync(file, 'utf8');
        for (const match of src.matchAll(fieldWrites)) {
            const field = match[1] || match[2];
            // Values of HTML form controls and diagnostic data-level attributes are UI state.
            if (name.startsWith('panel/') && (field === 'value' || (field === 'level'
                && src.slice(Math.max(0, match.index - 10), match.index).endsWith('.dataset')))) continue;
            assert.ok(allow.get(name)?.includes(field), name + ' writes ' + field);
        }
    }
});

test('T-NEG-24 replace the latest frame using 10+5, discard the old +3 (R-STOR-04/05)', async () => {
    const ctx = { characterId: 1, chatId: 'current', chatMetadata: {}, chat: [] };
    const archive = createChatArchive({ getContext: () => ctx, rulesVersion: 'test', save: async () => {},
        reduce: (previous = 0, input) => previous + input.delta });
    ctx.chat.push({ mes: '开场', name: '甲' });
    await archive.commit(await archive.open(), { input: { delta: 10 } });
    ctx.chat.push({ mes: '下一楼', name: '甲' });
    await archive.commit(await archive.open(), { input: { delta: 3 } });
    const view = await archive.open();
    assert.equal(view.beforeState, 10);
    assert.equal(view.state, 13);
    await archive.commit(view, { input: { delta: 5 } });
    assert.equal((await archive.open()).state, 15);
});
