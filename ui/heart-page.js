import { createHeartReader } from '../core/heartbeat.js';
import { byId, make } from './elements.js';

export function createHeartPage() {
    const top = byId('es-notebook-heart');
    if (!top) return null;

    const reader = createHeartReader();
    top.classList.add('es-notes-heart');
    top.setAttribute('role', 'img');
    const symbol = make('span', 'es-notes-heart-symbol', '♥');
    symbol.setAttribute('aria-hidden', 'true');
    const value = make('span', 'es-notes-heart-value');
    top.replaceChildren(symbol, value);

    function show(actor, bpm) {
        top.hidden = !actor;
        value.textContent = bpm == null ? '' : String(bpm);
        if (!actor) {
            top.removeAttribute('aria-label');
            top.style.removeProperty('--es-pulse-period');
            return;
        }
        top.setAttribute('aria-label', actor + '的心跳' + (bpm == null ? '' : ' ' + bpm));
        top.style.setProperty('--es-pulse-period', (60 / (bpm || 72)) + 's');
    }

    return {
        render(selected, context = {}) {
            const actor = Object.hasOwn(context, 'headerActorName') ? context.headerActorName : selected?.characterName;
            if (!actor) return show();
            const names = Object.values(context.state?.characters || {}).map(character => character.characterName);
            if (context.playerName) names.push(context.playerName);
            const { reading } = reader.read(context.chat, actor, names, context.preprocessRules);
            show(actor, reading?.bpm);
        },
        reset() {
            reader.reset();
            show();
        },
    };
}
