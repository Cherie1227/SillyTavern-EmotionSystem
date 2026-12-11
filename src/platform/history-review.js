import { sha256 } from '../domain/history/digest.js';
import { createPrivateEvidenceRanges } from '../domain/private-evidence.js';
import { readJudgeJson } from '../judge/response-json.js';
import { createWireMessageRefs } from '../judge/wire-message-refs.js';
import { p } from '../domain/params/index.js';

// Character budgets bound the extra input on mobile. Split an oversized floor
// with overlap and keep offsets so every retained quote remains verifiable.
const BATCH_CHARS = 16000;
const OVERLAP = 300;
const REVISION = 'bootstrap-review-2';

export function historyReviewBatches(rows) {
    const batches = [];
    let batch = [], length = 0;
    for (const row of rows) {
        for (let start = 0; start < row.text.length; start += BATCH_CHARS - OVERLAP) {
            const text = row.text.slice(start, start + BATCH_CHARS);
            if (batch.length && length + text.length > BATCH_CHARS) {
                batches.push(batch);
                batch = [];
                length = 0;
            }
            batch.push({ messageRef: row.messageRef, speaker: row.speaker, isUser: row.isUser,
                ...(row.speakerId && { speakerId: row.speakerId }),
                ...(row.relationshipBackgroundFor && { relationshipBackgroundFor: row.relationshipBackgroundFor }),
                ...(row.relationshipEligible === false && { relationshipEligible: false }), start, text });
            length += text.length;
            if (start + text.length === row.text.length) break;
        }
    }
    if (batch.length) batches.push(batch);
    return batches;
}

const instructions = '输入来源为本次选择的历史正文或 Anima 切片，切片内容是历史摘要；各自按原句引用，保留人物归属及事实时点。从给定原文提取建档需要的连续原句，包括关系历史及六维各自的依据、长期目标与行动后续、稳定人格、仍持续的情绪和负荷。区分主体、对象、真实动机和表演。保留后来的否定、解决、和解或反转，以及帮助识别人物的上下句。旧摘录与本批按顺序给出，保留仍有用的旧摘录，避免同义重复。引句须逐字连续且指向给出的 messageRef。同一楼有重复短语时，保留足够上下文以便唯一定位。只返回 JSON {"quotes":[{"messageRef":"原编号","quote":"原句"}]}。确实没有相关事实可给空数组。';

function extract(response, sources, originals, resolveRef, field = 'quotes', onInvalidClaim, separatePersonality = false) {
    if (response.finishReason && response.finishReason !== 'stop') throw new Error('历史回看输出不完整，可续跑这一批');
    const parsed = readJudgeJson(response.content, false, resolveRef);
    const quotes = parsed?.members.get(field);
    const duplicate = parsed && [...parsed.duplicateKeys].some(key => !(separatePersonality && field === 'quotes' && key === 'personalityQuotes'));
    if (!parsed?.complete || duplicate || !Array.isArray(quotes)) throw new Error('历史回看引文格式无效，可续跑这一批');
    const ranges = new Map();
    for (const claim of quotes) {
        try {
            if (typeof claim?.quote !== 'string' || !claim.quote.trim()) throw new Error('历史回看缺少原句');
            const hits = new Set();
            for (const part of sources) {
                if (part.messageRef !== claim.messageRef) continue;
                let index = part.text.indexOf(claim.quote);
                while (index !== -1) {
                    hits.add(part.start + index);
                    if (hits.size > 1) throw new Error('历史回看引文在同一楼有多处，需补齐原句后续跑');
                    index = part.text.indexOf(claim.quote, index + 1);
                }
            }
            if (!hits.size) throw new Error('历史回看引文与所读正文不符，可续跑这一批');
            const body = originals.get(claim.messageRef).text;
            // Keep the framing sentence, especially a preceding subject or negation.
            for (const index of hits) {
                const left = Math.max(0, index - 100), right = Math.min(body.length, index + claim.quote.length + 100);
                const key = JSON.stringify([claim.messageRef, left, right]);
                ranges.set(key, [claim.messageRef, left, right]);
            }
        } catch (error) {
            if (!onInvalidClaim) throw error;
            onInvalidClaim();
        }
    }
    return [...ranges.values()];
}

function passages(ranges, originals) {
    const byRef = new Map();
    for (const [ref, start, end] of ranges) {
        if (!originals.has(ref)) throw new Error('历史出处已变更');
        if (!byRef.has(ref)) byRef.set(ref, []);
        byRef.get(ref).push([start, end]);
    }
    const result = [];
    for (const [messageRef, row] of originals) {
        if (!byRef.has(messageRef)) continue;
        const merged = [];
        for (const [start, end] of byRef.get(messageRef).sort((a, b) => a[0] - b[0])) {
            const prior = merged.at(-1);
            if (prior && start <= prior[1]) prior[1] = Math.max(prior[1], end);
            else merged.push([start, end]);
        }
        for (const [start, end] of merged) result.push({ messageRef, speaker: row.speaker, isUser: row.isUser,
            ...(row.speakerId && { speakerId: row.speakerId }),
            ...(row.relationshipBackgroundFor && { relationshipBackgroundFor: row.relationshipBackgroundFor }),
            ...(row.relationshipEligible === false && { relationshipEligible: false }), start, text: row.text.slice(start, end) });
    }
    return result;
}

/** Resume only identical source variants, evidence scope, settings and actor list.
 * The optional browser checkpoint contains offsets and hashes, never chat text. */
export async function reviewHistory(rows, { call, roles, knownTargets, player, config, scope, signal, isCurrent, progress, storage, onPersonalityHistory, onPersonalityReviewIssue }) {
    const batches = historyReviewBatches(rows);
    const notify = done => progress?.({ phase: 'review', done, total: batches.length, floors: rows.length });
    if (batches.length <= 1) { notify(batches.length); return rows; }
    const collectPersonality = typeof onPersonalityHistory === 'function' && roles.some(r=>r.modules?.includes('personality'));
    const originals = new Map(rows.map(row => [row.messageRef, row]));
    const encode = createWireMessageRefs(rows, [rows, roles, player, config.judgePromptPrefix]);
    const sourceKey = sha256(JSON.stringify([collectPersonality ? REVISION + '-personality-2' : REVISION, scope, roles, player, config.model, config.apiUrl,
        config.maxTokens, config.judgePromptPrefix]));
    const batchKeys = batches.map(batch => sha256(JSON.stringify(batch)));
    const slot = 'emov2:review:' + sha256(JSON.stringify(scope));
    const prompt = rows.some(row => row.relationshipBackgroundFor) ? instructions
        + ' 标有 relationshipBackgroundFor 的 Anima 切片是玩家希望重点参考的关系背景，优先保留对应角色与当前玩家有关的原句以及后来对这些事实的更正。' : instructions;
    const personaInstruction = collectPersonality ? ' 人格另列 personalityQuotes 数组，每项和 quotes 相同，只从本批原文摘出可归属角色的稳定习惯、明确自评、价值取舍、特定范围下的表现及更正或相反依据；一楼可有多项，也可为空。这些依据逐批保存，不必重抄旧批。其他模块继续按 quotes 的原规则。' : '';
    let completed = 0, saved = [], personality = [], checkpointComplete = true;
    try {
        const cached = JSON.parse(storage?.getItem(slot) ?? 'null');
        if (cached?.sourceKey === sourceKey && Number.isSafeInteger(cached.completed)
            && cached.completed >= 0 && cached.completed <= batches.length && Array.isArray(cached.ranges)
            && cached.batchKeys?.length === cached.completed && cached.batchKeys.every((key, i) => key === batchKeys[i])) {
            const personalityRanges = collectPersonality ? cached.personality : [];
            const valid = Array.isArray(personalityRanges) && [...cached.ranges, ...personalityRanges].every(range => Array.isArray(range) && range.length === 3
                && originals.has(range[0]) && Number.isSafeInteger(range[1]) && Number.isSafeInteger(range[2])
                && range[1] >= 0 && range[1] < range[2] && range[2] <= originals.get(range[0]).text.length);
            if (valid) { completed = cached.completed; saved = cached.ranges; personality = personalityRanges; }
        }
    } catch { /* Private browsing can disable session storage. */ }
    notify(completed);
    while (completed < batches.length) {
        signal?.throwIfAborted();
        if (!isCurrent()) throw new Error('archive-stale');
        const sources = [...passages(saved, originals), ...batches[completed]];
        const messages = [
            ...(config.judgePromptPrefix?.trim() ? [{ role: 'system', content: config.judgePromptPrefix }] : []),
            { role: 'system', content: prompt + personaInstruction },
            { role: 'user', content: JSON.stringify({ roles, player, sources: sources.map(({ start, ...row }) => row) }) },
        ];
        const wire = encode(messages);
        const response = await call(config, wire.messages, { stage: 'bootstrap-history', signal,
            maxTokens: config.maxTokens, timeoutMs: p('P-CALL-04') });
        signal?.throwIfAborted();
        if (!isCurrent()) throw new Error('archive-stale');
        saved = extract(response, sources, originals, wire.resolveRef, 'quotes', undefined, collectPersonality);
        if (collectPersonality) {
            let incoming = [], incomplete = false;
            try {
                incoming = extract(response, batches[completed], originals, wire.resolveRef, 'personalityQuotes', () => { incomplete = true; });
            } catch { incomplete = true; }
            if (incomplete) {
                checkpointComplete = false;
                onPersonalityReviewIssue?.({ code: 'incomplete-personality-history-review', batch: completed + 1 });
            }
            const merged = new Map([...personality,...incoming].map(range=>[JSON.stringify(range),range]));
            personality = [...merged.values()];
        }
        completed++;
        try { if (checkpointComplete) storage?.setItem(slot, JSON.stringify({ sourceKey, completed, batchKeys: batchKeys.slice(0, completed), ranges: saved, ...(collectPersonality && {personality}) })); }
        catch { /* Optional checkpoint. */ }
        notify(completed);
    }
    if (collectPersonality) onPersonalityHistory(projectHistory(rows, [...saved,...personality], originals, roles, knownTargets, player));
    return projectHistory(rows, saved, originals, roles, knownTargets, player);
}

function projectHistory(rows, ranges, originals, roles, knownTargets, player) {
    const selected = new Map();
    for (const part of passages(ranges, originals)) {
        if (!selected.has(part.messageRef)) selected.set(part.messageRef, []);
        selected.get(part.messageRef).push(part);
    }
    const privateRanges = createPrivateEvidenceRanges({
        roles, knownTargets, currentUserId: player?.id, currentUserName: player?.name,
    });
    const separator = '\n…\n';
    return rows.flatMap(row => {
        const parts = selected.get(row.messageRef);
        if (!parts) return [];
        // Work from the whole floor: the excerpt can start in the middle of a
        // private thought, far beyond its named speaker or opening tag.
        const sourceRanges = privateRanges(row);
        const privateSpans = [];
        let offset = 0;
        for (const part of parts) {
            for (const range of sourceRanges) {
                const start = Math.max(part.start, range.start);
                const end = Math.min(part.start + part.text.length, range.end);
                if (start < end) privateSpans.push({ start: offset + start - part.start,
                    end: offset + end - part.start, visible: range.visible });
            }
            offset += part.text.length + separator.length;
        }
        const excerpts = parts.map(part => part.text);
        const projected = { ...row, text: excerpts.join(separator), excerpts };
        if (privateSpans.length) projected.privateSpans = privateSpans;
        else delete projected.privateSpans;
        return [projected];
    });
}
