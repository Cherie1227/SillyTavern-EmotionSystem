import { PERSONALITY_GROUPS } from '../core/personality-catalog.js';
import { make } from './elements.js';

const groupTabs = { all: '全库', A: '基础性格', B: '阴暗倾向', C: '长期价值', D: '关系惯常', E: '情境判断', F: '情绪过程', G: '表达调节' };
const key = text => text.trim().toLocaleLowerCase();
const numeric = value => Number.isFinite(value) ? Math.round(value * 10) / 10 : null;

function button(label, className = '') {
    const element = make('button', className, label);
    element.type = 'button';
    return element;
}

function readout(facet, valueText) {
    const text = valueText(facet.current, facet.direction, facet.trend);
    const node = make('span', 'es-index-reading', text);
    const score = numeric(facet.current);
    if (score !== null) {
        const track = make('i', 'es-index-rail');
        track.setAttribute('aria-hidden', 'true');
        track.style.setProperty('--score', score + '%');
        node.append(track);
    }
    return node;
}

export function bindPersonaDialog(dialog) {
    dialog.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            event.stopPropagation();
            event.preventDefault();
            dialog.close();
        }
    });
    dialog.addEventListener('click', event => {
        if (event.target !== dialog) return;
        const box = dialog.getBoundingClientRect();
        if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close();
    });
}

// Read both projections of the same character. UI filters select records and never write a model score.
export function createPersonaIndex(host, facetDetails, valueText) {
    const catalogue = make('details', 'es-index-book');
    catalogue.open = true;
    const head = make('summary', 'es-index-head');
    head.append(make('h4', '', '全部人格字段'));
    const total = make('span');
    head.append(total);
    const search = make('input', 'es-index-search');
    search.type = 'search';
    search.placeholder = '搜索字段、分组或编号';
    search.setAttribute('aria-label', search.placeholder);
    const nav = make('nav', 'es-index-tabs');
    nav.setAttribute('aria-label', '人格字段分组');
    const modes = make('div', 'es-index-modes');
    const count = make('span', 'es-index-count');
    count.setAttribute('role', 'status');
    modes.append(count);
    const list = make('div', 'es-index-list');
    const dialog = make('dialog', 'es-index-dialog');
    dialog.setAttribute('aria-labelledby', 'es-index-card-title');
    const dialogHead = make('header', 'es-index-dialog-head');
    const keys = make('small', 'es-index-ident');
    const title = make('h4');
    title.id = 'es-index-card-title';
    const close = button('×');
    close.setAttribute('aria-label', '关闭字段卡');
    close.onclick = () => dialog.close();
    dialogHead.append(keys, close);
    const detail = make('div', 'es-index-detail');
    const pager = make('nav', 'es-index-pager');
    const previous = button('← 上一项'), next = button('下一项 →');
    pager.append(previous, next);
    dialog.append(dialogHead, title, detail, pager);
    bindPersonaDialog(dialog);
    catalogue.append(head, search, nav, modes, list);
    host.append(catalogue, dialog);

    let state, group = 'A', mode = 'all', matches = [], activeId = '';
    for (const [id, label] of Object.entries(groupTabs)) {
        const tab = button(label);
        tab.dataset.personaGroup = id;
        tab.dataset.group = id;
        tab.setAttribute('aria-label', PERSONALITY_GROUPS[id] || label);
        tab.onclick = () => { group = id; search.value = ''; show(); };
        nav.append(tab);
    }
    for (const [id, label] of [['all', '全部'], ['known', '有读数'], ['unknown', '未知']]) {
        const tab = button(label);
        tab.dataset.personaFilter = id;
        tab.onclick = () => { mode = id; show(); };
        modes.append(tab);
    }
    search.addEventListener('input', () => show());

    function showCard(id) {
        const facet = state.userView.facets.find(f => f.id === id);
        if (!facet) return;
        activeId = id;
        const other = state.outside.get(id);
        keys.textContent = PERSONALITY_GROUPS[facet.group] + ' / ' + facet.code;
        title.textContent = facet.label;
        dialog.dataset.group = facet.group;
        dialog.dataset.domain = facet.domain || '';
        const pair = make('div','es-index-dual');
        for (const [label, row] of [[state.userLabel, facet], ['对外',other]]) {
            const cell = make('div');
            cell.append(make('small', '', label), readout(row, valueText));
            pair.append(cell);
        }
        const record = facetDetails(facet, true, other, state.userLabel, '对外', state.player);
        const summary = record.querySelector('summary');
        summary.remove();
        // Use the same authoritative source, baseline, local-condition and drift renderer as the six-domain fold.
        detail.replaceChildren(make('p','es-index-definition',facet.meaning), pair);
        const more = make('details', 'es-index-source');
        more.append(make('summary', '', '读数、依据与更新规则'));
        for (const child of [...record.children]) {
            if (!child.classList.contains('emotion-system-card-note')) more.append(child);
        }
        detail.append(more);
        const position = matches.findIndex(f => f.id === id);
        previous.disabled = position <= 0;
        next.disabled = position < 0 || position + 1 >= matches.length;
        if (!dialog.open) dialog.showModal();
        dialog.scrollTop = 0;
    }
    function step(delta) {
        const target = matches[matches.findIndex(f => f.id === activeId) + delta];
        if (target) showCard(target.id);
    }
    dialog.addEventListener('close', () => {
        if (!host.getClientRects().length || !activeId) return;
        list.querySelector('[data-field-id="' + activeId + '"]')?.focus({preventScroll:true});
    });
    previous.onclick = () => step(-1);
    next.onclick = () => step(1);
    function show() {
        if (!state) return;
        const query = key(search.value), all = query ? 'all' : group;
        for (const tab of nav.children) tab.setAttribute('aria-pressed', String(tab.dataset.personaGroup === all));
        for (const tab of modes.querySelectorAll('button')) tab.setAttribute('aria-pressed', String(tab.dataset.personaFilter === mode));
        matches = state.userView.facets.filter(f => {
            if (all !== 'all' && f.group !== all) return false;
            if (mode !== 'all') {
                const known = [f, state.outside.get(f.id)].some(side => valueText(side.current, side.direction, side.trend) !== '未知');
                if (known !== (mode === 'known')) return false;
            }
            return !query || [f.label, f.id, f.code, PERSONALITY_GROUPS[f.group], groupTabs[f.group]].some(label => key(label).includes(query));
        });
        count.textContent = matches.length + ' 项';
        total.textContent = String(state.userView.facets.length);
        const closed = new Set([...list.querySelectorAll('.es-index-group:not([open])')].map(section => section.dataset.group));
        const groups = [];
        for (const [id, label] of Object.entries(PERSONALITY_GROUPS)) {
            const members = matches.filter(f => f.group === id);
            if (!members.length) continue;
            const section = make('details', 'es-index-group');
            section.open = Boolean(query) || !closed.has(id);
            section.dataset.group = id;
            const heading = make('summary');
            heading.append(make('i', '', id), document.createTextNode(label), make('small', '', String(members.length)));
            const columns = make('div', 'es-index-cols');
            columns.append(make('span', '', '字段'), make('span','',state.userLabel), make('span','','对外'));
            section.append(heading,columns);
            for (const f of members) {
                const entry = button('', 'es-index-field');
                entry.dataset.domain = f.domain || '';
                entry.dataset.fieldId = f.id;
                entry.setAttribute('aria-haspopup','dialog');
                const name = make('span','es-index-name');
                name.append(make('small','',f.code), document.createTextNode(f.label));
                entry.append(name, readout(f,valueText), readout(state.outside.get(f.id),valueText));
                entry.onclick = () => showCard(f.id);
                section.append(entry);
            }
            groups.push(section);
        }
        list.replaceChildren(...(groups.length ? groups : [make('p', 'es-record-empty', '没有匹配的字段。')]));
    }
    function reset() {
        if (dialog.open) dialog.close();
        catalogue.open = true;
        state = undefined;
        activeId = '';
        search.value = '';
        group = 'A';
        mode = 'all';
        list.replaceChildren();
        detail.replaceChildren();
    }
    return { reset, update(userView, othersView, player, sameSelection) {
        if (!sameSelection) reset();
        const focusedField = document.activeElement?.closest('.es-index-field')?.dataset.fieldId;
        state = {userView, outside:new Map(othersView.facets.map(f => [f.id,f])), player, userLabel:'对' + (player?.name || '你')};
        show();
        if (dialog.open && activeId) showCard(activeId);
        if (focusedField) list.querySelector('[data-field-id="' + focusedField + '"]')?.focus({preventScroll:true});
    }};
}
