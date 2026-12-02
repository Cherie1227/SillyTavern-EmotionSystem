// HEXACO facet names follow the HEXACO-PI-R scale descriptions. D themes are
// tracked independently and never averaged into a personality or morality score.
export const PERSONALITY_DOMAINS = Object.freeze({
    H: '诚实－谦逊', E: '情绪性', X: '外向性', A: '宜人性', C: '尽责性', O: '经验开放性', D: '阴暗面',
});
const facetNames = {
    H: { sincerity: '真诚', fairness: '公平', greedAvoidance: '淡泊名利', modesty: '谦逊' },
    E: { fearfulness: '畏险', anxiety: '焦虑倾向', dependence: '情感依赖', sentimentality: '多情善感' },
    X: { socialSelfEsteem: '社交自尊', socialBoldness: '社交胆量', sociability: '乐群', liveliness: '活力' },
    A: { forgiveness: '宽恕', gentleness: '温和', flexibility: '通融', patience: '耐心' },
    C: { organization: '条理', diligence: '勤勉', perfectionism: '求精', prudence: '审慎' },
    O: { aestheticAppreciation: '审美欣赏', inquisitiveness: '求知', creativity: '创造性', unconventionality: '接纳非常规想法' },
    D: { callousness: '漠视他人损失', deceitfulness: '工具性欺骗', entitlement: '特权感', sadism: '以他人痛苦为乐', vindictiveness: '报复倾向' },
};
export const PERSONALITY_FACETS = Object.freeze(Object.entries(facetNames)
    .flatMap(([domain, facets]) => Object.entries(facets).map(([id, label]) => Object.freeze({ id, label, domain }))));
const facetIds = new Set(PERSONALITY_FACETS.map(({ id }) => id));
const scopes = ['general', 'situation', 'relationship'];
const kinds = ['choice', 'shock', 'practice'];
const audiences = ['shared', 'user', 'others', 'specific'];
const unnamedTargets = new Set(['他', '她', '它', '他们', '她们', '对方', '别人', '外人', '旁人', '其他人', '他人',
    '所有人', '大家', '众人', '陌生人', '同事们', '某人', '某个角色', 'you', 'he', 'she', 'they', 'someone', 'others', 'people']);
const cardRank = new Map([['description', 3], ['personality', 3], ['scenario', 2], ['mes_example', 1]]);
const weekMinutes = 7 * 24 * 60;
const step = 2;
const maxOffset = 12;

function text(value) {
    return typeof value === 'string' ? value.trim() : '';
}

function readScope(row) {
    if (row?.evidenceType !== 'personality' || !facetIds.has(row.facet)
        || !audiences.includes(row.audience) || !scopes.includes(row.scope)) return null;
    const scopeKey = row.scope === 'general' ? '' : text(row.scopeKey);
    if (row.scope !== 'general' && !scopeKey) return null;
    return { facet: row.facet, scope: row.scope, scopeKey, audience: row.audience,
        target: text(row.target), audienceKey: text(row.audienceKey), evidenceType: 'personality' };
}

function readBaseline(row) {
    const scope = readScope(row);
    const quote = text(row?.quote);
    if (!scope || !quote || ![-2, -1, 0, 1, 2].includes(row.level)) return null;
    return { ...scope, level: row.level, quote, source: text(row.source) };
}

function readObservation(row) {
    const scope = readScope(row);
    if (!scope || !kinds.includes(row.kind) || ![-1, 1].includes(row.direction)) return null;
    if (row.kind !== 'shock' && row.voluntary !== true) return null;
    const scene = text(row.scene), context = text(row.context), eventId = text(row.eventId);
    const quote = text(row.quote), reason = text(row.reason), turnId = text(row.turnId);
    if (!scene || !context || !eventId || !quote || !reason || !turnId) return null;
    const storyMinutes = Number.isFinite(row.storyMinutes) && row.storyMinutes >= 0 ? row.storyMinutes : null;
    const earliestMinute = Number.isFinite(row.earliestMinute) && row.earliestMinute >= 0
        && row.earliestMinute <= storyMinutes ? row.earliestMinute : storyMinutes;
    return { ...scope, earliestMinute, kind: row.kind, direction: row.direction, scene, context, eventId, quote, reason,
        voluntary: row.voluntary === true, comparisonQuote: text(row.comparisonQuote), catalystId: text(row.catalystId), turnId, storyMinutes };
}

function rows(value, read) {
    return Array.isArray(value) ? value.map(read).filter(Boolean) : [];
}

export function readPersonality(raw) {
    return {
        cardKey: text(raw?.cardKey), playerKey: text(raw?.playerKey),
        baselines: rows(raw?.baselines, readBaseline),
        observations: rows(raw?.observations, readObservation),
    };
}

// Ambiguous audiences never create a second generalization. For the outside
// profile, count independently identified interlocutors; "strangers" is not
// an interlocutor ID. A card can still explicitly describe the entire group.
function acceptAudience(row, source, isObservation) {
    const aliases = (Array.isArray(source.userAliases) ? source.userAliases : []).map(text).filter(Boolean);
    aliases.push('{{user}}');
    const isUser = aliases.includes(row.target);
    if (row.audience === 'shared') return !row.target && row.scope !== 'relationship';
    if (row.audience === 'user') return isUser;
    if (isUser || unnamedTargets.has(row.target.toLowerCase())) return false;
    if (row.audience === 'specific') return Boolean(row.target);
    if (!isObservation) return !row.target && row.scope !== 'relationship';
    return row.target && typeof source.bodyText === 'string' && source.bodyText.includes(row.target);
}

function evidenceTime(raw, source) {
    const elapsed = raw?.elapsedMinutes;
    if (Number.isFinite(source.storyStartMinutes) && Number.isFinite(elapsed)
        && elapsed >= 0 && source.storyStartMinutes + elapsed <= source.storyMinutes) {
        const minute = source.storyStartMinutes + elapsed;
        return { earliestMinute: minute, storyMinutes: minute };
    }
    return { earliestMinute: source.storyStartMinutes, storyMinutes: source.storyMinutes };
}

// Replacing a card annotation checks the original field, not a prior summary
// or chat prose. Narrative choices stay with the chat when a card is edited.
export function applyPersonality(previous, report = {}, source = {}) {
    const model = readPersonality(previous);
    if (typeof source.playerKey === 'string') model.playerKey = text(source.playerKey);
    if (Array.isArray(report?.baselines)) {
        model.cardKey = text(source.cardKey);
        model.baselines = rows(report.baselines, readBaseline).filter((row) => {
            const original = source.profileFields && Object.keys(source.profileFields).length
                ? (Object.hasOwn(source.profileFields, row.source) ? source.profileFields[row.source] : '')
                : source.profileText;
            return typeof original === 'string' && original.includes(row.quote) && acceptAudience(row, source, false);
        }).map((row) => ({ ...row, audienceKey: row.audience === 'shared' ? '' : model.playerKey }));
    }
    const body = typeof source.bodyText === 'string' ? source.bodyText : '';
    if (!body || !Array.isArray(report?.observations)) return model;
    const seenIds = new Set(model.observations.map((o) => JSON.stringify([o.facet, o.eventId])));
    const seenQuotes = new Set(model.observations.map((o) => JSON.stringify([o.facet, o.quote])));
    for (const raw of report.observations) {
        const row = readObservation({ ...raw, turnId: source.turnId, ...evidenceTime(raw, source),
            audienceKey: raw?.audience === 'shared' ? '' : model.playerKey });
        if (!row || !body.includes(row.quote) || !acceptAudience(row, source, true)) continue;
        const eventKey = JSON.stringify([row.facet, row.eventId]);
        const quoteKey = JSON.stringify([row.facet, row.quote]);
        if (seenIds.has(eventKey) || seenQuotes.has(quoteKey)) continue;
        if (!body.includes(row.comparisonQuote)) row.comparisonQuote = '';
        seenIds.add(eventKey);
        seenQuotes.add(quoteKey);
        model.observations.push(row);
    }
    return model;
}

function baselineValue(baselines) {
    if (!baselines.length) return null;
    // Draft dialogue may illustrate a trait, but explicit character settings
    // take precedence. Conflicting same-priority directions remain uncertain.
    const best = Math.max(...baselines.map((row) => cardRank.get(row.source) ?? 2));
    const levels = baselines.filter((row) => (cardRank.get(row.source) ?? 2) === best).map((row) => row.level);
    if (!levels.every((level) => Math.sign(level) === Math.sign(levels[0]))) return null;
    return 50 + 20 * Math.sign(levels[0]) * Math.min(...levels.map(Math.abs));
}

function choiceTally() {
    return { count: 0, contexts: new Set(), targets: new Set(), earliest: Infinity, latest: -Infinity, compared: false };
}

function newBatch() {
    return { up: choiceTally(), down: choiceTally() };
}

function tallyChoice(batch, row) {
    const votes = row.direction > 0 ? batch.up : batch.down;
    votes.count++;
    votes.contexts.add(row.context);
    if (row.target) votes.targets.add(row.target);
    if (row.storyMinutes !== null) {
        // Prove separation even if a time skip falls after a choice in that
        // message: the earliest choice's latest possible time versus the
        // latest choice's earliest possible time.
        votes.earliest = Math.min(votes.earliest, row.storyMinutes);
        votes.latest = Math.max(votes.latest, row.earliestMinute);
    }
    votes.compared ||= Boolean(row.comparisonQuote);
}

// Multiple decisions in one occasion yield at most one independent vote.
// If the choices point both ways, the occasion cannot demonstrate a direction.
function* independentEvents(observations) {
    const directionByScene = new Map();
    for (const row of observations) {
        if (row.kind !== 'choice') continue;
        const direction = directionByScene.get(row.scene);
        directionByScene.set(row.scene, direction === undefined || direction === row.direction ? row.direction : 0);
    }
    // A later visit to a named scene must never move a catalyst backwards in
    // the timeline. Traverse the original observations, consuming each scene's
    // first unambiguous choice at its actual position.
    for (const row of observations) {
        if (row.kind !== 'choice') yield row;
        else if (directionByScene.get(row.scene) === row.direction) {
            directionByScene.delete(row.scene);
            yield row;
        }
    }
}

function consensus(batch, direction, required, audience, requireTime) {
    const yes = direction > 0 ? batch.up : batch.down;
    const no = direction > 0 ? batch.down : batch.up;
    if (yes.count - no.count < required || yes.contexts.size < 2) return false;
    if (audience === 'others' && yes.targets.size < 2) return false;
    return !requireTime || yes.latest - yes.earliest >= weekMinutes;
}

function stateForScope(baselines, observations, audience, fallback = null) {
    const scope = 'general', scopeKey = '';
    let baseline = baselineValue(baselines);
    let baselineSource = baseline === null ? 'unknown' : 'card';
    if (baseline === null && !baselines.length && fallback?.baseline != null) {
        baseline = fallback.baseline;
        baselineSource = fallback.baselineSource;
    }
    let establishedQuote = fallback?.establishedQuote || '';
    let current = baseline;
    const changes = [];
    let batch = newBatch();
    const anchors = new Map();

    for (const row of independentEvents(observations)) {
        if (row.kind !== 'choice') {
            anchors.set(row.eventId, { row, batch: newBatch() });
            continue;
        }
        const direction = row.direction;
        tallyChoice(batch, row);
        const anchor = anchors.get(row.catalystId);
        if (anchor && row.scene !== anchor.row.scene) tallyChoice(anchor.batch, row);
        const longTerm = consensus(batch, direction, 3, audience, true);
        const confirmedAnchor = anchor && anchor.row.direction === direction
            && row.scene !== anchor.row.scene && consensus(anchor.batch, direction, 2, audience, false);
        if (baseline === null) {
            // Learning a previously undocumented preference is discovery;
            // without a prior reference it cannot be measured as a change.
            if (longTerm) {
                baseline = current = 50 + direction * 20;
                baselineSource = 'story';
                establishedQuote = row.quote;
                batch = newBatch();
                anchors.clear();
            }
        } else if (longTerm || confirmedAnchor) {
            const votes = direction > 0 ? batch.up : batch.down;
            const returnsToBaseline = (current - baseline) * direction < 0;
            const sameAsBaseline = (baseline - 50) * direction > 0;
            if (!sameAsBaseline || returnsToBaseline || votes.compared || confirmedAnchor) {
                const limit = direction > 0 ? Math.min(100, baseline + maxOffset) : Math.max(0, baseline - maxOffset);
                const amount = Math.min(step, Math.abs(limit - current));
                if (amount > 0) {
                    const before = current;
                    current += direction * amount;
                    changes.push({ before, after: current, delta: current - before,
                        route: confirmedAnchor ? anchor.row.kind : 'long_term',
                        turnId: row.turnId, quote: row.quote, reason: row.reason, scope, scopeKey, audience });
                }
            }
            // Routine reinforcement consumes this batch, without accumulating
            // an ever-growing backlog which could hide future counterevidence.
            batch = newBatch();
            if (confirmedAnchor || !sameAsBaseline || returnsToBaseline || votes.compared) anchors.clear();
        }
    }
    return { scope, scopeKey, baseline, current, offset: current === null ? 0 : current - baseline, baselineSource, establishedQuote, changes };
}

function contributes(row, audience) {
    return row.audience === audience && (row.scope === 'general'
        || (audience === 'user' && row.scope === 'relationship'));
}

function facetView(facet, model, lens) {
    const visible = (row) => row.facet === facet.id && (row.audience === 'shared'
        || (row.audienceKey === model.playerKey && (row.audience === lens
            || (lens === 'others' && row.audience === 'specific'))));
    const baselines = model.baselines.filter(visible);
    const observations = model.observations.filter(visible);
    const relevant = (list, audience) => list.filter((row) => contributes(row, audience));
    const shared = stateForScope(relevant(baselines, 'shared'), relevant(observations, 'shared'), 'shared');
    const order = new Map(observations.map((row, i) => [row.quote, i]));
    const scopedBases = relevant(baselines, lens);
    // A general turning point can later express itself with only one audience.
    // Only that audience's choices can confirm its local effect.
    const scopedChoices = observations.filter((row) => contributes(row, lens)
        || (row.kind !== 'choice' && contributes(row, 'shared')));
    let scoped = stateForScope(scopedBases, scopedChoices, lens, shared.baselineSource === 'card' ? shared : null);
    let inherited = !scopedBases.length && shared.baselineSource === 'card';
    // A preference first established from the story can only serve as a
    // reference for choices occurring after that discovery.
    if (!scopedBases.length && shared.baselineSource === 'story') {
        const discovery = order.get(shared.establishedQuote);
        if (scoped.baseline === null || discovery <= order.get(scoped.establishedQuote)) {
            scoped = stateForScope([], scopedChoices.filter((row) => order.get(row.quote) > discovery), lens, shared);
            inherited = true;
        }
    }
    const baseline = scoped.baseline;
    const baselineAudience = inherited ? 'shared' : lens;
    // Apply each shared change once, then the independently evidenced local
    // changes. Opposing offsets may cancel. The effective profile shares the
    // same cap even if both signals agree or the card's two baselines differ.
    const changes = [...shared.changes, ...scoped.changes].sort((a, b) => order.get(a.quote) - order.get(b.quote));
    let current = baseline;
    const visibleChanges = [];
    if (baseline !== null) {
        for (const change of changes) {
            if (scoped.establishedQuote && order.get(change.quote) <= order.get(scoped.establishedQuote)) continue;
            const lower = Math.max(0, baseline - maxOffset), upper = Math.min(100, baseline + maxOffset);
            const next = Math.max(lower, Math.min(upper, current + change.delta));
            if (next !== current) visibleChanges.push({ ...change, before: current, after: next, delta: next - current });
            current = next;
        }
    }
    return { ...facet, baseline, current, offset: current === null ? 0 : current - baseline,
        baselineSource: scoped.baselineSource, baselineAudience, baselines, observations, local: [], changes: visibleChanges };
}

export function getPersonalityView(raw, lens = 'others') {
    const model = readPersonality(raw);
    const audience = lens === 'user' ? 'user' : 'others';
    const facets = PERSONALITY_FACETS.map((facet) => facetView(facet, model, audience));
    const domains = Object.entries(PERSONALITY_DOMAINS).filter(([id]) => id !== 'D').map(([id, label]) => {
        const domainFacets = facets.filter((facet) => facet.domain === id);
        const known = domainFacets.filter((facet) => facet.current !== null);
        const mean = (field) => known.length
            ? Math.round(known.reduce((sum, facet) => sum + facet[field], 0) / known.length * 10) / 10 : null;
        return { id, label, known: known.length, total: domainFacets.length, baseline: mean('baseline'), current: mean('current') };
    });
    return { facets, domains, audience };
}
