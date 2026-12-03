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
    bindPanelTypography(panel);
    for (const [id, attribute] of [['light', 'data-tide-light'], ['still', 'data-tide-still']]) {
        const button = panel.querySelector('[data-tide-toggle="' + id + '"]');
        if (!button) continue;
        const key = 'emotion-system:tide:' + id;
        let active = id === 'light';
        try {
            const saved = localStorage.getItem(key);
            if (saved !== null) active = saved === 'on';
        } catch { /* Optional on private hosts. */ }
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

function bindPanelTypography(panel) {
    const picker = panel.querySelector('.es-type-picker');
    if (!picker) return;
    const buttons = [...picker.querySelectorAll('[data-tide-font]')];
    const custom = picker.querySelector('[data-tide-family]');
    const slider = picker.querySelector('input[type="range"]');
    const key = 'emotion-system:tide:typography';
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(key)) || {}; } catch { /* Local preferences are optional. */ }
    let family = buttons.some(b => b.dataset.tideFont === saved.family) ? saved.family : 'editorial';
    const savedSize = Number(saved.size);
    slider.value = Number.isInteger(savedSize) && savedSize >= 12 && savedSize <= 20 ? String(savedSize) : '14';
    custom.value = typeof saved.custom === 'string' ? saved.custom.slice(0, 80) : '';
    function apply(save) {
        panel.dataset.tideFont = family;
        panel.style.setProperty('--es-type-size', slider.value + 'px');
        const name = custom.value.trim();
        if (name) panel.style.setProperty('--es-custom-font', '"' + name.replace(/["\\]/g, '\\$&') + '"');
        else panel.style.removeProperty('--es-custom-font');
        for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.tideFont === family));
        custom.parentElement.hidden = family !== 'custom';
        picker.querySelector('output').value = slider.value + ' px';
        if (!save) return;
        try { localStorage.setItem(key, JSON.stringify({ family, size: Number(slider.value), custom: custom.value })); } catch { /* Changes still apply to this panel. */ }
    }
    for (const b of buttons) b.addEventListener('click', () => {
        family = b.dataset.tideFont;
        apply(true);
        if (family === 'custom') custom.focus();
    });
    slider.addEventListener('input', () => apply(true));
    custom.addEventListener('input', () => apply(true));
    picker.querySelector('.es-type-reset').addEventListener('click', () => {
        family = 'editorial'; slider.value = '14'; custom.value = ''; apply(true);
    });
    panel.addEventListener('pointerdown', e => { if (!picker.contains(e.target)) picker.open = false; });
    picker.addEventListener('keydown', e => {
        if (e.key !== 'Escape' || !picker.open) return;
        e.preventDefault(); e.stopPropagation(); picker.open = false; picker.querySelector('summary').focus();
    });
    apply(false);
}
