import { projectTurnCalculation } from '../domain/judgement-preview.js';
import { createRoleSwitch, suggestRoleImport } from '../domain/roles/index.js';
import { filterJudgeText } from '../input/filter.js';
import { readHostVariableMacro } from '../input/host-macros.js';
import { p } from '../domain/params/index.js';
import { activeSwipeText } from '../platform/anchor.js';
import { previewFullHistory } from '../platform/bootstrap-history.js';
import { prepareTurnAuthorStatuses } from '../platform/bootstrap-author.js';
import { historyReviewBatches } from '../platform/history-review.js';
import { buildJudgeTurn } from '../platform/judge-turn.js';
import { ROOT_KEY } from '../platform/context.js';
import { bindJudgementResult } from './judgement-result.js';
import { claimReplyFinalization } from '../platform/reply-finalization.js';

const SKIP_REASON = {
    resetNeedsInit: '本聊天旧档已重置，请先在角色管理中选择并保存首次建档来源。',
    missingAnimaSlices: '未取得当前接入点之前可用的 Anima 切片。请检查聊天记忆库后重试，或选择其他建档方式。',
    incompleteAnimaReview: 'Anima 切片回看未完成。可重试建档。',
    noReadableRoleReply: '末楼没有可判定的角色回复。',
    shortBody: '清洗后的角色正文少于 20 个字符。',
    noEligibleRoles: '请至少勾选一个可判定角色。',
    ambiguousMessageRef: '本轮引用无法唯一定位，请重新打开聊天。',
    missingOrigin: '当前角色缺少可回放的首次建档记录。',
    'archive-distinct-origins': '所选角色首次建档楼不同，请分别选择角色重建。',
};

const ARCHIVE_NOTICE = {
    'archive-ambiguous-message': '有历史楼层无法唯一定位，已跳过对应记录。',
    'archive-predecessor-invalid': '较早楼层已变更，当前使用最后一个可确认的历史状态。',
    'archive-rules-unsupported': '部分历史记录来自不兼容的规则版本。',
};

const JUDGEMENT_FAILURE = {
    parse: '模型响应无法读取为判定内容。',
    'invalid-detail': '返回的判定未通过格式或原文校验。',
    'detail-incomplete': '模型返回的判定内容不完整。',
    'client-timeout': '等待模型返回超时。',
    'network-error': '连接判定接口时发生网络错误。',
    network: '连接判定接口时发生网络错误。',
    auth: '判定接口拒绝了认证。',
    rate: '判定接口限流或额度不足。',
    server: '判定接口返回错误。',
    'archive-host-save-busy': '酒馆仍在保存聊天，请等它完成后重试。',
    'archive-host-write-unconfirmed': '酒馆没有确认判定已保存。',
};

function interruptedJudgement(request) {
    return request.cancelled
        ? { status: 'cancelled', message: '已取消本次判定。' }
        : { status: 'stale', message: '判定期间聊天或正文发生变化，本次结果未用于当前状态。' };
}

export function participantRows(people) {
    return people.filter(person => ['char', 'npc'].includes(person.kind)).map(person => ({
        ...createRoleSwitch({ characterId: person.key, role: person.kind, modules: person.modules }).characterSwitch,
        characterName: person.name,
        aliases: person.aliases,
        materials: person.materials,
        relationshipMaterials: person.relationshipMaterials,
        paused: person.paused === true,
    }));
}

function initialSelection(context, roles, cfg) {
    const chat = context.chat ?? [];
    const first = Math.max(0, chat.length - 1 - (cfg.contextWindow ?? p('P-INP-01')));
    const historyMessages = chat.slice(first).flatMap((message, offset) => {
        if (!message || message.is_system || message.is_hidden) return [];
        const { text } = filterJudgeText(activeSwipeText(message), {
            preprocessRules: cfg.preprocessRules,
            excludeVariableUpdates: cfg.excludeVariableUpdates,
            expandReadMacro: expression => readHostVariableMacro(context, expression),
        });
        return text ? [{ messageIndex: first + offset, speakerId: message.original_avatar, text }] : [];
    });
    return new Set(suggestRoleImport({
        cards: roles.filter(role => role.role === 'char'),
        manualRoles: roles.filter(role => role.role === 'npc' && !role.paused),
        historyMessages,
        limit: cfg.maxCharactersPerCall,
    }).suggestedIds);
}

export function bindJudgementPanel(root, {
    getConfig, getContext, getParticipants, getAuthorSources, makeRuntime, showRoles, showResult,
}) {
    const preview = root.querySelector('#emov2_judge_preview');
    const roster = root.querySelector('#emov2_judge_roles');
    const run = root.querySelector('#emov2_run_once');
    const cancel = root.querySelector('#emov2_judge_cancel');
    const status = root.querySelector('#emov2_judge_result');
    const readAuthor = root.querySelector('#emov2_preview_author');
    const resultPage = bindJudgementResult(root, {
        showRoles() {
            showRoles?.();
            if (preview) preview.open = true;
            run?.focus();
        },
        showResult,
    });
    let selection = null;
    let analysisFlags = null;
    let manualRequest = null;
    const initBlock = root.querySelector('#emov2_chat_init');
    const initTitle = root.querySelector('#emov2_init_title');
    const initMode = root.querySelector('#emov2_init_mode');
    const initSources = root.querySelector('#emov2_init_sources');
    const initAnima = root.querySelector('#emov2_init_anima');
    const initAnimaLabel = root.querySelector('#emov2_init_anima_label');
    const factPicker = root.querySelector('#emov2_init_fact_picker');
    const factList = root.querySelector('#emov2_init_fact_list');
    const factSelect = root.querySelector('#emov2_init_fact');
    const initBackground = root.querySelector('#emov2_init_background');
    const initBackgroundLabel = root.querySelector('#emov2_init_background_label');
    const initApply = root.querySelector('#emov2_init_apply');
    const initRebuild = root.querySelector('#emov2_init_rebuild');
    const initCancel = root.querySelector('#emov2_init_cancel');
    const initStatus = root.querySelector('#emov2_init_status');
    let initScope = '', singleActor = null, needsInit = false, applyingInit = false;
    let canRebuild = false;
    let choiceTurn;
    let offerScope, offers = [], loadingOffers = null;
    const backgroundDrafts = new Map();

    function factOption(label, value) {
        const option = root.ownerDocument.createElement('option');
        option.textContent = label;
        option.value = value;
        return option;
    }

    function formIds() {
        if (selection !== null) return [...selection];
        const stored = getContext().chatMetadata?.[ROOT_KEY]?.archive;
        return stored?.roster?.roleIds ?? stored?.init?.roleIds
            ?? [...initialSelection(getContext(), participantRows(getParticipants()), getConfig())];
    }

    function formOwner() {
        const c = getContext();
        return JSON.stringify([c.groupId, c.characterId, c.chatId, c.userAvatar ?? c.user_avatar, c.name1]);
    }

    function updateBootstrapForm() {
        if (!initBlock) return;
        const recent = initMode.value !== 'fromNow';
        initSources.hidden = !recent;
        if (initAnimaLabel) initAnimaLabel.hidden = initMode.value !== 'quick';
        initAnima.disabled = initMode.value !== 'quick';
        const ids = formIds();
        const actor = ids.length === 1 ? ids[0] : null;
        const canPick = initMode.value === 'quick' && initAnima.checked && Boolean(actor);
        const cfg = getConfig();
        const nextScope = JSON.stringify([formOwner(), choiceTurn, getContext().chat?.length, actor, canPick,
            cfg.preprocessRules, cfg.excludeVariableUpdates]);
        if (factPicker) {
            if (nextScope !== offerScope) {
                if (loadingOffers) {
                    loadingOffers.abort();
                    if (!manualRequest) initCancel.hidden = true;
                }
                loadingOffers = null;
                offerScope = nextScope;
                offers = [];
                factSelect.replaceChildren(factOption('不选用', ''));
            }
            factPicker.hidden = !canPick;
            factList.disabled = Boolean(loadingOffers || manualRequest);
        }
        if (actor !== singleActor) {
            if (singleActor !== null) backgroundDrafts.set(singleActor, initBackground.value);
            singleActor = actor;
            initBackground.value = backgroundDrafts.get(actor) ?? '';
        }
        initBackground.disabled = !actor || !recent || Boolean(factSelect?.value);
        const actorName = actor && getParticipants().find(person => person.key === actor)?.name;
        initBackgroundLabel.textContent = actor
            ? `自行填写的背景（选填） · ${actorName || actor} → ${getContext().name1 || '当前玩家'}`
            : '自行填写的背景（选填，需选中一个角色）';
        initApply.disabled = Boolean(manualRequest) || applyingInit;
        if (initRebuild) {
            initRebuild.hidden = !canRebuild || !recent;
            initRebuild.disabled = !ids.length || Boolean(manualRequest) || applyingInit;
        }
        initTitle.textContent = needsInit ? '本聊天首次建档' : '建档范围与背景';
        initApply.textContent = needsInit ? '保存建档选择' : '按此范围补全并判定';
    }

    function showBootstrap(view) {
        if (!initBlock) return;
        const owner = formOwner();
        const switched = initScope !== owner;
        if (switched) {
            initScope = owner;
            const savedMode = view?.init?.mode;
            initMode.value = ['fromNow', 'full'].includes(savedMode) ? savedMode : 'quick';
            initAnima.checked = initMode.value === 'quick' && view?.init?.useAnima === true;
            initBackground.value = '';
            singleActor = null;
            backgroundDrafts.clear();
            initStatus.textContent = '';
        }
        needsInit = Boolean(view && !view.init && !view.storedInput && !view.activeHeadInput);
        canRebuild = Boolean(view?.known && view.storedInput);
        choiceTurn = view?.turnId;
        initBlock.hidden = !view || !getContext().chat?.length;
        if (switched) initBlock.open = needsInit;
        updateBootstrapForm();
    }

    function bootstrapOptions(ids) {
        const mode = initMode?.value ?? 'quick';
        const selected = mode === 'quick' && initAnima?.checked && factSelect?.value
            ? offers[Number(factSelect.value) - 1] : null;
        if (selected && ids.length === 1 && ids[0] === selected.characterId) {
            return { mode, useAnima: true, animaFact: selected };
        }
        const fact = mode !== 'fromNow' && ids.length === 1 && ids[0] === singleActor
            ? initBackground?.value.trim() : '';
        return { mode, useAnima: mode === 'quick' && initAnima?.checked === true,
            ...(fact && { backgroundFact: fact }) };
    }

    function refreshRoles() {
        if (!preview?.open || !roster) return;
        const roles = participantRows(getParticipants());
        if (selection === null) {
            const root = getContext().chatMetadata?.[ROOT_KEY];
            const stored = root?.archive?.roster?.roleIds ?? root?.archive?.init?.roleIds;
            selection = Array.isArray(stored) ? new Set(stored) : initialSelection(getContext(), roles, getConfig());
        }
        const doc = root.ownerDocument;
        analysisFlags ??= structuredClone(getContext().chatMetadata?.[ROOT_KEY]?.archive?.roster?.moduleSwitches ?? {});
        const labels = { emotion: '情绪', desire: '欲望', relation: '关系', personality: '人格', state: '实时状态' };
        function canRun() {
            run.disabled = Boolean(manualRequest) || !roles.some(role => selection.has(role.characterId) && !role.paused &&
                Object.keys(labels).some(key => analysisFlags[role.characterId]?.[key] ?? role.modules[key].analyze));
        }
        const rows = roles.map(role => {
            const box = doc.createElement('input');
            box.type = 'checkbox';
            box.checked = selection.has(role.characterId);
            box.addEventListener('change', () => {
                if (box.checked) selection.add(role.characterId);
                else selection.delete(role.characterId);
                canRun();
                updateBootstrapForm();
            });
            const name = doc.createElement('span');
            name.textContent = role.characterName;
            const label = doc.createElement('label');
            label.className = 'checkbox_label';
            label.append(box, name);
            const group = doc.createElement('div');
            group.append(label);
            const details = doc.createElement('details');
            const title = doc.createElement('summary');
            title.textContent = '判定模块';
            details.append(title);
            for (const [key, text] of Object.entries(labels)) {
                const field = doc.createElement('label'), check = doc.createElement('input');
                check.type = 'checkbox';
                check.checked = analysisFlags[role.characterId]?.[key] ?? role.modules[key].analyze;
                check.addEventListener('change', () => {
                    analysisFlags[role.characterId] = { ...analysisFlags[role.characterId], [key]: check.checked };
                    canRun();
                });
                field.className = 'checkbox_label';
                field.append(check, doc.createTextNode(text));
                details.append(field);
            }
            group.append(details);
            return group;
        });
        roster.replaceChildren(...rows);
        canRun();
        updateBootstrapForm();
        if (!rows.length) roster.textContent = '当前聊天没有可选择的角色。';
    }

    function clearResult() {
        manualRequest = null;
        if (cancel) cancel.disabled = true;
        if (status) status.textContent = '';
        resultPage.clear();
    }

    async function authorStatuses(context, turn, signal, isCurrent, includeAuthorMarkup, historyOptions = {}) {
        const sources = turn.frame.currentUserId
            ? historyOptions.worldbookSources ?? await getAuthorSources?.(context, turn.frame.roles, signal, isCurrent) ?? []
            : [];
        if (signal.aborted || !isCurrent()) return [];
        const cfg = getConfig();
        return prepareTurnAuthorStatuses(context, turn, sources, includeAuthorMarkup,
            { ...historyOptions, preprocessRules: cfg.preprocessRules, excludeVariableUpdates: cfg.excludeVariableUpdates });
    }
    const runtime = makeRuntime({ authorStatuses,
        onBootstrapProgress({ phase, done, total, floors }) {
            if (!initStatus) return;
            const count = Array.isArray(floors) ? floors.length : floors;
            initStatus.textContent = phase === 'judge' ? '历史回看完成，正在判定本轮…'
                : `回看历史 · ${done}/${total} 批${Number.isInteger(count) ? ' · ' + count + ' 楼' : ''}`;
            initCancel.hidden = false;
        },
        onView(view, vitals) {
            const ids = view?.roster?.roleIds ?? view?.init?.roleIds;
            if (selection === null && Array.isArray(ids)) selection = new Set(ids);
            showBootstrap(view);
            const input = view?.activeHeadInput ?? view?.storedInput;
            const notices = [...new Set((view?.diagnostics ?? []).map(item => ARCHIVE_NOTICE[item.code]).filter(Boolean))];
            if (!view?.state || !input) {
                resultPage.clear();
                if (status && notices.length) status.textContent = notices.join(' ');
                return;
            }
            if (input.judgementFailure) notices.push(`判定未成功，本轮仅推进已有状态（${input.judgementFailure}）。`);
            resultPage.publish({ status: 'accepted', diagnostics: [],
                parsed: { sections: input.sections, failedSections: input.failedSections ?? [] } },
            { frame: input.frame, targetMessageIndex: view.activeHeadPosition ?? getContext().chat.length - 1 },
            { calculation: projectTurnCalculation(view.state, 'committed', input.frame.roles), issues: view.state.diagnostics, committed: true, vitals,
                relationshipStatuses: input.relationshipStatuses ?? [], notices, navigate: false });
        },
        onResult(result, turn, { state, relationshipStatuses, vitals }, trigger) {
            const notices = [];
            if (result.degraded) notices.push(`判定未成功，本轮仅推进已有状态（${result.reason}）。`);
            if (result.bootstrapIssue) notices.push(SKIP_REASON[result.bootstrapIssue]);
            if (turn.diagnostics.truncatedByQuota.length) notices.push(`因角色数量上限，跳过 ${turn.diagnostics.truncatedByQuota.length} 人。`);
            if (turn.diagnostics.relationshipSkips.length) notices.push('未能确认当前玩家身份，已跳过关系判定。');
            if (initCancel) initCancel.hidden = true;
            if (initStatus && !manualRequest) initStatus.textContent = '';
            resultPage.publish(result, turn, { calculation: state && projectTurnCalculation(state, 'committed', turn.frame.roles), issues: state?.diagnostics,
                committed: Boolean(state), navigate: trigger === 'manual', notices, relationshipStatuses, vitals });
        },
    });

    async function runManual({ characterId, override = false, rebuild = false, roleIds, modules, includeAuthor } = {}) {
        if (manualRequest) return;
        if (selection === null) refreshRoles();
        const request = {};
        manualRequest = request;
        updateBootstrapForm();
        if (initCancel && override) initCancel.hidden = false;
        resultPage.showAttempt();
        run.disabled = true;
        cancel.disabled = false;
        status.textContent = rebuild ? '正在重建起点并回放已保存的楼层…' : '正在判定最新一楼…';
        try {
            const ids = characterId ? [characterId] : Array.isArray(roleIds) ? [...roleIds] : formIds();
            const waiting = claimReplyFinalization(getContext().chat?.at(-1));
            if (waiting && (!(await waiting) || manualRequest !== request || request.cancelled)) {
                return interruptedJudgement(request);
            }
            const options = bootstrapOptions(ids);
            // The dashboard has its own form. After a reset only an explicit
            // save may choose sources. Let the runtime's reset guard handle Run.
            if (needsInit && !getContext().chatMetadata?.[ROOT_KEY]?.resetBackup) {
                await runtime.initialize(options.mode, ids, options);
                if (manualRequest !== request || request.cancelled) return interruptedJudgement(request);
            }
            const result = await runtime.run({ trigger: 'manual', selectedIds: new Set(ids), moduleSwitches: modules ?? analysisFlags,
                includeAuthorMarkup: includeAuthor ?? (characterId ? true : readAuthor?.checked ?? true),
                ...(override && { bootstrapOverride: rebuild ? { mode: options.mode, useAnima: options.useAnima, rebuild } : options }) });
            if (manualRequest !== request) return interruptedJudgement(request);
            if (result.status === 'rebuilt') {
                const replayed = result.replayedFloors;
                const count = Array.isArray(replayed) ? replayed.length : replayed;
                status.textContent = Number.isSafeInteger(count) ? `已重建起点，回放 ${count} 楼。` : '已重建起点并完成回放。';
            } else if (result.status === 'accepted' || result.status === 'no-change') {
                status.textContent = result.stoppedSupplement
                    ? (result.stoppedSupplement.reason === 'abort' ? '已结束补判，已保存通过校验的结果。' : '补判请求失败，已停止后续请求并保存通过校验的结果。')
                    : result.bootstrapIssue
                    ? '已保存已建档模块的结果。' + SKIP_REASON[result.bootstrapIssue] : '已保存到本聊天。';
            }
            else if (result.status === 'skipped') status.textContent = SKIP_REASON[result.reason] ?? '当前楼层无法判定。';
            else if (result.status === 'disabled') status.textContent = '请先启用情绪系统。';
            else if (result.status === 'stale' || result.status === 'cancelled') {
                status.textContent = interruptedJudgement(request).message;
                resultPage.showAttempt(status.textContent);
            }
            else if (result.reason === 'config') status.textContent = '正式判定需要配置独立 API。';
            else status.textContent = `判定未写入 · ${JUDGEMENT_FAILURE[result.reason] ?? '本次没有通过校验的判定。'}`;
            return { ...result, message: status.textContent };
        } catch (error) {
            if (manualRequest === request) {
                status.textContent = SKIP_REASON[error.message] ?? `判定未保存 · ${JUDGEMENT_FAILURE[error.message] ?? error.message}`;
                resultPage.showAttempt(status.textContent);
            } else return interruptedJudgement(request);
            return { status: 'failed', message: status.textContent };
        } finally {
            if (manualRequest === request) {
                manualRequest = null;
                refreshRoles();
                cancel.disabled = true;
                if (initCancel) initCancel.hidden = true;
                if (initStatus && (override || initStatus.textContent.startsWith('回看历史') || initStatus.textContent.startsWith('历史回看完成'))) {
                    initStatus.textContent = status.textContent;
                }
                updateBootstrapForm();
            }
        }
    }
    initMode?.addEventListener('change', () => {
        updateBootstrapForm();
        initStatus.textContent = '';
        if (initMode.value !== 'full') return;
        const context = getContext(), cfg = getConfig();
        const turn = buildJudgeTurn({ chat: context.chat, currentUserName: context.name1, allowEmptyRoster: true,
            roles: participantRows(getParticipants()), contextWindow: cfg.contextWindow, preprocessRules: cfg.preprocessRules,
            excludeVariableUpdates: cfg.excludeVariableUpdates });
        if (!turn.ok) {
            initStatus.textContent = '收到可判定的角色回复后可估算回看范围。';
            return;
        }
        const history = previewFullHistory({ context, turn,
            preprocessRules: cfg.preprocessRules, excludeVariableUpdates: cfg.excludeVariableUpdates });
        const batches = historyReviewBatches(history).length;
        initStatus.textContent = `以第 ${turn.targetMessageIndex} 楼为接入点，可回看 ${history.length} 楼 · 完整建档预计 ${batches > 1 ? batches + 1 : 1} 次模型调用（含本轮判定）。`;
    });
    initAnima?.addEventListener('change', updateBootstrapForm);
    factSelect?.addEventListener('change', updateBootstrapForm);
    factList?.addEventListener('click', async () => {
        if (!singleActor || loadingOffers || !runtime.listAnimaBackgrounds) return;
        const controller = new AbortController();
        loadingOffers = controller;
        updateBootstrapForm();
        initCancel.hidden = false;
        initStatus.textContent = '正在核对本聊天的记忆…';
        try {
            const result = await runtime.listAnimaBackgrounds(singleActor, { signal: controller.signal });
            if (controller.signal.aborted || loadingOffers !== controller) return;
            offers = result;
            factSelect.replaceChildren(factOption('不选用', ''), ...offers.map((item, index) =>
                factOption(`切片 ${item.sliceId} · ${item.text}`, String(index + 1))));
            initStatus.textContent = offers.length ? `可选 ${offers.length} 条。` : '本聊天没有可核对的关系背景。';
        } catch (error) {
            if (!controller.signal.aborted) initStatus.textContent = `记忆未读取 · ${error.message}`;
        } finally {
            if (loadingOffers === controller) {
                loadingOffers = null;
                if (!manualRequest) initCancel.hidden = true;
                updateBootstrapForm();
            }
        }
    });
    initApply?.addEventListener('click', async () => {
        if (manualRequest || applyingInit) return;
        if (!needsInit) {
            await runManual({ override: true });
            return;
        }
        applyingInit = true;
        initApply.disabled = true;
        const owner = formOwner();
        try {
            const ids = formIds(), options = bootstrapOptions(ids);
            const view = await runtime.initialize(options.mode, ids, options);
            if (owner === formOwner()) {
                showBootstrap(view);
                initStatus.textContent = '已保存建档选择。';
            }
        } catch (error) {
            if (owner === formOwner()) initStatus.textContent = `设置未保存 · ${error.message}`;
        } finally {
            applyingInit = false;
            updateBootstrapForm();
        }
    });
    initRebuild?.addEventListener('click', () => canRebuild && runManual({ override: true, rebuild: true }));
    preview?.addEventListener('toggle', refreshRoles);
    root.querySelector('#emov2_save_auto_roles')?.addEventListener('click', async () => {
        try {
            await runtime.setRoster([...(selection ?? [])], analysisFlags);
            status.textContent = '已保存本聊天的自动判定名单。';
        } catch (error) { status.textContent = `名单未保存 · ${error.message}`; }
    });
    run?.addEventListener('click', () => void runManual());
    function cancelJudgement() {
        if (manualRequest) manualRequest.cancelled = true;
        runtime.cancel();
    }
    function stop() {
        if (loadingOffers && !manualRequest) {
            loadingOffers.abort();
            initStatus.textContent = '已取消读取记忆。';
            initCancel.hidden = true;
            return;
        }
        cancelJudgement();
        if (status) status.textContent = '已取消判定。';
        if (initStatus) initStatus.textContent = '已取消判定。';
        if (initCancel) initCancel.hidden = true;
        resultPage.showAttempt('本次判定已取消。');
    }
    cancel?.addEventListener('click', stop);
    initCancel?.addEventListener('click', stop);
    return {
        refreshRoles,
        runtime,
        runManual,
        cancelJudgement,
        runLatest: characterId => runManual({ characterId }),
        invalidate() { runtime.cancel(); clearResult(); refreshRoles(); },
        resetChat() {
            cancelJudgement();
            loadingOffers?.abort();
            clearResult();
            selection = null;
            analysisFlags = null;
            initScope = '';
            singleActor = null;
            backgroundDrafts.clear();
            if (initBlock) {
                initBlock.hidden = true;
                initBackground.value = '';
                initStatus.textContent = '';
            }
            refreshRoles();
        },
    };
}
