import { JUDGEMENT_SECTION_LABELS, renderJudgementCards } from './judgement-cards.js';

const NO_RESULT = '本聊天还没有判定记录。';

const FAILURE_LABELS = {
    auth: 'API 认证失败，请核对连接设置。',
    rate: 'API 请求达到限额，请稍后重试。',
    network: '没有收到可用的 API 回复，请检查连接。',
    'network-error': '没有收到可用的 API 回复，请检查连接。',
    'client-timeout': 'API 请求超时，请稍后重试。',
    parse: 'API 回复为空或格式无法读取。',
    config: 'API 配置有误，请核对连接设置。',
    'detail-incomplete': '模型提前结束，未取得完整回复。',
    'invalid-detail': '模型回复中没有通过校验的分区。',
};

const DIAGNOSTIC_LABELS = {
    'ledger-delta-needs-value': '作者玩法读到变化量，请给出变化后的完整数值',
    'invalid-response-json': '回复的 JSON 语法有误或结构未闭合',
    'truncated-response': '模型输出达到长度上限',
    'unsupported-finish-reason': '模型以不受支持的方式停止',
    'response-format-violation': '回复带有多余的外层格式',
    'invalid-section': '分区结构有误，已跳过',
    'misplaced-character-payload': '角色回包含有其他模块的字段，未读到本区有效观察',
    'ignored-foreign-character-fields': '已保留本区有效观察，忽略了其他模块的字段',
    'missing-character-id': '角色观察缺少 characterId',
    'duplicate-section': '分区重复，已跳过',
    'missing-truncated-section': '截断后缺少完整分区，已跳过',
    'unauthorized-section': '忽略了未请求的分区',
    'unauthorized-character': '忽略了本轮未勾选的角色',
    'invalid-evidence': '引句与本轮正文不匹配，已跳过',
    'private-evidence-other-observer': '这段私密引文未能归属于该角色',
    'foreign-personality-material': '这段人设原文属于另一名角色',
    'unverified-emotion-target': '情绪对象证据不足',
    'unverified-relationship-attribution': '证据未能确认关系指向当前玩家',
    'unverified-relationship-candidate': '关系候选引用未通过校验',
    'wrong-relationship-target': '关系对象与当前玩家不一致',
    'missing-relationship-initialization': '缺少可核验的关系阶段和组内位置',
    'duplicate-relationship-fact': '该项关系事实已计入',
    'incomplete-relationship-history': '关系历史不完整',
    'pending-personality-lead': '首轮只找到人格线索，是否定分以复核结果为准',
    'invalid-personality-lead': '人格线索缺少可核对的原文依据',
    'conflicting-personality-lead': '同一事实对该维度的判断不一致，已暂缓定分',
    'missing-personality-facts': '人格取证格式不完整，不能确认已核范围',
    'invalid-personality-fact': '人格事实缺原文或完整出处，已留待核对',
    'invalid-personality-proof': '本条事实未能证明相应人格或适用范围',
    'personality-event-only': '单次事件、表演或含混线索，未据此定分',
    'indistinct-personality-proof': '补核未能指出可区分该维度的依据',
    'unresolved-personality-event': '补核沿用原存疑事实，缺少能消除歧义的新依据',
    'unresolved-personality-fact': '事实仍缺可核实的人格归因',
    'unconfirmed-personality-pattern': '缺少惯常性原文或独立事件支持',
    'invalid-personality-condition': '卡片引句未明确支持该对象或场景',
    'unverified-personality-basis': '人格提名缺少能在引文中定位的判断依据',
    'unsupported-personality-estimate': '档内分数或依据未通过校验，保留已证档位',
    'personality-evidence-review-incomplete': '部分人格材料或条件未核完，已保留有据项',
    'personality-baseline-audit': '已核对首次建档中遗漏的维度',
    'unverified-personality-source': '人格观察的交互来源未能确认',
    'target-specific-personality-observation': '该观察只针对特定对象，已跳过人格计票',
    'conflicting-personality-fact': '同一人格事实被用于冲突维度或方向，已跳过',
    'invalid-personality-anchors': '本轮人格建档资料无效',
    'invalid-personality-anchor': '人格基线的资料引用、档位或稳定性无效',
    'conflicting-personality-anchor': '同一人格维度的建档提议冲突，已跳过',
    'invalid-desire-candidate': '欲望候选的情绪根或分类无效',
    'invalid-new-desire': '新欲望字段不符合要求',
    'ambiguous-desire-target': '欲望对象的名字对应多个人物，已跳过',
    'wrong-desire-action-actor': '原句中的行动者是另一位已知人物，已跳过这条行动',
    'unobserved-desire-action': '原文只提到行动意向',
    'unobserved-desire-outcome': '引句只说明打算或当时的条件',
    'desire-outcome-still-pending': '仍在等待结果',
    'unverified-desire-deferral': '引句未显示有具体时间或条件的暂缓安排',
    'missing-action-impact': '行动观察缺少影响分数，跳过行动数值结算',
    'invalid-action-impact': '行动观察的影响分数无效，跳过行动数值结算',
    'independent-relief': '单独报出的释然刺激已跳过',
    'normalized-strength': '事件强度已按量表范围修正',
    'normalized-relevance': '相关度已按量表范围修正',
    'duplicate-realtime-observation': '同一角色的实时状态重复，未参与试算',
};

function failureMessage(reason, diagnostics) {
    if (diagnostics.some(item => item.code === 'invalid-response-json')) {
        return '已收到模型回复，但 JSON 语法有误。';
    }
    return FAILURE_LABELS[reason] ?? '未取得可用的判定结果。';
}

function diagnosticLines(diagnostics) {
    const counts = new Map();
    const partial=diagnostics.some(d=>d.code==='personality-evidence-review-incomplete');
    for (const { code, section, characterId, index, fields, requested, recovered, reason } of diagnostics) {
        if (partial && code==='personality-baseline-audit') continue;
        const sectionName = Object.hasOwn(JUDGEMENT_SECTION_LABELS, section) ? JUDGEMENT_SECTION_LABELS[section] : null;
        const explanation = code === 'personality-history-fact-review'
            ? reason ? '历史人格条件复核未取得完整有效回复，未从本次复核添加记录'
                : '历史人格条件复核共 ' + requested + ' 项，通过 ' + recovered + ' 项'
            : DIAGNOSTIC_LABELS[code] ?? '有观察字段未通过校验';
        const location = fields?.length ? [characterId, `characters[${index}].${fields.join(' / ')}`].filter(Boolean).join(' · ') : '';
        const message = [sectionName, explanation, location].filter(Boolean).join(' · ');
        counts.set(message, (counts.get(message) ?? 0) + 1);
    }
    return [...counts].map(([message, count]) => count > 1 ? `${message}（${count} 条）` : message);
}

export function bindJudgementResult(root, { showRoles, showResult }) {
    const back = root.querySelector('#emov2_judge_back');
    const floor = root.querySelector('#emov2_judge_floor');
    const summary = root.querySelector('#emov2_judge_outcome');
    const attempt = root.querySelector('#emov2_judge_attempt');
    const view = root.querySelector('#emov2_view_result');
    const cards = root.querySelector('#emov2_judge_cards');
    const diagnostic = root.querySelector('#emov2_judge_diagnostics');
    const diagnosticList = root.querySelector('#emov2_judge_diagnostic_list');
    const raw = root.querySelector('#emov2_judge_raw');
    const rawData = root.querySelector('#emov2_judge_observations');
    let hasAcceptedResult = false;
    let pendingCards;
    let pendingRaw;

    function resultVisible() {
        return !view?.hidden && !root.closest?.('dialog:not([open])');
    }

    function renderCardsIfVisible() {
        if (!pendingCards || !resultVisible()) return;
        renderJudgementCards(cards, pendingCards);
        pendingCards = undefined;
    }

    function setCards(payload) {
        pendingCards = payload;
        if (payload) renderCardsIfVisible();
        else cards.replaceChildren();
    }

    function renderRawIfOpen() {
        if (!raw.open || !pendingRaw || !resultVisible()) return;
        rawData.textContent = JSON.stringify(pendingRaw, null, 2);
        pendingRaw = undefined;
    }

    function setRaw(payload) {
        pendingRaw = payload;
        raw.hidden = !payload;
        if (!payload) raw.open = false;
        if (raw.open) renderRawIfOpen();
        else rawData.textContent = '';
    }

    function showAttempt(message = '') {
        attempt.textContent = message;
        attempt.hidden = !message;
    }

    function clear() {
        if (!summary) return;
        hasAcceptedResult = false;
        showAttempt();
        floor.hidden = true;
        floor.textContent = '';
        summary.textContent = NO_RESULT;
        summary.dataset.level = '';
        setCards(undefined);
        diagnosticList.replaceChildren();
        diagnostic.open = false;
        diagnostic.hidden = true;
        setRaw(undefined);
    }

    function publish(result, turn, { calculation, issues = [], notices = [], relationshipStatuses = [], vitals,
        committed = false, navigate = true } = {}) {
        if (!summary) return;
        const { roles, currentUserId, currentUserName } = turn.frame;
        const diagnostics = [...result.diagnostics, ...issues];
        const issuesForDisplay = diagnostics.filter(item => item.code !== 'personality-admission-progress');
        const accepted = result.status === 'accepted';
        const failure = accepted ? '' : failureMessage(result.reason, diagnostics);
        if (!accepted && hasAcceptedResult) {
            const location = Number.isInteger(turn.targetMessageIndex) ? `第 ${turn.targetMessageIndex} 楼` : '本次';
            showAttempt([`${location}重判未保存。`, failure, ...notices].join(' '));
            if (navigate) showResult?.();
            return;
        }
        showAttempt();
        const floorStatus = accepted ? (committed ? '已记录' : '试跑')
            : (relationshipStatuses.length ? '本地关系资料' : '判定未保存');
        floor.textContent = Number.isInteger(turn.targetMessageIndex)
            ? `第 ${turn.targetMessageIndex} 楼 · ${floorStatus}`
            : floorStatus;
        floor.hidden = false;
        if (accepted) {
            hasAcceptedResult = true;
            const { sections: observations, failedSections, truncated } = result.parsed;
            setCards({
                participants: roles, observations, calculation, currentUserId, currentUserName, failedSections, relationshipStatuses, vitals,
            });
            const note = truncated ? '模型输出被截断，已保留通过校验的分区。' : committed ? '判定已保存。' : '试跑已完成。';
            summary.textContent = [note, ...notices].join(' ');
            summary.dataset.level = issuesForDisplay.length || failedSections.length || notices.length ? 'warn' : 'ok';
            setRaw({ observations, calculation, failedSections, diagnostics,
                ...(relationshipStatuses.length && { relationshipStatuses }) });
        } else {
            const local = relationshipStatuses.length > 0;
            raw.open = false;
            if (local) {
                const available = new Set(relationshipStatuses.map(row => row.characterId));
                setCards({
                    participants: roles.filter(row => available.has(row.characterId)).map(role => ({ ...role, modules: ['relationship'] })),
                    currentUserId, currentUserName, relationshipStatuses,
                });
            } else setCards(undefined);
            setRaw(local ? { relationshipStatuses, diagnostics } : undefined);
            summary.textContent = [...(local ? ['已显示本地关系资料。'] : []), failure, ...notices].join(' ');
            summary.dataset.level = local ? 'warn' : 'error';
        }
        const items = diagnosticLines(issuesForDisplay).map(message => {
            const item = root.ownerDocument.createElement('li');
            item.textContent = message;
            return item;
        });
        diagnosticList.replaceChildren(...items);
        diagnostic.hidden = items.length === 0;
        if (navigate) showResult?.();
    }

    view?.addEventListener('emov2-result-selected', () => {
        renderCardsIfVisible();
        renderRawIfOpen();
    });
    raw?.addEventListener('toggle', renderRawIfOpen);
    back?.addEventListener('click', () => showRoles?.());
    return { clear, publish, showAttempt };
}
