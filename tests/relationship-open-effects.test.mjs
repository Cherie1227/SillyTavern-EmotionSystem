import assert from 'node:assert/strict';
import test from 'node:test';
import { parseJudgeResponse } from '../src/judge/response.js';
import { reduceRelationshipTurn } from '../src/domain/relationship/index.js';

const pair = { characterId: 'm', targetId: 'l', currentUserId: 'l' };
const role = { characterId: 'm', name: 'Mara', modules: ['relationship'] };
const fact = 'Mara confió a Lucía la única semilla de su colonia';
const indicator = 'la única semilla de su colonia';
const reason = 'Pone en sus manos la supervivencia de la colonia.';
function proposal(extra = {}) {
    return { field: 'trust', direction: 1, grade: 'daily', strength: 34, matter: 'custodia de la semilla',
        messageRef: 'reply', quote: fact + '.', basis: { owner: 'Mara', target: 'Lucía', fact, indicator, reason, observed: true },
        ...extra };
}
const message = (text, extra = {}) => ({ text, speaker: 'Mara', speakerId: 'm', messageRef: 'reply', ...extra });
function read(messages, effects, extra = {}) {
    const frame = { roles: [role], knownTargets: [{ characterId: 'v', name: 'Vega' }], currentUserId: 'l',
        currentUserName: 'Lucía', current: messages, ...extra };
    return parseJudgeResponse(JSON.stringify({ relationship: { characters: [{ characterId: 'm', targetId: 'l', effects }] } }), frame)
        .sections.relationship.characters.flatMap(row => row.effects);
}
const settle = effects => reduceRelationshipTurn(null, { ...pair, turnId: '1', relationshipInputVersion: 2, effects });

test('unlisted acts in Spanish and an arbitrary card-world object preserve evidence and the model strength', () => {
    const entry = proposal();
    const [out] = read([message(entry.quote)], [entry]);
    assert.equal(out.strength, 34);
    assert.equal(out.quote, entry.quote);
    assert.match(out.factKey, /^[\da-f]{64}$/);
    assert.equal(settle([out]).changes[0].grade, 'daily');
    assert.equal(settle([out]).changes[0].delta, 0);
});

test('clips, ambiguous attribution, third parties, unobserved acts and forged cues are refused', () => {
    const entry = proposal();
    const readOne = (text, effect) => read([message(text)], [effect]);
    assert.deepEqual(readOne('Si ' + entry.quote, entry), []);
    assert.deepEqual(readOne('Si ' + entry.quote, { ...entry, quote: 'Si ' + entry.quote }), []);
    assert.deepEqual(readOne(entry.quote, { ...entry, basis: { ...entry.basis, observed: false } }), []);
    assert.deepEqual(readOne(entry.quote, { ...entry, basis: { ...entry.basis, target: 'Vega' } }), []);
    assert.deepEqual(readOne(entry.quote, { ...entry, basis: { ...entry.basis, indicator: 'not in the story' } }), []);
    const lines = 'Mara también vio a Lucía y a Vega. Le dio el diamante.';
    assert.deepEqual(readOne(lines, { ...entry, quote: lines, basis: { ...entry.basis, fact: 'Le dio el diamante',
        indicator: 'el diamante' } }), []);
    const nearName = entry.quote.replace('Lucía', 'Lucíana');
    assert.deepEqual(readOne(nearName, { ...entry, quote: nearName,
        basis: { ...entry.basis, fact: nearName.slice(0, -1) } }), []);
    const question = fact + '?';
    assert.deepEqual(readOne(question, { ...entry, quote: question }), []);
});

test('a wider nomination of the same event and different free-text matter cannot charge twice', () => {
    const entry = proposal();
    const wider = 'Mara y Lucía abrieron la cripta. ' + entry.quote;
    const pair = read([message(wider)], [entry, { ...entry, quote: wider, matter: 'otra etiqueta' }]);
    assert.equal(pair.length, 2);
    assert.equal(pair[0].factKey, pair[1].factKey);
    assert.notEqual(pair[0].evidenceId, pair[1].evidenceId);
    assert.equal(settle(pair).changes.length, 1);
});

test('a later paraphrase can identify the prior event without discarding a genuinely new current response', () => {
    const first = proposal();
    const [prior] = read([message(first.quote)], [first]);
    const relationshipFacts = [{...prior, characterId:'m',targetId:'l'}];
    const later = 'Mara recordó cuando Lucía recibió la semilla de sus manos.';
    const repeated = proposal({quote:later,basis:{...first.basis,fact:later.slice(0,-1),indicator:'recibió la semilla',
        repeatedEvidenceRef:prior.evidenceId},matter:'un recuerdo'});
    const next = 'Mara mostró a Lucía la clave de otro depósito.';
    const fresh = proposal({quote:next,basis:{...first.basis,fact:next.slice(0,-1),indicator:'la clave de otro depósito'}});
    const events=read([message(later+' '+next,{ messageRef:'now' })],
        [{...repeated,messageRef:'now'},{...fresh,messageRef:'now'}],{relationshipFacts});
    assert.deepEqual(events.map(row=>row.quote),[next]);
});

test('a mixed-script fantasy event can give two distinct continuous strengths at the same light grade', () => {
    const line = 'Mara第一次放心让Lucía代管星港的相位密钥';
    const quote = line + '。';
    const event = proposal({ quote, grade: 'light', basis: {
        owner: 'Mara', target: 'Lucía', fact: line, indicator: '第一次放心让Lucía代管星港的相位密钥',
        observed: true, reason: '先前不肯交出的密钥如今交给玩家，信任增加。', shift: '第一次放心',
    } });
    const scored = strength => settle(read([message(quote)], [{ ...event, strength }])).changes[0];
    const lower = scored(23), higher = scored(58);
    assert.equal(lower.grade, 'light');
    assert.equal(higher.grade, 'light');
    assert.ok(higher.delta > lower.delta && lower.delta > 0);
    assert.deepEqual(read([message(quote, { privateSpans: [{ start: 0, end: line.length, visible: ['v'] }] })], [event]), []);
});

test('field-specific grade proof and an independent occurrence are required even for maximum strength', () => {
    const entry = proposal();
    const response = 'Mara dejó que Lucía sellara la cámara para siempre';
    const full = entry.quote + ' ' + response + '.';
    const strong = { ...entry, quote: full, grade: 'decisive', strength: 99,
        basis: { ...entry.basis, reaction: response, irreversible: response } };
    const independent = 'Mara entregó a Lucía el registro de sucesión';
    const second = { quote: independent + '.', messageRef: 'support', matter: 'la sucesión',
        basis: { ...entry.basis, fact: independent, indicator: 'el registro de sucesión' },
        independence: { detail: 'registro de sucesión', reason: 'Otorga derechos sucesorios en otro acto.' } };
    const msgs = [message(full), message(second.quote, { messageRef: 'support' })];
    const grade = item => settle(read(msgs, [item])).changes[0].grade;
    assert.equal(grade({ ...entry, grade: 'decisive', strength: 99 }), 'daily');
    assert.equal(grade({ ...strong, basis: { ...entry.basis, reaction: 'invented', irreversible: entry.basis.fact } }), 'daily');
    assert.equal(grade(strong), 'meaningful');
    assert.equal(grade({ ...strong, corroboration: [{ ...entry, matter: 'same fact',
        independence: { detail: indicator, reason: 'fabricated' } }] }), 'meaningful');
    assert.equal(grade({ ...strong, corroboration: [second] }), 'decisive');
});

test('actual chat speaker can substantiate a separate direct source; an invented attribution cannot', () => {
    const entry = proposal();
    const current = { ...entry, basis: { ...entry.basis, directWitness: 'Mara' } };
    const quote = 'Lucía vio a Mara entregarle el registro de sucesión.';
    const other = { quote, messageRef: 'other', matter: 'la sucesión', basis: { ...entry.basis,
        fact: quote.slice(0,-1), indicator: 'el registro de sucesión', directWitness: 'Lucía' } };
    const messages = [message(entry.quote), message(quote, { messageRef: 'other', speakerId: 'l', speaker: 'Lucía', isUser: true })];
    const out = read(messages, [{ ...current, corroboration: [other] }])[0];
    assert.equal(out.sourceId, 'speaker:m');
    assert.equal(out.corroboration[0].sourceId, 'speaker:l');
    assert.equal(read(messages, [{ ...current, corroboration: [{ ...other,
        basis: { ...other.basis, directWitness: 'Mara' }, sourceId: 'forged' }] }])[0].corroboration, undefined);
});
