import { JUDGEMENT_SECTION_LABELS, renderJudgementCards } from './judgement-cards.js';

const NO_RESULT = '本聊天还没有试跑结果。';

const FAILURE_LABELS = {
    auth: 'API 认证失败，请核对连接设置。',
    rate: 'API 请求达到限额，请稍后重试。',
    network: '没有收到可用的 API 回复，请检查连接。',
    'network-error': '没有收到可用的 API 回复，请检查连接。',
    'client-timeout': 'API 请求超时，请稍后重试。',
    parse: 'API 回复为空或格式无法读取。',
    config: 'API 配置有误，请核对连接设置。',
    'detail-incomplete': '模型提前结束，本轮没有可显示的结果。',
    'invalid-detail': '模型回复中没有通过校验的分区。',
};

const DIAGNOSTIC_LABELS = {
    'invalid-response-json': '回复的 JSON 语法有误或结构未闭合',
    'truncated-response': '模型输出达到长度上限',
    'unsupported-finish-reason': '模型以不受支持的方式停止',
    'response-format-violation': '回复带有多余的外层格式',
    'invalid-section': '分区结构有误，已跳过',
    'duplicate-section': '分区重复，已跳过',
    'missing-truncated-section': '截断后缺少完整分区，已跳过',
    'unauthorized-section': '忽略了未请求的分区',
    'unauthorized-character': '忽略了本轮未勾选的角色',
    'invalid-evidence': '引句与本轮正文不匹配，已跳过',
    'unverified-emotion-target': '情绪对象证据不足',
    'unverified-relationship-attribution': '证据未能确认关系指向当前玩家',
    'unverified-relationship-candidate': '关系候选引用未通过校验',
    'wrong-relationship-target': '关系对象与当前玩家不一致',
    'missing-relationship-initialization': '缺少可核验的关系阶段和组内位置',
    'duplicate-relationship-fact': '该项关系事实已计入',
    'incomplete-relationship-history': '关系历史不完整',
    'invalid-personality-condition': '卡片引句未明确支持该对象或场景',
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
    'missing-action-impact': '行动观察缺少影响分数，跳过行动数值结算',
    'invalid-action-impact': '行动观察的影响分数无效，跳过行动数值结算',
    'independent-relief': '单独报出的释然刺激已跳过',
    'normalized-strength': '事件强度已按量表范围修正',
    'normalized-relevance': '相关度已按量表范围修正',
    'duplicate-realtime-observation': '同一角色的实时状态重复，未参与试算',
};

function failureMessage(reason, diagnostics) {
    if (diagnostics.some(item => item.code === 'invalid-response-json')) {
        return '已收到模型回复，但 JSON 语法有误，本轮没有可显示的结果。';
    }
    return FAILURE_LABELS[reason] ?? '本轮没有可显示的结果。';
}

function diagnosticLines(diagnostics) {
    const counts = new Map();
    for (const { code, section } of diagnostics) {
        const sectionName = Object.hasOwn(JUDGEMENT_SECTION_LABELS, section) ? JUDGEMENT_SECTION_LABELS[section] : null;
        const explanation = DIAGNOSTIC_LABELS[code] ?? '有观察字段未通过校验';
        const message = sectionName ? `${sectionName} · ${explanation}` : explanation;
        counts.set(message, (counts.get(message) ?? 0) + 1);
    }
    return [...counts].map(([message, count]) => count > 1 ? `${message}（${count} 条）` : message);
}

export function bindJudgementResult(root, { showRoles, showResult }) {
    const back = root.querySelector('#emov2_judge_back');
    const floor = root.querySelector('#emov2_judge_floor');
    const summary = root.querySelector('#emov2_judge_outcome');
    const cards = root.querySelector('#emov2_judge_cards');
    const diagnostic = root.querySelector('#emov2_judge_diagnostics');
    const diagnosticList = root.querySelector('#emov2_judge_diagnostic_list');
    const raw = root.querySelector('#emov2_judge_raw');
    const rawData = root.querySelector('#emov2_judge_observations');

    function clear() {
        if (!summary) return;
        floor.hidden = true;
        floor.textContent = '';
        summary.textContent = NO_RESULT;
        summary.dataset.level = '';
        cards.replaceChildren();
        diagnosticList.replaceChildren();
        diagnostic.open = false;
        diagnostic.hidden = true;
        rawData.textContent = '';
        raw.open = false;
        raw.hidden = true;
    }

    function publish(result, turn, { calculation, issues = [], notices = [], relationshipStatuses = [] } = {}) {
        if (!summary) return;
        const { roles, currentUserId, currentUserName } = turn.frame;
        const diagnostics = [...result.diagnostics, ...issues];
        const accepted = result.status === 'accepted';
        floor.textContent = Number.isInteger(turn.targetMessageIndex)
            ? `第 ${turn.targetMessageIndex} 楼 · 试跑`
            : '本轮试跑';
        floor.hidden = false;
        if (accepted) {
            const { sections: observations, failedSections, truncated } = result.parsed;
            renderJudgementCards(cards, {
                participants: roles, observations, calculation, currentUserId, currentUserName, failedSections, relationshipStatuses,
            });
            const note = truncated ? '模型输出被截断，已保留通过校验的分区。' : '试跑已完成。';
            summary.textContent = [note, ...notices].join(' ');
            summary.dataset.level = diagnostics.length || failedSections.length || notices.length ? 'warn' : 'ok';
            rawData.textContent = JSON.stringify({ observations, calculation, failedSections, diagnostics,
                ...(relationshipStatuses.length && { relationshipStatuses }) }, null, 2);
            raw.hidden = false;
        } else {
            const local = relationshipStatuses.length > 0;
            if (local) {
                const available = new Set(relationshipStatuses.map(row => row.characterId));
                renderJudgementCards(cards, {
                    participants: roles.filter(row => available.has(row.characterId)).map(role => ({ ...role, modules: ['relationship'] })),
                    currentUserId, currentUserName, relationshipStatuses,
                });
                rawData.textContent = JSON.stringify({ relationshipStatuses, diagnostics }, null, 2);
                raw.hidden = false;
            }
            const message = result.status === 'local-preview' ? [] : [failureMessage(result.reason, diagnostics)];
            summary.textContent = [...(local ? ['已查看本地作者资料。'] : []), ...message, ...notices].join(' ');
            summary.dataset.level = local ? 'warn' : 'error';
        }
        const items = diagnosticLines(diagnostics).map(message => {
            const item = root.ownerDocument.createElement('li');
            item.textContent = message;
            return item;
        });
        diagnosticList.replaceChildren(...items);
        diagnostic.hidden = items.length === 0;
        showResult?.();
    }

    back?.addEventListener('click', () => showRoles?.());
    return { clear, publish };
}
