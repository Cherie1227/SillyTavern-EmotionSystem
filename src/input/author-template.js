import { filterJudgeText } from './filter.js';

const panelPattern = /<details\b([^>]*)>\s*<summary\b[^>]*>([\s\S]*?)<\/summary\s*>([\s\S]*?)<\/details\s*>/giu;
const cellPattern = /<(span|label|strong|b)\b([^>]*)>([^<>]+)<\/\1\s*>\s*<(span|strong|b|output)\b([^>]*)>([\s\S]*?)<\/\4\s*>/giu;

function classes(attributes) {
    const match = /(?:^|\s)class\s*=\s*(?:"([^"]*)"|'([^']*)'|([^"'\s=<>]+))/iu.exec(attributes);
    return (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim().split(/\s+/u).sort().join(' ');
}

function plain(html) {
    return filterJudgeText(html).text;
}

export function authorStatusPanels(markup) {
    return [...markup.matchAll(panelPattern)].map(([, attributes, summary, body]) => ({
        title: plain(summary),
        classes: classes(attributes),
        cells: [...body.matchAll(cellPattern)].map(([, labelTag, labelAttributes, label, valueTag, valueAttributes, value]) => ({
            key: plain(label),
            shape: [labelTag.toLowerCase(), classes(labelAttributes), valueTag.toLowerCase(), classes(valueAttributes)].join('|'),
            structured: Boolean(classes(labelAttributes) && classes(valueAttributes)),
            value: plain(value),
        })),
    })).filter(panel => panel.classes && panel.title);
}
