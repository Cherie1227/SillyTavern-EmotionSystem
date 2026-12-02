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
