import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyAppraisalEvidence } from '../core/evidence.js';
import { normalizeAppraisal } from '../core/schema.js';
import { appraisalJson } from './appraisal-fixture.js';

const id = 'yu.png';
const actor = { characterId: id, characterName: '余理', characterKind: 'card', eventId: 'late-shift' };
const turnId = 'm28-s0-sample';
const fact = (anchorQuote, reactionQuote = '') => ({ evidenceId: 'one', type: 'present',
    subjectId: id, awareness: 'self', anchorQuote, reactionQuote, connection: '' });
const proof = (evidenceQuote, fields) => ({ evidenceId: 'one', evidenceQuote, ...fields });

test('R-CLK-04｜判定证据入口拦截假设中的时长，数实物不干扰真实时长', () => {
    const minutesFrom = timeQuote => verifyAppraisalEvidence({
        turnId, characters: [], timeQuote, storyTimeAdvanceMinutes: 20,
    }, { targetText: timeQuote }).storyTimeAdvanceMinutes;
    assert.equal(minutesFrom('若是过了二十分钟，她就会出门。'), 0);
    assert.equal(minutesFrom('纸盒里还剩三块糕，过了二十分钟她吃完了。'), 20);
    assert.equal(minutesFrom('过了二十分钟，她收起了书。'), 20);
});

test('原样核对同一事实的两条有序证据，并用当事人明确的轻度感受结算', () => {
    const event = '余理把晾好的样布叠好。';
    const reaction = '她有一点高兴。';
    const joined = `${event}……${reaction}`;
    const raw = JSON.parse(appraisalJson({ contractVersion: 'evidence.v1', turnId,
        timeQuote: '', sceneQuote: '', storyTimeAdvanceMinutes: 0, sceneTransition: false,
        characters: [{ ...actor, facts: [fact(event, reaction)], immediateEmotionUpdates: [
            proof(joined, { emotionId: 'joy', rootId: 'samples', cause: '样布干了', value: 20 }),
        ] }],
    }));
    const normalize = (targetText) => normalizeAppraisal(raw, { targetText, allowedCharacterIds: [id] });
    const result = normalize(event + '她把线轴收好。' + reaction);
    assert.deepEqual(result.characters[0].immediateEmotionUpdates.map(r => [r.value, r.evidenceQuote]), [[18, reaction]]);
    assert.equal(result.characters[0].facts[0].anchorQuote, event);
    assert.equal(normalize(reaction + event).characters.length, 0);
    raw.characters[0].immediateEmotionUpdates[0].evidenceQuote = event + '确认他已收到。' + reaction;
    assert.equal(normalize(event + reaction).characters.length, 0);
});

test('拒绝极端情绪、重复刺激和未达实际结果，留下逐项诊断', () => {
    function checked(quote, fields) {
        return verifyAppraisalEvidence({ turnId, characters: [{ ...actor, facts: [fact(quote)], ...fields }] }, { targetText: quote });
    }
    const cup = '余理把杯子挪到纸盒边。';
    assert.equal(checked(cup, { immediateEmotionUpdates: [proof(cup, { emotionId: 'joy', value: 100 })] })
        .evidenceDiagnostics[0].field, 'immediateEmotionUpdates');
    const guilt = '余理依然内疚。';
    const continued = checked(guilt, { emotionUpdates: [proof(guilt, { emotionId: 'guilt', S: 12 })] });
    assert.deepEqual(continued.characters, []);
    assert.match(continued.evidenceDiagnostics[0].reason, /仅说明延续/);
    const reply = '余理始终没有收到答复。';
    const pending = checked(reply, { desireUpdates: [proof(reply, { label: '获得答复', status: 'satisfied' })] });
    assert.deepEqual(pending.characters, []);
    assert.equal(pending.evidenceDiagnostics[0].item, '获得答复');
    const thighs = '余理走得腿酸，心情仍很平静。';
    const burden = checked(thighs, { stateEvidenceId: 'one', stateEvidenceQuote: thighs, stressDelta: 18, fatigueDelta: 8 });
    assert.equal(burden.characters[0].stressDelta, 0);
    assert.equal(burden.characters[0].fatigueDelta, 8);
    const joy = '余理听到确认后欣喜若狂。';
    const justified = checked(joy, { immediateEmotionUpdates: [proof(joy, { emotionId: 'joy', value: 90 })] });
    assert.equal(justified.characters[0].immediateEmotionUpdates[0].value, 90);
    const fear = '余理惊恐万分。';
    assert.deepEqual(checked(fear, { immediateEmotionUpdates: [proof(fear, { emotionId: 'joy', value: 100 })] }).characters, []);
    assert.equal(checked(fear, { immediateEmotionUpdates: [proof(fear, { emotionId: 'fear', value: 90 })] })
        .characters[0].immediateEmotionUpdates[0].value, 90);
    const excitement = '余理听到结果极其兴奋。';
    assert.equal(checked(excitement, { immediateEmotionUpdates: [proof(excitement, { emotionId: 'joy', value: 90 })] })
        .characters[0].immediateEmotionUpdates[0].value, 90);
    const endReply = '余理起先没有收到答复，临近收摊她终于收到明确的回复。';
    assert.equal(checked(endReply, { releaseUpdates: [proof(endReply, { rootId: 'waiting', Q: 100 })] })
        .characters[0].releaseUpdates[0].Q, 100);
});
