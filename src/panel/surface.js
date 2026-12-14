import { mountDashboard } from './dashboard.js';

const PANEL_TITLE = '心迹 · 情绪看板';
const SETTINGS_TITLE = '情绪系统 · 插件设置';

function createButton(doc, text, className) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = text;
    return button;
}

export function mountPanelSurface(content, settingsHost, { moduleDir, version, getSnapshot, getBusy, onJudge, onCancel, onRequest } = {}) {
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
    if (!doc.body || typeof dialog.showModal !== 'function') return {};

    dialog.className = 'emov2-dialog emov2-settings-dialog';
    dialog.setAttribute('aria-label', SETTINGS_TITLE);
    const header = doc.createElement('header');
    header.className = 'emov2-dialog-header';
    const title = doc.createElement('h2');
    title.textContent = SETTINGS_TITLE;
    const close = createButton(doc, '关闭', 'menu_button emov2-dialog-close');
    close.autofocus = true;
    header.append(title, close);
    const body = doc.createElement('div');
    body.className = 'emov2-dialog-body';
    body.appendChild(content);
    dialog.append(header, body);
    doc.body.appendChild(dialog);

    const dashboard = mountDashboard({ moduleDir, version, getSnapshot, getBusy, onJudge, onCancel, onRequest,
        onOpenSettings(view) {
            const select = { roles: '#emov2_tab_roles', result: '#emov2_tab_result', settings: '#emov2_tab_settings' }[view] ?? '#emov2_tab_settings';
            content.querySelector(select)?.click();
            if (!dialog.open) {
                dialog.showModal();
                dashboard.setCovered(true);
            }
        } });
    const openButton = createButton(doc, '打开心迹看板', 'menu_button emov2-open-dashboard');
    openButton.setAttribute('aria-haspopup', 'dialog');
    settingsHost.appendChild(openButton);
    close.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
        if (dialog.open) return;
        dashboard.setCovered(false);
        dashboard.focus();
    });

    function installWandEntry() {
        const menu = doc.getElementById('extensionsMenu');
        if (!menu) return false;
        if (menu.querySelector('.emov2-wand-entry')) return true;
        const entry = doc.createElement('div');
        entry.className = 'extension_container emov2-wand-entry';
        entry.setAttribute('role', 'listitem');
        const button = createButton(doc, '', 'emov2-wand-button');
        const icon = doc.createElement('i');
        icon.className = 'extensionsMenuExtensionButton fa-solid fa-heart-pulse';
        icon.setAttribute('aria-hidden', 'true');
        const title = doc.createElement('span');
        title.textContent = PANEL_TITLE;
        button.append(icon, title);
        button.setAttribute('aria-label', PANEL_TITLE);
        button.setAttribute('aria-haspopup', 'dialog');
        const open = () => {
            const wand = doc.getElementById('extensionsMenuButton');
            if (wand && wand.tabIndex < 0 && !wand.hasAttribute('tabindex')) wand.tabIndex = -1;
            dashboard.open(wand ?? button);
        };
        button.addEventListener('click', open);
        entry.appendChild(button);
        menu.appendChild(entry);
        return true;
    }
    openButton.addEventListener('click', () => dashboard.open(openButton));
    if (!installWandEntry() && typeof MutationObserver === 'function') {
        const observer = new MutationObserver(() => {
            if (installWandEntry()) observer.disconnect();
        });
        observer.observe(doc.body, { childList: true });
    }
    return { refresh: dashboard.refresh, syncJudging: dashboard.syncJudging, requestInputsChanged: dashboard.requestInputsChanged,
        releaseCancelledJudgement: dashboard.releaseCancelledJudgement };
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
        if (index === 1) {
            // The dashboard selects the tab just before calling showModal in the same task.
            queueMicrotask(() => views[index].dispatchEvent(new Event('emov2-result-selected')));
        }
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
