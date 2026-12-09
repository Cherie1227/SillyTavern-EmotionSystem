import { appendArchive, readArchiveRecord, replayArchive } from './archive.js';

function positionsFor(aligned) {
    return new Map(aligned.index.entries.map((entry, position) => [entry.messageId, position]));
}

function sameRoleModules(before, after) {
    if (!Array.isArray(before) || before.length !== after.length) return false;
    const key = rows => JSON.stringify(rows.map(({ characterId, modules }) => [characterId, [...new Set(modules)].sort()])
        .sort(([left], [right]) => left.localeCompare(right)));
    return key(before) === key(after);
}

function checkChain(aligned, start, positions) {
    const active = new Set(aligned.active.map(row => row.messageId));
    const first = aligned.active[start];
    const origin = positions.get(first.messageId);
    const detached = aligned.checked.some(({ row, position, status }) => position >= origin && status === 'check'
        && !active.has(row.messageId) && row.currentUserId === first.currentUserId && row.prefix === aligned.prefix[position]);
    if (detached) throw new Error('archive-incomplete-replay-chain');
    if (aligned.active.slice(start).some(row => aligned.index.entries[positions.get(row.messageId)]?.hidden)) {
        throw new Error('archive-hidden-replay-source');
    }
}

export async function findExpansionOrigin(aligned, roleIds, reduce) {
    if (!aligned.active.length) return null;
    const ids = new Set(roleIds);
    const starts = new Map();
    const positions = positionsFor(aligned);
    let origin = 0;
    if (ids.size) {
        for (const [index, row] of aligned.active.entries()) {
            const { input } = await readArchiveRecord(row);
            for (const item of input.frame?.roles ?? []) {
                if (ids.has(item.characterId) && !starts.has(item.characterId) && item.modules?.length) starts.set(item.characterId, index);
            }
            if (starts.size === ids.size) break;
        }
        if (starts.size !== ids.size) return null;
        if (new Set(starts.values()).size > 1) throw new Error('archive-distinct-origins');
        origin = starts.values().next().value;
    }
    checkChain(aligned, origin, positions);
    const row = aligned.active[origin];
    const { input, presentation } = await readArchiveRecord(row);
    return { recordId: row.id, turnId: row.variant.turnId, position: positions.get(row.messageId), input, presentation,
        beforeState: await replayArchive(aligned.active.slice(0, origin), reduce), recordsToReplay: aligned.active.length - origin - 1 };
}

/** Build the entire replacement chain in memory; the caller persists it in one write. */
export async function rebuildActiveInputs(aligned, recordId, replacement, { reduce, project, hotLimit, assertCurrent, judgedAt }) {
    const start = aligned.active.findIndex(row => row.id === recordId);
    if (start < 0) throw new Error('archive-invalid-origin');
    const positions = positionsFor(aligned);
    checkChain(aligned, start, positions);
    const prefix = aligned.active.slice(0, start);
    const suffix = aligned.active.slice(start);
    let state = await replayArchive(prefix, reduce);
    const replaced = new Set(suffix.map(row => row.id));
    let archive = { ...aligned.archive, records: aligned.archive.records.filter(row => !replaced.has(row.id)) };
    let presentation, headInput;
    for (const [index, row] of suffix.entries()) {
        assertCurrent();
        const old = await readArchiveRecord(row);
        const input = index ? old.input : replacement;
        const current = input?.frame?.current?.at(-1);
        if (!current || current.isUser || input.frame.currentUserId !== row.currentUserId
            || current.messageRef !== row.variant.turnId || old.input?.frame?.current?.at(-1)?.messageRef !== current.messageRef
            || !Array.isArray(input.frame.roles) || !input.sections || typeof input.sections !== 'object' || Array.isArray(input.sections)) throw new Error('archive-replay-input-unavailable');
        if (!index && !sameRoleModules(old.input.frame.roles, input.frame.roles)) throw new Error('archive-replay-role-scope-changed');
        const position = positions.get(row.messageId);
        for (const evidence of input.frame.current) {
            const floor = Number.isSafeInteger(evidence.messageIndex) ? evidence.messageIndex
                : aligned.index.entries.findIndex(entry => entry.variant?.turnId === evidence.messageRef);
            const cited = aligned.index.entries[floor];
            if (!cited || floor > position || cited.hidden || cited.variant?.turnId !== evidence.messageRef) throw new Error('archive-replay-source-changed');
        }
        const previous = state;
        state = await reduce(structuredClone(previous), input);
        const output = await project(state, previous, input, old);
        presentation = output.presentation;
        const at = { ...aligned, archive, active: prefix, index: { ...aligned.index, entries: aligned.index.entries.slice(0, position + 1) } };
        archive = await appendArchive(at, { input, state, summary: output.summary, presentation, hotLimit,
            currentUserId: row.currentUserId, rulesVersion: row.rulesVersion, judgedAt: index ? row.judgedAt : judgedAt });
        prefix.push(archive.records.at(-1));
        headInput = input;
    }
    assertCurrent();
    return { archive, state, presentation, headInput, replayed: suffix.length - 1 };
}
