// Each backup is self-contained. Source text and field maps are interned within
// that state so deleting or restoring another backup cannot invalidate references.
const format = 'relationship-sources.v1';
const fields = ['definitions', 'profileFields'];
const record = value => value != null && typeof value === 'object' && !Array.isArray(value);

function transformSource(source, transform) {
    if (!record(source)) return source;
    const next = { ...source };
    for (const key of fields) if (Object.hasOwn(source, key)) next[key] = transform(source[key]);
    return next;
}

function transformFrames(frames, transform) {
    return frames.map(frame => {
        if (!record(frame)) return frame;
        const next = { ...frame };
        for (const phase of ['pre', 'end']) {
            if (Array.isArray(frame[phase])) next[phase] = frame[phase].map(source => transformSource(source, transform));
        }
        return next;
    });
}

export function packRelationshipState(state) {
    const frames = state?.relationshipSourceSnapshots;
    if (!Array.isArray(frames) || !frames.length) return state;
    const texts = [], maps = [], textIds = new Map(), mapIds = new Map();
    function textId(text) {
        if (!textIds.has(text)) {
            textIds.set(text, texts.length);
            texts.push(text);
        }
        return textIds.get(text);
    }
    function encode(map) {
        if (!record(map) || !Object.values(map).every(value => typeof value === 'string')) return { literal: map };
        const pairs = Object.entries(map).map(([key, value]) => [key, textId(value)]);
        const signature = JSON.stringify(pairs);
        if (!mapIds.has(signature)) {
            mapIds.set(signature, maps.length);
            maps.push(pairs);
        }
        return mapIds.get(signature);
    }
    const encoded = transformFrames(frames, encode);
    return { ...state, relationshipSourceSnapshots: { format, texts, maps, frames: encoded } };
}

export function unpackRelationshipSnapshots(data) {
    if (Array.isArray(data)) {
        if (!data.length) return [];
        // Legacy metadata and in-memory callers supply expanded maps. Cloning
        // after interning avoids copying a long card string once per floor.
        data = packRelationshipState({ relationshipSourceSnapshots: data }).relationshipSourceSnapshots;
    }
    if (data == null) return [];
    const invalid = () => { throw new Error('关系来源历史的存储格式或引用无效，无法读取。'); };
    if (data.format !== format || !Array.isArray(data.frames) || !Array.isArray(data.maps)
        || !Array.isArray(data.texts) || !data.texts.every(text => typeof text === 'string')) return invalid();
    const maps = data.maps.map(pairs => {
        if (!Array.isArray(pairs)) return invalid();
        const entries = pairs.map(pair => {
            if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string'
                || !Number.isInteger(pair[1]) || pair[1] < 0 || pair[1] >= data.texts.length) return invalid();
            return [pair[0], data.texts[pair[1]]];
        });
        return Object.fromEntries(entries);
    });
    // Copy mutable metadata once. The newly allocated source maps share only
    // immutable strings, so UI edits cannot alter another floor or the backup.
    return transformFrames(structuredClone(data.frames), value => {
        if (record(value) && Object.hasOwn(value, 'literal')) return value.literal;
        if (!Number.isInteger(value) || value < 0 || value >= maps.length) return invalid();
        return { ...maps[value] };
    });
}
