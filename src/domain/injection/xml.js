function normalized(value) {
    return String(value).replace(/\r\n?/gu, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/gu, '�');
}

export const lengthOf = value => [...normalized(value)].length;
export const containsNumber = value => /(?<![\w\u4e00-\u9fa5])-?\d+(?:\.\d+)?(?![\w\u4e00-\u9fa5])/u.test(value);
export const printable = (value, max = Infinity) => typeof value === 'string' && Boolean(value.trim())
    && !containsNumber(value) && lengthOf(value) <= max;
export const xmlText = value => normalized(value).replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;').replace(/'/gu, '&apos;');

// Only schema-defined names and already serialized child nodes reach this helper.
export function node(name, attrs, children = '') {
    const attributes = Object.entries(attrs ?? {}).filter(([, item]) => item != null && item !== '')
        .map(([key, value]) => ' ' + key + '="' + xmlText(value) + '"').join('');
    return children ? '<' + name + attributes + '>' + children + '</' + name + '>' : '<' + name + attributes + '/>';
}
