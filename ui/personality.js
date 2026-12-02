import { getPersonalityView } from '../core/personality.js';
import { byId, make } from './elements.js';

const el = (name) => byId('emotion-system-personality-' + name);
const score = (value) => Number.isFinite(value) ? String(Math.round(value * 10) / 10) : '未知';
const routeNames = { long_term: '长期经历', shock: '重大事件后续', practice: '主动练习' };
const sourceNames = { personality: '性格设定', description: '角色描述', scenario: '场景设定', mes_example: '示例对白', profile: '人物档案', manual: '手动档案', world: '世界书' };
const changeText = (row) => `${score(row.before)} → ${score(row.after)}`;

function scopeName(row) {
    const scope = row.scopeKey || ({ shared: '共用', user: '对玩家', others: '对外', specific: '特定对象' }[row.audience]) || '一般倾向';
    return row.target && row.target !== row.scopeKey ? `${scope} · ${row.target}` : scope;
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
        block.append(line);
    }
    return block;
}

function hasEvidence(facet) {
    return Number.isFinite(facet.baseline) || facet.observations.length || facet.baselines.length;
}

function facetDetails(facet, expanded, otherFacet, otherLabel) {
    const details = make('details', 'es-persona-facet');
    details.dataset.facetId = facet.id;
    details.open = expanded;
    const summary = make('summary');
    const value = Number.isFinite(facet.current)
        ? (facet.offset ? `${score(facet.baseline)} → ${score(facet.current)}` : score(facet.current))
        : facet.baselines.length ? '有设定依据' : facet.observations.length ? '已有观察' : '未知';
    summary.append(make('strong', '', facet.label), make('span', 'es-persona-facet-score', value));
    details.append(summary);
    if (otherFacet) {
        const comparison = make('dl', 'es-persona-pair');
        comparison.append(make('dt', '', '当前视图'), make('dd', '', score(facet.current)),
            make('dt', '', otherLabel), make('dd', '', score(otherFacet.current)));
        details.append(comparison);
    }
    const audience = { shared: '共用基线', user: '玩家侧基线', others: '对外基线' }[facet.baselineAudience];
    const source = { card: '角色档案', story: '正文中的持续表现', unknown: '尚无一般倾向的依据' }[facet.baselineSource];
    details.append(make('p', 'emotion-system-card-note', Number.isFinite(facet.baseline)
        ? `初始 ${score(facet.baseline)} · 当前 ${score(facet.current)} · ${[source, audience].filter(Boolean).join(' · ')}` : '这个侧面尚无可显示的基线。'));
    if (facet.baselines.length) details.append(evidenceBlock('档案依据', facet.baselines,
        (row) => [sourceNames[row.source] || row.source || '人物档案', scopeName(row)].join(' · ')));
    if (facet.changes.length) details.append(evidenceBlock('已生效的偏移', facet.changes,
        (row) => [floorName(row.turnId), scopeName(row), routeNames[row.route] || '人格变化', changeText(row)].filter(Boolean).join(' · ')));
    if (facet.observations.length) details.append(evidenceBlock('剧情观察', facet.observations,
        (row) => [floorName(row.turnId), scopeName(row), row.context || row.scene].filter(Boolean).join(' · ')));
    return details;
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
    let selectedId = '';
    let domainId = '';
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
            ? '两侧有依据的侧面相同时，菱形标出另一侧的均值。点击维度可逐项对照。'
            : '点击维度查看侧面及原文。维度均值仅统计有依据的侧面。';
        function comparisonValue(id) {
            if (!other) return null;
            const comparable = view.facets.filter((f) => f.domain === id).every((f) =>
                Number.isFinite(f.current) === Number.isFinite(otherFacets.get(f.id)?.current));
            return comparable ? other.domains.find((d) => d.id === id)?.current : null;
        }
        const known = view.facets.filter((facet) => facet.domain !== 'D' && Number.isFinite(facet.current)).length;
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
        el('caption').textContent = `${character.characterName} · ${lens === 'user' ? userLabel : '对外'} · ${known} / ${view.domains.reduce((total, row) => total + row.total, 0)} 项侧面有一般倾向依据`;
        const active = view.domains.find((item) => item.id === domainId)
            || view.domains.find((item) => item.known) || view.domains[0];
        if (!active) return;
        domainId = active.id;
        const chart = el('chart');
        chart.replaceChildren(...view.domains.map((domain) => chartRow(domain, domain === active, (id) => {
            domainId = id;
            render();
            el('domain-title').focus({ preventScroll: true });
            el('domain-title').scrollIntoView({ block: 'nearest' });
        }, comparisonValue(domain.id), otherLabel)));
        el('domain-title').textContent = `${active.label} · 人格侧面`;
        const open = new Set(sameCharacter ? [...el('body').querySelectorAll('details[open][data-facet-id]')].map((node) => node.dataset.facetId) : []);
        const details = (facet) => facetDetails(facet, open.has(facet.id), otherFacets.get(facet.id), otherLabel);
        el('facets').replaceChildren(...view.facets.filter((facet) => facet.domain === active.id).map(details));
        const dark = view.facets.filter((facet) => facet.domain === 'D' && hasEvidence(facet));
        el('dark').hidden = !dark.length;
        el('dark-list').replaceChildren(...dark.map(details));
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
        generation++;
        lens = 'others';
        selectedId = '';
        domainId = '';
        notices.clear();
        if (el('compare')) el('compare').checked = false;
        pending.clear();
        for (const id of ['status', 'character', 'chart', 'facets', 'dark-list', 'domain-title', 'caption']) {
            el(id)?.replaceChildren();
        }
        if (el('body')) el('body').hidden = true;
        if (el('dark')) el('dark').open = false;
    }

    function bind() {
        el('character')?.addEventListener('change', (event) => {
            selectedId = event.target.value;
            selectCharacter(selectedId);
            domainId = '';
            el('facets').replaceChildren();
            el('dark').open = false;
            el('dark-list').replaceChildren();
            render();
        });
        el('lenses')?.querySelectorAll('[data-personality-lens]').forEach((button) => {
            button.addEventListener('click', () => {
                lens = button.dataset.personalityLens;
                el('dark').open = false;
                render();
            });
        });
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
