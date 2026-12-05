import { callDirect } from '../api.js';
import { calculateJudgementPreview } from '../domain/judgement-preview.js';
import { createRoleSwitch, suggestRoleImport } from '../domain/roles/index.js';
import { filterJudgeText } from '../input/filter.js';
import { readHostVariableMacro } from '../input/host-macros.js';
import { readAuthorStatus } from '../judge/author-status.js';
import { readRelationshipStatus } from '../judge/relationship-status.js';
import { runJudgement } from '../judge/run.js';
import { activeSwipeText } from '../platform/anchor.js';
import { makeGuard } from '../platform/context.js';
import { buildJudgeTurn, isJudgeTurnCurrent } from '../platform/judge-turn.js';
import { checkApiConfig } from '../settings.js';
import { bindJudgementResult } from './judgement-result.js';

const SKIP_REASON = {
    noReadableRoleReply: '末楼没有可判定的角色回复。',
    shortBody: '清洗后的角色正文少于 20 个字符。',
    noEligibleRoles: '请至少勾选一个可判定角色。',
    ambiguousMessageRef: '本轮引用无法唯一定位，请重新打开聊天。',
};

function participantRows(people) {
    return people.filter(person => ['char', 'npc'].includes(person.kind)).map(person => ({
        ...createRoleSwitch({ characterId: person.key, role: person.kind }).characterSwitch,
        characterName: person.name,
        aliases: person.aliases,
        materials: person.materials,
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
        historyMessages,
        limit: cfg.maxCharactersPerCall,
    }).suggestedIds);
}

export function bindJudgementPanel(root, {
    getConfig, getContext, getParticipants, getAuthorSources, loadPersonaAvatar, showRoles, showResult,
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
    let running = null;

    function refreshRoles() {
        if (!preview?.open || !roster) return;
        const roles = participantRows(getParticipants());
        if (selection === null) selection = initialSelection(getContext(), roles, getConfig());
        const doc = root.ownerDocument;
        const rows = roles.map(role => {
            const box = doc.createElement('input');
            box.type = 'checkbox';
            box.checked = selection.has(role.characterId);
            box.addEventListener('change', () => {
                if (box.checked) selection.add(role.characterId);
                else selection.delete(role.characterId);
            });
            const name = doc.createElement('span');
            name.textContent = role.characterName;
            const label = doc.createElement('label');
            label.className = 'checkbox_label';
            label.append(box, name);
            return label;
        });
        roster.replaceChildren(...rows);
        if (!rows.length) roster.textContent = '当前聊天没有可选择的角色。';
    }

    function clearResult() {
        if (status) status.textContent = '';
        resultPage.clear();
    }

    function invalidate() {
        running?.abort();
        clearResult();
    }

    async function runPreview() {
        if (running) return;
        if (selection === null) refreshRoles();
        clearResult();
        const cfg = getConfig();
        const includeAuthorMarkup = readAuthor?.checked === true;
        if (!cfg.enabled) {
            status.textContent = '请先启用情绪系统。';
            return;
        }
        const config = checkApiConfig(cfg);
        const apiProblem = cfg.apiMode !== 'direct' ? '判定试跑需要面板里的独立 API。' : !config.ok ? config.message : null;
        if (apiProblem && !includeAuthorMarkup) {
            status.textContent = apiProblem;
            return;
        }

        const guard = makeGuard();
        const controller = new AbortController();
        running = controller;
        run.disabled = true;
        cancel.disabled = false;
        status.textContent = '准备本轮判定输入…';
        const selectedIds = new Set(selection ?? []);
        try {
            const getAvatar = await loadPersonaAvatar();
            if (controller.signal.aborted || !guard.isValid()) return;
            const context = getContext();
            const avatar = getAvatar(context);
            const currentUserId = avatar ? `persona:${avatar}` : null;
            const turn = buildJudgeTurn({
                chat: context.chat,
                roles: participantRows(getParticipants()),
                selectedIds,
                currentUserId,
                currentUserName: context.name1,
                limit: cfg.maxCharactersPerCall,
                contextWindow: cfg.contextWindow,
                preprocessRules: cfg.preprocessRules,
                excludeVariableUpdates: cfg.excludeVariableUpdates,
                includeAuthorMarkup,
                expandReadMacro: expression => readHostVariableMacro(context, expression),
            });
            if (!turn.ok) {
                status.textContent = SKIP_REASON[turn.reason] ?? '当前楼层无法判定。';
                return;
            }

            const isCurrent = () => {
                if (!guard.isValid()) return false;
                const live = getContext();
                const liveAvatar = getAvatar(live);
                if (currentUserId && live.name1 !== turn.frame.currentUserName) return false;
                return isJudgeTurnCurrent(turn.guard, {
                    chat: live.chat,
                    currentUserId: liveAvatar ? `persona:${liveAvatar}` : null,
                });
            };
            const sources = currentUserId ? await getAuthorSources?.(context, turn.frame.roles, controller.signal, isCurrent) ?? [] : [];
            if (controller.signal.aborted) return;
            if (!isCurrent()) {
                if (guard.isValid()) status.textContent = '聊天内容已经变化，请重新试跑。';
                return;
            }
            const authorReadings = includeAuthorMarkup ? readAuthorStatus(turn.frame, { sources, activeText: turn.authorMarkup }) : [];
            const declared = new Map(sources.map(row => [row.characterId, row]));
            const verified = new Map(authorReadings.map(row => [row.characterId, row]));
            const relationshipStatuses = turn.frame.roles.filter(role => role.modules.includes('relationship')).map(({ characterId }) => {
                const source = declared.get(characterId);
                const author = verified.get(characterId);
                const authorDefinesStage = Boolean(source?.stages?.length || source?.stageConflict);
                return {
                    characterId, author, authorDefinesStage, authorEnabled: includeAuthorMarkup,
                    authorUnavailable: source?.unavailable, assessment: readRelationshipStatus(turn.frame, characterId),
                };
            });
            const localStatuses = includeAuthorMarkup ? relationshipStatuses.filter(item =>
                item.author || item.authorDefinesStage || item.authorUnavailable) : [];
            if (apiProblem) {
                status.textContent = apiProblem;
                if (localStatuses.length) resultPage.publish({ status: 'local-preview', diagnostics: [] }, turn, {
                    notices: [apiProblem], relationshipStatuses: localStatuses,
                });
                return;
            }

            status.textContent = '正在判定最新一楼…';
            const result = await runJudgement({ ...turn.frame, initializePersonality: true, allowRelationshipInitialization: true }, {
                trigger: 'manual',
                maxTokens: cfg.maxTokens,
                signal: controller.signal,
                call: (messages, options) => callDirect(cfg, messages, options),
                isCurrent,
            });
            if (controller.signal.aborted || !guard.isValid()) return;
            if (result.status !== 'accepted') {
                status.textContent = result.status === 'stale' ? '聊天内容已经变化，请重新试跑。'
                    : '试跑结束，请查看判定结果。';
                if (result.status !== 'stale') resultPage.publish(result, turn, { relationshipStatuses: localStatuses });
                return;
            }
            const notices = [];
            if (turn.diagnostics.truncatedByQuota.length) notices.push(`因角色数量上限，跳过 ${turn.diagnostics.truncatedByQuota.length} 人。`);
            if (turn.diagnostics.relationshipSkips.length) notices.push('未能确认本聊天的玩家身份，已跳过相关关系判定。');
            const observations = result.parsed.sections;
            let calculation;
            let issues;
            try {
                ({ calculation, issues } = calculateJudgementPreview({
                    frame: turn.frame, timing: turn.timing, sections: observations,
                    failedSections: result.parsed.failedSections,
                }));
            } catch (error) {
                console.error('[情绪系统 v2] 状态数值试算失败', error);
                notices.push('状态数值试算失败。');
            }
            status.textContent = '试跑完成，可在「判定结果」查看。';
            resultPage.publish(result, turn, { calculation, issues, notices, relationshipStatuses });
        } catch {
            if (!controller.signal.aborted && guard.isValid()) status.textContent = '判定试跑失败，请检查配置后重试。';
        } finally {
            running = null;
            run.disabled = false;
            cancel.disabled = true;
        }
    }

    preview?.addEventListener('toggle', refreshRoles);
    run?.addEventListener('click', () => void runPreview());
    cancel?.addEventListener('click', () => {
        running?.abort();
        if (status) status.textContent = '已取消判定。';
    });
    return {
        refreshRoles,
        invalidate,
        resetChat() {
            invalidate();
            selection = null;
            refreshRoles();
        },
    };
}
