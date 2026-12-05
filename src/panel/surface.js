const PANEL_TITLE = '情绪系统面板';

function createButton(doc, text, className) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = text;
    return button;
}

export function mountPanelSurface(content, settingsHost) {
    const doc = content.ownerDocument;
    const label = doc.createElement('label');
    label.className = 'checkbox_label';
    const toggle = doc.createElement('input');
    toggle.type = 'checkbox';
    toggle.id = 'emov2_enabled';
    const caption = doc.createElement('span');
    caption.textContent = '情绪系统';
    label.append(toggle, caption);
    settingsHost.appendChild(label);

    const dialog = doc.createElement('dialog');
    if (!doc.body || typeof dialog.showModal !== 'function') return;

    dialog.className = 'emov2-dialog';
    dialog.setAttribute('aria-label', PANEL_TITLE);

    const header = doc.createElement('header');
    header.className = 'emov2-dialog-header';
    const title = doc.createElement('h2');
    title.textContent = PANEL_TITLE;
    const close = createButton(doc, '关闭', 'menu_button emov2-dialog-close');
    close.autofocus = true;
    header.append(title, close);

    const body = doc.createElement('div');
    body.className = 'emov2-dialog-body';
    body.appendChild(content);
    dialog.append(header, body);
    doc.body.appendChild(dialog);

    let focusReturn;
    function open(opener) {
        if (dialog.open) return;
        focusReturn = opener;
        dialog.showModal();
    }
    close.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
        if (focusReturn?.isConnected) focusReturn.focus();
    });

    function installWandEntry() {
        const menu = doc.getElementById('extensionsMenu');
        if (!menu) return false;
        if (menu.querySelector('.emov2-wand-entry')) return true;

        const entry = doc.createElement('div');
        entry.className = 'extension_container emov2-wand-entry';
        const button = createButton(doc, PANEL_TITLE, 'list-group-item emov2-wand-button');
        button.setAttribute('aria-haspopup', 'dialog');
        button.addEventListener('click', () => {
            const wand = doc.getElementById('extensionsMenuButton');
            if (wand && wand.tabIndex < 0 && !wand.hasAttribute('tabindex')) wand.tabIndex = -1;
            open(wand ?? button);
        });
        entry.appendChild(button);
        menu.appendChild(entry);
        return true;
    }

    if (!installWandEntry() && typeof MutationObserver === 'function') {
        const observer = new MutationObserver(() => {
            if (installWandEntry()) observer.disconnect();
        });
        observer.observe(doc.body, { childList: true });
    }
}

export function bindPanelViews(content) {
    const tabs = content.querySelector('#emov2_tabs');
    const buttons = [
        content.querySelector('#emov2_tab_roles'),
        content.querySelector('#emov2_tab_result'),
        content.querySelector('#emov2_tab_settings'),
    ];
    const views = [
        content.querySelector('#emov2_view_roles'),
        content.querySelector('#emov2_view_result'),
        content.querySelector('#emov2_view_settings'),
    ];
    if (!tabs || buttons.some(button => !button) || views.some(view => !view)) return {};

    function select(index, moveFocus = false) {
        for (const [position, button] of buttons.entries()) {
            const selected = position === index;
            button.setAttribute('aria-selected', String(selected));
            button.tabIndex = selected ? 0 : -1;
            views[position].hidden = !selected;
        }
        const scrollArea = content.closest?.('.emov2-dialog-body');
        if (scrollArea) scrollArea.scrollTop = 0;
        if (moveFocus && content.closest?.('.emov2-dialog')?.open) buttons[index].focus({ preventScroll: true });
    }
    for (const [index, button] of buttons.entries()) {
        button.addEventListener('click', () => select(index));
        button.addEventListener('keydown', event => {
            const count = buttons.length;
            const destinations = {
                ArrowLeft: (index + count - 1) % count,
                ArrowRight: (index + 1) % count,
                Home: 0,
                End: count - 1,
            };
            const next = destinations[event.key];
            if (!Number.isInteger(next)) return;
            event.preventDefault();
            select(next, true);
        });
    }
    select(0);
    tabs.hidden = false;
    return { showRoles: () => select(0, true), showResult: () => select(1, true) };
}
