import { EMOTION_BY_ID } from '../core/constants.js';
import { DESIRE_LABELS } from '../core/desire.js';
import { getPersonalityView } from '../core/personality.js';
import { getRelationshipView } from '../core/relationship.js';
import { byId, make } from './elements.js';

const id = suffix => byId('es-tide-bottle-' + suffix);
const numeric = n => typeof n === 'number' && Number.isFinite(n);
const display = n => numeric(n) ? String(Math.round(n * 100) / 100) : String(n ?? '');
const signed = n => (n > 0 ? '+' : '') + display(n);
const scale = (a, b) => [display(a), display(b)].filter(Boolean).join(' → ');
const types = { emotion:'起因强度', release:'起因缓解', decay:'起因衰减', immediate:'即时', 'immediate-decay':'即时衰减', 'immediate-expired':'即时情绪结束' };

export function recentBottleChanges(state, characterId, playerKey) {
    const character = state?.characters?.[characterId];
    if (!character) return [];
    const groups = new Map();
    const ownership = new Map((state.personalityTimeline || []).map(r => [r.turnId, r.playerKey]));
    function add(turnId, kind, title, value, cause = '') {
        if (!turnId || turnId.startsWith('deleted-') || !title) return;
        const owner = ownership.get(turnId);
        if (owner && playerKey && owner !== playerKey) return;
        if (!groups.has(turnId)) groups.set(turnId, {turnId, floor: /^m(\d+)-s/.exec(turnId)?.[1], entries: []});
        const entries = groups.get(turnId).entries;
        if (!entries.some(e => e.kind === kind && e.title === title && e.value === value && e.cause === cause)) {
            entries.push({kind, title, value, cause});
        }
    }
    for (const e of state.eventLog || []) {
        if (e.characterId !== characterId) continue;
        for (const c of e.changes || []) {
            const name = c.label || EMOTION_BY_ID[c.emotionId]?.label;
            if (name) add(e.turnId, '情绪', [name,types[c.type]].filter(Boolean).join(' · '),
                c.after === null ? '结束' : scale(c.before,c.after), c.cause);
        }
        for (const c of e.desireChanges || []) {
            const label = c.label || character.desires?.[c.desireId]?.label;
            const field = DESIRE_LABELS.field[c.field] || '';
            const d = v => c.field === 'status' ? DESIRE_LABELS.status[v] || v : v;
            add(e.turnId,'欲望',[label,field].filter(Boolean).join(' · '),scale(d(c.before),d(c.after)),c.cause);
        }
        for (const [label,delta] of [['压力',e.stressDelta],['疲惫',e.fatigueDelta],['愉悦度',e.padDelta?.P],
            ['唤醒度',e.padDelta?.A],['掌控感',e.padDelta?.D]]) {
            if (numeric(delta) && delta !== 0) add(e.turnId, '状态', label, signed(delta));
        }
        if (!e.changes?.length) {
            for (const emotionId of [...(e.emotionIds || []),...(e.releaseIds || [])]) {
                const label = EMOTION_BY_ID[emotionId]?.label;
                if (label) add(e.turnId, '情绪',label,'已更新');
            }
        }
        if (!e.desireChanges?.length) for (const key of e.desireIds || []) {
            const label = character.desires?.[key]?.label;
            if (label) add(e.turnId,'欲望',label,'已更新');
        }
    }
    if (character.relationship && playerKey) {
        const rel = getRelationshipView(character.relationship, playerKey);
        for (const c of rel.changes) {
            const value = scale(c.before ?? c.beforeRaw, c.after ?? c.afterRaw) || ({1:'升高','-1':'降低'})[c.direction];
            add(c.turnId,'关系',[c.label,c.scope].filter(Boolean).join(' · '),value || '已更新',c.reason || c.quote);
        }
    }
    if (character.personality) {
        const model = {...character.personality, playerKey: playerKey || ''};
        for (const lens of ['others','user']) for (const f of getPersonalityView(model,lens).facets) {
            const changes = [...(f.changes || []),...(f.local || []).flatMap(o => o.changes || [])];
            for (const c of changes) {
                const scope = [({user:'对玩家',others:'对外'})[c.audience], c.scopeKey].filter(Boolean).join(' · ');
                add(c.turnId,'人格',[f.label,scope].filter(Boolean).join(' · '),scale(c.before,c.after),c.reason || c.quote);
            }
        }
    }
    return [...groups.values()].reverse().sort((a,b) => Number(b.floor ?? -1) - Number(a.floor ?? -1)).slice(0,8);
}

export function createTideBottle(readSelection) {
    let key = '', signature = '', open = false;
    function close(returnFocus = true) {
        if (!open) return;
        open = false;
        const sheet = id('sheet');
        if (sheet.open && typeof sheet.close === 'function') sheet.close();
        else sheet.removeAttribute('open');
        id('open')?.setAttribute('aria-expanded','false');
        if (returnFocus) id('open')?.focus({preventScroll:true});
    }
    function refresh() {
        if (!open) return;
        const {state,characterId,characterName,playerKey} = readSelection();
        const identity = JSON.stringify([characterId,playerKey]);
        if (key && key !== identity) return close(false);
        key = identity;
        const groups = recentBottleChanges(state,characterId,playerKey);
        const next = JSON.stringify([characterName,groups]);
        if (next === signature) return;
        signature = next;
        id('title').textContent = characterName ? characterName + '的最近变化' : '最近变化';
        const body = id('body');
        body.replaceChildren();
        if (!groups.length) {
            body.append(make('p','es-bottle-empty',characterId ? '这个角色还没有可显示的变化记录。' : '当前聊天还没有角色记录。'));
            return;
        }
        for (const group of groups) {
            const section = make('section','es-bottle-group');
            section.append(make('h4','es-bottle-floor',group.floor === undefined ? '已记录' : '第 ' + group.floor + ' 楼'));
            const sources = new Map();
            for (const entry of group.entries) {
                if (!sources.has(entry.cause)) sources.set(entry.cause, []);
                sources.get(entry.cause).push(entry);
            }
            for (const [cause,entries] of sources) {
                const block = make('div','es-bottle-entry');
                const list = make('ul','es-bottle-list');
                for (const e of entries) {
                    const line = make('li','es-bottle-line');
                    line.append(make('span','es-bottle-kind',e.kind),make('strong','es-bottle-name',e.title));
                    if (e.value) line.append(make('span','es-bottle-value',e.value));
                    list.append(line);
                }
                block.append(list);
                if (cause) block.append(make('p','es-bottle-cause',cause));
                section.append(block);
            }
            body.append(section);
        }
    }
    function show() {
        if (open) return;
        key = signature = '';
        open = true;
        refresh();
        const sheet = id('sheet');
        if (typeof sheet.showModal === 'function') sheet.showModal();
        else sheet.setAttribute('open','');
        id('open').setAttribute('aria-expanded','true');
        id('back').focus({preventScroll:true});
        id('body').scrollTop = 0;
    }
    function bind() {
        const sheet = id('sheet');
        if (!sheet || !id('open')) return;
        id('open').addEventListener('click',show);
        id('back').addEventListener('click',() => close());
        sheet.addEventListener('cancel',e => {e.preventDefault();close();});
        sheet.addEventListener('keydown', e => {
            if (e.key === 'Escape') {e.preventDefault();e.stopPropagation();close();}
        });
        sheet.addEventListener('click',e => {
            if (e.target !== sheet) return;
            const rect = sheet.getBoundingClientRect();
            if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) close();
        });
    }
    return {bind, close, refresh};
}
