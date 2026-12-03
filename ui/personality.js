import { createPersonaIndex, bindPersonaDialog } from './persona-index.js';
import { findLast, findLastIndex } from '../core/array-search.js';
import { COMMITMENT_LABELS } from '../core/commitments.js';
import { partitionCurrentHabits } from '../core/habits.js';
import { getHabitRecords, getPersonalityView } from '../core/personality.js';
import { createTurnId } from '../core/prompt.js';
import { getRelationshipView } from '../core/relationship.js';
import { currentRelationshipSources } from '../core/relationship-context.js';
import { currentRelationshipView } from '../core/relationship-decision.js';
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

function scopeName(row, player) {
    const isUser = row.audience === 'user';
    const audience = isUser && player?.name ? '对 ' + player.name : audiences[row.audience];
    const userKeys = new Set(['{{user}}', player?.name, ...(player?.aliases || []), row.target].filter(Boolean));
    const keys = [audience, isUser ? '' : row.target, row.domain,
        isUser && userKeys.has(row.scopeKey) ? '' : row.scopeKey, isUser && userKeys.has(row.condition) ? '' : row.condition];
    return [...new Set(keys.filter(Boolean))].join(' · ');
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

function changeHistory(changes, player) {
    return evidenceBlock('已生效的偏移', changes, (row) => [floorName(row.turnId), scopeName(row, player),
        routeNames[row.route], `${score(row.before)} → ${score(row.after)}`].filter(Boolean).join(' · '));
}

function readingValues(state) {
    return [valueText(state.baseline, state.baselineDirection), valueText(state.current, state.direction, state.trend)];
}

function readingRank(state) {
    return readingValues(state).some(value => value !== '未知') ? 2 : hasEvidence(state) ? 1 : 0;
}

function readingTable(entries) {
    const block = make('div', 'es-persona-reading');
    const table = make('table', 'es-persona-readings-table');
    table.setAttribute('aria-label', '不同对象的人格读数');
    const heading = table.createTHead().insertRow();
    for (const label of ['适用对象', '初始', '当前']) {
        const cell = make('th', '', label);
        cell.scope = 'col';
        heading.append(cell);
    }
    const sides = [...entries].sort((a,b) => readingRank(b.state) - readingRank(a.state));
    const body = table.createTBody();
    if (sides.every(({state}) => readingValues(state).every(value => value === '未知'))) {
        const row = body.insertRow();
        const label = make('th', '', sides.map(side => side.label).join('／'));
        label.scope = 'row';
        const empty = make('td', 'es-persona-empty-value', '尚无可判定的读数');
        empty.colSpan = 2;
        row.append(label, empty);
    } else for (const {label, state} of sides) {
        const tr = body.insertRow();
        const name = make('th', '', label);
        name.scope = 'row';
        const values = readingValues(state);
        if (state.readingAudience === 'shared' && values.some(value => value !== '未知')) {
            name.append(make('small', 'es-persona-reading-origin', '沿用一般倾向'));
        }
        tr.append(name);
        if (values.every(value => value === '未知')) {
            const empty = make('td', 'es-persona-empty-value', '暂无读数');
            empty.colSpan = 2;
            tr.append(empty);
        } else for (const value of values) {
            tr.append(make('td', '', value === '未知' ? '—' : value));
        }
    }
    block.append(table);
    return block;
}

function readingRules(state, label) {
    const rule = make('p', 'es-persona-threshold');
    const tier = tiers[state.tier || state.defaultTier];
    const stability = tiers[state.stability];
    rule.append(make('strong', '', '更新门槛'), document.createTextNode(' ' + [tier, label, stability && '已确认稳定程度 · ' + stability].filter(Boolean).join(' · ')));
    if (state.stabilityQuote) rule.append(make('span', 'es-persona-rule-source', '依据 · ' + state.stabilityQuote));
    return rule;
}

function facetDetails(facet, expanded, otherFacet, selectedLabel, otherLabel, player) {
    const details = make('details', 'es-persona-facet');
    details.dataset.facetId = facet.id;
    details.dataset.domain = facet.domain || '';
    details.dataset.group = facet.group;
    details.open = expanded;
    const summary = make('summary');
    const current = valueText(facet.current, facet.direction, facet.trend);
    let value = current === '未知' ? '暂无读数' : current;
    if (Number.isFinite(facet.current) && facet.offset) value = `${score(facet.baseline)} → ${current}`;
    else if (current === '未知' && facet.local?.length) value = `${facet.local.length} 条限定记录`;
    else if (current === '未知' && facet.observations.length) value = '已有观察';
    else if (current === '未知' && otherFacet && hasEvidence(otherFacet)) value = '另一侧有依据';
    summary.append(make('strong', '', facet.label), make('span', value === '暂无读数' ? 'es-persona-facet-score es-persona-no-reading' : 'es-persona-facet-score', value));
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
    const sides = [{label: selectedLabel, state: facet}];
    if (otherFacet) sides.push({label: otherLabel, state: otherFacet});
    details.append(readingTable(sides));
    const differentRule = otherFacet && (facet.tier !== otherFacet.tier || facet.stability !== otherFacet.stability
        || facet.stabilityQuote !== otherFacet.stabilityQuote);
    details.append(readingRules(facet, differentRule ? selectedLabel : ''));
    if (differentRule) details.append(readingRules(otherFacet, otherLabel));
    for (const local of facet.local || []) {
        const area = make('section', 'es-persona-local');
        area.append(make('strong', 'es-persona-caption', scopeName(local, player) || '限定条件'), readingTable([{ label: selectedLabel, state: local }]), readingRules(local));
        if (local.changes?.length) area.append(changeHistory(local.changes, player));
        details.append(area);
    }
    if (otherFacet?.local?.length) {
        const otherLocal = otherFacet.local.filter((row) => row.audience !== 'shared');
        if (otherLocal.length) {
            const comparison = make('details', 'es-persona-local');
            comparison.append(make('summary', '', `${otherLabel} · ${otherLocal.length} 条限定记录`));
            for (const row of otherLocal) {
                comparison.append(make('strong', 'es-persona-caption', scopeName(row, player)), readingTable([{ label: otherLabel, state: row }]), readingRules(row));
            }
            details.append(comparison);
        }
    }
    const baselines = [...facet.baselines, ...(otherFacet?.baselines || []).filter(row => row.audience !== 'shared')];
    if (baselines.length) details.append(evidenceBlock('档案依据', baselines,
        (row) => [sourceNames[row.source] || row.source || '人物档案', scopeName(row, player)].filter(Boolean).join(' · ')));
    if (facet.changes.length) details.append(changeHistory(facet.changes, player));
    const observations = [...facet.observations, ...(otherFacet?.observations || []).filter(row => row.audience !== 'shared')];
    if (observations.length) details.append(evidenceBlock('剧情观察', observations,
        (row) => [floorName(row.turnId), evidenceKinds[row.kind], scopeName(row, player), row.context || row.scene].filter(Boolean).join(' · ')));
    return details;
}

function noteDetails(note, player) {
    const article = make('article', 'es-persona-entry');
    article.dataset.noteType = note.type;
    article.append(make('strong', '', noteTypes[note.type] || '人物记录'),
        make('span', 'es-persona-entry-meta', [noteStatuses[note.status], scopeName(note, player)].filter(Boolean).join(' · ')));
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

function habitDetails(habit, open, player) {
    const item = make('details', 'es-persona-habit');
    item.dataset.habitId = habit.id;
    item.dataset.habitStatus = habit.status;
    item.open = open.has(habit.id);
    const title = make('summary');
    const floor = floorName(habit.turnId);
    const location = make('small','es-habit-floor', sourceNames[habit.source] || habitStatuses[habit.status] || '习惯记录');
    if (floor) location.replaceChildren('第 ', make('i','',floor.slice(1)), ' 楼');
    if (habitStatuses[habit.status] && location.textContent !== habitStatuses[habit.status]) {
        location.append(document.createTextNode(' · ' + habitStatuses[habit.status]));
    }
    if (habit.stageInactive) location.append(document.createTextNode(' · 当前阶段不适用'));
    const action = make('small','es-habit-action');
    action.append(make('span', 'es-fold-closed', '展开便签'), make('span', 'es-fold-open', '收起便签'));
    title.append(location, make('strong', '', habit.meaning || habit.reactions?.join('、') || '习惯记录'), action);
    item.append(title);
    const body = make('div', 'es-persona-habit-detail');
    const add = (label, value) => {
        if (!value) return;
        const pair = make('dl', 'es-record-fact');
        pair.append(make('dt', '', label), make('dd', '', value));
        body.append(pair);
    };
    const proof = habit.habitQuote && habit.quote.includes(habit.habitQuote) ? habit.habitQuote : habit.quote;
    const userScope = new Set(['{{user}}', player?.name, ...(player?.aliases || []), habit.target]);
    const target = habit.audience === 'user' ? '对 ' + (player?.name || '你')
        : habit.audience === 'specific' ? habit.target : habit.audience === 'unknown' ? '互动对象未明确' : audiences[habit.audience];
    const seen = new Set();
    const keyOf = value => value.normalize('NFKC').replace(/\s+/gu, '').replace(/[。.!！]$/u,'')
        .replace(/^(?:每当|每逢|当|在)/u, '').replace(/(?:的时候|之时|时)$/u, '');
    function once(label, values) {
        const distinct = [];
        for (const value of values.filter(Boolean)) {
            const key = keyOf(value);
            if (!key || seen.has(key)) continue;
            seen.add(key);
            distinct.push(value);
        }
        add(label, distinct.join(' · '));
    }
    once('适用范围', [target, habit.domain, habit.scope === 'relationship' && habit.audience !== 'unknown' &&
        !userScope.has(habit.scopeKey) ? habit.scopeKey : '']);
    once('关系阶段', [habit.stage]);
    once('生效条件', habit.displayConditions);
    if (habit.meaning) seen.add(keyOf(habit.meaning));
    once('表现', habit.reactions.filter(value => !habit.meaning.includes(value)));
    once('例外', [habit.exception]);
    const source = sourceNames[habit.source] || ({ story: '剧情正文', card: '角色卡' })[habit.source] || habit.source;
    add('依据', [source, floorName(habit.turnId), habit.evidenceCount ? habit.evidenceCount + ' 条证据' : ''].filter(Boolean).join(' · '));
    if (habit.quote) {
        body.append(make('blockquote', '', habit.quote));
    }
    const last = habit.lastOpportunity;
    if (last?.quote) {
        add('最近适用记录', [floorName(last.turnId), last.status === 'matched' ? '符合触发条件' : '触发条件排除'].filter(Boolean).join(' · '));
        if (last.quote !== proof) body.append(make('blockquote', '', last.quote));
    }
    item.append(body);
    return item;
}

function renderHabits(personality, player, relationship, sameSelection, scope, setScope) {
    const list = el('habits-list');
    if (!list) return;
    const rows = getHabitRecords(personality, player?.key || '', [player?.name, ...(player?.aliases || [])]);
    const open = new Set(sameSelection ? [...list.querySelectorAll('[data-habit-id][open]')].map(item => item.dataset.habitId) : []);
    const showPast = sameSelection && list.querySelector('.es-persona-habit-history')?.open;
    const { personal, directed, history } = partitionCurrentHabits(rows, player?.key, relationship);
    const scopes = make('nav','es-note-tabs es-habit-scopes');
    scopes.setAttribute('aria-label', '习惯归属');
    const personalLabel = '对' + (player?.name || '你');
    for (const [id, label] of [['shared','个人'],['user',personalLabel]]) {
        const tab = make('button','',label);
        tab.type = 'button';
        tab.dataset.habitScope = id;
        tab.setAttribute('aria-pressed',String(id === scope));
        tab.onclick = () => {
            setScope(id);
            list.querySelector('[data-habit-scope="' + id + '"]')?.focus({preventScroll:true});
        };
        scopes.append(tab);
    }
    const section = make('section','es-persona-habit-group');
    section.dataset.scope = scope;
    const group = scope === 'user' ? directed : personal;
    if (group.length) section.append(...group.map(row => habitDetails(row,open,player)));
    else section.append(make('p','es-record-empty', '暂无已确认的习惯。'));
    const nodes = [scopes, section];
    if (history.length) {
        const box = make('details', 'es-persona-habit-history');
        box.open = Boolean(showPast);
        box.append(make('summary', '', '观察、历史与其他适用范围 · ' + history.length), ...history.map(row => habitDetails(row, open, player)));
        nodes.push(box);
    }
    list.replaceChildren(...nodes);
}

function pairView(state, saved, character, player, host) {
    if (!player?.key || !saved?.relationship) return getRelationshipView(null, player?.key);
    const chat = host?.chat || [];
    const floor = findLastIndex(chat, message => message && !message.is_user && !message.is_system && String(message.mes || '').trim());
    const turnId = floor >= 0 ? createTurnId(floor, chat[floor]) : '';
    const view = getRelationshipView(saved.relationship, player.key, { currentTurnId: turnId });
    if (!host) return view;
    const source = currentRelationshipSources(host, state, character, player.key, { turnId });
    const latestEnd = findLast(state.relationshipSourceSnapshots || [], frame => frame.playerKey === player.key
        && frame.end.some(row => row.actor === character.characterId));
    const names = { characterName: character.characterName, playerName: player.name, playerAliases: player.aliases };
    return currentRelationshipView(view, source, character.characterId, player.key,
        latestEnd?.end.find(row => row.actor === character.characterId) || null, names);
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
            if (fact?.type !== 'present') continue;
            const supported = [fact.anchorQuote, fact.reactionQuote].filter(quote => typeof quote === 'string' && quote.trim());
            if (!supported.length) continue;
            const id = JSON.stringify([log.turnId, log.eventId, change.desireId]);
            if (!clues.has(id)) clues.set(id, { id, goalId: change.desireId, turnId: log.turnId, title: change.label || goal.label, quotes: new Set() });
            const quotes = clues.get(id).quotes;
            for (const quote of supported) quotes.add(quote);
        }
    }
    return [...clues.values()];
}

const commitmentEventLabels = {
    undertake: '立约', acknowledge: '知情', condition_met: '条件成立', progress: '进展',
    fulfill: '结果', expire: '期限已过', breach: '失约依据', release: '解除依据',
};

function commitmentBook(commitment, names, open) {
    const book = make('details', 'es-pledge-book');
    book.dataset.commitmentId = commitment.id;
    book.dataset.status = commitment.status;
    book.open = open.has(commitment.id);
    const title = make('summary');
    title.append(make('small', '', `${names[commitment.promisor]} 向 ${names[commitment.recipient]} 承诺`),
        make('strong', '', commitment.action), make('small', '', COMMITMENT_LABELS[commitment.status]));
    book.append(title);
    const page = make('div', 'es-pledge-page');
    const details = [
        ['接收方知情', commitment.acknowledged ? '有原文依据' : '尚未确认'], ['生效条件', commitment.condition],
        ['约定期限', commitment.due], ['约定地点', commitment.place], ['履行标准', commitment.criterion],
        ['目前记录', commitment.result],
    ];
    for (const [label, value] of details) if (value) page.append(make('p', '', `${label} · ${value}`));
    for (const event of [...commitment.events].reverse()) {
        const evidence = make('div', 'es-pledge-record');
        const floor = floorName(event.turnId);
        evidence.append(make('small', '', [commitmentEventLabels[event.kind], floor ? `第 ${floor.slice(1)} 楼` : ''].filter(Boolean).join(' · ')),
            make('blockquote', '', event.quote));
        if (event.currentQuote && event.currentQuote !== event.quote && !event.quote.includes(event.currentQuote)) {
            evidence.append(make('blockquote', '', event.currentQuote));
        }
        page.append(evidence);
    }
    book.append(page);
    return book;
}

function renderCommitments(state, character, player, commitments, sameSelection) {
    const list = el('commitments-list');
    if (!list) return;
    const clues = commitmentClues(state, character.characterId, player);
    if (!commitments.length && !clues.length) {
        list.replaceChildren(make('p', 'es-record-empty', '暂无可核对的承诺记录。'),
            make('p', 'es-record-explanation', '有承诺原句时可在这里按楼层查阅。'));
        return;
    }
    const previous = new Map(sameSelection ? [...list.querySelectorAll('[data-pledge-goal]')].map(book =>
        [book.dataset.pledgeGoal, { open: book.open, turn: book.querySelector('[aria-pressed="true"]')?.dataset.pledgeTurn }]) : []);
    const previousOpen = new Set(sameSelection ? [...list.querySelectorAll('[data-commitment-id][open]')]
        .map(book => book.dataset.commitmentId) : []);
    const showPast = Boolean(sameSelection && list.querySelector('.es-pledge-history')?.open);
    const names = { actor: character.characterName, user: player?.name || '当前人设' };
    const active = [], finished = [];
    for (const commitment of commitments) {
        const node = commitmentBook(commitment, names, previousOpen);
        if (['fulfilled', 'broken', 'released'].includes(commitment.status)) finished.push(node);
        else active.push(node);
    }
    const goals = new Map();
    for (const clue of clues) {
        if (!goals.has(clue.goalId)) goals.set(clue.goalId, []);
        goals.get(clue.goalId).push(clue);
    }
    const books = [];
    for (const [goalId, entries] of goals) {
        const book = make('details', 'es-pledge-book');
        book.dataset.pledgeGoal = goalId;
        book.open = previous.get(goalId)?.open ?? books.length === 0;
        const turns = [...new Set(entries.map(entry => entry.turnId))];
        const head = make('summary');
        head.append(make('small', '', '与' + (player.name || '你') + '有关的目标'),
            make('strong','',entries[0].title || '承诺线索'),
            make('small','',turns.length + ' 个楼层 · ' + entries.length + ' 条正文记录'));
        const nav = make('nav','es-pledge-floors');
        nav.setAttribute('aria-label','承诺记录楼层');
        const page = make('div', 'es-pledge-page');
        page.setAttribute('aria-live', 'polite');
        function select(turn) {
            for (const tab of nav.children) tab.setAttribute('aria-pressed', String(tab.dataset.pledgeTurn === turn));
            const records = entries.filter(entry => entry.turnId === turn).map(entry => {
                const record = make('div','es-pledge-record');
                record.dataset.commitmentClue = entry.id;
                record.append(make('small','','正文原句'), ...[...entry.quotes].map(q => make('blockquote','',q)));
                return record;
            });
            page.replaceChildren(...records);
        }
        for (const turn of turns) {
            const floor = floorName(turn);
            const tab = make('button','',floor ? '第 ' + floor.slice(1) + ' 楼' : '历史记录');
            tab.type = 'button';
            tab.dataset.pledgeTurn = turn;
            tab.onclick = () => select(turn);
            nav.append(tab);
        }
        select(turns.includes(previous.get(goalId)?.turn) ? previous.get(goalId).turn : turns[0]);
        book.append(head, nav, page);
        books.push(book);
    }
    list.replaceChildren(...active);
    if (finished.length || books.length) {
        const history = make('details', 'es-pledge-history');
        history.open = showPast;
        history.append(make('summary', '', '已结束的承诺与旧线索'), ...finished);
        if (books.length) history.append(make('p', 'es-record-explanation', '旧目标线索保留当楼原句。'), ...books);
        list.append(history);
    }
}

function chartRow(domain, selected, choose, otherValue, otherLabel, comparisonHint) {
    const row = make('button', 'es-persona-axis');
    row.type = 'button';
    row.dataset.domain = domain.id;
    if (comparisonHint) row.title = comparisonHint;
    row.setAttribute('aria-pressed', String(selected));
    row.setAttribute('aria-controls', 'emotion-system-personality-fold');
    row.setAttribute('aria-label', `${domain.label}，初始${score(domain.baseline)}，当前${score(domain.current)}，${domain.known}/${domain.total} 项侧面有依据`);
    const name = make('span', 'es-persona-axis-name');
    name.append(make('b', '', domain.id), make('span', '', domain.label));
    const track = make('span', 'es-persona-axis-track');
    track.setAttribute('aria-hidden', 'true');
    if (Number.isFinite(domain.current)) {
        track.classList.add('has-value');
        track.style.setProperty('--es-axis-value', domain.current + '%');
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

export function createPersonalityPage({ getChatState, getRoster, getPersonalityPlayer, getHostContext, onPersonalityAnalyze, selectCharacter }) {
    let index;
    let trace;
    let sheet = 'traits';
    let foldOpen = false;
    let habitScope = 'shared';
    let selectedId = '';
    let selectedPlayerKey = '';
    let domainId = '';
    let lens = 'user';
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
        el('page').querySelector('nav[aria-label="人格分区"]').hidden = !character;
        const button = el('analyze');
        if (!character) {
            index?.reset();
            if (trace?.open) trace.close();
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
            foldOpen = false;
        }
        selectedId = character.characterId;
        picker.value = selectedId;
        const saved = state.characters[selectedId];
        const player = getPersonalityPlayer?.();
        const playerName = player?.name;
        const userLabel = '对' + (playerName || '你');
        el('user').textContent = userLabel;
        el('user').title = userLabel;
        el('user').setAttribute('aria-pressed', String(lens === 'user'));
        el('others').setAttribute('aria-pressed', String(lens === 'others'));
        const model = saved?.personality;
        const sameRecords = sameCharacter && selectedPlayerKey === (player?.key || '');
        if (!sameRecords) {
            index?.reset();
            if (trace?.open) trace.close();
        }
        const relationship = pairView(state, saved, character, player, getHostContext?.());
        renderHabits(model, player, relationship, sameRecords, habitScope, scope => { habitScope = scope; render(); });
        renderCommitments(state, character, player, relationship.commitments, sameRecords);
        selectedPlayerKey = player?.key || '';
        const changedPlayer = Boolean(model && player?.key && model.playerKey !== player.key);
        const visibleModel = changedPlayer ? { ...model, playerKey: player.key } : model;
        const view = getPersonalityView(visibleModel, lens);
        const comparing = Boolean(el('compare')?.checked);
        const otherLabel = lens === 'user' ? '对外' : userLabel;
        const opposite = getPersonalityView(visibleModel, lens === 'user' ? 'others' : 'user');
        const other = comparing ? opposite : null;
        const userView = lens === 'user' ? view : opposite;
        const othersView = lens === 'user' ? opposite : view;
        if (sheet === 'fields') {
            index ||= createPersonaIndex(el('index'), facetDetails, valueText);
            index.update(userView, othersView, player, sameRecords);
        }
        const otherFacets = new Map(other?.facets.map((facet) => [facet.id, facet]) || []);
        el('other-key').hidden = !comparing;
        el('other-key').lastElementChild.textContent = otherLabel;
        el('chart-note').textContent = comparing
            ? '两侧已知数值来自同一组侧面时显示对照均值。缺少可比值时，可点击维度核对每个侧面及其适用对象。'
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
                : changedPlayer ? '当前人设已切换，可重新分析其专属设定。'
                : !model?.cardKey ? '首次分析将从角色资料中建立有原文依据的侧面。' : '');
        el('status').classList.toggle('is-error', Boolean(message?.error));
        el('caption').textContent = `${character.characterName} · ${lens === 'user' ? userLabel : '对外'} · ${known} / ${view.domains.reduce((total, row) => total + row.total, 0)} 项可计算均值`;
        const chart = el('chart');
        const active = view.domains.find(item => item.id === domainId) || view.domains[0];
        if (!active) return;
        domainId = active.id;
        chart.replaceChildren(...view.domains.map(domain => chartRow(domain, foldOpen && domain.id === domainId, id => {
            domainId = id;
            foldOpen = true;
            render();
            const fold = el('fold');
            fold.classList.remove('es-turned');
            void fold.offsetWidth;
            fold.classList.add('es-turned');
            el('domain-title').focus({preventScroll:true});
            fold.scrollIntoView({block:'center'});
        }, comparisonValue(domain.id), otherLabel, other && comparisonValue(domain.id) === null
            ? '两侧可计算的侧面不同，点开可逐项对照。' : '')));
        for (const axis of chart.children) axis.setAttribute('aria-expanded', axis.getAttribute('aria-pressed'));
        el('fold').hidden = !foldOpen;
        const facets = el('facets');
        const open = new Set(sameRecords ? [...facets.querySelectorAll('[data-facet-id][open]')].map(node => node.dataset.facetId) : []);
        const details = facet => facetDetails(facet, open.has(facet.id), otherFacets.get(facet.id), lens === 'user' ? userLabel : '对外', otherLabel, player);
        el('fold').dataset.domain = active.id;
        el('fold').querySelector('.es-atlas-seal').textContent = active.id;
        el('domain-title').textContent = active.label;
        el('back').hidden = false;
        facets.replaceChildren(...(foldOpen ? view.facets.filter(facet => facet.domain === domainId).map(details) : []));
        const traceButton = el('trace');
        function paintTrace() {
            if (!trace) {
                trace = make('dialog','es-index-dialog es-note-tracing');
                trace.setAttribute('aria-label', '描图对照');
                bindPersonaDialog(trace);
                el('body').append(trace);
            }
            const heading = make('header','es-index-dialog-head');
            const close = make('button','','×');
            close.type = 'button';
            close.setAttribute('aria-label','关闭描图对照');
            close.onclick = () => trace.close();
            heading.append(make('h4','','描图对照'),close);
            const pair = make('div','es-trace-pair');
            pair.append(make('span','',userLabel + ' ●'),make('span','','对外 ◇'));
            const rows = userView.domains.map((d,i) => {
                const row = make('div','es-trace-domain');
                row.dataset.domain = d.id;
                const other = othersView.domains[i];
                row.append(make('span','',d.label));
                const marks = make('span','es-trace-marks');
                const comparable = userView.facets.filter(f => f.domain === d.id).every(f =>
                    Number.isFinite(f.current) === Number.isFinite(othersView.facets.find(s => s.id === f.id)?.current));
                if (comparable) {
                    for (const [cls, value] of [['user',d.current],['outside',other.current]]) {
                        if (!Number.isFinite(value)) continue;
                        const dot = make('i','es-trace-' + cls);
                        dot.style.left = value + '%';
                        marks.append(dot);
                    }
                }
                row.append(marks,make('span','es-trace-value',score(d.current)),make('span','es-trace-value',score(other.current)));
                return row;
            });
            trace.replaceChildren(heading,pair,...rows,make('p','emotion-system-card-note','两侧的数字各按本侧已知分面计算。已知分面相同时，圆点和菱形显示在同一把尺上。'));
        }
        traceButton.onclick = () => { paintTrace(); trace.showModal(); };
        if (trace?.open) paintTrace();
        if (el('notes')) {
            const notes = view.notes || [];
            el('notes').hidden = !notes.length;
            el('notes-list').replaceChildren(...notes.map(note => noteDetails(note, player)));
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
        index?.reset();
        if (trace?.open) trace.close();
        generation++;
        lens = 'user';
        selectedId = '';
        selectedPlayerKey = '';
        domainId = '';
        foldOpen = false;
        habitScope = 'shared';
        selectSheet('traits');
        notices.clear();
        if (el('compare')) el('compare').checked = true;
        pending.clear();
        for (const id of ['status', 'character', 'chart', 'facets', 'notes-list', 'habits-list', 'commitments-list', 'domain-title', 'caption']) {
            el(id)?.replaceChildren();
        }
        if (el('body')) el('body').hidden = true;
    }

    function selectSheet(key) {
        sheet = key;
        const body = el('body');
        if (!body) return;
        el('page').querySelectorAll('[data-persona-leaf]').forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.personaLeaf === key)));
        body.querySelectorAll('[data-persona-sheet]').forEach(area => { area.hidden = area.dataset.personaSheet !== key; });
    }

    function bind() {
        el('page')?.querySelectorAll('[data-persona-leaf]').forEach(btn => btn.addEventListener('click', () => {
            selectSheet(btn.dataset.personaLeaf);
            render();
        }));
        el('character')?.addEventListener('change', (event) => {
            const id = event.target.value;
            selectCharacter(id);
            domainId = '';
            foldOpen = false;
            render(id);
        });
        el('lenses')?.querySelectorAll('[data-personality-lens]').forEach((button) => {
            button.addEventListener('click', () => {
                lens = button.dataset.personalityLens;
                render();
            });
        });
        el('compare')?.addEventListener('change', () => render());
        el('back')?.addEventListener('click', () => {
            foldOpen = false;
            render();
            const button = el('chart')?.querySelector('[data-domain="' + domainId + '"]');
            button?.focus({ preventScroll: true });
            button?.scrollIntoView({ block: 'nearest' });
        });
        el('fold')?.addEventListener('keydown', event => {
            if (event.key !== 'Escape') return;
            event.stopPropagation();
            event.preventDefault();
            el('back').click();
        });
        el('analyze')?.addEventListener('click', analyze);
    }
    return { render, bind, reset };
}
