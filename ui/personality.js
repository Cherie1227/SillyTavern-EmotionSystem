import { syncFilterButtons } from './tide-controls.js';
import { createTidePortrait } from './tide-portrait.js';
import { getHabitRecords, getPersonalityView } from '../core/personality.js';
import { PERSONALITY_GROUPS } from '../core/personality-catalog.js';
import { byId, make } from './elements.js';

const el = (name) => byId('emotion-system-personality-' + name);
const score = (value) => Number.isFinite(value) ? String(Math.round(value * 10) / 10) : '未知';
const routeNames = { long_term: '长期经历', shock: '重大事件后续', practice: '主动练习', local: '局部变化', general: '一般变化', core: '核心变化' };
const sourceNames = { personality: '性格设定', description: '角色描述', scenario: '场景设定', mes_example: '示例对白', profile: '人物档案', manual: '手动档案', world: '世界书' };
const audiences = { shared: '通用', user: '对玩家', others: '对外', specific: '特定对象' };
const tiers = { local: '局部', general: '一般', core: '核心' };
const noteTypes = { principle: '人物原则', description: '性格描述' };
const noteStatuses = { baseline: '初始设定', observation: '剧情观察', corroborated: '印证已有', established: '当前已确认' };
const evidenceKinds = { start: '变化起点', observe: '当轮观察', repeat: '印证已有', contrast: '前后对照', feeling: '内在体验', confirmation: '后续检验' };

function valueText(value, direction, trend) {
    if (Number.isFinite(value)) return score(value);
    if (direction === 1 || direction === -1) return direction === 1 ? '偏高' : '偏低';
    if (trend === 1) return '趋高 · 当前水平未知';
    if (trend === -1) return '趋低 · 当前水平未知';
    return '未知';
}

function scopeName(row) {
    return [...new Set([audiences[row.audience], row.target, row.domain, row.scopeKey, row.condition].filter(Boolean))].join(' · ');
}

function floorName(turnId) {
    const match = /^m(\d+)-/.exec(turnId || '');
    return match ? `#${match[1]}` : '';
}

function evidenceBlock(title, records, summarize) {
    const block = make('div', 'es-persona-evidence');
    block.append(make('strong', 'es-persona-caption', title));
    for (const record of [...records].reverse()) {
        const line = make('div', 'es-persona-entry');
        line.append(make('span', 'es-persona-entry-meta', summarize(record)));
        if (record.reason) line.append(make('p', '', record.reason));
        if (record.quote) line.append(make('blockquote', '', record.quote));
        if (record.currentQuote && record.currentQuote !== record.quote) {
            line.append(make('blockquote', '', record.currentQuote));
        }
        block.append(line);
    }
    return block;
}

function hasEvidence(facet) {
    return Number.isFinite(facet.current) || facet.direction === 1 || facet.direction === -1
        || facet.trend === 1 || facet.trend === -1
        || facet.observations.length > 0 || facet.baselines.length > 0 || facet.local?.length > 0;
}

function changeHistory(changes) {
    return evidenceBlock('已生效的偏移', changes, (row) => [floorName(row.turnId), scopeName(row),
        routeNames[row.route], `${score(row.before)} → ${score(row.after)}`].filter(Boolean).join(' · '));
}

function valuePair(firstLabel, firstValue, secondLabel, secondValue, className = 'es-persona-pair') {
    const pair = make('dl', className);
    pair.append(make('dt', '', firstLabel), make('dd', '', firstValue),
        make('dt', '', secondLabel), make('dd', '', secondValue));
    return pair;
}

function stateDetails(state) {
    const block = make('div', 'es-persona-reading');
    block.append(valuePair('初始', valueText(state.baseline, state.baselineDirection),
        '当前', valueText(state.current, state.direction, state.trend), 'es-persona-values'));
    const stability = tiers[state.stability];
    const tier = tiers[state.tier || state.defaultTier];
    if (stability || tier) {
        block.append(make('p', 'emotion-system-card-note', [
            `稳定程度 · ${stability || '未知'}`, tier && `更新门槛 · ${tier}`,
        ].filter(Boolean).join('　')));
    }
    if (state.stabilityQuote) block.append(make('blockquote', 'es-persona-source', state.stabilityQuote));
    return block;
}

function facetDetails(facet, expanded, otherFacet, otherLabel) {
    const details = make('details', 'es-persona-facet');
    details.dataset.facetId = facet.id;
    details.dataset.domain = facet.domain || '';
    details.dataset.group = facet.group;
    details.open = expanded;
    const summary = make('summary');
    const current = valueText(facet.current, facet.direction, facet.trend);
    let value = current;
    if (Number.isFinite(facet.current) && facet.offset) value = `${score(facet.baseline)} → ${current}`;
    else if (current === '未知' && facet.local?.length) value = `${facet.local.length} 条限定记录`;
    else if (current === '未知' && facet.observations.length) value = '已有观察';
    else if (current === '未知' && otherFacet && hasEvidence(otherFacet)) value = '另一侧有依据';
    summary.append(make('strong', '', facet.label), make('span', 'es-persona-facet-score', value));
    const plot = make('span', 'es-tide-facet-track');
    plot.setAttribute('aria-hidden', 'true');
    if (Number.isFinite(facet.current)) {
        const fill = make('span', 'es-tide-facet-fill');
        fill.style.width = facet.current + '%';
        plot.append(fill);
    }
    for (const [type, marker] of [['initial', facet.baseline], ['other', otherFacet?.current]]) {
        if (!Number.isFinite(marker)) continue;
        const tick = make('i', 'es-tide-facet-' + type);
        tick.style.left = marker + '%';
        plot.append(tick);
    }
    if (plot.childElementCount) summary.append(plot);
    details.append(summary);
    if (facet.meaning) details.append(make('p', 'emotion-system-card-note', facet.meaning));
    details.append(stateDetails(facet));
    if (otherFacet) details.append(valuePair('当前视图', current, otherLabel,
        valueText(otherFacet.current, otherFacet.direction, otherFacet.trend)));
    const source = { card: '角色档案', story: '正文中的持续表现' }[facet.baselineSource];
    if (source) details.append(make('p', 'emotion-system-card-note',
        [source, audiences[facet.baselineAudience]].filter(Boolean).join(' · ')));
    for (const local of facet.local || []) {
        const area = make('section', 'es-persona-local');
        area.append(make('strong', 'es-persona-caption', scopeName(local) || '限定条件'), stateDetails(local));
        if (local.changes?.length) area.append(changeHistory(local.changes));
        details.append(area);
    }
    if (otherFacet?.local?.length) {
        const otherLocal = otherFacet.local.filter((row) => row.audience !== 'shared');
        if (otherLocal.length) {
            const comparison = make('details', 'es-persona-local');
            comparison.append(make('summary', '', `${otherLabel} · ${otherLocal.length} 条限定记录`));
            for (const row of otherLocal) {
                comparison.append(make('strong', 'es-persona-caption', scopeName(row)), stateDetails(row));
            }
            details.append(comparison);
        }
    }
    if (facet.baselines.length) details.append(evidenceBlock('档案依据', facet.baselines,
        (row) => [sourceNames[row.source] || row.source || '人物档案', scopeName(row)].filter(Boolean).join(' · ')));
    if (facet.changes.length) details.append(changeHistory(facet.changes));
    if (facet.observations.length) details.append(evidenceBlock('剧情观察', facet.observations,
        (row) => [floorName(row.turnId), evidenceKinds[row.kind], scopeName(row), row.context || row.scene].filter(Boolean).join(' · ')));
    return details;
}

function noteDetails(note) {
    const article = make('article', 'es-persona-entry');
    article.dataset.noteType = note.type;
    article.append(make('strong', '', noteTypes[note.type] || '人物记录'),
        make('span', 'es-persona-entry-meta', [noteStatuses[note.status], scopeName(note)].filter(Boolean).join(' · ')));
    if (note.meaning) article.append(make('p', '', note.meaning));
    if (note.trigger && note.trigger !== note.condition) article.append(make('p', '', `触发 · ${note.trigger}`));
    if (note.reactions?.length) {
        const list = make('ul', 'es-persona-reactions');
        for (const reaction of note.reactions) list.append(make('li', '', reaction));
        article.append(list);
    }
    if (note.exception) article.append(make('p', '', `例外 · ${note.exception}`));
    if (note.quote || note.currentQuote) {
        const source = make('details', 'es-persona-note-source');
        source.append(make('summary', '', ['查看出处', sourceNames[note.source], floorName(note.turnId)].filter(Boolean).join(' · ')),
            make('blockquote', '', note.currentQuote || note.quote));
        article.append(source);
    }
    return article;
}

const habitStatuses = { established: '已确认', observed: '观察中', paused: '已暂停', retired: '已结束' };

function habitDetails(habit, open) {
    const item = make('details', 'es-persona-habit');
    item.dataset.habitId = habit.id;
    item.dataset.habitStatus = habit.status;
    item.open = open.has(habit.id);
    const title = make('summary');
    title.append(make('strong', '', habit.meaning || habit.reactions?.join('、') || '习惯记录'),
        make('small', '', habitStatuses[habit.status] || '历史记录'));
    item.append(title);
    const body = make('div', 'es-persona-habit-detail');
    const add = (label, value) => {
        if (!value) return;
        const pair = make('dl', 'es-record-fact');
        pair.append(make('dt', '', label), make('dd', '', value));
        body.append(pair);
    };
    add('范围', [...new Set([audiences[habit.audience], habit.target, habit.domain, habit.scopeKey,
        { situation: '特定场景', relationship: '特定关系' }[habit.scope]].filter(Boolean))].join(' · '));
    add('关系阶段', habit.stage);
    add('生效条件', habit.condition);
    if (habit.trigger !== habit.condition) add('触发', habit.trigger);
    if (habit.reactions?.length && habit.meaning) add('表现', habit.reactions.join('、'));
    add('例外', habit.exception);
    const source = sourceNames[habit.source] || ({ story: '剧情正文', card: '角色卡' })[habit.source] || habit.source;
    add('依据', [source, floorName(habit.turnId), habit.evidenceCount ? habit.evidenceCount + ' 条证据' : ''].filter(Boolean).join(' · '));
    const proof = habit.habitQuote || habit.quote;
    if (proof) body.append(make('blockquote', '', proof));
    const last = habit.lastOpportunity;
    if (last?.quote) {
        add('最近适用记录', [floorName(last.turnId), last.status === 'matched' ? '符合触发条件' : '触发条件排除'].filter(Boolean).join(' · '));
        if (last.quote !== proof) body.append(make('blockquote', '', last.quote));
    }
    item.append(body);
    return item;
}

function renderHabits(personality, player, sameSelection) {
    const list = el('habits-list');
    if (!list) return;
    const rows = getHabitRecords(personality, player?.key || '');
    const open = new Set(sameSelection ? [...list.querySelectorAll('[data-habit-id][open]')].map(item => item.dataset.habitId) : []);
    const showPast = sameSelection && list.querySelector('.es-persona-habit-history')?.open;
    const personal = [], directed = [], history = [];
    for (const row of rows) {
        if (row.audience === 'user' && (!player?.key || (row.audienceKey && row.audienceKey !== player.key))) continue;
        if (row.status !== 'established') history.push(row);
        else if (row.audience === 'shared') personal.push(row);
        else if (row.audience === 'user') directed.push(row);
        else history.push(row);
    }
    const nodes = [];
    for (const [title, group] of [['个人习惯', personal], [player?.name ? '对 ' + player.name + ' 的习惯' : '对当前玩家的习惯', directed]]) {
        const section = make('section', 'es-persona-habit-group');
        const head = make('div', 'es-record-group-heading');
        head.append(make('h5', '', title), make('small', '', group.length + ' 条'));
        section.append(head);
        if (group.length) section.append(...group.map(row => habitDetails(row, open)));
        else section.append(make('p', 'es-record-empty', '暂无已确认的习惯。'));
        nodes.push(section);
    }
    if (history.length) {
        const box = make('details', 'es-persona-habit-history');
        box.open = Boolean(showPast);
        box.append(make('summary', '', '观察、历史与其他适用范围 · ' + history.length), ...history.map(row => habitDetails(row, open)));
        nodes.push(box);
    }
    list.replaceChildren(...nodes);
}

// A motivation event can identify a sourced clue about a goal directed at this
// player. The save format does not identify the parties to a promise or its status.
function commitmentClues(state, characterId, player) {
    if (!player?.key) return [];
    const owners = new Map();
    for (const turn of state.personalityTimeline || []) {
        if (!owners.has(turn.turnId)) owners.set(turn.turnId, new Set());
        owners.get(turn.turnId).add(turn.playerKey || '');
    }
    const belongsToPlayer = id => owners.get(id)?.size === 1 && owners.get(id).has(player.key);
    const names = new Set([player.name, ...(player.aliases || [])].filter(Boolean));
    const goals = state.characters?.[characterId]?.desires || {};
    const clues = new Map();
    for (const log of [...(state.eventLog || [])].reverse()) {
        if (log?.characterId !== characterId || !log.eventId || !belongsToPlayer(log.turnId)
            || !Array.isArray(log.desireChanges) || !Array.isArray(log.facts)) continue;
        for (const change of log.desireChanges) {
            if (!change?.evidenceId || !Array.isArray(change.eventTypes) || !change.eventTypes.includes('commitment')) continue;
            const goal = goals[change.desireId];
            if (!goal?.target || !belongsToPlayer(goal.createdTurn)) continue;
            if (goal.target !== '{{user}}' && !names.has(goal.target)) continue;
            const facts = log.facts.filter(f => f?.evidenceId === change.evidenceId);
            const fact = facts.length === 1 ? facts[0] : null;
            if (fact?.type !== 'present' || typeof fact.reactionQuote !== 'string' || !fact.reactionQuote.trim()) continue;
            const id = JSON.stringify([log.turnId, log.eventId, change.desireId]);
            if (!clues.has(id)) clues.set(id, { id, turnId: log.turnId, title: change.label || goal.label, quotes: new Set() });
            const quotes = clues.get(id).quotes;
            if (typeof fact.anchorQuote === 'string' && fact.anchorQuote.trim()) quotes.add(fact.anchorQuote);
            quotes.add(fact.reactionQuote);
        }
    }
    return [...clues.values()];
}

function renderCommitments(state, characterId, player, sameSelection) {
    const list = el('commitments-list');
    if (!list) return;
    const clues = commitmentClues(state, characterId, player);
    if (!clues.length) {
        list.replaceChildren(make('p', 'es-record-empty', '暂无可核对的承诺记录。'),
            make('p', 'es-record-explanation', '当前版本尚未单独记录角色与玩家的承诺及履行状态。'));
        return;
    }
    const open = new Set(sameSelection ? [...list.querySelectorAll('[data-commitment-clue][open]')].map(e => e.dataset.commitmentClue) : []);
    const heading = make('div', 'es-record-group-heading');
    heading.append(make('h5', '', '与目标有关的承诺线索'), make('small', '', clues.length + ' 条'));
    const explanation = make('p', 'es-record-explanation',
        '这些正文记录来自与' + (player.name || '当前玩家') + '有关的目标。承诺双方及履行状态尚未单独记录。');
    const records = clues.map(clue => {
        const item = make('details', 'es-record-pledge');
        item.dataset.commitmentClue = clue.id;
        item.open = open.has(clue.id);
        const summary = make('summary');
        summary.append(make('strong', '', clue.title || '目标记录'), make('small', '', floorName(clue.turnId)));
        item.append(summary, ...[...clue.quotes].map(quote => make('blockquote', '', quote)));
        return item;
    });
    list.replaceChildren(heading, explanation, ...records);
}

function chartRow(domain, selected, choose, otherValue, otherLabel) {
    const row = make('button', 'es-persona-axis');
    row.type = 'button';
    row.dataset.domain = domain.id;
    row.setAttribute('aria-pressed', String(selected));
    row.setAttribute('aria-controls', 'emotion-system-personality-facets');
    row.setAttribute('aria-label', `${domain.label}，初始${score(domain.baseline)}，当前${score(domain.current)}，${domain.known}/${domain.total} 项侧面有依据`);
    const name = make('span', 'es-persona-axis-name');
    name.append(make('b', '', domain.id), make('span', '', domain.label));
    const track = make('span', 'es-persona-axis-track');
    track.setAttribute('aria-hidden', 'true');
    if (Number.isFinite(domain.current)) {
        track.classList.add('has-value');
        if (Number.isFinite(domain.baseline)) {
            const initial = make('i', 'es-persona-open-dot');
            initial.style.left = `${domain.baseline}%`;
            track.append(initial);
        }
        const current = make('i', 'es-persona-solid-dot');
        current.style.left = `${domain.current}%`;
        track.append(current);
    }
    if (Number.isFinite(otherValue)) {
        const point = make('i', 'es-persona-other-dot');
        point.style.left = `${otherValue}%`;
        track.append(point);
        row.setAttribute('aria-label', `${row.getAttribute('aria-label')}，${otherLabel}${score(otherValue)}`);
    }
    const value = make('span', 'es-persona-axis-score', score(domain.current));
    if (Number.isFinite(otherValue)) value.append(make('small', 'es-persona-other-score', score(otherValue)));
    row.append(name, track, value);
    row.addEventListener('click', () => choose(domain.id));
    return row;
}

export function createPersonalityPage({ getChatState, getRoster, getPersonalityPlayer, onPersonalityAnalyze, selectCharacter }) {
    const tide = createTidePortrait();
    let selectedId = '';
    let selectedPlayerKey = '';
    let domainId = '';
    let groupId = 'all';
    let lens = 'others';
    let generation = 0;
    const notices = new Map();
    const pending = new Set();

    function render(preferredId) {
        const picker = el('character');
        if (!picker) return;
        const state = getChatState();
        const allCharacters = getRoster?.()?.characters || Object.values(state.characters);
        const roster = allCharacters.filter((item) => item.characterKind !== 'user');
        const character = roster.find((item) => item.characterId === preferredId)
            || roster.find((item) => item.characterId === selectedId) || roster[0];
        picker.replaceChildren(...roster.map((item) => {
            const option = make('option', '', item.characterName);
            option.value = item.characterId;
            return option;
        }));
        picker.disabled = !character;
        el('body').hidden = !character;
        const button = el('analyze');
        if (!character) {
            tide.reset();
            button.disabled = true;
            el('status').textContent = '当前聊天还没有角色。可在角色管理页同步来源或建立档案。';
            return;
        }
        const sameCharacter = selectedId === character.characterId;
        const focused = sameCharacter ? document.activeElement : null;
        const focusedDomain = focused?.closest?.('.es-persona-axis')?.dataset.domain;
        const focusedFacet = focused?.closest?.('.es-persona-facet')?.dataset.facetId;
        if (!sameCharacter) {
            domainId = '';
            groupId = 'all';
            if (el('show-unknown')) el('show-unknown').checked = false;
            el('dark').open = false;
        }
        selectedId = character.characterId;
        picker.value = selectedId;
        const saved = state.characters[selectedId];
        const player = getPersonalityPlayer?.();
        const playerName = player?.name;
        const userLabel = playerName ? `对 ${playerName}` : '对玩家';
        el('user').textContent = userLabel;
        el('user').title = playerName ? `${playerName}（玩家）` : '对玩家';
        el('user').setAttribute('aria-pressed', String(lens === 'user'));
        el('others').setAttribute('aria-pressed', String(lens === 'others'));
        const model = saved?.personality;
        const sameRecords = sameCharacter && selectedPlayerKey === (player?.key || '');
        renderHabits(model, player, sameRecords);
        renderCommitments(state, selectedId, player, sameRecords);
        selectedPlayerKey = player?.key || '';
        const changedPlayer = Boolean(model && player?.key && model.playerKey !== player.key);
        const visibleModel = changedPlayer ? { ...model, playerKey: player.key } : model;
        const view = getPersonalityView(visibleModel, lens);
        const comparing = Boolean(el('compare')?.checked);
        const otherLabel = lens === 'user' ? '对外' : userLabel;
        const other = comparing ? getPersonalityView(visibleModel, lens === 'user' ? 'others' : 'user') : null;
        const otherFacets = new Map(other?.facets.map((facet) => [facet.id, facet]) || []);
        el('other-key').hidden = !comparing;
        el('other-key').lastElementChild.textContent = otherLabel;
        el('chart-note').textContent = comparing
            ? '两侧采用相同侧面时显示另一侧均值。点击维度可逐项对照。'
            : '点击维度查看四个侧面。仅有方向的字段不参与均值。';
        function comparisonValue(id) {
            if (!other) return null;
            const comparable = view.facets.filter((f) => f.domain === id).every((f) =>
                Number.isFinite(f.current) === Number.isFinite(otherFacets.get(f.id)?.current));
            return comparable ? other.domains.find((d) => d.id === id)?.current : null;
        }
        const known = view.domains.reduce((total, row) => total + row.known, 0);
        const busy = pending.has(selectedId);
        const available = character.profileFields ? Object.keys(character.profileFields).length > 0
            : ['manual', 'world'].includes(character.profileSource) && Boolean(character.profile || saved?.profile);
        const message = notices.get(selectedId);
        const excluded = character.trackingEnabled === false;
        button.disabled = !onPersonalityAnalyze || excluded || busy || !available;
        button.textContent = busy ? '正在分析…' : saved?.personality ? '更新画像' : '分析角色资料';
        el('status').textContent = busy ? '正在读取角色资料与剧情依据…' : message?.text
            || (character.trackingEnabled === false ? '已暂停此角色的判定，可在角色管理页恢复。'
                : !available ? '尚无角色资料。可在角色管理页补充档案。'
                : changedPlayer ? '玩家身份已切换，可更新分析以读取当前身份对应的设定。'
                : !model?.cardKey ? '首次分析将从角色资料中建立有原文依据的侧面。' : '');
        el('status').classList.toggle('is-error', Boolean(message?.error));
        el('caption').textContent = `${character.characterName} · ${lens === 'user' ? userLabel : '对外'} · ${known} / ${view.domains.reduce((total, row) => total + row.total, 0)} 项可计算均值`;
        const chart = el('chart');
        const groupPicker = el('group');
        if (!groupPicker) groupId = 'chart';
        const active = view.domains.find((item) => item.id === domainId)
            || view.domains.find((item) => item.known) || view.domains[0];
        if (!active) return;
        domainId = active.id;
        const chartMode = groupId === 'chart';
        chart.replaceChildren(...view.domains.map((domain) => chartRow(domain, chartMode && domain.id === domainId, (id) => {
            domainId = id;
            groupId = 'chart';
            render();
            el('domain-title').focus({ preventScroll: true });
            el('domain-title').scrollIntoView({ block: 'nearest' });
        }, comparisonValue(domain.id), otherLabel)));
        tide.render(chart, view.domains);
        const open = new Set(sameCharacter ? [...el('body').querySelectorAll('details[open][data-facet-id]')].map((node) => node.dataset.facetId) : []);
        const details = (facet) => facetDetails(facet, open.has(facet.id), otherFacets.get(facet.id), otherLabel);
        const hasVisibleEvidence = (facet) => hasEvidence(facet) || (other && hasEvidence(otherFacets.get(facet.id)));
        if (groupPicker) {
            const options = [['all', '全部类别'], ...Object.entries(PERSONALITY_GROUPS)];
            if (chartMode) options.push(['chart', `六维图 · ${active.label}`]);
            groupPicker.replaceChildren(...options.map(([value, label]) => {
                const option = make('option', '', label);
                option.value = value;
                return option;
            }));
            groupPicker.value = groupId;
            syncFilterButtons(groupPicker);
        }
        el('back').hidden = !chartMode;
        const showUnknown = el('show-unknown');
        if (showUnknown) showUnknown.parentElement.hidden = chartMode;
        const facets = el('facets');
        if (chartMode) {
            el('domain-title').textContent = `${active.label} · 人格侧面`;
            facets.replaceChildren(...view.facets.filter((facet) => facet.domain === domainId).map(details));
        } else {
            const available = view.facets.filter((f) => groupId === 'all' || f.group === groupId);
            const evidenced = available.filter(hasVisibleEvidence).length;
            el('domain-title').textContent = `人格字段 · ${evidenced} / ${available.length} 有依据`;
            const groups = [];
            for (const [id, label] of Object.entries(PERSONALITY_GROUPS)) {
                const members = available.filter((f) => f.group === id && (showUnknown?.checked || hasVisibleEvidence(f)));
                if (!members.length) continue;
                const section = make('section', 'es-persona-group');
                section.dataset.personalityGroup = id;
                if (groupId === 'all') section.append(make('h5', '', label));
                section.append(...members.map(details));
                groups.push(section);
            }
            facets.replaceChildren(...(groups.length ? groups : [make('p', 'emotion-system-card-note', '当前视图尚无这类字段的依据。勾选「显示未知字段」可查看词典。')]));
        }
        const dark = chartMode ? view.facets.filter((facet) => facet.domain === 'D' && hasVisibleEvidence(facet)) : [];
        el('dark').hidden = !dark.length;
        el('dark-list').replaceChildren(...dark.map(details));
        if (el('notes')) {
            const notes = view.notes || [];
            el('notes').hidden = !notes.length;
            el('notes-list').replaceChildren(...notes.map(noteDetails));
        }
        if (focusedDomain || focusedFacet) {
            const next = focusedDomain
                ? chart.querySelector(`[data-domain="${focusedDomain}"]`)
                : el('body').querySelector(`[data-facet-id="${focusedFacet}"] > summary`);
            next?.focus({ preventScroll: true });
        }
    }

    async function analyze() {
        const id = selectedId;
        if (!id || !onPersonalityAnalyze || pending.has(id)) return;
        const requestedGeneration = generation;
        pending.add(id);
        notices.delete(id);
        render();
        try {
            const result = await onPersonalityAnalyze(id);
            if (generation !== requestedGeneration) return;
            const text = [result?.baseline && '已分析角色资料', result?.observed && '已分析本轮正文'].filter(Boolean).join('，');
            notices.set(id, { text: text || '当前资料和正文已处理。' });
        } catch (error) {
            if (generation === requestedGeneration) notices.set(id, { text: `分析失败：${error.message}`, error: true });
        } finally {
            if (generation === requestedGeneration) {
                pending.delete(id);
                render();
            }
        }
    }

    function reset() {
        tide.reset();
        generation++;
        lens = 'others';
        selectedId = '';
        selectedPlayerKey = '';
        domainId = '';
        groupId = 'all';
        if (el('show-unknown')) el('show-unknown').checked = false;
        notices.clear();
        if (el('compare')) el('compare').checked = false;
        pending.clear();
        for (const id of ['status', 'character', 'chart', 'facets', 'dark-list', 'notes-list', 'habits-list', 'commitments-list', 'group', 'domain-title', 'caption']) {
            el(id)?.replaceChildren();
        }
        if (el('body')) el('body').hidden = true;
        if (el('dark')) el('dark').open = false;
    }

    function bind() {
        el('character')?.addEventListener('change', (event) => {
            const id = event.target.value;
            selectCharacter(id);
            domainId = '';
            groupId = 'all';
            el('facets').replaceChildren();
            el('dark').open = false;
            el('dark-list').replaceChildren();
            render(id);
        });
        el('lenses')?.querySelectorAll('[data-personality-lens]').forEach((button) => {
            button.addEventListener('click', () => {
                lens = button.dataset.personalityLens;
                el('dark').open = false;
                render();
            });
        });
        el('group')?.addEventListener('change', (event) => {
            groupId = event.target.value;
            render();
        });
        el('show-unknown')?.addEventListener('change', () => render());
        el('compare')?.addEventListener('change', () => render());
        el('back')?.addEventListener('click', () => {
            const button = el('chart')?.querySelector('[aria-pressed="true"]');
            button?.focus({ preventScroll: true });
            button?.scrollIntoView({ block: 'nearest' });
        });
        el('analyze')?.addEventListener('click', analyze);
    }
    return { render, bind, reset };
}
