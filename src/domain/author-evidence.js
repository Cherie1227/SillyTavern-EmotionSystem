// Plain exported status lines can survive without their original author template.
// Match the label at the start of a line so it cannot consume narrative mentions.
const plainStageReadout = /^[ \t]*(?:(?:当前[ \t]*)?(?:关系|作者|玩法)[ \t]*阶段|(?:current[ \t]+)?(?:relationship|author)[ \t]+stage)[ \t]*[:：][ \t]*[^\r\n。！？.!?；;]+[。.!?！？；;]?/gimu;

export function authorEvidenceSpans(frame) {
    const spans = new Map();
    for (const message of [...(frame.current ?? []), ...(frame.bootstrapHistory ?? [])]) {
        if (!message.messageRef || typeof message.text !== 'string') continue;
        const ranges = [...message.text.matchAll(plainStageReadout)].map(hit =>
            ({ start: hit.index, end: hit.index + hit[0].length }));
        for (const row of frame.authorReadouts ?? []) {
            if (row.messageRef === message.messageRef && Number.isSafeInteger(row.passageStart)
                && Number.isSafeInteger(row.passageEnd) && row.passageStart >= 0 && row.passageEnd > row.passageStart
                && message.text.slice(row.passageStart, row.passageEnd) === row.quote) {
                ranges.push({ start: row.passageStart, end: row.passageEnd });
            }
        }
        if (ranges.length) spans.set(message.messageRef, ranges);
    }
    return spans;
}

export function overlapsAuthorReadout(spans, messageRef, start, end) {
    return spans?.get(messageRef)?.some(range => start < range.end && range.start < end) ?? false;
}
