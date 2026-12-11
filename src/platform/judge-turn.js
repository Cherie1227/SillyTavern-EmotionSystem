import { createTurnVariant } from '../domain/history/index.js';
import { sha256 } from '../domain/history/digest.js';
import { p } from '../domain/params/index.js';
import { CURRENT_RELATIONSHIP_INPUT_VERSION } from '../domain/relationship/values.js';
import { resolveStoryClock } from '../domain/time/index.js';
import { CURRENT_DESIRE_TIMING_VERSION } from '../domain/desire/deadline-timing.js';
import { findPresentRoleIds, selectRoleQuota } from '../domain/roles/index.js';
import { filterJudgeText } from '../input/filter.js';
import { buildJudgeInput } from '../input/window.js';
import { roleProfileMaterials } from '../input/profile-materials.js';
import { activeSwipeText } from './anchor.js';

const SECTION_SWITCHES = {
    emotion: 'emotion',
    desire: 'desire',
    state: 'state',
    relationship: 'relation',
    personality: 'personality',
};

function stableUserId(id) {
    return typeof id === 'string' && id.trim() && id !== '__user__' ? id : null;
}

function isReadable(message) {
    return Boolean(message && !message.is_system && !message.is_hidden && activeSwipeText(message).trim());
}

/** Rejudgement is allowed only while the active role reply is the last floor. */
export function latestManualJudgeTargetIndex(chat) {
    if (!Array.isArray(chat) || chat.length === 0) return -1;
    const position = chat.length - 1;
    const source = chat[position];
    return isReadable(source) && !source.is_user ? position : -1;
}

function previousUserIndex(chat, target) {
    for (let index = target - 1; index >= 0; index--) {
        if (isReadable(chat[index])) return chat[index].is_user ? index : -1;
    }
    return -1;
}

function indexRoles(rows) {
    const roles = new Map();
    for (const row of rows) {
        if (typeof row?.characterId !== 'string' || !row.characterId.trim() || roles.has(row.characterId)) continue;
        const characterName = row.characterName ?? row.name ?? row.characterId;
        const aliases = (Array.isArray(row.aliases) ? row.aliases : [])
            .filter(alias => typeof alias === 'string' && alias.trim());
        roles.set(row.characterId, { ...row, characterName, aliases });
    }
    return roles;
}

function findSpeakerId(source, messageIndex, roles, userId, resolveSpeakerId) {
    if (source.is_user) return userId;
    const explicit = resolveSpeakerId?.(source, messageIndex) ?? source.original_avatar;
    if (explicit) return roles.has(explicit) ? explicit : null;
    if (typeof source.name !== 'string' || !source.name.trim()) return null;
    const name = source.name.trim();
    const matches = [...roles.values()].filter(role => [role.characterName, ...role.aliases]
        .some(alias => typeof alias === 'string' && alias.trim() === name));
    return matches.length === 1 ? matches[0].characterId : null;
}

function swipeIdOf(message) {
    if (Number.isSafeInteger(message.swipe_id)) return message.swipe_id;
    return Math.max(0, (message.swipes?.length ?? 1) - 1);
}

function currentMessage(body, source, roles, userId, resolveSpeakerId, resolveMessageId) {
    const { text, name, isUser, messageIndex } = body;
    const suppliedId = resolveMessageId?.(source, messageIndex);
    const stableId = typeof suppliedId === 'string' && suppliedId.trim() ? suppliedId : null;
    const variant = stableId ? null : createTurnVariant(`preview:${messageIndex}`, swipeIdOf(source), text);
    const speakerId = findSpeakerId(source, messageIndex, roles, userId, resolveSpeakerId);
    // Until the archive supplies a durable ID, the position distinguishes refs
    // inside this request. It never produces a persisted message identity.
    return Object.freeze({
        messageRef: stableId ?? `m_preview_${messageIndex}_${variant.bodyDigest}`,
        messageIndex,
        speaker: name,
        text,
        isUser,
        ...(body.privateSpans && { privateSpans:body.privateSpans }),
        ...(speakerId ? { speakerId } : {}),
    });
}

function sourceDigest(chat, first, target, resolveMessageId) {
    return sha256(JSON.stringify(chat.slice(first, target + 1).map((message, index) => [
        Boolean(message?.is_system || message?.is_hidden), Boolean(message?.is_user), message?.name,
        message?.original_avatar, message?.avatar, message?.send_date,
        message ? swipeIdOf(message) : null, activeSwipeText(message),
        message ? resolveMessageId?.(message, first + index) : null,
    ])));
}

/** Use alongside the host chat/session guard for asynchronous responses. */
export function isJudgeTurnCurrent(guard, { chat, currentUserId, resolveMessageId } = {}) {
    return Boolean(guard && latestManualJudgeTargetIndex(chat) === guard.targetMessageIndex
        && stableUserId(currentUserId) === guard.currentUserId
        && sourceDigest(chat, guard.first, guard.targetMessageIndex, resolveMessageId) === guard.digest);
}

/** Assemble only the confirmed, eligible rows the caller has supplied. */
export function buildJudgeTurn({
    chat = [],
    targetMessageIndex = latestManualJudgeTargetIndex(chat),
    roles = [],
    selectedIds,
    currentUserId: suppliedUserId,
    currentUserName,
    personalityAnchorValueVersion = 2,
    contextWindow = p('P-INP-01'),
    limit = p('P-JUDGE-02'),
    preprocessRules,
    expandReadMacro,
    excludeVariableUpdates,
    includeAuthorMarkup = false,
    allowEmptyRoster = false,
    allowCardOnly = false,
    deferCardMaterials = false,
    previousClockEnd,
    sliceOrigin = false,
    getRelationship,
    resolveSpeakerId,
    resolveMessageId,
} = {}) {
    const latest = latestManualJudgeTargetIndex(chat);
    if (Array.isArray(chat) && targetMessageIndex >= 0 && targetMessageIndex !== chat.length - 1) {
        return { ok: false, reason: 'notLatest', targetMessageIndex };
    }
    if (latest < 0 || targetMessageIndex !== latest) {
        return { ok: false, reason: 'noReadableRoleReply', targetMessageIndex };
    }

    const requestedWindow = Number(contextWindow);
    const floorCount = Number.isFinite(requestedWindow) && requestedWindow >= 1
        ? Math.floor(requestedWindow) : p('P-INP-01');
    const options = { preprocessRules, expandReadMacro, excludeVariableUpdates };
    const input = buildJudgeInput({ chat, targetMessageIndex, contextWindow: floorCount, ...options, includeAuthorMarkup, currentOnly: sliceOrigin });
    const { filterReport } = input;
    const clockOnly = !input.hasMinimumBody && !sliceOrigin && Number.isFinite(previousClockEnd)
        && resolveStoryClock(previousClockEnd, input.storyTimeInput, { elapsedText: input.targetMessage.text }).delta > 0;
    const cardOnlyInitialization = !input.hasMinimumBody && allowCardOnly === true && !sliceOrigin && !clockOnly;
    if (!input.hasMinimumBody && !cardOnlyInitialization && !sliceOrigin && !clockOnly) return { ok: false, reason: 'shortBody', targetMessageIndex, filterReport };

    const userId = stableUserId(suppliedUserId);
    const known = indexRoles(roles);
    const adjacent = chat[targetMessageIndex - 1];
    const userIndex = sliceOrigin ? (adjacent?.is_user && !adjacent.is_system && !adjacent.is_hidden ? targetMessageIndex - 1 : -1)
        : previousUserIndex(chat, targetMessageIndex);
    const userSource = chat[userIndex];
    const userBody = input.contextMessages.find(message => message.messageIndex === userIndex)
        ?? (userSource && { messageIndex:userIndex, name:String(userSource.name || '用户'), isUser:true,
            ...filterJudgeText(activeSwipeText(userSource), options) });
    const current = [];
    if (userBody?.text) current.push(currentMessage(userBody, userSource, known, userId, resolveSpeakerId, resolveMessageId));
    current.push(currentMessage(input.targetMessage, chat[targetMessageIndex], known, userId, resolveSpeakerId, resolveMessageId));
    if (new Set(current.map(message => message.messageRef)).size !== current.length) {
        return { ok: false, reason: 'ambiguousMessageRef', targetMessageIndex, filterReport };
    }

    const skips = [];
    const eligible = [];
    for (const role of known.values()) {
        if (role.trackingEnabled === false || role.paused === true) continue;
        const { characterId } = role;
        if (!userId || characterId === userId || characterId === '__user__' || role.role === 'user' || role.characterKind === 'user') {
            if (role.modules?.relation?.analyze === true && (!selectedIds || selectedIds.has(characterId))) {
                skips.push({ characterId, reason: userId ? 'invalidRelationshipSubject' : 'unresolvedCurrentUser' });
            }
            eligible.push({ ...role, modules: { ...role.modules, relation: { analyze: false } } });
        } else {
            eligible.push(role);
        }
    }
    const presentIds = findPresentRoleIds({ roles: [...known.values()], currentMessages: current });
    const quota = selectRoleQuota({
        roles: eligible, direction: 'analyze', limit, presentIds, selectedIds,
        currentUserId: userId, getRelationship,
    });
    const diagnostics = { ...quota, relationshipSkips: skips };
    if (!quota.selected.length && !allowEmptyRoster) return { ok: false, reason: 'noEligibleRoles', targetMessageIndex, filterReport, diagnostics };

    const profileOwners = [...known.values(), { characterId:userId, characterName: currentUserName }];
    let participants = quota.selected.map(({ characterId, modules }) => {
        const { characterName, aliases, materials, relationshipMaterials, unresolvedDesires } = known.get(characterId);
        const sections = Object.keys(SECTION_SWITCHES).filter(section => modules.includes(SECTION_SWITCHES[section]));
        const sources = roleProfileMaterials(materials, known.get(characterId), profileOwners);
        const relationshipSources = sections.includes('relationship') && Array.isArray(relationshipMaterials)
            ? roleProfileMaterials(relationshipMaterials, known.get(characterId), profileOwners) : [];
        const desires = (Array.isArray(unresolvedDesires) ? unresolvedDesires : []).flatMap(desire =>
            typeof desire?.id === 'string' && typeof desire.description === 'string'
                ? [Object.freeze({ id: desire.id, description: desire.description })] : []);
        return Object.freeze({
            characterId, name: characterName, aliases: Object.freeze(aliases), modules: Object.freeze(sections),
            ...(sources.length ? { materials: Object.freeze(sources) } : {}),
            ...(relationshipSources.length && { relationshipMaterials: Object.freeze(relationshipSources) }),
            ...(desires.length ? { unresolvedDesires: Object.freeze(desires) } : {}),
        });
    });
    if (cardOnlyInitialization) {
        participants = participants.map(role => ({ ...role, modules: role.modules.filter(key =>
            (key === 'relationship' && (deferCardMaterials || role.materials?.length || role.relationshipMaterials?.length))
            || (key === 'personality' && (deferCardMaterials || role.materials?.length))) })).filter(role => role.modules.length);
        if (!participants.length) return { ok: false, reason: 'shortBody', targetMessageIndex, filterReport };
    }
    const historical = input.contextMessages.filter(message => message.messageIndex !== userIndex)
        .map(({ messageIndex, name, text, isUser }) => Object.freeze({ messageIndex, speaker: name, text, isUser }));
    const firstContextFloor = sliceOrigin ? targetMessageIndex : Math.max(0, targetMessageIndex - floorCount);
    const first = userIndex === -1 ? firstContextFloor : Math.min(firstContextFloor, userIndex);
    return {
        ok: true,
        targetMessageIndex,
        currentMessageIndices: current.map(row => row.messageIndex),
        ...(includeAuthorMarkup ? { authorMarkup: input.authorMarkup } : {}),
        timing: Object.freeze({
            absoluteText: input.storyTimeInput,
            elapsedText: input.targetMessage.text,
        }),
        filterReport: { ...filterReport, contextCount: historical.length, firstContextMessageIndex: historical[0]?.messageIndex ?? null },
        diagnostics,
        guard: Object.freeze({
            first, targetMessageIndex, currentUserId: userId,
            digest: sourceDigest(chat, first, targetMessageIndex, resolveMessageId),
        }),
        frame: Object.freeze({
            ...(clockOnly && { clockOnly: true }),
            ...(cardOnlyInitialization && { cardOnlyInitialization: true }),
            ...(sliceOrigin && !input.hasMinimumBody && {sliceOnlyInitialization:true}),
            relationshipInputVersion: CURRENT_RELATIONSHIP_INPUT_VERSION,
            relationshipBasisVersion: 1,
            relationshipCompletenessVersion: 1,
            personalityAnchorValueVersion,
            evidenceIdentityVersion: 1,
            emotionTimingVersion: 2,
            desireTimingVersion: CURRENT_DESIRE_TIMING_VERSION,
            desireOpportunityPlanVersion: 1,
            roles: Object.freeze(participants),
            knownTargets: Object.freeze([...known.values()].map(role => Object.freeze({
                characterId: role.characterId, name: role.characterName, aliases: Object.freeze([...role.aliases]),
            }))),
            context: Object.freeze(historical),
            current: Object.freeze(current),
            currentUserId: userId,
            ...(userId && typeof currentUserName === 'string' && currentUserName.trim() ? { currentUserName } : {}),
        }),
    };
}
