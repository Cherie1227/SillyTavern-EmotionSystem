import { callDirect } from '../api.js';
import { reduceEmotionAndRealtime } from '../domain/emotion-and-realtime.js';
import { createRoleSwitch, suggestRoleImport } from '../domain/roles/index.js';
import { filterJudgeText } from '../input/filter.js';
import { readHostVariableMacro } from '../input/host-macros.js';
import { runJudgement } from '../judge/run.js';
import { activeSwipeText } from '../platform/anchor.js';
import { makeGuard } from '../platform/context.js';
import { buildJudgeTurn, isJudgeTurnCurrent } from '../platform/judge-turn.js';
import { checkApiConfig } from '../settings.js';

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

export function bindJudgementPanel(root, { getConfig, getContext, getParticipants, loadPersonaAvatar }) {
    const preview = root.querySelector('#emov2_judge_preview');
    const roster = root.querySelector('#emov2_judge_roles');
    const run = root.querySelector('#emov2_run_once');
    const cancel = root.querySelector('#emov2_judge_cancel');
    const status = root.querySelector('#emov2_judge_result');
    const output = root.querySelector('#emov2_judge_observations');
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
        if (output) {
            output.textContent = '';
            output.hidden = true;
        }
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
        if (!cfg.enabled) {
            status.textContent = '请先启用情绪系统。';
            return;
        }
        if (cfg.apiMode !== 'direct') {
            status.textContent = '判定试跑需要面板里的独立 API。';
            return;
        }
        const config = checkApiConfig(cfg);
        if (!config.ok) {
            status.textContent = config.message;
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
                expandReadMacro: expression => readHostVariableMacro(context, expression),
            });
            if (!turn.ok) {
                status.textContent = SKIP_REASON[turn.reason] ?? '当前楼层无法判定。';
                return;
            }

            status.textContent = '正在判定最新一楼…';
            const result = await runJudgement(turn.frame, {
                trigger: 'manual',
                maxTokens: cfg.maxTokens,
                signal: controller.signal,
                call: (messages, options) => callDirect(cfg, messages, options),
                isCurrent: () => {
                    if (!guard.isValid()) return false;
                    const live = getContext();
                    const liveAvatar = getAvatar(live);
                    if (currentUserId && live.name1 !== turn.frame.currentUserName) return false;
                    return isJudgeTurnCurrent(turn.guard, {
                        chat: live.chat,
                        currentUserId: liveAvatar ? `persona:${liveAvatar}` : null,
                    });
                },
            });
            if (controller.signal.aborted || !guard.isValid()) return;
            if (result.status !== 'accepted') {
                status.textContent = result.status === 'stale' ? '聊天内容已经变化，请重新试跑。'
                    : `判定没有可用结果（${result.reason ?? result.status}）。`;
                return;
            }
            const extra = [];
            if (turn.diagnostics.truncatedByQuota.length) extra.push(`角色超额跳过 ${turn.diagnostics.truncatedByQuota.length} 个`);
            if (turn.diagnostics.relationshipSkips.length) extra.push('部分关系缺少已知对象');
            if (result.parsed.failedSections.length) extra.push(`未通过校验 ${result.parsed.failedSections.length} 区`);
            if (result.diagnostics.length) extra.push(`${result.diagnostics.length} 条诊断`);
            const observations = result.parsed.sections;
            const display = { observations };
            try {
                const projected = reduceEmotionAndRealtime(undefined, {
                    participants: turn.frame.roles, sections: observations, timing: turn.timing,
                });
                const characters = Object.entries(projected.characters).map(([characterId, { emotion, realtime }]) => ({
                    characterId, emotion, realtime,
                }));
                if (characters.length) display.calculation = {
                    baseline: 'initial',
                    storyMinute: projected.clock.source === 'none' ? null : projected.clock.end,
                    characters,
                };
                if (projected.diagnostics.length) extra.push(`${projected.diagnostics.length} 条试算诊断`);
            } catch (error) {
                console.error('[情绪系统 v2] 情绪和实时状态试算失败', error);
                extra.push('情绪和实时状态试算失败');
            }
            status.textContent = [`试跑完成，共发出 ${result.calls} 次请求`, ...extra].join(' · ');
            output.textContent = JSON.stringify(display, null, 2);
            output.hidden = false;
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
