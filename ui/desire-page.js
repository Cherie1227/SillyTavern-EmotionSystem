import { syncFilterButtons } from './tide-controls.js';
import { affectBefore } from '../core/affect-history.js';
import { DESIRE_LABELS } from '../core/desire.js';
import { buildPanelModel } from '../core/panel.js';
import { createTurnId } from '../core/prompt.js';
import { round } from '../core/state.js';
import { byId, make, showChangeLink, text } from './elements.js';

const node = (key) => byId('emotion-system-' + key);
const timeLabels = { current: '当前目标', long: '长期目标', unspecified: '时程未定' };
const opportunity = { available: '当前有机会', blocked: '机会受限' };
const response = { acted: '已行动', restrained: '已主动克制', deferred: '已暂缓', unmet: '所求尚未达成' };
const driveNames = { impulse: '即时欲求', sexualUrge: '当下性欲', attraction: '持续性吸引' };
const explanatoryText = {
    '执着': '这个目标对角色有多重要',
    '基础迫切': '由期限、机会及剧情进展带来的急切程度',
    '当前迫切': '计入相关情绪后，这个目标最迟何时需要作出决定',
    '冲动': '此刻马上作出反应的倾向。超过 80 可单独触发眼前的一次决定',
    '受挫': '目标实际受到的阻碍',
};

function fold(key, title, meta, label, value, tone, prefs) {
    const item = make('details', 'es-wants-item ' + tone);
    item.dataset.wantKey = key;
    item.open = prefs.open.has(key);
    const summary = make('summary', 'es-wants-item-head');
    const lead = make('span', 'es-wants-item-lead');
    lead.append(make('strong', '', title), make('small', '', meta.filter(Boolean).join(' · ')));
    const reading = make('span', 'es-wants-reading');
    reading.append(make('small', '', label), make('b', '', Number.isFinite(value) ? String(round(value)) : '未知'));
    summary.append(lead, reading);
    const body = make('div', 'es-wants-item-body');
    item.append(summary, body);
    item.addEventListener('toggle', () => {
        if (!item.isConnected) return;
        if (item.open) prefs.open.add(key);
        else prefs.open.delete(key);
    });
    return { item, body, reading };
}

function scores(values) {
    const grid = make('dl', 'es-wants-scores');
    for (const [label, value, modifier] of values) {
        const wrap = make('div', 'es-wants-score ' + (modifier || ''));
        wrap.title = explanatoryText[label] || label;
        wrap.dataset.metric = label;
        wrap.append(make('dt', '', label), make('dd', '', Number.isFinite(value) ? String(round(value)) : '未知'));
        const track = make('span', 'es-wants-score-track');
        track.setAttribute('aria-hidden', 'true');
        const fill = make('i');
        fill.style.width = (Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0) + '%';
        track.append(fill);
        wrap.append(track);
        grid.append(wrap);
    }
    return grid;
}

function addFacts(container, facts) {
    const dl = make('dl', 'es-wants-facts');
    for (const [label, value] of facts) {
        if (!value) continue;
        dl.append(make('dt', '', label), make('dd', '', value));
    }
    if (dl.childElementCount) container.append(dl);
}

function responseInfo(body, view, otherCause) {
    if (view.rule === 'inactive') return;
    const note = make('div', 'es-wants-response');
    note.append(make('strong', '', view.ruleLabel));
    if (view.ruleText) note.append(make('p', '', view.ruleText));
    body.append(note);
    addFacts(body, [
        ['行动机会', opportunity[view.opportunity]],
        ['最近回应', response[view.response]],
        ['回应依据', view.responseCause],
        ['动机依据', view.cause !== view.responseCause && view.cause !== otherCause ? view.cause : ''],
    ]);
}

function goalCard(goal, prefs) {
    const active = goal.status === 'active';
    const view = goal.motivation;
    const { item, body, reading } = fold('goal:' + goal.id, goal.label,
        [!active && goal.statusLabel, active && `执着 ${goal.strength}`], active ? '当前迫切' : '执着',
        active ? goal.urgency : goal.strength, 'is-goal is-' + goal.status, prefs);
    if (active && Number.isFinite(goal.urgency)) {
        const ruler = make('span', 'es-wants-urgency-rule');
        ruler.setAttribute('aria-hidden', 'true');
        ruler.style.setProperty('--urgency-position', `${Math.min(100, Math.max(0, goal.urgency))}%`);
        reading.append(ruler);
    }
    item.dataset.direction = goal.direction || '';
    if (goal.directionLabel) {
        const direction = make('span', 'es-goal-direction', goal.directionLabel);
        item.querySelector('summary').prepend(direction);
    }
    const tags = make('div', 'es-wants-tags');
    for (const label of [goal.polarityLabel, goal.directionLabel, goal.horizonLabel,
        goal.urgencyCue === 'fading' && goal.urgency > 0 && '迫切度回落中']) {
        if (label) tags.append(make('span', '', label));
    }
    body.append(tags);
    const values = [['执着', goal.strength]];
    if (active) values.push(['基础迫切', view.baseUrgency], ['当前迫切', goal.urgency, 'is-hot'], ['冲动', view.impulse]);
    values.push(['受挫', goal.frustration, 'is-frustration']);
    body.append(scores(values));
    responseInfo(body, view, goal.cause);
    addFacts(body, [
        ['对应对象', goal.target], ['领域', goal.domainLabels.join('、')], ['动机根源', goal.rootId],
        ['满足条件', goal.successCriteria], ['最近结果', goal.lastOutcome],
        ['最近原因', goal.cause !== goal.lastOutcome && goal.cause !== view.responseCause && goal.cause],
    ]);
    return item;
}

function jumpLink(label, onClick, goalRef) {
    const button = make('button', 'es-wants-link', label);
    button.type = 'button';
    if (goalRef) button.dataset.goalRef = goalRef;
    button.addEventListener('click', onClick);
    return button;
}

function impulseDial(value) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 108 63');
    svg.setAttribute('aria-hidden', 'true');
    for (const kind of ['track', 'level']) {
        const path = document.createElementNS(svg.namespaceURI, 'path');
        path.setAttribute('d', 'M8 55a46 46 0 0 1 92 0');
        path.setAttribute('fill', 'none');
        path.setAttribute('pathLength', '100');
        path.setAttribute('class', 'es-dial-' + kind);
        if (kind === 'level') path.setAttribute('stroke-dasharray', Math.min(100, Math.max(0, value)) + ' 100');
        svg.append(path);
    }
    for (let index = 0; index <= 6; index++) {
        const angle = Math.PI * index / 6;
        const tick = document.createElementNS(svg.namespaceURI, 'line');
        tick.setAttribute('x1', String(54 - 43 * Math.cos(angle)));
        tick.setAttribute('y1', String(55 - 43 * Math.sin(angle)));
        tick.setAttribute('x2', String(54 - 38 * Math.cos(angle)));
        tick.setAttribute('y2', String(55 - 38 * Math.sin(angle)));
        tick.setAttribute('class', 'es-dial-tick');
        svg.append(tick);
    }
    return svg;
}

function driveCard(drive, prefs, goToGoal) {
    const view = drive.motivation;
    const isAttraction = drive.kind === 'attraction';
    const isLibido = drive.kind === 'sexualUrge';
    const { item, body } = fold('drive:' + drive.id, drive.label, [
        drive.kind !== 'impulse' && driveNames[drive.kind] !== drive.label && driveNames[drive.kind],
        drive.target || (drive.kind === 'sexualUrge' && '未指向特定对象'),
        drive.inferred && '情绪推算',
    ], isAttraction ? '吸引强度' : isLibido ? '性欲强度' : '冲动',
    isAttraction || isLibido ? drive.value : view.impulse,
    isAttraction ? 'is-attraction' : 'is-drive', prefs);
    if (drive.kind === 'impulse' && Number.isFinite(view.impulse)) {
        const reading = item.querySelector('.es-wants-reading');
        reading.classList.add('es-wants-dial');
        reading.prepend(impulseDial(view.impulse));
        reading.querySelector('small').textContent = '/ 100';
        reading.setAttribute('aria-label', '冲动强度 ' + round(view.impulse) + ' / 100');
        if (drive.cause) item.querySelector('.es-wants-item-lead').append(make('span', 'es-impulse-reason', drive.cause));
    }
    if (!isAttraction && view.rule !== 'inactive') {
        const impulseLabel = isLibido && drive.goalRef ? '关联目标的综合冲动' : '冲动';
        body.append(scores([['基础迫切', view.baseUrgency], ['当前迫切', view.urgency, 'is-hot'], [impulseLabel, view.impulse]]));
        responseInfo(body, view, drive.cause);
    }
    addFacts(body, [
        ['本条读数', !drive.inferred && !isAttraction && !isLibido ? String(drive.value) : ''],
        ['起因', drive.cause !== view.responseCause && drive.cause],
    ]);
    if (drive.goalLabel) body.append(jumpLink('关联目标 · ' + drive.goalLabel, () => goToGoal(drive.goalRef), drive.goalRef));
    return item;
}

function renderLibido(selected, prefs, goToGoal) {
    const urges = (selected?.intimateDrives || []).filter(drive => drive.kind === 'sexualUrge');
    const strength = urges.reduce((peak, drive) => Math.max(peak, drive.value), 0);
    text('emotion-system-libido-score', strength);
    const meter = node('libido-meter');
    meter.setAttribute('aria-valuenow', String(strength));
    meter.firstElementChild.style.width = strength + '%';
    const note = !selected ? '暂无角色记录' : !urges.length ? '当前没有已记录的性欲'
        : urges.length > 1 ? urges.length + ' 条当前记录 · 显示最高强度' : '1 条当前记录';
    text('emotion-system-libido-note', note);
    const list = node('libido-list');
    list.replaceChildren();
    const strongest = urges.find(drive => drive.value === strength);
    for (const drive of urges) {
        const card = driveCard(drive, prefs, goToGoal);
        if (drive.evidenceQuote) {
            const floor = /^m(\d+)-/.exec(drive.lastChangedTurn || '');
            const source = make('blockquote', 'es-libido-source');
            source.append(make('small', '', floor ? '第 ' + floor[1] + ' 楼 · 正文原句' : '正文原句'), make('p', '', drive.evidenceQuote));
            if (drive === strongest) list.prepend(source);
            else card.querySelector('.es-wants-item-body').append(source);
        } else if (drive === strongest && drive.cause) {
            list.prepend(make('p', 'es-libido-source', '判定缘由 · ' + drive.cause));
        }
        list.append(card);
    }
    const history = (selected?.recentDesireEvents || []).flatMap(event => event.desireChanges
        .filter(change => change.field === 'sexualUrge').map(change => ({ change, floor: /^m(\d+)-/.exec(event.turnId || '')?.[1] })));
    if (history.length) {
        const archive = make('details', 'es-secret-history');
        archive.append(make('summary', '', '最近性欲变化'));
        for (const { change, floor } of history) {
            const line = make('p', '', [floor && '第 ' + floor + ' 楼', change.label, change.before + ' → ' + change.after].filter(Boolean).join(' · '));
            if (change.cause) line.append(make('small', '', change.cause));
            archive.append(line);
        }
        list.append(archive);
    }
}

function dateText(value) {
    if (!value) return '';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN',
        { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function publicEvents(selected) {
    return (selected?.recentDesireEvents || []).map(event => ({ ...event,
        desireChanges: event.desireChanges.filter(change => change.field !== 'sexualUrge'),
    })).filter(event => event.desireChanges.length || event.desireIds?.length);
}

function renderHistory(selected, events) {
    text('emotion-system-desire-history-count', events.length + ' 次结算');
    const list = node('desire-event-list');
    list.replaceChildren();
    for (const event of events) {
        const card = make('article', 'es-wants-event');
        card.dataset.eventKey = event.eventId || event.turnId || '';
        card.tabIndex = -1;
        const floor = /^m(\d+)-/.exec(event.turnId || '');
        const when = dateText(event.appliedAt);
        const meta = [floor && '楼层 #' + floor[1], when && '现实结算 ' + when,
            event.storyTimeAdvanceMinutes > 0 && '剧情推进 ' + event.storyTimeAdvanceMinutes + ' 分钟'];
        card.append(make('h5', '', meta.filter(Boolean).join(' · ') || '较早的结算'));
        for (const change of event.desireChanges) {
            const line = make('div', 'es-wants-event-change');
            const delta = Number.isFinite(change.delta) && change.delta !== 0 ? ' (' + (change.delta > 0 ? '+' : '') + change.delta + ')' : '';
            line.append(make('b', '', change.label), make('p', '', `${change.fieldLabel}　${change.before} → ${change.after}${delta}`));
            if (change.cause) line.append(make('small', '', change.cause));
            card.append(line);
        }
        if (!event.desireChanges.length) {
            const names = event.desireIds.map((id) => selected.desires.find((goal) => goal.id === id)?.label || id);
            card.append(make('p', '', '涉及目标 · ' + names.join('、')));
        }
        list.append(card);
    }
    if (!events.length) list.append(make('p', 'es-wants-empty', '暂无欲望变化记录。'));
}

function statusMatches(goal, scope) {
    if (scope === 'all') return true;
    return scope === 'ongoing' ? ['active', 'dormant'].includes(goal.status) : goal.status === scope;
}

function liveTurnFloor(turnId, chat) {
    const floor = Number(/^m(\d+)-s/.exec(turnId || '')?.[1] ?? -1);
    const message = chat[floor];
    return message && !message.is_user && !message.is_system && createTurnId(floor, message) === turnId ? floor : -1;
}

// Replaying to the next journal boundary gives the previous floor's complete
// motivation state. Rejected or pending branches never provide a floor choice.
function previousDesireFloor(state, chat) {
    const rows = state?.affectHistory?.rows || [];
    let last = -1;
    let previous;
    let ready = true;
    for (const [index, row] of rows.entries()) {
        const floor = liveTurnFloor(row.turnId, chat);
        if (floor <= last) return null;
        last = floor;
        ready &&= !row.pending && !row.check && Boolean(row.appraisal);
        if (ready && floor < chat.length - 1) {
            previous = { floor, beforeTurn: rows[index + 1]?.turnId };
        }
    }
    return previous;
}

export function createDesirePage({ getFloorKey } = {}) {
    let floorKey;
    let current;
    let context = {};
    let prior;
    let historical;
    let historicalPreferences;
    let showingHistory = false;
    function closeSecret() {
        const folio = node('libido-card');
        if (folio?.open) folio.open = false;
    }
    const preferences = new Map();
    let selected;
    let goalCards = new Map();

    function prefsFor(id) {
        const defaults = () => ({ period: 'all', domain: 'all', status: 'ongoing', open: new Set() });
        if (showingHistory) return historicalPreferences ||= defaults();
        if (!preferences.has(id)) preferences.set(id, defaults());
        return preferences.get(id);
    }

    function goToGoal(id) {
        const goal = selected?.desires.find((row) => row.id === id);
        if (!goal) return;
        const prefs = prefsFor(selected.characterId);
        const key = 'goal:' + id;
        if (prefs.period !== 'all' && goal.horizon !== prefs.period) prefs.period = goal.horizon;
        if (!statusMatches(goal, prefs.status)) prefs.status = goal.status;
        if (prefs.domain !== 'all' && !goal.domains.includes(prefs.domain)) prefs.domain = 'all';
        prefs.open.add(key);
        renderView();
        const summary = goalCards.get(key)?.querySelector('summary');
        summary?.focus({ preventScroll: true });
        summary?.scrollIntoView?.({ block: 'nearest' });
    }

    function render(value, nextContext = {}) {
        const nextFloor = getFloorKey?.() ?? value?.lastChangedTurn ?? '';
        if (floorKey !== nextFloor || current?.characterId !== value?.characterId) {
            closeSecret();
            showingHistory = false;
            historicalPreferences = null;
        }
        floorKey = nextFloor;
        current = value;
        context = nextContext;
        prior = current && previousDesireFloor(context.state, context.chat || []);
        historical = null;
        showingHistory &&= Boolean(prior);
        renderView();
    }

    function renderFloor() {
        const currentFloor = (context.chat?.length || 0) - 1;
        const currentLabel = currentFloor >= 0 ? `${currentFloor} 楼` : '暂无楼层';
        text('emotion-system-desire-floor-label', showingHistory ? '查看楼层' : '当前楼层');
        if (current) text('es-notebook-floor', showingHistory ? `查阅第 ${prior.floor} 楼` : currentFloor >= 0 ? `第 ${currentFloor} 楼` : '');
        const plain = node('desire-floor-text');
        plain.textContent = currentLabel;
        plain.hidden = Boolean(prior);
        for (const [key, label, pressed] of [
            ['prior', prior && `${prior.floor} 楼`, showingHistory],
            ['current', currentLabel, !showingHistory],
        ]) {
            const button = node('desire-floor-' + key);
            button.hidden = !prior;
            button.textContent = label || '';
            button.setAttribute('aria-pressed', String(pressed));
        }
    }

    function historicalView() {
        if (historical) return historical;
        const replay = affectBefore(context.state, prior.beforeTurn);
        replay.eventLog = replay.eventLog.filter(event => {
            const floor = liveTurnFloor(event.turnId, context.chat);
            return floor >= 0 && floor <= prior.floor;
        });
        const id = current.characterId;
        historical = replay.characters[id] ? buildPanelModel(replay, id).selected : {
            characterId: id, characterName: current.characterName,
            desires: [], impulses: [], intimateDrives: [], recentDesireEvents: [],
        };
        return historical;
    }

    function renderView() {
        const list = node('desire-list');
        if (!list) return;
        selected = showingHistory ? historicalView() : current;
        renderFloor();
        const focused = document.activeElement;
        const focusedKey = focused?.closest?.('[data-want-key]')?.dataset.wantKey;
        const focusedLink = focused?.dataset?.goalRef;
        const prefs = selected ? prefsFor(selected.characterId) : null;
        const sleeve = node('libido-card');
        sleeve.hidden = showingHistory;
        if (!showingHistory) renderLibido(current, prefs, goToGoal);
        const events = publicEvents(selected);
        const lastEvent = events.find((event) => event.desireChanges.some((c) => c.before !== c.after));
        const change = lastEvent?.desireChanges.find((c) => c.before !== c.after);
        showChangeLink(byId('es-wants-latest'), change && `${change.label} · ${change.fieldLabel}　${change.before} → ${change.after}`,
            lastEvent?.turnId, () => node('desire-history'), lastEvent?.eventId || lastEvent?.turnId);
        const toolbar = node('desire-page').querySelector('.es-state-heading');
        const help = node('desire-help');
        help.hidden = !selected;
        if (selected) {
            if (help.nextElementSibling !== toolbar) help.after(toolbar);
        } else {
            const empty = node('desire-empty');
            if (empty.previousElementSibling !== toolbar) empty.before(toolbar);
        }
        node('desire-history').hidden = !selected;
        if (!selected) {
            text('emotion-system-desire-overview', '');
            return;
        }
        const { desires, impulses, intimateDrives } = selected;
        const archived = desires.filter((goal) => ['satisfied', 'abandoned'].includes(goal.status)).length;
        text('emotion-system-desire-overview', `${selected.characterName} · ${impulses.length} 项即时欲求 · ${desires.length - archived} 项持续中的目标`);
        text('emotion-system-impulse-count', impulses.length > 1 ? impulses.length + ' 项' : '');
        const impulseList = node('impulse-list');
        impulseList.replaceChildren();
        for (const drive of impulses) {
            const signal = make('article', 'es-wants-signal');
            const card = driveCard(drive, prefs, goToGoal);
            const link = card.querySelector('.es-wants-link');
            signal.append(card);
            if (link) {
                link.textContent = '关联　' + drive.goalLabel;
                link.dataset.driveRef = drive.id;
                signal.append(link);
            }
            impulseList.append(signal);
        }
        if (!impulses.length) impulseList.append(make('p', 'es-wants-empty es-wants-no-impulse',
            showingHistory ? '本楼没有记录即时欲望。' : '当前没有记录即时欲望。'));

        const status = node('desire-filter');
        status.value = prefs.status;
        const domain = node('desire-domain');
        const available = Object.entries(DESIRE_LABELS.domain).filter(([id]) => desires.some((goal) => goal.domains.includes(id)));
        if (!available.some(([id]) => id === prefs.domain)) prefs.domain = 'all';
        domain.replaceChildren(...[['all', '全部领域'], ...available].map(([id, label]) => {
            const option = make('option', '', label);
            option.value = id;
            return option;
        }));
        domain.value = prefs.domain;
        domain.disabled = !available.length;
        syncFilterButtons(status);
        syncFilterButtons(domain);
        text('emotion-system-desire-filter-caption', [timeLabels[prefs.period],
            prefs.status !== 'ongoing' && status.selectedOptions[0]?.textContent,
            prefs.domain !== 'all' && domain.selectedOptions[0]?.textContent,
        ].filter(Boolean).join(' · '));
        const scoped = desires.filter((goal) => statusMatches(goal, prefs.status)
            && (prefs.domain === 'all' || goal.domains.includes(prefs.domain)));
        for (const button of node('desire-page').querySelectorAll('[data-desire-period]')) {
            const period = button.dataset.desirePeriod;
            button.setAttribute('aria-pressed', String(period === prefs.period));
            const count = period === 'all' ? scoped.length : scoped.filter((goal) => goal.horizon === period).length;
            let countLabel = button.querySelector('small');
            if (!countLabel) {
                countLabel = make('small');
                countLabel.setAttribute('aria-hidden', 'true');
                button.append(countLabel);
            }
            countLabel.textContent = String(count);
            button.title = `${period === 'all' ? '全部时程' : timeLabels[period]} · ${count} 项`;
            button.setAttribute('aria-label', button.title);
        }
        const visible = scoped.filter((goal) => prefs.period === 'all' || goal.horizon === prefs.period);
        const onlyLong = visible.length > 0 && visible.every(goal => goal.horizon === 'long');
        text('emotion-system-desire-goal-heading', onlyLong ? '长线目标' : '持续目标');
        text('emotion-system-desire-count', `${visible.length} / ${desires.length} 项`);
        list.replaceChildren();
        goalCards = new Map();
        for (const [period, label] of Object.entries(timeLabels)) {
            const rows = visible.filter((goal) => goal.horizon === period);
            if (!rows.length) continue;
            const group = make('section', 'es-wants-group is-' + period);
            if (!onlyLong) {
                const heading = make('h5', 'es-wants-group-title', label);
                heading.append(make('small', '', String(rows.length)));
                group.append(heading);
            }
            for (const goal of rows) {
                const card = goalCard(goal, prefs);
                group.append(card);
                goalCards.set(card.dataset.wantKey, card);
            }
            list.append(group);
        }
        if (!visible.length) {
            const empty = make('div', 'es-wants-empty', desires.length ? '当前筛选下没有目标。' : '尚无已记录的目标。');
            if (desires.length) empty.append(jumpLink('查看全部目标', () => {
                Object.assign(prefs, { period: 'all', status: 'all', domain: 'all' });
                renderView();
                status.nextElementSibling?.querySelector('[aria-pressed="true"]')?.focus();
            }));
            list.append(empty);
        }
        const intimacyGoals = desires.filter((goal) => goal.domains.includes('intimacy'));
        const intimateSection = node('intimacy-card');
        const attractions = intimateDrives.filter((drive) => drive.kind === 'attraction');
        intimateSection.hidden = !attractions.length && !intimacyGoals.length;
        intimateSection.open = prefs.open.has('intimacy');
        const counts = [attractions.length && attractions.length + ' 项吸引',
            intimacyGoals.length && intimacyGoals.length + ' 项目标'].filter(Boolean);
        text('emotion-system-intimacy-count', counts.join(' · '));
        const intimateList = node('intimacy-list');
        intimateList.replaceChildren(...attractions.map((drive) => driveCard(drive, prefs, goToGoal)));
        for (const goal of intimacyGoals) {
            intimateList.append(jumpLink(`${goal.statusLabel} · ${goal.label}`, () => goToGoal(goal.id), goal.id));
        }
        node('desire-history').open = prefs.open.has('history');
        node('desire-help').open = prefs.open.has('help');
        renderHistory(selected, events);
        if (focusedKey || focusedLink) {
            const card = [...node('desire-page').querySelectorAll('[data-want-key]')].find((row) => row.dataset.wantKey === focusedKey);
            const scope = card || (focused?.dataset?.driveRef ? node('impulse-list') : node('intimacy-list'));
            const link = focusedLink && [...scope.querySelectorAll('[data-goal-ref]')].find((button) =>
                button.dataset.goalRef === focusedLink && button.dataset.driveRef === focused?.dataset?.driveRef);
            (link || card?.querySelector('summary'))?.focus({ preventScroll: true });
        }
    }

    function bind() {
        const page = node('desire-page');
        if (!page) return;
        page.append(byId('es-wants-latest'), node('desire-history'));
        for (const [key, past] of [['prior', true], ['current', false]]) {
            node('desire-floor-' + key).addEventListener('click', () => {
                if (!prior || showingHistory === past) return;
                closeSecret();
                showingHistory = past;
                renderView();
            });
        }
        const legend = node('desire-legend');
        for (const [label, explanation] of Object.entries(explanatoryText)) {
            legend.append(make('dt', '', label), make('dd', '', explanation));
        }
        page.querySelectorAll('[data-desire-period]').forEach((button) => button.addEventListener('click', () => {
            if (!selected) return;
            prefsFor(selected.characterId).period = button.dataset.desirePeriod;
            renderView();
        }));
        for (const [id, field] of [['desire-filter', 'status'], ['desire-domain', 'domain']]) {
            node(id).addEventListener('change', (event) => {
                if (!selected) return;
                prefsFor(selected.characterId)[field] = event.target.value;
                renderView();
            });
        }
        for (const [id, key] of [['intimacy-card', 'intimacy'], ['desire-history', 'history'], ['desire-help', 'help']]) {
            node(id).addEventListener('toggle', (event) => {
                if (!selected) return;
                const prefs = prefsFor(selected.characterId);
                if (event.target.open) prefs.open.add(key);
                else prefs.open.delete(key);
            });
        }
    }

    return { render, bind, closeSecret, reset: () => {
        closeSecret(); floorKey = undefined; preferences.clear(); current = selected = historical = null;
        showingHistory = false; prior = historicalPreferences = null; context = {}; goalCards.clear();
    } };
}
