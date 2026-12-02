export function byId(id) {
    return document.getElementById(id);
}

export function text(id, value) {
    const element = byId(id);
    if (element) element.textContent = String(value ?? '');
}

export function make(tag, className = '', content = '') {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (content !== '') element.textContent = String(content);
    return element;
}

// The ledger records narrative turns. Never infer a change from today's score.
export function showChangeLink(button, description, turnId, resolveDetails, eventKey) {
    if (!button) return;
    button.hidden = !description;
    button.onclick = null;
    if (!description) return;
    const floor = /^m(\d+)-/.exec(turnId || '');
    button.querySelector('small').textContent = floor ? '最近变化 · 第 ' + floor[1] + ' 楼' : '最近变化';
    button.querySelector('strong').textContent = description;
    button.onclick = () => {
        const details = resolveDetails();
        if (!details) return;
        details.open = true;
        const record = eventKey && [...details.querySelectorAll('[data-event-key]')].find((row) => row.dataset.eventKey === eventKey);
        const target = record || details.querySelector('summary');
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: 'nearest' });
    };
}
