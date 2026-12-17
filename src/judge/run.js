import { p } from '../domain/params/index.js';
import { MIN_JUDGE_BODY_LENGTH } from '../input/window.js';
import { buildJudgeRequest } from './request.js';
import { JUDGE_MODULES, parseJudgeResponse } from './response.js';
import { readJudgeJson, stripJudgeResponseEnvelope } from './response-json.js';
import { buildRelationshipRepairRequest, mergeRelationshipRepair, relationshipRepairFrame } from './relationship-repair.js';
import { acceptedHistoryAnchors, applyHistoryFactReview, buildHistoryFactReview, pendingHistoryClaims } from './personality-fact-review.js';
import { usesFactIntake } from './personality-fact-guide.js';
import { intakeProgress, usesAdmission } from './personality-admission.js';
import { mergePersonalityAudit, pendingPersonalityAudit } from './personality-audit.js';
import { createWireMessageRefs } from './wire-message-refs.js';
import { elapsedObservation } from '../domain/time/index.js';

const SCOUT_MAX_TOKENS = 200;
const FAILED_FINISH_REASONS = new Set(['content_filter', 'tool_calls', 'function_call']);
const RETRYABLE_KINDS = new Set(['network', 'network-error', 'client-timeout']);
const FAILURE_KINDS = new Set([
    ...RETRYABLE_KINDS, 'abort', 'auth', 'rate', 'config', 'server', 'parse',
    'cancelled', 'http-error', 'incomplete-response', 'invalid-response', 'upstream-error',
]);

function freezeFrame(value, seen = new WeakSet()) {
    if (!value || typeof value !== 'object' || seen.has(value)) return value;
    seen.add(value);
    for (const child of Object.values(value)) freezeFrame(child, seen);
    return Object.freeze(value);
}

function validCurrent(current) {
    if (!Array.isArray(current) || !current.length) return false;
    const refs = new Set();
    for (const item of current) {
        if (typeof item?.messageRef !== 'string' || !item.messageRef.trim() || refs.has(item.messageRef)
            || typeof item.text !== 'string' || !item.text.trim()) return false;
        refs.add(item.messageRef);
    }
    return true;
}

function normalizeRoles(frame) {
    const userId = typeof frame.currentUserId === 'string' && frame.currentUserId.trim() && frame.currentUserId !== '__user__'
        ? frame.currentUserId : null;
    const seen = new Set();
    const result = [];
    for (const role of Array.isArray(frame.roles) ? frame.roles : []) {
        if (typeof role?.characterId !== 'string' || !role.characterId.trim()
            || seen.has(role.characterId) || !Array.isArray(role.modules)) continue;
        seen.add(role.characterId);
        const modules = JUDGE_MODULES.filter(module => role.modules.includes(module)
            && (frame.cardOnlyInitialization !== true
                || (module === 'personality' && frame.initializePersonality === true && (!frame.personalityInitIds || frame.personalityInitIds.includes(role.characterId)))
                || (module === 'relationship' && frame.allowRelationshipInitialization === true && (!frame.relationshipInitIds || frame.relationshipInitIds.includes(role.characterId))))
            && (module !== 'relationship' || Boolean(userId && role.characterId !== userId && role.characterId !== '__user__')));
        if (modules.length) result.push({ ...role, modules });
    }
    return result;
}

function includeBootstrapFocus(focus, frame) {
    const firstEvaluation = Array.isArray(frame.bootstrapHistory) || frame.cardOnlyInitialization;
    const toReview = new Set((frame.authorReviewRequests ?? []).filter(row => row.materials?.length).map(row => row.characterId));
    if (!firstEvaluation && !frame.openingActors && !toReview.size && !frame.personalityBackfill?.length) return focus;
    return frame.roles.flatMap(({ characterId, modules }) => {
        const selected = new Set(focus.find(row => row.characterId === characterId)?.modules);
        for (const module of frame.openingActors?.[characterId] ?? []) selected.add(module);
        // Supplement an existing detail request only. An empty scout must remain a no-change turn.
        if (focus.length && frame.personalityReferenceVersion===1 && modules.includes('personality') && frame.personalityBackfill?.some(item=>item.characterId===characterId)) selected.add('personality');
        if (firstEvaluation && frame.initializePersonality && (!frame.personalityInitIds || frame.personalityInitIds.includes(characterId))) selected.add('personality');
        if (firstEvaluation && frame.allowRelationshipInitialization && (!frame.relationshipInitIds || frame.relationshipInitIds.includes(characterId))) selected.add('relationship');
        if (toReview.has(characterId)) selected.add('relationship');
        const allowed = modules.filter(module => selected.has(module));
        return allowed.length ? [{ characterId, modules: allowed }] : [];
    });
}

function parseScout(content, roles, diagnostics) {
    const envelope = stripJudgeResponseEnvelope(content);
    if (envelope.changed) diagnostics.push({ code: 'format-violation', stage: 'scout' });
    const root = readJudgeJson(content, false);
    const candidates = root?.members.get('candidates');
    if (!Array.isArray(candidates) || [...root.members.keys()].some(key => key !== 'candidates' && key !== 'elapsed') || root.duplicateKeys.size) return null;

    const allowed = new Map(roles.map(role => [role.characterId, role.modules]));
    const chosen = new Map();
    for (const candidate of candidates) {
        if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)
            || Object.keys(candidate).length !== 2 || !Object.hasOwn(candidate, 'characterId')
            || !Array.isArray(candidate.modules) || !candidate.modules.length) {
            diagnostics.push({ code: 'invalid-scout-candidate', stage: 'scout' });
            continue;
        }
        const { characterId, modules } = candidate;
        if (!allowed.has(characterId)) {
            diagnostics.push({ code: 'unauthorized-scout-role', stage: 'scout' });
            continue;
        }
        if (!chosen.has(characterId)) chosen.set(characterId, new Set());
        for (const module of modules) {
            if (allowed.get(characterId).includes(module)) chosen.get(characterId).add(module);
            else diagnostics.push({ code: 'unauthorized-scout-module', stage: 'scout' });
        }
    }

    const focus = roles.map(({ characterId, modules }) => ({
        characterId, modules: modules.filter(module => chosen.get(characterId)?.has(module)),
    })).filter(role => role.modules.length);
    // An explicit empty list is a valid no-change result. Discarded garbage alone cannot assert that.
    return candidates.length && !focus.length ? null : focus;
}

function exceptionKind(error) {
    if (error?.name === 'AbortError') return 'abort';
    return FAILURE_KINDS.has(error?.kind) ? error.kind : 'transport';
}

export function judgementTimeoutMs() {
    return p('P-CALL-04');
}

function finishReasonOf(response) {
    return typeof response?.finishReason === 'string' ? response.finishReason.trim().toLowerCase() : undefined;
}

/**
 * Runs one immutable evidence frame. The host checks latest-floor validity and commits accepted observations separately.
 * call(messages, { stage, maxTokens, timeoutMs, signal }) returns { content, finishReason? }.
 */
export async function runJudgement(frame, {
    call,
    decode = parseJudgeResponse,
    mode = p('P-CALL-02'),
    trigger = 'automatic',
    replacing = false,
    promptPrefix = '',
    maxTokens = p('P-CALL-01'),
    timeoutMs = judgementTimeoutMs(),
    signal,
    isCurrent = () => trigger === 'automatic',
    verifyAuthorReadouts,
} = {}) {
    if (mode !== 'single' && mode !== 'two-stage') throw new RangeError('无效的判定模式');
    if (trigger !== 'automatic' && trigger !== 'manual') throw new RangeError('无效的判定入口');
    if (!Number.isSafeInteger(maxTokens) || maxTokens <= 0) throw new RangeError('判定输出上限必须是正整数');
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0) throw new RangeError('判定超时必须是非负整数');

    let calls = 0;
    let retried = false;
    let stoppedSupplement;
    const diagnostics = [];
    const result = (status, extra = {}) => ({ status, calls, diagnostics: [...diagnostics], ...extra });
    const availability = () => signal?.aborted ? 'cancelled' : !isCurrent() ? 'stale' : null;
    const blocked = availability();
    if (blocked) return result(blocked);

    const input = structuredClone(frame ?? {});
    const sliceOnly = input.sliceOnlyInitialization === true && input.bootstrapHistory?.some(row => row.sourceKind === 'animaSlice');
    const snapshot = freezeFrame({ ...input, cardOnlyInitialization: input.cardOnlyInitialization === true, roles: normalizeRoles(input),
        ...(sliceOnly && {current:input.current?.map(row => ({...row,text:''})), ledgerEntries:[]}) });
    if (!validCurrent(input.current)) return result('skipped', { reason: 'invalid-current' });
    const newest = snapshot.current.at(-1);
    if (newest.isUser || (!sliceOnly && !snapshot.cardOnlyInitialization && (snapshot.hasMinimumBody === false || [...newest.text].length < MIN_JUDGE_BODY_LENGTH))) {
        return result('skipped', { reason: 'ineligible-body' });
    }
    if (!snapshot.roles.length) return result('skipped', { reason: 'empty-roster' });
    if (typeof call !== 'function') throw new TypeError('缺少判定 API');
    const encode = createWireMessageRefs([...snapshot.current, ...(snapshot.bootstrapHistory ?? []), ...(snapshot.storyMaterials ?? [])], [snapshot, promptPrefix]);

    async function send(stage, focus, repairScope) {
        // Never spend another request after a failed or explicitly stopped supplement.
        // Still let the caller remove unverified negative evidence.
        if (repairScope && stoppedSupplement) return { error:stoppedSupplement.reason, skipped:true };
        const request = stage === 'personality-fact-review' ? buildHistoryFactReview(repairScope)
            : stage === 'personality-audit' ? buildJudgeRequest(repairScope, { stage: 'detail', promptPrefix })
            : repairScope ? buildRelationshipRepairRequest(repairScope, promptPrefix) : buildJudgeRequest(snapshot, { stage, focus, promptPrefix });
        const { messages, resolveRef } = encode(request);
        const options = Object.freeze({ stage, signal, timeoutMs, maxTokens: stage === 'scout' ? SCOUT_MAX_TOKENS : maxTokens });
        while (true) {
            const before = availability();
            if (before) return { blocked: before };
            try {
                calls++;
                const response = await call(messages, options);
                return { blocked: availability(), response, resolveRef };
            } catch (error) {
                const after = availability();
                if (after) return { blocked: after };
                const kind = exceptionKind(error);
                if (repairScope) stoppedSupplement = { stage, reason:kind };
                if (repairScope || retried || !RETRYABLE_KINDS.has(kind) || error?.detail?.replaySafe === false) return { error: kind };
                retried = true;
                diagnostics.push({ code: 'network-retry', stage, kind });
            }
        }
    }

    let focus, elapsedEvidence;
    if (trigger === 'automatic' && mode === 'two-stage') {
        const scout = await send('scout');
        if (scout.blocked) return result(scout.blocked);
        if (scout.error) return result('failed', { reason: scout.error, stage: 'scout' });
        const scoutFinish = finishReasonOf(scout.response);
        if (scoutFinish && scoutFinish !== 'stop') {
            scout.response?.report?.({type:'judgement',state:'rejected',reason:'scout-incomplete'});
            return result('failed', { reason: 'scout-incomplete', stage: 'scout' });
        }
        focus = parseScout(scout.response?.content, snapshot.roles, diagnostics);
        scout.response?.report?.({type:'judgement',state:focus ? 'accepted' : 'rejected', reason:focus ? undefined : 'invalid-scout'});
        if (!focus) return result('failed', { reason: 'invalid-scout', stage: 'scout' });
        const scoutTime = readJudgeJson(scout.response.content, false, scout.resolveRef)?.members.get('elapsed');
        if (!snapshot.cardOnlyInitialization) elapsedEvidence = elapsedObservation(scoutTime, newest);
        focus = includeBootstrapFocus(focus, snapshot);
        if (!focus.length) return result('no-change', elapsedEvidence ? { elapsedEvidence } : {});
    }

    const detail = await send('detail', focus);
    if (detail.blocked) return result(detail.blocked);
    if (detail.error) return result('failed', { reason: detail.error, stage: 'detail' });
    const content = detail.response?.content;
    const finishReason = finishReasonOf(detail.response);
    if (FAILED_FINISH_REASONS.has(finishReason)) {
        detail.response?.report?.({ type:'judgement', state:'rejected', reason:'detail-incomplete' });
        return result('failed', { reason: 'detail-incomplete', stage: 'detail' });
    }

    const scoped = focus ? snapshot.roles.flatMap(role => {
        const selected = focus.find(item => item.characterId === role.characterId);
        return selected ? [{ ...role, modules: selected.modules }] : [];
    }) : snapshot.roles;
    let detailFrame = freezeFrame({ ...snapshot, roles: scoped, finishReason, replacing });
    const reviewEnabled=detailFrame.reviewRejectedPersonalityFacts===true && detailFrame.allowPersonalityAudit===true
        && detailFrame.initializePersonality===true && detailFrame.allowStoryInitialization===true
        && !detailFrame.cardOnlyInitialization && detailFrame.personalityAnchorValueVersion>=3;
    const claims=[];
    // Per-run counters only. Keep identifiers in this closure and never add them to a frame or receipt.
    const tracked = usesFactIntake(detailFrame) && scoped.some(role => role.modules.includes('personality')
        && (!detailFrame.personalityInitIds || detailFrame.personalityInitIds.includes(role.characterId)));
    const nominations = new Set();
    const collectNomination = (id,code) => nominations.add(JSON.stringify([id,code]));
    const capture = (scope,list) => !reviewEnabled && !tracked ? scope : {
        ...scope, ...(reviewEnabled && { collectHistoryFact:c=>list.push(c) }), ...(tracked && { collectNomination }),
    };
    function personalityCounts() {
        if (!tracked) return {};
        const admitted = new Set();
        for (const {characterId, anchors} of parsed?.sections?.personality?.characters ?? []) {
            for (const {code} of anchors ?? []) {
                const key = JSON.stringify([characterId, code]);
                if (nominations.has(key)) admitted.add(key);
            }
        }
        return { nominated:nominations.size, admitted:admitted.size };
    }
    let parsed = await decode(content, capture(detailFrame,claims), detail.resolveRef);
    let afterDecoding = availability();
    if (afterDecoding) return result(afterDecoding);
    if (parsed?.ok && !parsed.truncated && parsed.authorReview?.length && typeof verifyAuthorReadouts === 'function') {
        const known = detailFrame.authorReadouts ?? [];
        const additional = verifyAuthorReadouts(parsed, scoped).filter(row => !known.some(old => old.characterId === row.characterId
            && old.messageRef === row.messageRef && old.passageStart === row.passageStart && old.passageEnd === row.passageEnd));
        if (additional.length) {
            detailFrame = freezeFrame({ ...detailFrame, authorReadouts: [...known, ...additional] });
            claims.length=0;
            parsed = await decode(content, capture(detailFrame,claims), detail.resolveRef);
            afterDecoding = availability();
            if (afterDecoding) return result(afterDecoding);
        }
    }
    diagnostics.push(...(parsed?.diagnostics ?? []));
    detail.response?.report?.({ type:'judgement', ...personalityCounts(),
        state:parsed?.ok ? (parsed.truncated || parsed.failedSections?.length ? 'partial' : 'accepted') : 'rejected',
        reason:parsed?.ok ? undefined : 'invalid-detail' });
    const repairScope = relationshipRepairFrame(detailFrame, parsed);
    if (repairScope) {
        const attempt = await send('baseline-repair', undefined, repairScope);
        if (attempt.blocked) return result(attempt.blocked);
        let recovered = 0;
        if (!attempt.error && (!finishReasonOf(attempt.response) || finishReasonOf(attempt.response) === 'stop')) {
            const repair = parseJudgeResponse(attempt.response?.content, {
                ...repairScope, finishReason: 'stop', replacing: false, reviewingRelationshipStage: true,
            }, attempt.resolveRef);
            recovered = mergeRelationshipRepair(parsed, repair, repairScope);
            const expected = Object.values(repairScope.relationshipBaselineFields).reduce((sum, fields) => sum + fields.length,
                repairScope.relationshipStageInitIds.length);
            const valid = repair.ok && !repair.truncated && repair.sections.relationship && !repair.failedSections?.includes('relationship');
            attempt.response?.report?.({ type:'judgement', state:valid ? (recovered < expected ? 'partial' : 'accepted') : 'rejected',
                reason:valid ? undefined : 'invalid-detail', recovered, expected });
        } else {
            attempt.response?.report?.({ type:'judgement', state:'rejected', reason:attempt.error ?? 'detail-incomplete' });
        }
        diagnostics.push({ code: 'relationship-baseline-repair', fields: repairScope.relationshipBaselineFields, recovered,
            ...(repairScope.relationshipStageInitIds.length && { stages: repairScope.relationshipStageInitIds }),
            ...(attempt.error && { reason: attempt.error }) });
    }
    const protectedClaims=reviewEnabled ? acceptedHistoryAnchors(parsed) : [];
    const audit = pendingPersonalityAudit(detailFrame, parsed);
    if (audit) {
        let incomplete=audit.personalityEvidenceVersion===1;
        for (const row of parsed.sections.personality?.characters ?? []) {
            const pending = audit.personalityAuditCodes[row.characterId];
            if (pending && row.noEvidenceCodes) {
                row.noEvidenceCodes = row.noEvidenceCodes.filter(code => !pending.includes(code));
            }
        }
        const attempt = await send('personality-audit', undefined, audit);
        if (attempt.blocked) return result(attempt.blocked);
        let recovered = 0;
        if (!attempt.error && (!finishReasonOf(attempt.response) || finishReasonOf(attempt.response) === 'stop')) {
            const supplementalClaims=[];
            const repair = parseJudgeResponse(attempt.response?.content, capture({ ...audit, finishReason: 'stop' }, supplementalClaims), attempt.resolveRef);
            if(repair.ok && !repair.truncated && !repair.failedSections?.includes('personality')) {
                claims.push(...supplementalClaims.filter(c=>!repair.failedCharacterSections?.some(f=>f.section==='personality'&&f.characterId===c.id)));
            }
            // Keep diagnostics for the supplemental pass. Earlier versions only
            // reported the count recovered, hiding the distinction between no
            // nomination and a nomination rejected for source/basis/scope.
            const seenIssues = new Set();
            for (const issue of repair?.diagnostics ?? []) {
                const {code, characterId, facet} = issue;
                if (typeof code !== 'string') continue;
                const id = Object.hasOwn(audit.personalityAuditCodes, characterId) && Array.isArray(audit.personalityAuditCodes[characterId]) ? characterId : undefined;
                const dimension = id && audit.personalityAuditCodes[id].includes(facet) ? facet : undefined;
                const key = JSON.stringify([code,id,dimension]);
                if (!seenIssues.has(key)) diagnostics.push({code, stage:'personality-audit',
                    ...(id && {characterId:id}), ...(dimension && {facet:dimension})});
                seenIssues.add(key);
            }
            if (incomplete && repair.ok && !repair.truncated && !repair.failedSections?.includes('personality')) {
                incomplete = audit.personalityInitIds.some(id=>!repair.sections.personality?.characters?.some(row=>
                    row.characterId===id && row.factReview) ||
                    repair.failedCharacterSections?.some(f=>f.section==='personality' && f.characterId===id));
            }
            recovered = mergePersonalityAudit(parsed, repair, audit);
            attempt.response?.report?.({ type:'judgement', ...personalityCounts(), state:repair.ok ? 'accepted' : 'rejected' });
        } else attempt.response?.report?.({ type:'judgement', state:'rejected', reason:attempt.error ?? 'detail-incomplete' });
        const remaining = pendingPersonalityAudit(detailFrame, parsed, { checkNamedTraits:false })?.personalityAuditCodes ?? {};
        if (audit.personalityEvidenceVersion===1 && (incomplete || Object.keys(remaining).length)) {
            diagnostics.push({code:'personality-evidence-review-incomplete',stage:'personality-audit'});
        }
        diagnostics.push({ code:'personality-baseline-audit', requested:attempt.skipped ? {} : audit.personalityAuditCodes, recovered, remaining,
            ...(attempt.skipped && { skipped:true }),
            ...(attempt.error && { reason: attempt.error }) });
    }
    if (usesAdmission(detailFrame)) {
        const progress=intakeProgress(parsed.sections.personality);
        if (progress.length) diagnostics.push({code:'personality-admission-progress',progress});
    }
    if(reviewEnabled && claims.length && !stoppedSupplement){
        const pending=pendingHistoryClaims(parsed,claims,protectedClaims);
        if(pending.length){
            const review=await send('personality-fact-review',undefined,pending);
            if(review.blocked) return result(review.blocked);
            const incomplete=review.error || (finishReasonOf(review.response) && finishReasonOf(review.response)!=='stop');
            const outcome=incomplete ? {invalid:true,added:0} : applyHistoryFactReview(review.response?.content,parsed,pending);
            diagnostics.push({code:'personality-history-fact-review',requested:pending.length,recovered:outcome.added,
                ...(outcome.invalid&&{reason:review.error??(incomplete?'incomplete-response':'invalid-response')})});
            review.response?.report?.({type:'judgement',...personalityCounts(),state:outcome.invalid?'rejected':'accepted'});
        }
    }
    return parsed?.ok ? result('accepted', { parsed, ...(stoppedSupplement && { stoppedSupplement }), ...((parsed.elapsedEvidence ?? elapsedEvidence) && { elapsedEvidence: parsed.elapsedEvidence ?? elapsedEvidence }), evaluatedRoles: scoped.map(({ characterId, modules }) => ({
        characterId, modules: modules.filter(key => !parsed.failedCharacterSections?.some(row => row.characterId === characterId && row.section === key)),
    })) })
        : result('failed', { reason: 'invalid-detail', stage: 'detail', parsed });
}
