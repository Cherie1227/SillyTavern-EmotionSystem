import { EXTENSION_VERSION } from '../core/constants.js';

const chapters = {
    panel: ['情绪', 'Affect'], relationship: ['关系', 'Bonds'],
    desire: ['欲望', 'Desire'], personality: ['人格', 'Persona'],
};
const tools = {
    settings: ['API 与流程', 'Connection'], characters: ['角色管理', 'Characters'],
    injection: ['收发与注入', 'Input / Output'],
};

export function createNotebookShell({ navigate }) {
    let priorPage = 'home';

    function bind(panel) {
        if (!panel) return;
        const version = panel.querySelector('.es-shell-version');
        if (version) version.textContent = 'v' + EXTENSION_VERSION;
        for (const image of panel.querySelectorAll('[data-fn-art]')) {
            image.src = new URL('./art/' + image.dataset.fnArt + '.webp', import.meta.url).href;
        }
        for (const button of panel.querySelectorAll('[data-notebook-open]')) {
            button.addEventListener('click', () => {
                const destination = button.dataset.notebookOpen;
                const current = panel.dataset.fnPage;
                if ((destination === 'tools' || tools[destination]) && (current === 'home' || chapters[current])) {
                    priorPage = current;
                }
                navigate(destination);
                if (destination === 'home') panel.querySelector('.fn-specimen')?.focus({preventScroll:true});
                else panel.querySelector('.fn-chapter h3')?.focus({preventScroll:true});
            });
        }
        const back = panel.querySelector('#es-notebook-back');
        if (back) {
            const jump = document.createElement('button');
            jump.type = 'button';
            jump.className = 'fn-analysis-link';
            jump.textContent = '选角与分析';
            jump.hidden = true;
            back.after(jump);
            jump.addEventListener('click', () => {
                const actions = panel.querySelector('.emotion-system-page:not([hidden]) .es-state-actions');
                if (!actions) return;
                actions.scrollIntoView({ block: 'center', inline: 'nearest' });
                actions.querySelector('button:not(:disabled), select:not(:disabled)')?.focus({ preventScroll: true });
            });
        }
        panel.querySelector('#es-notebook-back')?.addEventListener('click', () => {
            const page = panel.dataset.fnPage;
            const destination = tools[page] ? 'tools' : page === 'tools' ? priorPage : 'home';
            navigate(destination);
            const target = destination === 'home'
                ? panel.querySelector('.fn-index [data-notebook-open="' + page + '"]')
                : destination === 'tools'
                    ? panel.querySelector('.fn-tools [data-notebook-open="' + page + '"]')
                    : panel.querySelector('.fn-settings-link');
            (target || panel.querySelector('#es-notebook-home'))?.focus({preventScroll:true});
        });
        const portrait = panel.querySelector('#es-notebook-portrait');
        portrait?.addEventListener('error', () => { portrait.hidden = true; });
    }

    function showPage(panel, page) {
        if (!panel?.querySelector('.fn-chapter')) return;
        const chapter = panel.querySelector('.fn-chapter');
        panel.dataset.fnPage = page;
        chapter.hidden = page === 'home';
        const analysisLink = chapter.querySelector('.fn-analysis-link');
        if (analysisLink) analysisLink.hidden = page !== 'panel' && page !== 'desire';
        const [name, english] = chapters[page] || tools[page] || ['设置', 'Settings'];
        chapter.querySelector('h3').textContent = name;
        chapter.querySelector('i').textContent = english;
        chapter.querySelector('img').hidden = page !== 'desire';
        chapter.querySelector('button').textContent = tools[page] ? '↖ 设置' : (page === 'tools' && chapters[priorPage] ? '↖ ' + chapters[priorPage][0] : '↖ 目录');
        const tabs = panel.querySelector('.emotion-system-tabs');
        tabs.hidden = !(chapters[page] || tools[page]);
        tabs.dataset.fnTabgroup = tools[page] ? 'tools' : 'chapters';
        for (const button of tabs.querySelectorAll('[data-fn-tabgroup]')) {
            button.hidden = button.dataset.fnTabgroup !== tabs.dataset.fnTabgroup;
        }
        const reader = panel.querySelector('.es-type-picker');
        if (reader) reader.open = false;
    }

    function identity(panel, character, context) {
        const name = panel?.querySelector('#es-notebook-actor');
        if (!name) return;
        name.textContent = character?.characterName || '';
        const floor = Array.isArray(context?.chat) ? context.chat.length - 1 : -1;
        panel.querySelector('#es-notebook-floor').textContent = floor >= 0 ? '第 ' + floor + ' 楼' : '';
        const portrait = panel.querySelector('#es-notebook-portrait');
        const card = context?.characters?.find?.(item => item && String(item.avatar || item.name) === character?.characterId);
        const filename = card?.avatar;
        if (!filename || filename === 'none') {
            portrait.hidden = true;
            portrait.removeAttribute('src');
        } else if (portrait.dataset.file !== filename || !portrait.hasAttribute('src')) {
            portrait.src = '/thumbnail?type=avatar&file=' + encodeURIComponent(filename);
            portrait.hidden = false;
        }
        portrait.dataset.file = filename || '';
    }
    return { bind, showPage, identity };
}
