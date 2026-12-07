const clean = value => typeof value === 'string' ? value.trim() : '';

export function relationshipStateLabel(row) {
    const identity = clean(row?.identity);
    const label = clean(row?.label);
    // The title belongs to the card assertion that supplied the active state.
    // A later story transition supplies its own identity (e.g. a divorce).
    const title = !row?.source || row.source === 'card' ? clean(row?.cardTitle) : '';
    if (!title && row?.line === 'acquaintance') return label;
    const name = title && identity && title !== identity ? `${title}（${identity}）` : title || identity;
    return [name, label !== identity && label !== title ? label : ''].filter(Boolean).join(' · ');
}
