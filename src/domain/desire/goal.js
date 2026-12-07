import { p } from '../params/index.js';

const text = value => typeof value === 'string' && Boolean(value.trim());

export function goalTargetContext(frame, target) {
    const people = [...(frame.roles ?? []), ...(frame.knownTargets ?? [])];
    const labels = row => [row?.name, row?.characterName, ...(row?.aliases ?? [])].filter(text);
    const aliases = people.filter(row => row.characterId === target).flatMap(labels);
    const player = Boolean(target && target === frame.currentUserId);
    if (player && text(frame.currentUserName)) aliases.push(frame.currentUserName);
    const others = people.filter(row => row.characterId !== target).flatMap(labels);
    return { player, aliases: [...new Set(aliases)].filter(name => !others.includes(name)), others,
        ...(player && text(frame.currentUserName) && !others.includes(frame.currentUserName) && { displayName: frame.currentUserName }) };
}

const playerToken = /\{\{user\}\}|(?<![a-zA-Z0-9_])user(?![a-zA-Z0-9_])/giu;
const displayName = (value, binding) => binding?.displayName ? value.replace(playerToken, () => binding.displayName) : value;

function normalized(textValue, binding = {}, antecedent = '') {
    let value = textValue.normalize('NFKC');
    if (binding.player) value = value.replace(playerToken, '\u0001');
    for (const name of binding.aliases ?? []) value = value.replaceAll(name, '\u0001');
    // Resolve an anaphor only after a verified actor-specific target already appeared in this compact goal.
    if (antecedent.includes('\u0001') && !(binding.others ?? []).some(name => textValue.includes(name))) {
        value = value.replace(/(?<![其吉])(?:他|她)(?!们)/gu, '\u0001');
    }
    return value;
}

function respectsScope(name, criterion, source, sourceText = source) {
    const offset = source.indexOf(criterion);
    const inMessage = sourceText.indexOf(source);
    const start = inMessage >= 0 ? inMessage + offset : offset;
    const stop = /[。！？!?；;，,\n]|但是|然而|反倒|而是/gu;
    const before = (inMessage >= 0 ? sourceText : source).slice(0,start).split(stop).at(-1);
    const nameOffset = criterion.indexOf(name);
    const sentence = nameOffset < 0 ? before + criterion : (before + criterion.slice(0, nameOffset)).split(stop).at(-1) + name;
    const qualification = /(?:没有|从未|没|并未|未曾|并非|不是|不再|不会|不打算|不愿|不想|拒绝|假如|如果|也许|是否|要不要|\b(?:never|not|might|maybe|if|whether)\b)/giu;
    for (const match of sentence.matchAll(qualification)) {
        if (!name.includes(match[0])) return false;
    }
    return true;
}

/** A judge names one independently observable result and cites the portion of its source that establishes it. */
export function readConcreteGoal(objective, source, binding, sourceText) {
    if (!text(source) || !text(objective?.name) || !text(objective.criterionQuote)) return null;
    const name = objective.name.trim(), criterionQuote = objective.criterionQuote.trim();
    if (!source.includes(criterionQuote) || /[\x00-\x1F\x7F]/u.test(name)) return null;
    const comparableCriterion = normalized(criterionQuote,binding);
    const comparableName = normalized(name,binding,comparableCriterion);
    const index = comparableCriterion.indexOf(comparableName);
    if (index < 0 || !respectsScope(name,criterionQuote,source,sourceText)) return null;
    // A shorter label may drop framing (e.g. “我希望”) but may not drop a deadline,
    // addressee or completion value from a model-selected goal phrase.
    const front = comparableCriterion.slice(0,index).trim();
    const tail = comparableCriterion.slice(index + comparableName.length).trim();
    if (front && !/(?:想要?|希望|渴望|愿意|准备|企图|打算|决定|目的(?:是|在于)|目标(?:是|为)|要|wants? to|hopes? to|aims? to|wishes? to|intends? to)\s*[：:“「『"' ]*$/iu.test(front)) return null;
    if (tail && !/^[。.!！…」』”“"'\s]+$/u.test(tail)) return null;
    const after = objective.afterwardQuote;
    if (after !== undefined && (!text(after) || source.indexOf(after, source.indexOf(criterionQuote) + criterionQuote.length) < 0
        || criterionQuote.includes(after) || name.includes(after))) return null;
    return { type: displayName(name, binding), goalCriterion: { quote: criterionQuote, ...(after && { afterwardQuote: after }) } };
}

/** Older providers may return just the evidenced short purpose. Do not split a compound sentence in code. */
export function reportedGoal(row, quote, binding, sourceText) {
    if (explicitlyDeclined(row, quote, sourceText)) return null;
    if (row.objective !== undefined) return readConcreteGoal(row.objective, quote, binding, sourceText)
        ?? recoverRepeatedSentence(row, quote, binding, sourceText);
    if (!text(row.type) || !text(quote) || [...row.type].length > p('P-INJ-07')) return null;
    if (hasDeferredDecisionInLabel(row.type) || (quote.includes(row.type) && !respectsScope(row.type,row.type,quote,sourceText))) return null;
    return { type: row.type };
}

function explicitlyDeclined(row, quote, sourceText = quote) {
    if (!text(quote) || !text(sourceText)) return false;
    const at = sourceText.indexOf(quote);
    const source = at >= 0 && sourceText.indexOf(quote, at + 1) < 0;
    const lead = source ? sourceText.slice(0, at).split(/[。！？!?；;，,\n]/u).at(-1) : '';
    const tail = source ? sourceText.slice(at + quote.length) : '';
    const selected = lead + quote;
    const label = row.objective?.name ?? row.type;
    if (!text(label)) return false;
    const declined = /(?:并不是|并非|没有)(?:真(?:的|心))?(?:想要?|打算|希望|要去)|不(?:想|打算|愿意)(?:再)?/iu;
    const refusal = /[？?]\s*[」”"'\s]*(?:算了吧|拉倒吧|免了吧|才不|绝不|想都别想|不必了|没兴趣|no way|forget it)/iu;
    const clauses = selected.split(/[，,。！？!?；;\n]|而是|只是|但是/iu).map(part => part.trim()).filter(Boolean);
    // Keep explicitly negative ends (e.g. “不再联系”) and grounded avoidance;
    // the surface proposition following “不想” is not an affirmative wish.
    if (/^(?:不|避免|免于|避开)/u.test(label)) return false;
    // A proposal immediately answered with a rejection, even if the model
    // selects only the question. Do not use a later unrelated sentence as a veto.
    const joined = selected + (/^[？?]/u.test(tail) ? tail.slice(0, 20) : '');
    const rejection = refusal.exec(joined);
    if (rejection) {
        const beforeQuestion = selected.slice(0, rejection.index).split(/[。！？!?；;\n]/u);
        beforeQuestion.pop();
        const independent = [...beforeQuestion, selected.slice(rejection.index + rejection[0].length)];
        if (!independent.some(part => part.includes(label) && !declined.test(part))) return true;
    }
    // In the legacy format the name can be a paraphrase. A citation consisting
    // entirely of disavowed intent cannot establish an affirmative goal.
    return clauses.length > 0 && clauses.every(part => declined.test(part));
}

function recoverRepeatedSentence(row, source, binding, sourceText) {
    const raw = row.objective;
    if (!text(source) || raw?.criterionQuote !== source || raw.afterwardQuote !== source) return null;
    // Only correct the duplicated-field serialization when a separate supplied title proves the complete first result.
    // A connector alone, an approximate verb, or an unmentioned subject never identifies a result.
    const separators = [...source.matchAll(/然后|随后|接着|再(?=决定|考虑)|\band then\b|\bthen\b/giu)];
    if (separators.length !== 1) return null;
    const split = separators[0];
    const first = source.slice(0,split.index).replace(/^\s*(?:\d+\s*[.)、．]\s*)?/u, '').replace(/[，,\s]+$/u, '');
    const afterward = source.slice(split.index + split[0].length).trim().replace(/[。.!！]+$/u,'');
    if (!first || !afterward || first === afterward || !source.includes(first) || !source.includes(afterward)) return null;
    const titles = [row.type, raw.name].filter(text);
    for (const title of titles) {
        const direct = readConcreteGoal({name:title, criterionQuote:first, afterwardQuote:afterward}, source, binding, sourceText);
        if (direct) return direct;
    }
    // For an explicit 100% endpoint, “满” can repeat the stated numerical endpoint.
    // Keep the verified source wording, and require the entire remainder of the proposed title to match it exactly.
    if (!/100\s*[%％]$/u.test(first)) return null;
    const canonical = normalized(first, binding);
    for (const candidate of titles) {
        const title = normalized(candidate, binding, canonical);
        const insertions = [...title.matchAll(/满/gu)].filter(match => title.slice(0,match.index) + title.slice(match.index+1) === canonical
            && match.index > 0 && !/[%％\d\s]/u.test(title[match.index-1]));
        if (insertions.length === 1) return readConcreteGoal({name:first,criterionQuote:first,afterwardQuote:afterward},source,binding,sourceText);
    }
    return null;
}

export function hasDeferredDecisionInLabel(label) {
    return text(label) && /然后|随后|接着再|再决定|再考虑|而后|之后再|[％%](?:以?后)?再|[％%](?:之?后).+|\band then\b|\bthen (?:decide|consider)\b/iu.test(label);
}

/** If the only occurrence is inside a specifically evidenced later plan, it cannot seed another current goal. */
export function solelyAfterward(row, peers, source) {
    if (!row.goalOrigin || !text(source)) return false;
    const criterion = row.goalCriterion?.quote ?? row.type;
    if (!text(criterion)) return false;
    const excluded = peers.filter(other => other !== row && other.goalOrigin === row.goalOrigin && other.target === row.target)
        .map(other => other.goalCriterion?.afterwardQuote).filter(part => text(part) && part.includes(criterion));
    if (!excluded.length || !source.includes(criterion)) return false;
    const outside = excluded.reduce((remainder, part) => remainder.replaceAll(part, '\u0000'), source);
    return !outside.includes(criterion);
}

/** Re-read the unchanged source of a compound legacy name. Never convert a different goal or transfer scores. */
export function readGoalCorrection(raw, prior, binding) {
    if (!prior || prior.goalCriterion || prior.description !== raw.previousName || prior.anchorQuote !== raw.anchorQuote) return null;
    const next = readConcreteGoal(raw.objective, prior.anchorQuote, binding);
    if (!next || next.type === prior.description || !next.goalCriterion.afterwardQuote) return null;
    const title = normalized(prior.description,binding);
    const criterion = [next.goalCriterion.quote, next.type].map(value => normalized(value,binding)).find(value => title.includes(value));
    if (!criterion) return null;
    const after = next.goalCriterion.afterwardQuote;
    const tail = title.slice(title.indexOf(criterion) + criterion.length);
    const antecedent = (binding?.others ?? []).some(name => prior.description.includes(name)) ? '' : criterion;
    if (!normalized(tail, binding, antecedent).includes(normalized(after, binding, antecedent))) return null;
    if (prior.hasUnattributedFeedback) return null;
    if (prior.lastAction?.quote) {
        const actionGoal = raw.actionGoalQuote;
        if (!text(actionGoal) || !prior.lastAction.quote.includes(actionGoal) || !next.goalCriterion.quote.includes(actionGoal)
            || after.includes(actionGoal)) return null;
    }
    return { id: prior.id, previousName: prior.description, anchorQuote: prior.anchorQuote, ...next };
}
