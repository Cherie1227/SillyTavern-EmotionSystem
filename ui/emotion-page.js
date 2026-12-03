import { createEmotionDeck } from './emotion-page.deck.js';
import { createHeartPage } from './heart-page.js';
import { syncFilterButtons } from './tide-controls.js';
import { EMOTION_BY_ID } from '../core/constants.js';
import { emotionWeight } from '../core/injection.js';
import { round } from '../core/state.js';
import { byId, make, showChangeLink, text } from './elements.js';

const VALENCES = { positive: '愉快', negative: '不愉快', mixed: '视情境' };
const AUXILIARY = ['es-aff-metrics', 'es-aff-history', 'emotion-system-character-profile-section'];

function cardKey(row, layer) {
    return JSON.stringify([layer, row.id || row.emotionId, row.rootId || '']);
}

function makeCard(row, layer, state) {
    const definition = EMOTION_BY_ID[row.id || row.emotionId];
    const valence = row.valence || definition?.valence;
    const causes = layer === 'immediate' ? [row] : [...(row.roots || [])];
    if (!causes.length && row.value > 0) causes.push(row);
    causes.sort((a, b) => b.value - a.value);
    const key = cardKey(row, layer);
    const card = make('details', 'es-aff-card');
    card.dataset.affKey = key;
    card.dataset.emotionId = row.id || row.emotionId;
    card.dataset.valence = valence || 'unknown';
    card.dataset.intensity = row.value >= 81 ? 'peak' : row.value > 60 ? 'strong' : row.value > 0 ? 'active' : 'inactive';
    card.open = state.expanded.has(key);
    const summary = make('summary');
    const header = make('span', 'es-aff-card-head');
    header.append(make('strong', '', row.label));
    if (row.aftershock) header.append(make('span', 'es-aff-aftershock', '余波'));
    header.append(make('span', 'es-aff-weight', emotionWeight(row.value)), make('b', 'es-aff-score', row.value));
    const chevron = make('i', 'es-aff-chevron');
    chevron.setAttribute('aria-hidden', 'true');
    header.append(chevron);
    const bar = make('span', 'es-aff-track');
    bar.setAttribute('aria-hidden', 'true');
    const fill = make('span');
    fill.style.width = `${Math.max(0, Math.min(100, row.value))}%`;
    bar.append(fill);
    summary.append(header, bar);
    const lead = causes.find((cause) => cause.cause)?.cause;
    if (lead) summary.append(make('span', 'es-aff-preview', lead));
    card.append(summary);
    const body = make('div', 'es-aff-card-body');
    const info = [VALENCES[valence], layer === 'immediate' ? '即时' : '长线', `强度 ${row.value} / 100`].filter(Boolean);
    body.append(make('div', 'es-aff-card-meta', info.join(' · ')));
    if (causes.length) {
        for (const cause of causes) {
            const record = make('div', 'es-aff-cause');
            record.append(make('p', '', cause.cause || '旧记录未保存起因说明。'));
            const notes = [];
            if (layer === 'persistent') notes.push(`起因强度 ${round(cause.value)}`);
            if (cause.unresolvedFloor > 0) notes.push(`未解决余留下限 ${round(cause.unresolvedFloor)}`);
            if (cause.aftershock) notes.push('余波');
            if (notes.length) record.append(make('small', '', notes.join(' · ')));
            body.append(record);
        }
    } else if (definition?.appraisal) {
        body.append(make('p', '', definition.appraisal));
    }
    card.append(body);
    return card;
}

export function createEmotionPage() {
    const byCharacter = new Map();
    let current = null;
    let renderDeck, heartPage, padFigure;
    let state = null;
    const page = () => byId('emotion-system-panel-page');

    function rememberOpenCards() {
        for (const card of page()?.querySelectorAll('[data-aff-key]') || []) {
            if (card.open) state.expanded.add(card.dataset.affKey);
            else state.expanded.delete(card.dataset.affKey);
        }
    }

    function renderRows() {
        if (!state || !current) return;
        const active = byId('emotion-system-emotion-filter');
        if (active) {
            active.value = state.range;
            active.disabled = state.layer === 'immediate';
            syncFilterButtons(active);
        }
        for (const button of page()?.querySelectorAll('[data-aff-layer]') || []) {
            button.setAttribute('aria-pressed', String(button.dataset.affLayer === state.layer));
        }
        for (const button of page()?.querySelectorAll('[data-aff-valence]') || []) {
            button.setAttribute('aria-pressed', String(button.dataset.affValence === state.valence));
        }
        const matches = (row) => state.valence === 'all'
            || (row.valence || EMOTION_BY_ID[row.emotionId]?.valence) === state.valence;
        const immediate = state.layer === 'persistent' ? [] : current.immediateEmotions.filter(matches);
        const persistent = state.layer === 'immediate' ? [] : current.emotions.filter((row) => matches(row) && (row.value > 0 || state.range === 'all'));
        const total = immediate.length + persistent.length;
        text('emotion-system-emotion-count', `${total} 条`);
        text('es-aff-immediate-count', `${immediate.length} 条`);
        text('es-aff-persistent-count', `${persistent.length} 项`);
        byId('emotion-system-immediate-card').hidden = !immediate.length;
        byId('es-aff-persistent-card').hidden = !persistent.length;
        byId('emotion-system-immediate-list').replaceChildren(...immediate.map((row) => makeCard(row, 'immediate', state)));
        byId('emotion-system-emotion-list').replaceChildren(...persistent.map((row) => makeCard(row, 'persistent', state)));
        const empty = byId('es-aff-empty');
        empty.hidden = total > 0;
        empty.textContent = state.valence !== 'all' ? '没有符合此筛选的情绪记录。'
            : state.layer === 'immediate' ? '尚无即时情绪记录。'
            : state.layer === 'persistent' ? '当前没有已激活的长线情绪。' : '尚无已激活的情绪记录。';
    }

    function render(selected, context = {}) {
        if (!page() || !byId('es-aff-empty')) return;
        const focusedKey = current && current.characterId === selected?.characterId
            ? document.activeElement?.closest?.('summary')?.parentElement?.dataset.affKey : '';
        if (state) {
            rememberOpenCards();
            for (const id of AUXILIARY) {
                if (byId(id).open) state.sections.add(id);
                else state.sections.delete(id);
            }
        }
        current = selected;
        if (padFigure) padFigure.hidden = !selected;
        heartPage?.render(selected,context);
        const event = current?.recentEvents?.find((entry) => entry.changes.some((c) => c.before !== c.after));
        const change = event?.changes.find((c) => c.before !== c.after);
        const level = change?.type?.startsWith('immediate') ? '即时' : '长线起因';
        const reading = change?.after === null ? '即时读数已结束' : change?.after;
        showChangeLink(byId('es-aff-latest'), change && `${level} · ${change.label}　${change.before} → ${reading}`,
            event?.turnId, () => byId('es-aff-history'), event?.eventId || event?.turnId);
        if (!current) {
            state = null;
            renderDeck?.(null,context);
            for (const id of ['emotion-system-immediate-list', 'emotion-system-emotion-list']) {
                byId(id)?.replaceChildren();
            }
            return;
        }
        if (!byCharacter.has(current.characterId)) {
            byCharacter.set(current.characterId, { layer: 'all', valence: 'all', range: 'active', floors:new Map(), front:'', expanded: new Set(), sections: new Set() });
        }
        state = byCharacter.get(current.characterId);
        if (!page().hidden) renderDeck?.(selected, context, state);
        renderRows();
        for (const id of AUXILIARY) byId(id).open = state.sections.has(id);
        if (focusedKey && !page().hidden) {
            const focused = [...page().querySelectorAll('[data-aff-key]')].find((card) => card.dataset.affKey === focusedKey);
            focused?.querySelector('summary')?.focus({ preventScroll: true });
        }
    }

    function bind() {
        const content = byId('emotion-system-character-content');
        const pad = byId('emotion-system-pad-list')?.closest('section');
        const metrics = byId('es-aff-metrics');
        if (content && pad && metrics && !renderDeck) {
            const padHeader = pad.querySelector('h4');
            if (padHeader) padHeader.textContent = '情绪底色 · PAD';
            pad.classList.add('es-notes-pad');
            const art=make('img','es-notes-tuning-fork');
            art.alt='';art.src=new URL('./art/tuning-fork.webp',import.meta.url).href;
            pad.append(art);
            const deck=make('section','es-notes-deck');
            deck.setAttribute('aria-label','情绪变化');deck.hidden=true;
            padFigure = pad;
            pad.hidden = true;
            page().prepend(pad);
            content.prepend(deck);
            const loadSummary=metrics.querySelector('summary');
            if(loadSummary) loadSummary.textContent='压力与精力';
            const loadHeading=byId('emotion-system-load-list')?.previousElementSibling;
            if(loadHeading)loadHeading.hidden=true;
            const historyHost=make('div','es-notes-pulse-section');metrics.after(historyHost);
            renderDeck=createEmotionDeck(deck);
            heartPage=createHeartPage(historyHost);
        }
        for (const button of page()?.querySelectorAll('[data-aff-layer], [data-aff-valence]') || []) {
            button.addEventListener('click', () => {
                if (!state) return;
                rememberOpenCards();
                if (button.dataset.affLayer) state.layer = button.dataset.affLayer;
                if (button.dataset.affValence) state.valence = button.dataset.affValence;
                renderRows();
            });
        }
        byId('emotion-system-emotion-filter')?.addEventListener('change', (event) => {
            if (!state) return;
            rememberOpenCards();
            state.range = event.target.value;
            renderRows();
        });
    }

    return { bind, render, reset() { current = state = null; byCharacter.clear(); heartPage?.reset(); } };
}
