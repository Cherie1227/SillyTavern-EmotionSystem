import { validRelationshipValue } from '../domain/relationship/values.js';
import { baselineClaims, combineBaselineClaims, sharesRelationshipEvidence, isRelationshipChangeEvidence } from '../domain/relationship/evidence.js';
import { nonempty, isRecord, ownerNames, uniqueSourceQuote } from './response-evidence.js';
import { relationshipSource } from './relationship.js';
import { isOwnedPlayerEntry, relationshipEvidenceContext, relationshipListItem } from './relationship-effect-basis.js';
export { sharesRelationshipEvidence };

// Recognize clear contradictions in familiar constructions. These expressions
// are never an admission list: the judge interprets open-ended narrative.
const vocabulary = {
    liking: [
        '喜欢|喜爱|珍视|珍爱|珍惜|欣赏|爱慕|有(?:着)?好感|抱有好感|心存好感|likes?|loves?|is fond of|has affection for',
        '不喜欢|讨厌|厌恶|厌烦|反感|有反感|dislikes?|detests?|hates?|does not like',
        '没有好恶|毫无好恶|不喜欢也不讨厌|无好感也无反感|feels neutral about',
    ],
    trust: [
        '信任|信赖|信得过|相信|深信|trusts?|trusted|has confidence in',
        '不信任|不相信|不信|不信赖|信不过|怀疑|防备|戒备|心存戒备|心存戒心|抱有戒心|保持戒心|distrusts?|mistrusts?|does not trust|is wary of',
        '不信任也不怀疑|既不信任也不怀疑|既不信赖也不怀疑|neither trusts nor distrusts',
    ],
    respect: [
        '尊重|敬重|敬佩|敬仰|钦佩|怀有敬意|心怀敬意|respects?|admires?|looks up to',
        '不尊重|看不起|轻视|蔑视|鄙视|不屑|disrespects?|despises?|looks down on',
        '无敬意也无轻视|既不敬重也不轻视|neither respects nor despises',
    ],
    attachment: [
        '依恋|依赖|依靠|挂念|牵挂|离不开|有依赖感|is (?:deeply |very )?attached to|depends on|relies on|feels attached to',
        '', '不依赖|不依恋|并无依赖|没有依恋|没有依赖|毫无依恋|does not depend on|is not attached to',
    ],
    tension: [
        '紧张|感到紧张|不自在|感到不自在|有紧张感|感到拘谨|feels tense around|is tense around|is uneasy around|feels nervous around',
        '', '不紧张|自在|很放松|毫不紧张|没有紧张感|feels at ease around|is relaxed around|feels no tension around',
    ],
    resentment: [
        '积怨|有积怨|心存积怨|心存怨恨|怀有怨恨|怀恨在心|怨恨|记恨|心存怨气|resents?|holds a grudge against|bears a grudge against',
        '', '没有积怨|毫无积怨|没有怨恨|毫无怨恨|不记恨|does not resent|holds no grudge against',
    ],
};
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const nonFact = /(?:如果|倘若|假如|假设|要是|或许|可能|据说|听说|声称|假装|假扮|佯装|装作|伪装|演戏|谎称|以为|否认|才怪|开玩笑|玩笑话|误以为|想象|梦见|但其实|但实际上|并非如此|才不|是否|难道|攻略值|攻略进度|好感度?\s*[:：%％\d]|相比之前|多了一分|少了一分|变得|越来越|不再|以前|曾经|当初|\b(?:if|might|maybe|would|pretend\w*|claim\w*|rumou?red|dream\w*|used to|no longer|not really|more than before)\b)/iu;
const modifier = '(?:(?:一直|始终|向来|一向|总是|素来|历来|平时|通常|长期|现在|至今|仍然|依然|仍|也|心里|内心|打心底里|发自内心地|对其|都|就|会|很|非常|颇为|相当|颇|十分|格外|有些|有点|略微|挺|深深地?|由衷地?|真心|十分地|并|从来|一点也|完全|彻底|绝对|极度|极其|极端|无条件地?|毫无保留地?)\\s*)*';
const enModifier = '(?:(?:has always|has long|always|still|really|deeply|very much|genuinely|usually|strongly|somewhat|slightly|truly|completely|absolutely|entirely|unconditionally|utterly|extremely)\\s+)*';
const end = /[。！？.!?；;\r\n]/u;

function names(id, context, macro) {
    const names = ownerNames(id, context).concat(macro || []).sort((a, b) => b.length - a.length);
    return '(?:' + (names.map(name => /^[a-z0-9_\- ]+$/iu.test(name)
        ? '(?<![a-z0-9_])' + escape(name) + '(?![a-z0-9_])' : escape(name)).join('|') || '(?!)') + ')';
}

function directionsIn(text, field, actor, player, impliedActor) {
    const findings = new Set();
    const ending = '(?:本人|这个人|着|得很|得不得了)?$';
    const clauses = text.split(/[，,；;。.!！?\n]/u)
        .map(x => x.trim().replace(/^[-*•]\s+/u, '').replaceAll('’', "'").replace(/\bdoesn't\b/giu, 'does not'));
    const directed = '(?:对(?:待)?|面对|跟|与|和)\\s*' + player + '(?:相处时|在一起时|在一起|相处|时)?';
    for (const [index, words] of vocabulary[field].entries()) {
        if (!words) continue;
        const quality = '(?:' + words + ')';
        const chinese = new RegExp('^(?:' + actor + '\\s*' + modifier + quality + '\\s*' + player
            + '|' + actor + '\\s*' + modifier + directed + modifier + quality
            + (impliedActor ? '|' + directed + modifier + quality : '') + ')' + ending, 'u');
        const english = new RegExp('^' + actor + '\\s+' + enModifier + quality + '\\s+' + player
            + '(?:\\s+(?:deeply|completely|absolutely|very much|unconditionally))?$', 'iu');
        const negated = index === 0 && new RegExp('^(?:' + actor + modifier + '(?:' + directed + modifier
            + '(?:没有|毫无|并无|不曾|从不|绝不)(?:丝毫的?|任何的?|半点)?' + quality
            + '|(?:从不|从未|不曾|并不|绝不|毫不)(?:真正)?' + quality + player + ')'
            + '|' + actor + '\\s+' + enModifier + '(?:does not|never)\\s+(?:(?:really|particularly)\\s+)?' + quality + '\\s+' + player + ')$', 'iu');
        for (const clause of clauses) {
            if (chinese.test(clause) || english.test(clause)) findings.add([1, -1, 0][index]);
            if (negated && negated.test(clause)) findings.add(vocabulary[field][1] ? -1 : 0);
        }
    }
    return findings;
}

function ownedEntryDirections(text, field, owner, player) {
    const findings = new Set();
    for (const [i, term] of vocabulary[field].entries()) {
        if (term && new RegExp('^' + player + '\\s*[,，:：、]\\s*(?:' + owner + '|自己)?(?:最)?'
            + modifier + '(?:' + term + ')的[^，。；;:：?!？！]+[。.]?$', 'u').test(text.trim())) {
            findings.add([1,-1,0][i]);
        }
    }
    return findings;
}

const identity = /^(?:\s*(?:与|和|跟|同|是|为|互为|と|は|が|の|です|だ|である|and|are|is|a|an|the|two|双方|两人|关系|是的|已经|正式|多年的?|稳定的?|关系是|[：:,.，。!\s]))*(?:恋人|情侣|夫妻|伴侣|配偶|好友|朋友|伙伴|亲密|亲近|熟识|陌生人?|仇敌|同事|挚友|前任|夫婦|恋人同士|友達|enemies|lovers|friends|spouses|married|a couple)(?:了|です|だ|である|关系|[。.!\s])*$/iu;
const immediateAct = /约(?:好|了|见)?|邀请|去接|接送|打电话|发微信|发消息|交给|归还|递给|握手|握了握手|打招呼|道谢|很生气|很愤怒|邀約|誘った|招待した|\b(?:invited|greeted|picked up|sent a message|got angry)\b/iu;
const durable = /一向|始终|素来|总是|多年|每次|从来|一直|每回|只有|只敢|唯一|常说|习惯|平日|まいにち|いつも|ずっと|以前から|昔から|\b(?:always|only|regularly|habitually|for years|longstanding)\b/iu;

function nominatedWitness(raw, quote) {
    if (raw === undefined) return {};
    if (!isRecord(raw)) return null;
    const witness = {};
    for (const key of ['actorQuote', 'targetQuote', 'predicateQuote']) {
        if (raw[key] === undefined) continue;
        const original = nonempty(raw[key]) && (quote.includes(raw[key]) ? raw[key] : uniqueSourceQuote(quote, raw[key]));
        if (!original) return null;
        witness[key] = original;
    }
    // The explanation is advisory. Only verbatim, verified spans enter the archive.
    return witness;
}

// A covariance rule supplies no present level of either variable. Limit this
// check to the two clauses of the rule so a separate observation can still be used.
function citesOnlyCorrelation(scope, predicate, field, independentlyStated) {
    if (!/越|愈|\bthe\s+(?:more|less|greater|higher|lower|closer|longer|stronger|weaker)\b/iu.test(scope)) return false;
    const comparative = 'the\\s+(?:more|less|greater|higher|lower|closer|longer|stronger|weaker)\\b';
    const marker = new RegExp('越|愈|\\b' + comparative, 'giu');
    const attitude = '(?:' + vocabulary[field].filter(Boolean).join('|') + ')';
    const result = new RegExp('(?:越|愈)(?:是|发|加|会|敢|愿意|容易)?\\s*' + attitude
        + '|\\b' + comparative + '[^，,。.!！？?；;\\n]*?\\b' + attitude, 'iu');
    const clauses = [...scope.matchAll(/[^，,。.!！？?；;\r\n]+/gu)];
    const relative = new Set();
    for (const [i, clause] of clauses.entries()) {
        const markers = [...clause[0].matchAll(marker)];
        if (!result.test(clause[0])) continue;
        if (markers.length >= 2) relative.add(i);
        if (!i || !/^[，,]\s*$/u.test(scope.slice(clauses[i-1].index + clauses[i-1][0].length, clause.index))) continue;
        if ([...clauses[i-1][0].matchAll(marker)].length) { relative.add(i-1); relative.add(i); }
    }
    if (!relative.size) return false;
    const nominated = predicate ? clauses.map((part,i)=>part[0].includes(predicate) ? i : -1).filter(i=>i>=0) : [];
    if (nominated.length === 1) return relative.has(nominated[0]);
    return !clauses.some((part,i)=>!relative.has(i) && independentlyStated(part[0]));
}

/** Recheck the quote against its complete sentence, including omitted negations and qualifiers. */
function readBaselineFact(raw, characterId, targetId, context, allowAction) {
    const field = raw?.field, value = raw?.value;
    const reject = (reason = 'assertion') => context.report('unverified-relationship-baseline', { characterId, fields: [field], reason });
    if (!validRelationshipValue(field, value) || (context.relationshipBaselineFields
        && !context.relationshipBaselineFields[characterId]?.includes(field)) || (raw.targetId !== undefined && raw.targetId !== targetId)
        || (raw.characterId !== undefined && raw.characterId !== characterId)) return reject();
    const source = relationshipSource(raw, characterId, targetId, context);
    if (!source) return reject('quotation');
    const { evidence, text } = source;
    if (raw.quote !== evidence.quote) raw = { ...raw, quote: evidence.quote };
    const start = evidence.passageStart ?? text.indexOf(raw.quote);
    let left = start, right = start + raw.quote.length;
    while (left && !end.test(text[left - 1])) left--;
    if (!end.test(raw.quote.at(-1))) while (right < text.length && !end.test(text[right - 1])) right++;
    let scope = text.slice(left, right);
    const card = raw.source === 'card';
    const previous = text.slice(0, left).trimEnd();
    const roleName = names(characterId, context, card && '{{char}}');
    const player = names(targetId, context, card && ['{{user}}', 'user']);
    // A labelled paragraph can identify its subject even when the quoted
    // fact is the second numbered item in the paragraph.
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    const actorHeading = new RegExp('^\\s*' + roleName + '\\s*[:：]', 'u').test(text.slice(lineStart, right));
    const antecedent = previous.split(end).map(x => x.trim()).filter(Boolean).at(-1) ?? '';
    const ownHeading = new RegExp('^' + roleName + '[：:]?$', 'u').test(antecedent);
    const ownDescription = new RegExp('^' + roleName + '(?:[（(]|今年|\\d+岁|独自|一人)', 'u').test(antecedent)
        && !/(?:听到|听见|遇见|交谈|告诉|问|要求|看着|望着|提到|说道)/u.test(antecedent);
    const messages = raw.source === 'history' ? context.bootstrapByRef : raw.source === 'current' ? context.current : null;
    const message = messages?.get(raw.messageRef);
    const self = !previous && message?.speakerId === characterId && !message.isUser;
    const actor = '(?:' + roleName + (ownDescription || ownHeading ? '|他|她|\\bTA\\b' : '') + (self ? '|我|\\bI\\b' : '') + ')';
    const role = context.roles.find(item => item.characterId === characterId);
    const primary = (Array.isArray(role?.materials) ? role.materials : [role?.materials]).filter(nonempty);
    // Role-owned description bullets often omit the owner before a directed
    // predicate. Scenario/world material has no such implicit speaker.
    const directedClause = new RegExp('(?:^|[，,：:])\\s*(?:对(?:待)?|面对)\\s*' + player, 'iu').test(raw.quote);
    const impliedActor = actorHeading || (card && (!previous || ownHeading || ownDescription
        || (raw.materialIndex < primary.length && directedClause)));
    const ownEntry = card && isOwnedPlayerEntry({text,evidence},characterId,targetId,context);
    const rosterFact = ownEntry && relationshipListItem(raw.quote);
    const rosterSigns = rosterFact ? ownedEntryDirections(rosterFact, field, roleName, player) : new Set();
    // If the owner is supplied by the card itself, a model may copy the owner's
    // name or the predicate into actorQuote. A grounded roster reading still stands.
    let supplied = raw.fieldEvidence;
    if (ownEntry && supplied?.actorQuote && !raw.quote.includes(supplied.actorQuote)
        && ownerNames(characterId,context).includes(supplied.actorQuote)) {
        const {actorQuote, ...rest} = supplied;
        supplied = rest;
    }
    if (rosterSigns.size && nonempty(supplied?.actorQuote) && nonempty(supplied?.predicateQuote)
        && supplied.predicateQuote.includes(supplied.actorQuote)) {
        const {actorQuote, ...rest} = supplied;
        supplied = rest;
    }
    const witness = nominatedWitness(supplied, raw.quote);
    if (!witness) return reject('witness');
    const hasActor = new RegExp(actor, 'iu'), hasPlayer = new RegExp(player, 'iu');
    // A long nomination may contain several separately numbered assertions.
    // Attach the nominated predicate to its own complete semicolon-delimited
    // statement, including the parties and any preceding negation within it.
    if (witness.predicateQuote && /[；;]/u.test(scope)) {
        const statements = scope.split(/[；;]/u).filter(part => part.includes(witness.predicateQuote));
        if (statements.length !== 1) return reject();
        const part = statements[0];
        if (hasPlayer.test(part) && (hasActor.test(part) || actorHeading || impliedActor)) scope = part;
        else return reject();
    }
    const pronoun = /^(?:他|她|TA|对方|我|你|私|彼|彼女|相手|I|me|you|she|he|her|him|they|them)$/iu;
    const others = [...context.roles, ...context.knownTargets].filter(r => r.characterId !== characterId && r.characterId !== targetId);
    const containsOther = part => others.some(r => new RegExp(names(r.characterId, context), 'iu').test(part));
    const predicate = witness.predicateQuote ?? raw.quote;
    const offset = raw.quote.indexOf(predicate);
    const scene = offset >= 0 && offset === raw.quote.lastIndexOf(predicate)
        ? relationshipEvidenceContext(source, { start: offset, end: offset + predicate.length }, characterId, context) : null;
    const pairIn = text => new RegExp(roleName, 'iu').test(text) && hasPlayer.test(text) && !containsOther(text);
    const namedPair = scene && (pairIn(scene.current) || pairIn(scene.previous + scene.current));
    const resolvedActor = namedPair && pronoun.test(witness.actorQuote ?? '');
    const resolvedTarget = namedPair && pronoun.test(witness.targetQuote ?? '');
    if (!(impliedActor || ownEntry || hasActor.test(raw.quote) || resolvedActor) || !(hasPlayer.test(raw.quote) || resolvedTarget)
        || (witness.actorQuote && !hasActor.test(witness.actorQuote) && !pronoun.test(witness.actorQuote))
        || (witness.targetQuote && !hasPlayer.test(witness.targetQuote) && !pronoun.test(witness.targetQuote))
        || (witness.actorQuote && witness.actorQuote === witness.targetQuote)) return reject('attribution');
    // In a cited passage an author counter can sit beside an independent
    // qualitative statement. Discard only a complete numeric clause. Keep
    // qualifiers, negatives and conditions attached to any remaining prose.
    const counter = new RegExp('(^|[（(，,；;])\\s*(?:(?:(?:' + roleName + '|' + player + ')的?)?'
        + '(?:攻略值|攻略进度|好感度)\\s*[:：]?\\s*[+−-]?\\d+(?:\\.\\d+)?\\s*[%％]?'
        + '|(?:当前)?阶段[一二三四五六七八九十\\d]+\\s*[:：][^，,；;。（）()]+)\\s*(?=[）)，,；;。.!！\\n]|$)', 'gu');
    const withoutCounters = value => value.replace(counter, '$1');
    let passage = witness.predicateQuote || raw.quote;
    if (scope !== withoutCounters(scope)) {
        if (!witness.predicateQuote) return reject();
        passage = withoutCounters(witness.predicateQuote).replace(/^[，,；;\s]+|[，,；;\s]+$/gu, '');
        if (!passage || !withoutCounters(scope).includes(passage)) return reject();
        scope = withoutCounters(scope);
    }
    if (citesOnlyCorrelation(scope, witness.predicateQuote, field, part =>
        !nonFact.test(part) && directionsIn(part, field, actor, player, impliedActor).has(Math.sign(value)))) return reject();
    if (nonFact.test(scope) || /[？?]/u.test(scope)) {
        // A sentence may contain an established attitude and an unrelated later
        // event. Require a complete, independently attributable factual clause.
        if (/^(?:如果|倘若|假如|假设|要是|据说|听说|难道|是否|if\b|suppose\b|rumou?r\b)/iu.test(scope.trim())
            || /^[^，。；;：:]*?(?:否认|编造|声称|猜测)[，,:：“「]/u.test(scope.trim())) return reject();
        const independent = scope.split(/[，,；;。.!！\n]/u).map(x => x.trim()).filter(clause => clause
            && !nonFact.test(clause) && !/[？?]/u.test(clause) && raw.quote.includes(clause)
            && ((hasActor.test(clause) && hasPlayer.test(clause)) || (namedPair && witness.predicateQuote
                && (hasActor.test(clause) || resolvedActor) && (hasPlayer.test(clause) || resolvedTarget)))
            && (!witness.predicateQuote || clause.includes(witness.predicateQuote)));
        if (independent.length !== 1 || (!witness.predicateQuote && /[？?]\s*$/u.test(scope))) return reject();
        scope = independent[0];
    }
    if (/(?:这一刻|刚才|一时间|一时之间|那一瞬|当下|刹那|因此|于是|从这一刻起|\b(?:at that moment|for an instant|suddenly)\b)/iu.test(scope)
        && !durable.test(scope)) return reject();
    const pair = new RegExp(roleName + '|' + player, 'gu');
    const third = containsOther(scope);
    const direct = directionsIn(scope, field, actor, player, impliedActor);
    for (const sign of rosterSigns) direct.add(sign);
    const reverse = directionsIn(scope, field, player, actor, false);
    if (raw.fieldEvidence?.observed === false) return reject();
    if (direct.size > 1 || (direct.size === 1 && !direct.has(Math.sign(value))) || (!direct.size && reverse.size)) return reject();
    if (context.relationshipBasisVersion === 1 && !direct.size) {
        // Open-ended wording needs an attributable, attitudinal predicate. Mere
        // co-occurrence of both names cannot verify any of the six dimensions.
        if (!nonempty(raw.fieldEvidence?.reason) || !nonempty(witness.predicateQuote)
            || !nonempty(witness.targetQuote) || (!impliedActor && !nonempty(witness.actorQuote))
            || [witness.actorQuote,witness.targetQuote].includes(witness.predicateQuote)) return reject('witness');
    }
    if (!direct.size && third && (!witness.predicateQuote || !(actorHeading || hasActor.test(witness.actorQuote ?? '')) || !hasPlayer.test(witness.targetQuote ?? '')
        || containsOther(passage))) return reject('attribution');
    const withoutPair = passage.replace(pair, '');
    if (!withoutPair.replace(/(?:[与跟和同、\s，。：:,.&]|and\b)+/giu, '') || identity.test(withoutPair) || identity.test(raw.quote.replace(pair, ''))
        || (!direct.size && new RegExp(player + '的(?:老师|父母|亲人|衣服|朋友|同事|妹妹|弟弟|姐姐|哥哥)', 'u').test(passage))) return reject();
    if (!allowAction && !direct.size && immediateAct.test(raw.quote) && !durable.test(raw.quote)
        && (!witness.predicateQuote || !raw.quote.split(/[，,。.!；;]/u).some(part => part.includes(passage) && !immediateAct.test(part)))) return reject();
    // Specific evidence for a different native field cannot fill a missing
    // one. Unfamiliar wording and language remain the judge's semantic task.
    if (!direct.size && Object.keys(vocabulary).some(other => other !== field
        && (directionsIn(passage, other, actor, player, impliedActor).size
            || (rosterFact && ownedEntryDirections(rosterFact, other, roleName, player).size)))) return reject();
    return { field, value, source: raw.source, ...evidence, ...(Object.keys(witness).length && { fieldEvidence: witness }) };
}

export function readRelationshipBaseline(raw, characterId, targetId, context) {
    if (raw?.supportingEvidence === undefined) return readBaselineFact(raw, characterId, targetId, context, false);
    const reject = () => context.report('unverified-relationship-support', { characterId, fields: [raw.field] });
    if (!isRecord(raw) || !nonempty(raw.quote)) return reject();
    if (!Array.isArray(raw.supportingEvidence)) {
        reject();
        return readBaselineFact(raw, characterId, targetId, context, false);
    }
    const supporting = [];
    for (const item of raw.supportingEvidence) {
        const verified = isRecord(item)
            ? readBaselineFact({ ...item, field: raw.field, value: raw.value }, characterId, targetId, context, false) : reject();
        if (verified && !supporting.some(prior => sharesRelationshipEvidence(prior, verified))) supporting.push(verified);
    }
    // A separate substantiated, owner-bound attitude can explain an otherwise
    // ambiguous act. A repeated quote about the very same act cannot.
    const independent = supporting.some(fact => fact.quote !== raw.quote && !fact.quote.includes(raw.quote)
        && !raw.quote?.includes(fact.quote));
    const primary = readBaselineFact(raw, characterId, targetId, context, independent);
    if (!primary) return null;
    const other = supporting.filter(fact => !sharesRelationshipEvidence(primary, fact));
    return other.length ? { ...primary, supportingEvidence: other } : primary;
}

export function reconcileRelationshipBaselines(characters, report) {
    const actors = new Map();
    for (const row of characters) {
        if (!actors.has(row.characterId)) actors.set(row.characterId, []);
        actors.get(row.characterId).push(row);
    }
    for (const [characterId, rows] of actors) {
        const fields = new Map(), groups = new Map();
        for (const baseline of rows.flatMap(row => row.baselines ?? []).flatMap(baselineClaims)) {
            if (!groups.has(baseline.field)) groups.set(baseline.field, []);
            groups.get(baseline.field).push(baseline);
        }
        const changes = rows.flatMap(row => row.effects).filter(isRelationshipChangeEvidence);
        for (const [field, group] of groups) {
            if (new Set(group.map(row => row.value)).size > 1) {
                report('conflicting-relationship-baseline', { characterId, fields: [field] });
                continue;
            }
            const retained = group.filter(row => !changes.some(effect => sharesRelationshipEvidence(row, effect)));
            if (retained.length) fields.set(field, combineBaselineClaims(retained));
        }
        for (const row of rows) {
            delete row.baselines;
            row.effects = row.effects.filter(effect => ![...fields.values()].some(basis => sharesRelationshipEvidence(basis, effect)));
        }
        if (fields.size) rows[0].baselines = [...fields.values()];
    }
}
