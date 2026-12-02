import { make } from './elements.js';

// The select remains the source of truth for the existing change handlers.
export function syncFilterButtons(select) {
    if (!select?.options) return;
    let group = select.nextElementSibling;
    if (!group?.classList.contains('es-tide-choices')) {
        group = make('div', 'es-tide-choices');
        group.setAttribute('role', 'group');
        group.setAttribute('aria-label', select.getAttribute('aria-label'));
        select.after(group);
        select.hidden = true;
        group.addEventListener('click', (event) => {
            const button = event.target.closest('button');
            if (!button || button.disabled || select.value === button.value) return;
            select.value = button.value;
            select.dispatchEvent(new Event('change', { bubbles: true }));
        });
    }
    const options = [...select.options];
    const buttons = [...group.children];
    if (options.length !== buttons.length || options.some((option, i) => buttons[i].value !== option.value)) {
        group.replaceChildren(...options.map(option => {
            const button = make('button');
            button.type = 'button';
            button.value = option.value;
            return button;
        }));
    }
    options.forEach((option, index) => {
        const button = group.children[index];
        button.textContent = option.textContent;
        button.disabled = select.disabled || option.disabled;
        button.setAttribute('aria-pressed', String(select.value === option.value));
    });
}

export function bindTidePreferences(panel) {
    if (!panel) return;
    for (const [id, attribute] of [['light', 'data-tide-light'], ['still', 'data-tide-still']]) {
        const button = panel.querySelector('[data-tide-toggle="' + id + '"]');
        if (!button) continue;
        const key = 'emotion-system:tide:' + id;
        let active = false;
        try { active = localStorage.getItem(key) === 'on'; } catch { /* Optional on private hosts. */ }
        const apply = () => {
            panel.toggleAttribute(attribute, active);
            button.setAttribute('aria-pressed', String(active));
        };
        apply();
        button.addEventListener('click', () => {
            active = !active;
            apply();
            try { localStorage.setItem(key, active ? 'on' : 'off'); } catch { /* The current panel still updates. */ }
        });
    }
}
