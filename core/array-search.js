// Local helpers also work in WebViews without the ES2023 array methods.
export function findLastIndex(items, matches) {
    for (let index = (items?.length ?? 0) - 1; index >= 0; index--) {
        if (matches(items[index], index)) return index;
    }
    return -1;
}

export function findLast(items, matches) {
    const index = findLastIndex(items, matches);
    return index < 0 ? undefined : items[index];
}
