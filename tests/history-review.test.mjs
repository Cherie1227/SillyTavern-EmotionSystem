import assert from 'node:assert/strict';
import test from 'node:test';
import { historyReviewBatches, reviewHistory } from '../src/platform/history-review.js';
import { createPrivateEvidenceCheck } from '../src/domain/private-evidence.js';

const refs = ['晨间许秋明确想接林澄。', '傍晚她回复自己回家。', '两人商定延期。', '次日仍按约等候。'];
const rows = refs.map((sentence, i) => ({ messageRef: 'r' + i, messageIndex: i, speaker: '许秋', isUser: false,
    text: sentence + '远'.repeat(15980) }));
const ok = quotes => ({ content: JSON.stringify({ quotes }) });
const quote = index => ({ messageRef: 'r' + index, quote: refs[index] });
const options = { roles: [{ characterId: 'xu', modules: ['desire'] }], player: 'lin', scope: ['one', 'lin'],
    config: { model: 'm' }, isCurrent: () => true };
function memory() {
    const map = new Map();
    return { getItem: key => map.get(key), setItem: (key, value) => map.set(key, value), contents: () => [...map.values()] };
}

test('完整历史只调阅实际覆盖的批次；断点可用于追加的正文，修改已读前缀必须重读', async () => {
    const storage = memory();
    let calls = 0;
    await assert.rejects(reviewHistory(rows.slice(0, 3), { ...options, storage, call: async () => {
        if (++calls === 3) throw Error('offline');
        return ok([quote(0), ...(calls === 2 ? [quote(1)] : [])]);
    } }), /offline/);
    assert.equal(calls, 3);
    assert.ok(storage.contents().every(stored => !refs.some(str => stored.includes(str))));
    const seen = [];
    const result = await reviewHistory(rows, { ...options, storage, call: async (_cfg, messages) => {
        const { sources } = JSON.parse(messages.at(-1).content);
        seen.push(sources.at(-1).messageRef);
        return ok([quote(1), quote(Number(sources.at(-1).messageRef.slice(1)))]);
    } });
    assert.deepEqual(seen, ['r2','r3']);
    assert.deepEqual(result.map(row => row.messageRef), ['r1','r3']);
    assert.ok(result.every(row => row.excerpts.length === 1 && row.excerpts[0].length < 180));
    const edited = [{ ...rows[0], speaker: '他人' }, ...rows.slice(1)];
    let reread = 0;
    await reviewHistory(edited, { ...options, storage, call: async () => { reread++; return ok([]); } });
    assert.equal(reread, 4);
});

test('同楼重复短句、编造引文、截断和取消都不能提交进度；单批可以直接核对原文', async () => {
    const source = { ...rows[0], text: refs[0] + '重复'.repeat(9000) };
    assert.ok(historyReviewBatches([source]).length > 1);
    for (const [reply, error] of [[ok([{ messageRef:'r0',quote:'重复' }]),/多处/],
        [ok([{ messageRef:'r0',quote:'凭空出现' }]),/不符/], [{ ...ok([]), finishReason:'length' },/不完整/]]) {
        const storage = memory();
        await assert.rejects(reviewHistory([source], { ...options, storage, call: async () => reply }), error);
        assert.deepEqual(storage.contents(), []);
    }
    const controller = new AbortController();
    await assert.rejects(reviewHistory(rows, { ...options, signal: controller.signal, call: async () => {
        controller.abort(); return ok([quote(0)]);
    } }), { name: 'AbortError' });
    const small = [{ ...rows[0], text: refs[0] }];
    assert.deepEqual(await reviewHistory(small, { ...options, call: () => assert.fail('单批多调了一次') }), small);
});

test('全历史复核分批截取长私念时，留下的句子仍归原主人，公开段保持可用', async () => {
    const open = '所有人都听到了开馆钟声。', secret = '印章藏在蓝瓷盒底。';
    const text = open + '远'.repeat(16000) + '唐葵心想：“' + '慢'.repeat(180) + secret + '”';
    const roles = [{ characterId:'a', name:'唐葵' }, { characterId:'b', name:'纪帆' }];
    const original = { messageRef:'r0', text, speakerId:'a', isUser:false };
    const [excerpt] = await reviewHistory([original], { ...options, roles, call:async (_config, messages) => {
        const { sources } = JSON.parse(messages.at(-1).content);
        return ok([open,secret].filter(quote=>sources.some(s=>s.text.includes(quote))).map(quote=>({ messageRef:'r0',quote })));
    } });
    assert.equal(excerpt.excerpts.length,2);
    assert.ok(!excerpt.text.includes('唐葵心想'));
    const canRead = createPrivateEvidenceCheck({ roles });
    const allowed = (who, sentence) => {
        const start = excerpt.text.indexOf(sentence);
        assert.ok(start >= 0);
        return canRead(who, excerpt, start, start+sentence.length);
    };
    assert.equal(allowed('a',secret),true);
    assert.equal(allowed('b',secret),false);
    assert.equal(allowed('b',open),true);
});

test('指定的关系背景跨批复核仍保留标记，未选切片也会进入分批调阅', async () => {
    const input = rows.slice(0, 2).map((row, index) => index ? row : { ...row, relationshipBackgroundFor: 'xu' });
    const visited = [];
    const passages = await reviewHistory(input, { ...options, call: async (_cfg, messages) => {
        const { sources } = JSON.parse(messages.at(-1).content);
        const latest = sources.at(-1);
        visited.push([latest.messageRef, latest.relationshipBackgroundFor]);
        return ok(sources.map(item => quote(Number(item.messageRef.slice(1)))));
    } });
    assert.deepEqual(visited, [['r0', 'xu'], ['r1', undefined]]);
    assert.deepEqual(passages.map(row => row.relationshipBackgroundFor), ['xu', undefined]);
});
