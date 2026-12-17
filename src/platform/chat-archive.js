import { ARCHIVE_VERSION, alignArchive, appendArchive, readArchiveRecord, replayArchive } from '../domain/history/archive.js';
import { findExpansionOrigin, rebuildActiveInputs } from '../domain/history/rebuild.js';
import { p } from '../domain/params/index.js';
import { desirePresentation } from '../domain/desire/values.js';
import { currentPlayerRelationships } from '../domain/relationship/index.js';
import { activeSwipeText } from './anchor.js';
import { ROOT_KEY, currentSession } from './context.js';

const LOCAL_ID = 'emotion_system_message_id';
const HOST_SAVE_WAIT_MS = 30000;
const HOST_SAVE_POLL_MS = 100;
const writes = new WeakMap();
const messageDescriptors = new WeakMap();
const ownerOf = ctx => JSON.stringify([ctx.groupId ?? '', ctx.characterId ?? '', ctx.chatId ?? '']);
const denied = /^(api[-_]?key|authorization|access[-_]?token|refresh[-_]?token|password|client[-_]?secret)$/i;

function jsonData(input) {
    return JSON.parse(JSON.stringify(input, (key, value) => {
        if (denied.test(key)) throw new Error('archive-credentials');
        if (typeof value === 'function' || typeof value === 'bigint' || (typeof value === 'number' && !Number.isFinite(value)))
            throw new Error('archive-invalid-input');
        return value;
    }));
}

function withPresentation(state, presentation) {
    state = currentPlayerRelationships(state, state?.currentUserId);
    // replayArchive returns an owned copy. Read earlier candidate snapshots without
    // modifying their signed payload or carrying the obsolete impulse into a new turn.
    for (const actor of Object.values(state?.characters ?? {})) {
        if (!actor.desireProjections?.some(row => Object.hasOwn(row, 'impulse'))) continue;
        const byId = new Map((actor.desire?.desires ?? []).map(record => [record.id, record]));
        actor.desireProjections = actor.desireProjections.map(row => desirePresentation(byId.get(row.id), row));
    }
    return presentation ? { ...state, injection: presentation.xml, forcedDesires: presentation.forcedDesires } : state;
}

function messagesOf(chat, effectiveBody) {
    return chat.map((message, index) => {
        const hostId = message.message_id ?? message.extra?.message_id;
        const next = {
            ...(typeof hostId === 'string' && hostId.trim() && { hostId }),
            ...(Number.isSafeInteger(hostId) && { hostId: String(hostId) }),
            localId: message.extra?.[LOCAL_ID], sentAt: message.send_date ?? null,
            speakerId: (message.is_user ? 'user:' : 'role:') + (message.original_avatar || message.name || ''),
            swipeId: Number.isSafeInteger(message.swipe_id) ? message.swipe_id : Math.max(0, (message.swipes?.length ?? 1) - 1),
            effectiveBody: effectiveBody(message, index), hidden: Boolean(message.is_system || message.is_hidden),
        };
        const prior = messageDescriptors.get(message);
        if (prior && prior.hostId === next.hostId && prior.localId === next.localId && prior.sentAt === next.sentAt
            && prior.speakerId === next.speakerId && prior.swipeId === next.swipeId && prior.effectiveBody === next.effectiveBody
            && prior.hidden === next.hidden) return prior;
        messageDescriptors.set(message, Object.freeze(next));
        return next;
    });
}

// The host's convenience save resolves even on some failed writes. Read back this
// specific chat so a failed disk save never advances the committed revision.
async function saveToHost(ctx, updated, resetChange) {
    const grouped = ctx.groupId !== undefined && ctx.groupId !== null && ctx.groupId !== '';
    const character = ctx.characters?.[ctx.characterId];
    const path = grouped ? '/api/chats/group/get' : '/api/chats/get';
    const query = grouped ? { id: ctx.chatId }
        : { ch_name: character?.name, file_name: ctx.chatId, avatar_url: character?.avatar };
    if (!ctx.getRequestHeaders || (!grouped && !character?.avatar)) throw new Error('archive-host-readback-unavailable');
    const headers = ctx.getRequestHeaders();
    await ctx.saveMetadata();
    const response = await fetch(path, { method: 'POST', headers, body: JSON.stringify(query), cache: 'no-store' });
    if (!response.ok) throw new Error('archive-host-readback-failed');
    const saved = await response.json();
    const stored = Array.isArray(saved) && saved[0]?.chat_metadata?.[ROOT_KEY];
    if (!stored || JSON.stringify(stored.archive) !== JSON.stringify(updated)
        || (resetChange && JSON.stringify(stored.resetBackup) !== JSON.stringify(resetChange.backup))) {
        throw new Error('archive-host-write-unconfirmed');
    }
    if (resetChange?.restoring) return; // The backed-up index can describe older messages or an older archive format.
    for (const [index, entry] of updated.index.entries.entries()) {
        if (entry.messageId?.startsWith('local:') && saved[index + 1]?.extra?.[LOCAL_ID] !== entry.messageId) {
            throw new Error('archive-host-identity-unconfirmed');
        }
    }
}

export function createChatArchive({ getContext, rulesVersion, reduce, getGuard, effectiveBody = activeSwipeText,
    hotLimit = p('P-STOR-01'), save = saveToHost, isHostSaving, now = Date.now }) {
    const tickets = new WeakMap();
    let resetPreview, previewSequence = 0;

    // A form belongs to one chat, player and saved choice. Ordinary roster edits
    // leave the draft usable. Never serialize this UI token or the backup into it.
    const setupScopes = new WeakMap();
    let setupSequence = 0;
    function setupState(ticket) {
        const { metadata, owner, currentUserId, stored } = ticket;
        const { init, head, records = [] } = stored ?? {};
        const backup = metadata[ROOT_KEY]?.resetBackup;
        // Check the stored archive, including inactive swipes and other players.
        const locked = records.length > 0 || Boolean(head);
        let prior = setupScopes.get(metadata);
        if (!prior || prior.owner !== owner || prior.player !== currentUserId
            || prior.init !== init || prior.backup !== backup || prior.locked !== locked) {
            prior = { owner, player: currentUserId, init, backup, locked, token: String(++setupSequence) };
            setupScopes.set(metadata, prior);
        }
        return { token: prior.token, records: records.length, locked, awaitingResetSetup: !init && Boolean(backup),
            canReplace: !locked && ['quick', 'fromNow', 'full'].includes(init?.mode) };
    }

    function capture() {
        const ctx = getContext();
        if (!ctx?.chatMetadata || !Array.isArray(ctx.chat) || !ctx.chatId) throw new Error('archive-chat-unavailable');
        const metadata = ctx.chatMetadata;
        const stored = metadata[ROOT_KEY]?.archive;
        const owner = ownerOf(ctx);
        return { metadata, stored, owner, session: currentSession(), guard: getGuard?.() };
    }

    function prepare(currentUserId, ticket) {
        const messages = messagesOf(getContext().chat, effectiveBody);
        const aligned = alignArchive(ticket.stored, { messages, owner: ticket.owner, currentUserId, rulesVersion });
        return { ...ticket, aligned, messages, currentUserId };
    }

    function ownsTicket(ctx, ticket) {
        return currentSession() === ticket.session && (!ticket.guard || ticket.guard.isValid())
            && ctx?.chatMetadata === ticket.metadata && ownerOf(ctx) === ticket.owner
            && ctx.chatMetadata[ROOT_KEY]?.archive === ticket.stored;
    }

    function fresh(ticket) {
        const ctx = getContext();
        return ownsTicket(ctx, ticket) && ctx.chat.length === ticket.messages.length
            && messagesOf(ctx.chat, effectiveBody).every((item, index) => item === ticket.messages[index]);
    }

    async function waitForWrites() {
        const ctx = getContext();
        const metadata = ctx?.chatMetadata;
        const owner = ctx && ownerOf(ctx);
        const session = currentSession();
        let pending = writes.get(metadata);
        while (pending) {
            await pending;
            const latest = writes.get(metadata);
            if (latest === pending) break;
            pending = latest;
        }
        const ticket = capture();
        if (ticket.metadata !== metadata || ticket.owner !== owner || ticket.session !== session) throw new Error('archive-stale');
        return ticket;
    }

    async function prepareAfterWrites(currentUserId) {
        const ticket = await waitForWrites();
        if (!ownsTicket(getContext(), ticket)) throw new Error('archive-stale');
        return prepare(currentUserId, ticket);
    }

    async function loadHead(currentUserId) {
        const ticket = await prepareAfterWrites(currentUserId);
        const { aligned } = ticket;
        const last = aligned.index.entries.at(-1);
        const head = aligned.active.at(-1);
        const known = Boolean(head && last?.variant.turnId === head.variant.turnId);
        const payload = head ? await readArchiveRecord(head) : undefined;
        const state = withPresentation(await replayArchive(aligned.active, reduce, aligned.archive.head), payload?.presentation);
        return { ticket, last, known, payload, state };
    }

    // A panel reader needs the verified active result, not a rejudgement baseline or a write ticket.
    async function readCurrent({ currentUserId = null } = {}) {
        const { ticket, known, payload, state } = await loadHead(currentUserId);
        if (!fresh(ticket)) throw new Error('archive-stale');
        return { state, activeHeadInput: payload?.input, storedInput: known ? payload?.input : undefined,
            roster: structuredClone(ticket.aligned.archive.roster) };
    }

    async function readRoleSetup({ currentUserId = null, includeSetup = false } = {}) {
        const ticket = await prepareAfterWrites(currentUserId);
        if (!fresh(ticket)) throw new Error('archive-stale');
        const { init, roster } = ticket.aligned.archive;
        return { init: structuredClone(init), roster: structuredClone(roster), ...(includeSetup && { setup: setupState(ticket) }) };
    }

    async function open({ currentUserId = null } = {}) {
        const { ticket, last, known, payload, state } = await loadHead(currentUserId);
        const { aligned } = ticket;
        const priorRecords = aligned.active.slice(0, -1);
        const previous = priorRecords.at(-1);
        const activeHeadBeforeState = previous ? withPresentation(await replayArchive(priorRecords, reduce),
            (await readArchiveRecord(previous)).presentation) : undefined;
        const beforeState = known ? activeHeadBeforeState : state;
        const activeHeadInput = payload?.input;
        const activeHeadPosition = aligned.activePositions.at(-1) ?? -1;
        const storedInput = known ? activeHeadInput : undefined;
        ticket.beforeState = structuredClone(beforeState);
        const setup = setupState(ticket);
        const view = {
            setup, state, beforeState, known, storedInput, activeHeadInput, activeHeadPosition, activeHeadBeforeState,
            activeHeadPresentation: payload?.presentation, turnId: last?.variant.turnId,
            revision: aligned.archive.revision, diagnostics: aligned.diagnostics,
            init: structuredClone(aligned.archive.init), roster: structuredClone(aligned.archive.roster),
            awaitingResetSetup: setup.awaitingResetSetup,
            // A one-message chat re-emits first_message when reopened. Don't
            // interpret re-displaying the same greeting as permission to retry.
            savedGreeting: setup.canReplace && ticket.messages.length === 1 && !!last?.variant.turnId
                && ticket.stored?.index?.entries.length === 1
                && ticket.stored.index.entries[0].variant?.turnId === last.variant.turnId,
            requiresInitChoice: !aligned.archive.init && !aligned.archive.records.length
                && ticket.messages.filter(message => !message.hidden && message.effectiveBody.trim()).length >= 2,
            resolveMessageId: (_source, index) => aligned.index.entries[index]?.variant?.turnId,
            activeReadingIds: aligned.active.map(row => row.id),
            async activeReadings(afterId, { beforeHead = false } = {}) {
                const readings = [];
                const start = afterId ? aligned.active.findIndex(row => row.id === afterId) + 1 : 0;
                const end = aligned.active.length - Number(beforeHead);
                for (let index = start; index < end; index++) {
                    const row = aligned.active[index];
                    const { summary, input } = await readArchiveRecord(row);
                    const position = aligned.activePositions[index];
                    readings.push({ id: row.id, messageId: row.messageId, turnId: row.variant.turnId, position,
                        sentAt: ticket.messages[position]?.sentAt ?? null, summary,
                        ...(Number.isFinite(row.judgedAt) && { judgedAt: row.judgedAt }),
                        current: input?.frame?.current ?? [] });
                }
                return readings;
            },
            // Explicit, local export only. The ordinary dashboard never loads
            // the per-floor payloads or requests inactive swipes and old branches.
            async logFloors(limit) {
                if (![5,10,20].includes(limit)) throw new Error('invalid-log-count');
                if (!fresh(ticket)) throw new Error('archive-stale');
                const chat = getContext().chat;
                const floors = [];
                for (let index = chat.length - 1; index >= 0 && floors.length < limit; index--) {
                    const { hidden, effectiveBody, swipeId } = ticket.messages[index];
                    if (hidden || !effectiveBody.trim()) continue;
                    const { name, is_user } = chat[index];
                    const message = { index, name: name || (is_user ? '用户' : '角色'),
                        isUser: Boolean(is_user), swipeId, text: effectiveBody };
                    const active = aligned.activePositions.lastIndexOf(index);
                    const row = aligned.active[active];
                    if (!row) {
                        floors.push({ message, settlements: [], inputInjection: null, nextInjection: null });
                        continue;
                    }
                    const { summary, input, presentation } = await readArchiveRecord(row);
                    const { opening, sections, timing, failedSections, judgementFailure, relationshipStatuses } = input ?? {};
                    floors.push({ message, recordId:row.id, turnId:row.variant.turnId, judgedAt:row.judgedAt,
                        settlements:[{ summary, opening, sections, timing, failedSections, judgementFailure, relationshipStatuses }],
                        inputInjection:presentation?.consumed ?? null,
                        nextInjection:typeof presentation?.xml === 'string' ? { xml:presentation.xml } : null });
                }
                if (!fresh(ticket)) throw new Error('archive-stale');
                return floors.reverse();
            },
            async historicalReadings() {
                return Promise.all(aligned.checked.filter(({ row }) => row.currentUserId === currentUserId
                    && row.rulesVersion === rulesVersion).map(async ({ row, position, status }) => {
                    const record = await readArchiveRecord(row);
                    return { messageId: row.messageId, turnId: row.variant.turnId, position, status, summary: record.summary,
                        ...(Number.isFinite(row.judgedAt) && { judgedAt: row.judgedAt }),
                        ...(record.input?.frame?.current && { current: record.input.frame.current }),
                        ...(ticket.messages[position]?.sentAt && { sentAt: ticket.messages[position].sentAt }),
                        ...(record.presentation && { presentation: record.presentation }) };
                }));
            },
        };
        tickets.set(view, ticket);
        return view;
    }

    function serialize(ticket, action) {
        const pending = writes.get(ticket.metadata) ?? Promise.resolve();
        const result = pending.then(action);
        writes.set(ticket.metadata, result.catch(() => {}));
        return result;
    }

    async function persist(ticket, archive, isCurrent, resetChange) {
        // The host's saveMetadata can silently give up after a short wait for its
        // current save. Wait here before changing the metadata or assigning any IDs.
        const deadline = performance.now() + HOST_SAVE_WAIT_MS;
        while (isHostSaving?.()) {
            if (!ownsTicket(getContext(), ticket) || (isCurrent && !isCurrent())) throw new Error('archive-stale');
            if (performance.now() >= deadline) throw new Error('archive-host-save-busy');
            await new Promise(resolve => setTimeout(resolve, HOST_SAVE_POLL_MS));
        }
        if (!fresh(ticket) || (isCurrent && !isCurrent())) throw new Error('archive-stale');
        const ctx = getContext();
        const metadata = ctx.chatMetadata;
        const root = metadata[ROOT_KEY] ?? {};
        if (!root || typeof root !== 'object' || Array.isArray(root)) throw new Error('archive-invalid-root');
        const revision = resetChange
            ? Math.max(Number.isSafeInteger(ticket.stored?.revision) ? ticket.stored.revision : 0,
                Number.isSafeInteger(archive.revision) ? archive.revision : 0) + 1
            : archive.revision + 1;
        const updated = resetChange?.restoring && archive.version !== ARCHIVE_VERSION ? archive : { ...archive, revision };
        const previousBackup = root.resetBackup;
        const undo = [];
        try {
            for (const [index, entry] of (resetChange?.restoring ? [] : archive.index.entries).entries()) {
                const message = ctx.chat[index];
                if (!entry.messageId?.startsWith('local:') || message.extra?.[LOCAL_ID] === entry.messageId) continue;
                const previous = message.extra?.[LOCAL_ID];
                const hadExtra = Boolean(message.extra);
                message.extra ??= {};
                message.extra[LOCAL_ID] = entry.messageId;
                undo.push(() => {
                    if (message.extra?.[LOCAL_ID] !== entry.messageId) return;
                    if (previous !== undefined) message.extra[LOCAL_ID] = previous;
                    else delete message.extra[LOCAL_ID];
                    if (!hadExtra && !Object.keys(message.extra).length) delete message.extra;
                });
            }
            root.archive = updated;
            if (resetChange) {
                if (resetChange.backup) root.resetBackup = resetChange.backup;
                else delete root.resetBackup;
            }
            metadata[ROOT_KEY] = root;
            await save(ctx, updated, resetChange);
        } catch (error) {
            if (root.archive === updated) {
                if (ticket.stored) root.archive = ticket.stored;
                else delete root.archive;
                if (resetChange) {
                    if (previousBackup !== undefined) root.resetBackup = previousBackup;
                    else delete root.resetBackup;
                }
                if (metadata[ROOT_KEY] === root && !Object.keys(root).length) delete metadata[ROOT_KEY];
            }
            for (const restore of undo) restore();
            throw error;
        }
        return revision;
    }

    async function inspectReset() {
        const ticket = await waitForWrites();
        const ctx = getContext();
        if (!ownsTicket(ctx, ticket)) throw new Error('archive-stale');
        const backup = ticket.metadata[ROOT_KEY]?.resetBackup;
        if (!resetPreview || !ownsTicket(ctx, resetPreview) || resetPreview.backup !== backup) {
            resetPreview = { ...ticket, backup, token: String(++previewSequence) };
        }
        const archive = ticket.stored;
        const records = Array.isArray(archive?.records) ? archive.records.length : null;
        const canReset = Boolean(archive && (records === null || records > 0 || archive.init || archive.head));
        const canRestore = Boolean(backup?.owner === ticket.owner && backup.archive);
        return { token: resetPreview.token, chat: ctx.chatId, records, canReset, canRestore,
            ...(canRestore && Number.isFinite(backup.at) && { backupAt: backup.at }) };
    }

    async function changeReset(action, token, onBegin) {
        const preview = resetPreview;
        if (!preview || token !== preview.token || !ownsTicket(getContext(), preview)
            || preview.metadata[ROOT_KEY]?.resetBackup !== preview.backup) throw new Error('聊天或存档已变化，请重新确认。');
        const restoring = action === 'restore';
        if (action !== 'reset' && !restoring) throw new Error('存档操作无效。');
        const { stored, owner, backup } = preview;
        if (restoring && (!backup?.archive || backup.owner !== owner)) throw new Error('本聊天没有可恢复的备份。');
        if (!restoring && (!stored || (stored.records?.length === 0 && !stored.head && !stored.init))) {
            throw new Error('本聊天已是待建档状态。');
        }
        resetPreview = undefined;
        onBegin?.();
        const ticket = capture();
        if (ticket.stored !== stored || ticket.metadata !== preview.metadata || ticket.owner !== owner) throw new Error('archive-stale');
        ticket.messages = messagesOf(getContext().chat, effectiveBody);
        return serialize(ticket, async () => {
            let next = backup?.archive;
            if (!restoring) {
                next = alignArchive(undefined, { messages: ticket.messages, owner, currentUserId: null, rulesVersion }).archive;
                if (Array.isArray(stored.roster?.roleIds)) next.roster = stored.roster;
                else if (Array.isArray(stored.init?.roleIds)) next.roster = { roleIds: stored.init.roleIds };
            }
            return persist(ticket, next, () => ticket.metadata[ROOT_KEY]?.resetBackup === backup, {
                restoring, backup: restoring ? undefined : { owner, at: now(), archive: stored },
            });
        });
    }

    async function commit(view, { input, summary, present, isCurrent }) {
        const ticket = tickets.get(view);
        if (!ticket) throw new Error('archive-invalid-view');
        return serialize(ticket, async () => {
            if (!fresh(ticket) || (isCurrent && !isCurrent())) throw new Error('archive-stale');
            if (!view.turnId) throw new Error('archive-ambiguous-message');
            const latest = getContext().chat.at(-1);
            if (!latest || latest.is_user || latest.is_system || latest.is_hidden) throw new Error('archive-no-readable-reply');
            const frozen = jsonData(input);
            if (frozen.frame && frozen.frame.currentUserId !== ticket.currentUserId) throw new Error('archive-player-mismatch');
            const state = jsonData(await reduce(structuredClone(ticket.beforeState), frozen));
            // The archived product has its own integrity digest. Display choices never enter the numerical replay identity.
            const presentation = present ? jsonData(await present(structuredClone(state), structuredClone(ticket.beforeState))) : undefined;
            const reading = typeof summary === 'function' ? summary(structuredClone(state)) : summary;
            const archive = await appendArchive(ticket.aligned, { input: frozen, summary: reading === undefined ? undefined : jsonData(reading),
                state, presentation, currentUserId: ticket.currentUserId, rulesVersion, hotLimit, judgedAt: now() });
            archive.init ??= { mode: 'quick', at: now() };
            const revision = await persist(ticket, archive, isCurrent);
            return { state: withPresentation(state, presentation), revision, turnId: view.turnId, recordId: archive.head.id };
        });
    }

    async function sync(options) {
        const view = await open(options);
        const ticket = tickets.get(view);
        if (!ticket.stored || !ticket.aligned.indexChanged) return view;
        await serialize(ticket, () => persist(ticket, ticket.aligned.archive));
        return open(options);
    }

    async function expansionOrigin(view, { roleIds = [] } = {}) {
        const ticket = tickets.get(view);
        if (!ticket || !Array.isArray(roleIds) || !roleIds.every(id => typeof id === 'string' && id.trim())) throw new Error('archive-invalid-view');
        if (!fresh(ticket)) throw new Error('archive-stale');
        const origin = await findExpansionOrigin(ticket.aligned, roleIds, reduce);
        if (!fresh(ticket)) throw new Error('archive-stale');
        if (origin) (ticket.expansionOrigins ??= new Set()).add(origin.recordId);
        return origin;
    }

    async function rebuildFromOrigin(view, { recordId, input, summary, present, isCurrent, init }) {
        const ticket = tickets.get(view);
        if (!ticket?.expansionOrigins?.has(recordId)) throw new Error('archive-invalid-origin');
        const frozen = jsonData(input);
        const assertCurrent = () => {
            if (!fresh(ticket) || (isCurrent && !isCurrent())) throw new Error('archive-stale');
        };
        return serialize(ticket, async () => {
            assertCurrent();
            const built = await rebuildActiveInputs(ticket.aligned, recordId, frozen, {
                reduce, hotLimit, assertCurrent, judgedAt: now(),
                async project(state, before, frameInput, old) {
                    if ((old.summary !== undefined && !summary) || (old.presentation && !present)) throw new Error('archive-replay-projection-required');
                    const reading = await summary?.(structuredClone(state), frameInput);
                    const display = await present?.(structuredClone(state), structuredClone(before), frameInput, old.presentation);
                    return { summary: reading === undefined ? undefined : jsonData(reading),
                        presentation: display === undefined ? undefined : jsonData(display) };
                },
            });
            if (init !== undefined) built.archive.init = jsonData({ ...built.archive.init, ...init });
            const revision = await persist(ticket, built.archive, isCurrent);
            return { revision, recordId: built.archive.head.id, turnId: built.headInput.frame.current.at(-1).messageRef,
                state: withPresentation(built.state, built.presentation), presentation: built.presentation,
                input: built.headInput, replayed: built.replayed };
        });
    }

    async function chooseInit(view, mode, roleIds, { useAnima = false, backgroundFact, animaFact, animaSliceRefs = [], setupToken, replaceChoice = false } = {}) {
        if (!['fromNow', 'backfill', 'quick', 'full'].includes(mode)) throw new Error('archive-invalid-init');
        if (roleIds !== undefined && (!Array.isArray(roleIds)
            || roleIds.some(id => typeof id !== 'string' || !id.trim()))) throw new Error('archive-invalid-initial-roles');
        const ticket = tickets.get(view);
        if (!ticket) throw new Error('archive-invalid-view');
        const setup = setupState(ticket);
        if (setupToken !== undefined && setupToken !== setup.token) throw new Error('聊天或建档选择已变化，请刷新后重试。');
        if (setup.locked || (replaceChoice ? !setup.canReplace || !setupToken : ticket.aligned.archive.init)) {
            throw new Error('archive-init-complete');
        }
        if (!Array.isArray(animaSliceRefs) || animaSliceRefs.some(ref => typeof ref !== 'string' || !/^anima_[a-f0-9]{64}$/u.test(ref))) {
            throw new TypeError('关系背景切片格式无效。');
        }
        const refs = [...new Set(animaSliceRefs)];
        if (refs.length && (mode !== 'quick' || !useAnima || roleIds?.length !== 1 || !ticket.currentUserId)) {
            throw new Error('请启用 Anima 并为关系背景指定一位角色。');
        }
        const memory = mode === 'quick' && useAnima && animaFact?.characterId === roleIds?.[0]
            && animaFact?.targetId === ticket.currentUserId && typeof animaFact?.text === 'string' ? animaFact : undefined;
        const note = refs.length ? '' : memory ? memory.text : typeof backgroundFact === 'string' ? backgroundFact.trim() : '';
        if (note && (roleIds?.length !== 1 || !ticket.currentUserId || !view.turnId)) throw new Error('请为背景事实指定一个角色和当前玩家。');
        const init = { mode, at: now(), ...(useAnima === true && mode !== 'fromNow' && { useAnima: true }),
            ...(refs.length && { animaBackground: { characterId: roleIds[0], targetId: ticket.currentUserId, refs } }),
            ...(note && { confirmedBackground: { characterId: roleIds[0], targetId: ticket.currentUserId, originRef: view.turnId, text: note,
                ...(memory && { animaFact: jsonData(memory) }) } }),
            ...(roleIds !== undefined && { roleIds: [...new Set(roleIds)] }) };
        await serialize(ticket, () => persist(ticket, { ...ticket.aligned.archive, init }));
        return open({ currentUserId: ticket.currentUserId });
    }

    async function setRoster(view, roleIds, moduleSwitches) {
        const ticket = tickets.get(view);
        if (!ticket || !Array.isArray(roleIds) || roleIds.some(id => typeof id !== 'string' || !id.trim())) {
            throw new Error('archive-invalid-roster');
        }
        const roster = { roleIds: [...new Set(roleIds)], ...(moduleSwitches !== undefined && { moduleSwitches: jsonData(moduleSwitches) }) };
        await serialize(ticket, () => persist(ticket, { ...ticket.aligned.archive, roster }));
        return open({ currentUserId: ticket.currentUserId });
    }

    return { readCurrent, readRoleSetup, open, commit, sync, chooseInit, setRoster, expansionOrigin, rebuildFromOrigin,
        inspectReset, changeReset };
}
