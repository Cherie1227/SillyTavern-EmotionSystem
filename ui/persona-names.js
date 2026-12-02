// Translate presentation text only. Quotes, identity keys, editable settings and
// exact API / injection records keep their original contents in the source data.
const aliases = /\{\{\s*user\s*\}\}|<user>|(?<![A-Za-z0-9_])user(?![A-Za-z0-9_])|(?:当前玩家|对玩家|与玩家|玩家人设|^玩家$)/gi;
function named(text, name) {
    return text.replace(aliases, token => {
        if (token === '对玩家') return '对' + name;
        if (token === '与玩家') return '与' + name;
        if (token === '玩家人设') return name + '的人设';
        return name;
    });
}

export function createPersonaNames() {
    const originals = new WeakMap();
    let activeName = '', surfaces = [];
    function format(node) {
        const old = originals.get(node);
        const source = old?.shown === node.data ? old.source : node.data;
        const shown = named(source, activeName);
        if (shown !== source) originals.set(node, { source, shown });
        else if (old) originals.delete(node);
        if (node.data !== shown) node.data = shown;
    }
    function visit(element) {
        if (element.nodeType === Node.TEXT_NODE) {
            if (!element.parentElement?.closest('textarea, input, code, option, [contenteditable="true"]')) format(element);
            return;
        }
        if (element.nodeType !== Node.ELEMENT_NODE) return;
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) visit(walker.currentNode);
    }
    return {
        bind(panel) {
            if (!panel || typeof MutationObserver !== 'function') return;
            surfaces = [...panel.querySelectorAll('[data-emotion-page="personality"], [data-emotion-page="relationship"], [data-emotion-page="panel"], [data-emotion-page="desire"], [data-emotion-page="characters"], #es-tide-bottle-sheet, #emotion-system-auto-relationship + span')];
            const observer = new MutationObserver(changes => {
                for (const change of changes) {
                    if (change.type === 'characterData') visit(change.target);
                    else for (const node of change.addedNodes) visit(node);
                }
            });
            for (const surface of surfaces) observer.observe(surface, { childList: true, subtree: true, characterData: true });
        },
        update(name) {
            const next = name?.trim() || '你';
            if (activeName === next || !surfaces.length) return;
            activeName = next;
            for (const surface of surfaces) visit(surface);
        },
    };
}
