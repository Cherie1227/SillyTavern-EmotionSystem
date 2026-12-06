import { projectTurnCalculation } from '../domain/judgement-preview.js';
import { createRoleSwitch, suggestRoleImport } from '../domain/roles/index.js';
import { filterJudgeText } from '../input/filter.js';
import { readHostVariableMacro } from '../input/host-macros.js';
import { readAuthorStatus } from '../judge/author-status.js';
import { readRelationshipStatus } from '../judge/relationship-status.js';
import { activeSwipeText } from '../platform/anchor.js';
import { ROOT_KEY } from '../platform/context.js';
import { bindJudgementResult } from './judgement-result.js';

const SKIP_REASON = {
    noReadableRoleReply: '末楼没有可判定的角色回复。',
    shortBody: '清洗后的角色正文少于 20 个字符。',
    noEligibleRoles: '请至少勾选一个可判定角色。',
    ambiguousMessageRef: '本轮引用无法唯一定位，请重新打开聊天。',
};

const ARCHIVE_NOTICE = {
    'archive-ambiguous-message': '有历史楼层无法唯一定位，已跳过对应记录。',
    'archive-predecessor-invalid': '较早楼层已变更，当前使用最后一个可确认的历史状态。',
    'archive-rules-unsupported': '部分历史记录来自不兼容的规则版本。',
};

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
    const historyMessages = (context.chat ?? []).flatMap((message, messageIndex) => {
        if (!message || message.is_system) return [];
        const { text } = filterJudgeText(activeSwipeText(message), {
            preprocessRules: cfg.preprocessRules,
            excludeVariableUpdates: cfg.excludeVariableUpdates,
            expandReadMacro: expression => readHostVariableMacro(context, expression),
        });
        return text ? [{ messageIndex, speakerId: message.original_avatar, text }] : [];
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
        if (!rows.length) roster.textContent = '当前聊天没有可选择的角色。';
    }

    function clearResult() {
        manualRequest = null;
        if (cancel) cancel.disabled = true;
        if (status) status.textContent = '';
        resultPage.clear();
    }

    async function authorStatuses(context, turn, signal, isCurrent, includeAuthorMarkup) {
        const sources = turn.frame.currentUserId ? await getAuthorSources?.(context, turn.frame.roles, signal, isCurrent) ?? [] : [];
        const authorReadings = includeAuthorMarkup ? readAuthorStatus(turn.frame, { sources, activeText: turn.authorMarkup }) : [];
        return turn.frame.roles.filter(role => role.modules.includes('relationship')).map(({ characterId }) => {
            const source = sources.find(row => row.characterId === characterId);
            return { characterId, author: authorReadings.find(row => row.characterId === characterId),
                authorDefinesStage: Boolean(source?.stages?.length || source?.stageConflict), authorEnabled: includeAuthorMarkup,
                authorUnavailable: source?.unavailable, assessment: readRelationshipStatus(turn.frame, characterId) };
        });
    }
    const runtime = makeRuntime({ authorStatuses,
        onView(view, vitals) {
            if (initBlock) initBlock.hidden = !view?.requiresInitChoice;
            const ids = view?.roster?.roleIds ?? view?.init?.roleIds;
            if (selection === null && Array.isArray(ids)) selection = new Set(ids);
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
            if (turn.diagnostics.truncatedByQuota.length) notices.push(`因角色数量上限，跳过 ${turn.diagnostics.truncatedByQuota.length} 人。`);
            if (turn.diagnostics.relationshipSkips.length) notices.push('未能确认当前玩家身份，已跳过关系判定。');
            if (initBlock && state) initBlock.hidden = true;
            resultPage.publish(result, turn, { calculation: state && projectTurnCalculation(state, 'committed', turn.frame.roles), issues: state?.diagnostics,
                committed: Boolean(state), navigate: trigger === 'manual', notices, relationshipStatuses, vitals });
        },
    });

    async function runManual({ characterId } = {}) {
        if (manualRequest) return;
        if (selection === null) refreshRoles();
        const request = {};
        manualRequest = request;
        resultPage.showAttempt();
        run.disabled = true;
        cancel.disabled = false;
        status.textContent = '正在判定最新一楼…';
        try {
            const result = await runtime.run({ trigger: 'manual', selectedIds: characterId ? new Set([characterId]) : new Set(selection ?? []), moduleSwitches: analysisFlags,
                includeAuthorMarkup: characterId ? true : readAuthor?.checked === true });
            if (manualRequest !== request) return;
            if (result.status === 'accepted') status.textContent = '已保存到本聊天。';
            else if (result.status === 'skipped') status.textContent = SKIP_REASON[result.reason] ?? '当前楼层无法判定。';
            else if (result.status === 'disabled') status.textContent = '请先启用情绪系统。';
            else if (result.status === 'stale' || result.status === 'cancelled') {
                status.textContent = '本次判定已取消。';
                resultPage.showAttempt(status.textContent);
            }
            else if (result.reason === 'config') status.textContent = '正式判定需要配置独立 API。';
            else status.textContent = '请查看判定结果。';
            return { ...result, message: status.textContent };
        } catch (error) {
            if (manualRequest === request) {
                status.textContent = `判定未保存 · ${error.message}`;
                resultPage.showAttempt(status.textContent);
            }
            return { status: 'failed', message: status.textContent };
        } finally {
            if (manualRequest === request) {
                manualRequest = null;
                refreshRoles();
                cancel.disabled = true;
            }
        }
    }
    for (const [id, mode] of [['emov2_init_now', 'fromNow'], ['emov2_init_backfill', 'backfill']]) {
        root.querySelector('#' + id)?.addEventListener('click', async () => {
            try {
                const ids = selection ?? initialSelection(getContext(), participantRows(getParticipants()), getConfig());
                await runtime.initialize(mode, [...ids]);
                if (initBlock) initBlock.hidden = true;
            }
            catch (error) { status.textContent = `设置未保存 · ${error.message}`; }
        });
    }
    preview?.addEventListener('toggle', refreshRoles);
    root.querySelector('#emov2_save_auto_roles')?.addEventListener('click', async () => {
        try {
            await runtime.setRoster([...(selection ?? [])], analysisFlags);
            status.textContent = '已保存本聊天的自动判定名单。';
        } catch (error) { status.textContent = `名单未保存 · ${error.message}`; }
    });
    run?.addEventListener('click', () => void runManual());
    cancel?.addEventListener('click', () => {
        runtime.cancel();
        if (status) status.textContent = '已取消判定。';
        resultPage.showAttempt('本次判定已取消。');
    });
    return {
        refreshRoles,
        runtime,
        runLatest: characterId => runManual({ characterId }),
        invalidate() { runtime.cancel(); clearResult(); refreshRoles(); },
        resetChat() {
            runtime.cancel();
            clearResult();
            selection = null;
            analysisFlags = null;
            refreshRoles();
        },
    };
}
