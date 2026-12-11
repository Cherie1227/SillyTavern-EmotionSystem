import { sha256 } from '../domain/history/digest.js';
import { backgroundProvenance, exactEvidence, isRecord, nonempty, ownerNames, restoreQuoteFormatting, uniqueSourceQuote } from './response-evidence.js';
import { independentRelationshipSupport, readOpenRelationshipFact, relationshipEvidenceContext, relationshipPairBasisIssue } from './relationship-effect-basis.js';
import { RELATIONSHIP_FIELDS } from '../domain/relationship/values.js';

const grades = new Set(['daily', 'light', 'meaningful', 'major', 'decisive']);
const attitudes = {
    liking: ['好感|喜欢|喜爱', '反感|不喜欢|厌弃|厌烦'],
    trust: ['信任|信赖|相信', '不信任|不信|怀疑|戒备'],
    respect: ['尊重|敬重|敬意', '不敬|蔑视|看不起'],
    attachment: ['依恋|依赖|离不开|牵挂', '疏离'],
    tension: ['紧张|别扭|不安', '自在|坦然'],
    resentment: ['积怨|怨恨|怨言|记恨|心结', '释怀'],
};
const englishAttitudes = {
    liking: ['likes?|liked', 'dislikes?|disliked'], trust: ['trusts?|trusted', 'distrusts?|distrusted'],
    respect: ['respects?|respected', 'disrespects?|disrespected'], attachment: ['is attached to', 'is detached from'],
    tension: ['is tense around', 'is relaxed around'], resentment: ['resents?|resented', 'forgives?|forgave'],
};
const stageWords = [
    '陌生人?|素不相识|从未见过面|尚无往来',
    '初识|初次接触|初次见面|第一次见面|刚刚?(?:认识|结识|相识)|相识|彼此认识',
    '熟识|熟悉|熟人|老相识|相识多年|认识已久|彼此熟识',
    '亲近', '亲密',
];
const endMark = /[。！？.!?；;\n]/u;
export function relationshipInitializationTargets(frame, roles) {
    if (frame.allowRelationshipInitialization !== true || !nonempty(frame.currentUserId)
        || frame.currentUserId === '__user__') return [];
    return roles.flatMap(({ characterId, modules }) => {
        if (characterId === frame.currentUserId || characterId === '__user__' || !modules.includes('relationship')
            || (frame.relationshipInitIds && !frame.relationshipInitIds.includes(characterId))) return [];
        const stage = !frame.relationshipStageInitIds || frame.relationshipStageInitIds.includes(characterId);
        const fields = RELATIONSHIP_FIELDS.filter(field => !frame.relationshipBaselineFields
            || frame.relationshipBaselineFields[characterId]?.includes(field));
        return stage || fields.length ? [{ characterId, stage, fields }] : [];
    });
}

const escape = word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function namesOf(id, context, token) {
    const names = ownerNames(id, context);
    if (token) names.push(token);
    return names.length ? '(?:' + names.sort((a, b) => b.length - a.length).map(escape).join('|') + ')' : '(?!)';
}

// Always inspect the complete sentence, even if a shorter nomination removed its negation or object.
function locate(text, quote, passageStart) {
    const start = passageStart ?? text.indexOf(quote);
    if (start < 0 || text.slice(start, start + quote.length) !== quote ||
        (passageStart === undefined && text.indexOf(quote, start + 1) >= 0)) return null;
    let left = start;
    while (left > 0 && !endMark.test(text[left - 1])) left--;
    if (text.slice(left, start).trim()) return null;
    const match = /^[^。！？.!?；;\n]+/u.exec(text.slice(start));
    if (!match) return null;
    const sentence = match[0].trim();
    if (quote.trim().replace(/[。！？.!?；;]+$/u, '') !== sentence) return null;
    const mark = text[start + match[0].length];
    if (mark === '？' || mark === '?') return null;
    return { start, sentence };
}

function readFact(raw, matter, context) {
    const evidence = exactEvidence(raw, context);
    if (!evidence) return null;
    const message = context.current.get(evidence.messageRef);
    const located = locate(message.text, evidence.quote, evidence.passageStart);
    if (!located) return context.report('ambiguous-relationship-fact');
    const { start, sentence } = located;
    const factKey = sha256(JSON.stringify([evidence.messageRef, message.turnId ?? message.variant?.turnId
        ?? sha256(message.text), start, sentence]));
    return {
        ...evidence, factKey, matter, position: start, messageOrder: [...context.current.keys()].indexOf(evidence.messageRef),
        ...(nonempty(message.sceneId) && { sceneId: message.sceneId }),
        ...(nonempty(message.sourceId) && { sourceId: message.sourceId }),
    };
}

const increases = '多了一分|多了几分|增加了|增添了|加深了|产生了|有了|变得更|越来越|更加|更';
const decreases = '少了一分|少了几分|减少了|减弱了|失去了|不再';
const changeWords = '(?:' + increases + '|' + decreases + ')';
const add = new RegExp('^(?:' + increases + ')$', 'u');

// Deliberately match an entire attributed clause. Merely liking the user's coat is not liking the user.
function attitudeReading(clause, actor, user, field) {
    for (const [i, terms] of attitudes[field].entries()) {
        const polarity = i === 0 ? 1 : -1;
        const word = '(?:' + terms + ')';
        const marker = '(?:从此|因此|终于|如今|现在|自此)?';
        const prefix = '^' + actor + '\\s*' + marker + '(?:心里|心底|打心底里|发自内心地|渐渐地?|明显地?)?(?:感到)?';
        const prior = '(?:很|仍然|一直)?';
        const forms = [
            prefix + '(?:对|向)' + user + '\\s*' + marker + '(' + changeWords + ')?' + prior + word + '(?:了)?$',
            prefix + '(' + changeWords + ')?' + prior + word + '\\s*' + user + '(?:了)?$',
        ];
        for (const form of forms) {
            const match = new RegExp(form, 'u').exec(clause);
            if (match) {
                const change = match[1];
                return { direction: (change && !add.test(change) ? -1 : 1) * polarity, shift: !!change };
            }
        }
        const en = new RegExp('^' + actor + '\\s+(?:(no longer|increasingly)\\s+)?(?:'
            + englishAttitudes[field][i] + ')\\s+' + user + '$', 'iu').exec(clause);
        if (en) return { direction: (en[1]?.toLowerCase() === 'no longer' ? -1 : 1) * polarity, shift: !!en[1] };
    }
    return null;
}

// Concrete consequences and relationship-changing acts need a separately attributable attitude.
// Speaker identity alone does not establish who performed a narrated act.
const actKinds = [
    ['divorce-registration', '(?:已正式)?与T(?:正式)?(?:办理|完成)了离婚登记'],
    ['promise-fulfilled', '(?:兑现|履行)了?对T的承诺'],
    ['apology', '(?:向T(?:当面|郑重地?)?道(?:了歉|歉)|当面向T道歉)'],
    ['key-entrustment', '(?:把|将)(?:保管的|备用|备份|家里的|自己的)?钥匙(?:交给|托付给|递给)了?T(?:代为|替其)?(?:保管)?'],
    ['returned-deposit', '向T归还了?代管的财物'],
    ['requested-help', '向T求助'],
];

function supportingAct(clause, actor, user) {
    for (const [who, whom, side] of [[actor, user, 'actor'], [user, actor, 'user']]) {
        const prefix = '^(?:因为|由于)?' + who + '(?:已经|亲自|默默地?|郑重地?|悄悄地?)?';
        for (const [kind, pattern] of actKinds) {
            if (new RegExp(prefix + '(?:' + pattern.replaceAll('T', whom) + ')$', 'u').test(clause)) {
                return { kind, side };
            }
        }
    }
    return null;
}

const uncertain = /[“”「」『』"？?]|假如|如果|假装|假设|要是|若是|可能|据说|听说|声称|开玩笑|打算|并没有|从没有|未曾|并未|没有|未必|并非|才怪|是否/u;
const adverb = '(?:亲自|郑重地?|默默地?|悄悄地?|主动地?|当面|特意)?';

function weakAction(effect, clause, actor, user) {
    const verb = effect.actionQuote;
    if (!nonempty(verb) || !/^[\p{Script=Han}]{1,12}$/u.test(verb)) return false;
    const dest = new RegExp('^' + actor + adverb + '(?:向|对|给|为)' + user + adverb
        + escape(verb) + '了([\\p{Script=Han}]{1,24})$', 'u').exec(clause);
    if (!dest) return false;
    const object = dest[1];
    // Validate what the act conveys, not just who performed it. A wave has no signed field.
    if (effect.field === 'trust' && effect.direction === 1 && /^(?:托付|委托|移交)$/u.test(verb)) {
        const item = /^(?:自己|本人)?(?:唯一的?|私人的?|随身的?|家里的?)?(备用钥匙|保险柜钥匙|重要信物|保密文件)$/u.exec(object);
        if (!item) return null;
        if (item[1].endsWith('钥匙')) return 'actor:key-entrustment';
        return item[1] === '保密文件' ? 'actor:document-entrustment' : 'actor:token-entrustment';
    }
    if (effect.field === 'trust' && effect.direction === -1 && /^(?:撤销|撤回|收回)$/u.test(verb)) {
        return /^(?:此前的|原有的|全部)?(?:授权|代管权)$/u.test(object) ? 'actor:authorization-withdrawn' : null;
    }
    if (!/^(?:表达|表露|流露|袒露|表明)$/u.test(verb)) return false;
    const terms = attitudes[effect.field][effect.direction === 1 ? 0 : 1];
    return new RegExp('^(?:自己|内心|心里)?(?:的)?(?:深深的|强烈的|些许)?(?:' + terms + ')(?:之情)?$', 'u').test(object)
        ? 'attitude:' + effect.field + ':' + effect.direction : null;
}

function classify(characterId, targetId, effect, fact, context) {
    const { field } = effect;
    const actor = namesOf(characterId, context);
    const user = namesOf(targetId, context);
    const sentence = fact.quote.trim().replace(/[。！？.!?；;]+$/u, '');
    if (uncertain.test(sentence)) return null;
    const clauses = sentence.split(/[，,]/u).map(clause => clause.trim());
    if (clauses.length > 1 && /^在[\p{Script=Han}]{1,12}(?:现场|室内|室外|途中|期间|时候|时)$/u.test(clauses[0])) clauses.shift();
    const readings = clauses.map(clause => attitudeReading(clause, actor, user, field));
    const selected = readings.findIndex(Boolean);
    if (selected < 0) {
        if (clauses.length !== 1) return null;
        const act = supportingAct(clauses[0], actor, user);
        if (act) {
            if (act.kind === 'key-entrustment' && act.side === 'actor' && field === 'trust') {
                return { direction: 1, factKind: act.side + ':' + act.kind };
            }
            return null;
        }
        const kind = weakAction(effect, clauses[0], actor, user);
        if (kind) return { direction: effect.direction, factKind: kind };
        return null;
    }
    if (readings.filter(Boolean).length !== 1) return null;
    const reading = readings[selected];
    const acts = [];
    for (const [index, clause] of clauses.entries()) {
        if (index === selected) continue;
        const act = supportingAct(clause, actor, user);
        if (act) acts.push(act);
        // An additional independent action need not prove the preceding explicit attitude.
        // Keep the whole quote, but never count that extra clause as corroboration.
        else if (index <= selected || !/^(?:也|同时|并且|愿意(?:把|将))/u.test(clause)
            || /装作|演戏|表演|演给|谎|否认|掩饰|伪装|并不|其实不|其实没|不是/u.test(sentence)) return null;
    }
    const reaction = reading.shift && acts.length > 0;
    const kind = acts.map(act => act.side + ':' + act.kind).sort().join('+');
    return {
        ...reading, factKind: kind || 'attitude:' + field + ':' + reading.direction,
        reaction, irreversible: reaction && field === 'attachment' && reading.direction === -1
            && acts.some(act => act.kind === 'divorce-registration'),
        judgement: reaction && /从此|自此|终于/u.test(clauses[selected]),
    };
}

function identify(fact, reading, characterId, targetId, context) {
    if (!reading.factKind) return fact;
    const message = context.current.get(fact.messageRef);
    return { ...fact, factKind: reading.factKind, factKey: sha256(JSON.stringify([
        fact.messageRef, message.turnId ?? message.variant?.turnId ?? sha256(message.text),
        characterId, targetId, reading.factKind,
    ])) };
}

export function availableRelationshipFacts(frame) {
    return (Array.isArray(frame.relationshipFacts) ? frame.relationshipFacts : []).filter(row =>
        isRecord(row) && row.targetId === frame.currentUserId && row.characterId !== row.targetId && nonempty(row.characterId)
        && RELATIONSHIP_FIELDS.includes(row.field) && nonempty(row.factKey) && nonempty(row.evidenceId)
        && nonempty(row.matter) && nonempty(row.messageRef) && nonempty(row.quote));
}

function readGradeEvidence(effect, characterId, targetId, fact, reading, context) {
    const proof = {};
    const corroboration = [];
    function accepted(raw, role) {
        if (!isRecord(raw)) return null;
        if (nonempty(raw.evidenceRef)) {
            if (role) return null; // Grade-defining change must be attested by the current event.
            const matches = availableRelationshipFacts(context).filter(row => row.evidenceId === raw.evidenceRef
                && row.characterId === characterId && row.field === effect.field && row.direction === effect.direction);
            return matches.length === 1 ? matches[0] : null;
        }
        if (Object.hasOwn(raw, 'basis')) {
            if ((raw.field !== undefined && raw.field !== effect.field)
                || (raw.direction !== undefined && raw.direction !== effect.direction)
                || (raw.targetId !== undefined && raw.targetId !== targetId)
                || (raw.characterId !== undefined && raw.characterId !== characterId)) return null;
            const other = readOpenRelationshipFact({ ...raw, field: effect.field, direction: effect.direction },
                characterId, targetId, context);
            return other && (!role || other.reading[role]) && nonempty(raw.matter) ? other.fact : null;
        }
        const other = readFact(raw, nonempty(raw.matter) ? raw.matter : effect.matter, context);
        if (!other) return null;
        const assessment = other.evidenceId === fact.evidenceId ? reading : classify(characterId, targetId, effect, other, context);
        if (!assessment || assessment.direction !== effect.direction || (role && !assessment[role])) return null;
        return identify(other, assessment, characterId, targetId, context);
    }
    for (const role of ['reaction', 'judgement', 'irreversible']) {
        if (reading.open) {
            if (reading[role]) proof[role] = fact;
            continue;
        }
        if (!effect.proof?.[role]) continue;
        // A separate verified occurrence can corroborate, but cannot lend its grade to an unrelated main event.
        const candidate = accepted(effect.proof[role], role);
        if (candidate?.factKey === fact.factKey) proof[role] = candidate;
        else context.report('unverified-relationship-' + role);
    }
    for (const row of Array.isArray(effect.corroboration) ? effect.corroboration : []) {
        const source = accepted(row);
        const candidate = reading.open ? independentRelationshipSupport(fact, source, row) : source;
        if (candidate && candidate.factKey !== fact.factKey && !corroboration.some(item => item.factKey === candidate.factKey)) corroboration.push(candidate);
        else context.report('unverified-relationship-corroboration');
    }
    return { ...(Object.keys(proof).length && { proof }), ...(corroboration.length && { corroboration }) };
}

export function verifyRelationshipEffect(effect, targetId, context) {
    if (!isRecord(effect) || !RELATIONSHIP_FIELDS.includes(effect.field) || ![1, -1].includes(effect.direction)
        || !nonempty(effect.matter) || (effect.grade !== undefined && !grades.has(effect.grade))
        || (effect.targetId !== undefined && effect.targetId !== targetId)) return context.report('invalid-relationship-effect');
    return true;
}

export function readRelationshipEvent(effect, characterId, targetId, context) {
    const repeated = effect.basis?.repeatedEvidenceRef;
    if (nonempty(repeated) && availableRelationshipFacts(context).some(prior => prior.evidenceId === repeated
        && prior.characterId === characterId && prior.targetId === targetId && prior.field === effect.field)) {
        return context.report('repeated-relationship-fact');
    }
    if (effect.basis?.observed === false ||
        (nonempty(effect.basis?.owner) && !ownerNames(characterId,context).includes(effect.basis.owner)) ||
        (nonempty(effect.basis?.target) && !ownerNames(targetId,context).includes(effect.basis.target))) {
        return context.report('unverified-relationship-attribution');
    }
    if (isRecord(effect.basis) && nonempty(effect.basis.fact) && nonempty(effect.basis.indicator)) {
        const event = readOpenRelationshipFact(effect, characterId, targetId, context);
        if (!event) return context.report('unverified-relationship-attribution');
        return { ...event.fact, ...(event.reading.shift && { explicitShift: true }),
            ...readGradeEvidence(effect, characterId, targetId, event.fact, event.reading, context) };
    }
    const fact = readFact(effect, effect.matter, context);
    if (!fact) return null;
    let reading = classify(characterId, targetId, effect, fact, context);
    if (typeof context.verifyRelationshipTarget === 'function') {
        const message = context.current.get(fact.messageRef);
        if (context.verifyRelationshipTarget({ characterId, targetId, effect, message }) !== true) return context.report('unverified-relationship-attribution');
        reading ??= { direction: effect.direction };
    }
    if (!reading || reading.direction !== effect.direction) return context.report('unverified-relationship-attribution');
    const primary = identify(fact, reading, characterId, targetId, context);
    return { ...primary, ...(reading.shift && { explicitShift: true }), ...readGradeEvidence(effect, characterId, targetId, primary, reading, context) };
}

/** Recheck the original accepted facts under the same D7 attribution and grading rules. */
export function readHistoricalRelationshipEvent(effect, characterId, targetId, candidate, context) {
    const records = effect.evidenceRefs.map(id => candidate.evidenceRefs.find(ref => ref?.evidenceId === id));
    if (records.some(ref => !ref?.message || ref.message.messageRef !== ref.messageRef
        || ref.characterId !== characterId || ref.targetId !== targetId)) return null;
    const current = new Map(records.map(ref => [ref.messageRef, ref.message]));
    const archived = { ...context, current, relationshipFacts: [] };
    const [primary, ...others] = records;
    const quoted = ref => ({ messageRef: ref.messageRef, quote: ref.quote,
        ...(Number.isInteger(ref.passageStart) && { passageStart: ref.passageStart, passageEnd: ref.passageEnd }) });
    const proof = {};
    for (const key of ['reaction', 'judgement', 'irreversible']) {
        if (effect.proof?.[key]?.evidenceRef === primary.evidenceId) proof[key] = quoted(primary);
    }
    const event = readRelationshipEvent({ ...effect, ...quoted(primary), proof,
        corroboration: others.map(ref => ({ ...quoted(ref), matter: ref.sourceId })) }, characterId, targetId, archived);
    if (!event || event.evidenceId !== primary.evidenceId) return null;
    return { ...event, sceneId: primary.sceneId, storyMinute: primary.storyMinute, originTurnId: primary.turnId,
        lineage: records.flatMap(ref => ref.lineage ?? []), candidateRef: candidate.candidateId, evidenceRefs: effect.evidenceRefs };
}

function stageMatches(stage, characterId, targetId, text, card, context) {
    const actor = namesOf(characterId, context, card && '{{char}}');
    const user = namesOf(targetId, context, card && '{{user}}');
    const connector = '\\s*(?:与|和|跟|同)\\s*';
    const pair = '(?:' + actor + connector + user + '|' + user + connector + actor + ')';
    const stagePattern = '(?:' + stageWords[stage] + ')';
    if (card && new RegExp('^(?:与|和)' + user + '(?:的)?关系\\s*[:：]\\s*(?:十分|很|相当)?' + stagePattern + '$', 'u').test(text)) return true;
    return new RegExp('^' + pair + '\\s*(?:(?:的)?关系)?(?:现在|目前)?(?:是|为|处于|十分|很|相当|已是|已经|早已是)?'
        + stagePattern + '(?:阶段|关系)?$', 'u').test(text);
}

/** Existing card indices stay stable. Scenario evidence is available to relationship readers only. */
export function relationshipMaterialsOf(role) {
    const primary = Array.isArray(role?.materials) ? role.materials : [role?.materials];
    const extra = Array.isArray(role?.relationshipMaterials) ? role.relationshipMaterials : [];
    return [...primary, ...extra].filter(nonempty);
}

// This shortcut is only for an independently attributed, complete fact. Keep
// the depth cue attached to the pair's own predicate, including joint activity
// described with a pair pronoun. Other wording is eligible for semantic review.
function witnessedDepth(stage, basis, characterId, targetId, card, context, linked) {
    if (!basis || ![2, 3, 4].includes(stage)) return false;
    const fact = basis.fact?.trim().replace(/[。.!；;]+$/u, '');
    if (!fact || /[？?“”「」]|如果|假如|据说|假装|扮演|声称|以为|不再|并非|并不|没有|还没|尚未|打算|计划|希望|将(?:来|要)|下次/u.test(fact)) return false;
    const actor = namesOf(characterId, context, card && '{{char}}');
    const player = namesOf(targetId, context, card && '{{user}}');
    const pair = new RegExp('^(?:' + actor + '\\s*(?:和|与|跟|同)\\s*' + player + '|' + player
        + '\\s*(?:和|与|跟|同)\\s*' + actor + '|他们(?:俩)?|她们(?:俩)?|两人|二人|双方|彼此)', 'u');
    const subject = pair.exec(fact);
    if (!subject && !linked) return false;
    const predicate = fact.slice(subject?.[0].length ?? 0).trim();
    const frequency = '(?:每天|每晚|每周(?:末)?|经常|常常|时常|总是|总会|多次|反复|一向|一直)';
    if (stage === 2) {
        if (subject && /^(?:早已|已经|已|早就)?(?:彼此)?(?:熟识|熟悉|相识|相知)(?:多年|已久|很久)$/u.test(predicate)) return true;
        const action = new RegExp('^(?:最近|近期|此前|过去|确实)*' + frequency +
            '(?:都|会|曾|一向|确实)*(?:(?:把[^，。；！？]+?)?(?:一起|一同|共同|结伴)|(?:与|同|跟)(?:对方|彼此|他|她)(?!的))', 'u');
        return action.test(predicate) && !/邀请|邀约|约定|商定将|说起|听说|盼望/u.test(predicate);
    }
    if (!subject) return false;
    if (stage === 3) return /^(?:(?:一向|一直|总是|总能|经常|都|能|愿意|会))*(?:(?:向对方|向彼此|互相|相互|彼此)(?:敞开心扉|倾诉心事|吐露心声|交心|信赖|扶持)|无话不谈|互诉心事)$/u.test(predicate);
    return /^(?:的?关系)?(?:一向|一直|已经|十分|相当|非常|很)*(?:亲密(?:无间)?|相濡以沫|相依为命|相守多年)$/u.test(predicate);
}

// A second opinion cannot promote an invitation or an explicitly disowned
// assertion by repeating it. Inspect the source sentence around a subclause.
function unsupportedDepth(stage, source, fact, characterId, context) {
    const start = fact ? source.evidence.quote.indexOf(fact) : -1;
    if (stage < 1 || start < 0) return false;
    const sentence = relationshipEvidenceContext(source, { start, end: start + fact.length }, characterId, context)?.current?.trim();
    if (!sentence) return false;
    if (/^(?:如果|假设|假如|要是|倘若|据说|听说|示例|例如|if\b|suppose\b)/iu.test(sentence)
        || /(?:只是|其实是|全是|纯属)(?:他的|她的|两人的)?(?:想象|假设|谎言|演戏|表演|玩笑)|(?:那|这)(?:并不|不)是真的/u.test(sentence)) return true;
    if (stage < 2 || !/邀请|邀约|约好|约定|invited?\b/iu.test(fact)) return false;
    // A sentence about repeatedly inviting someone, or which independently
    // establishes their history, must remain eligible for semantic review.
    return !/[，,；;。.!?].+\p{L}/u.test(fact) && !/经常|每[周天晚月年]|多次|一直|总是|多年|熟识|熟悉|亲密|亲近|相依|often|regularly|years/iu.test(fact);
}

// Look for an actual interaction of this pair. A name elsewhere in the same
// message, a card's game stage or the reply's speaker alone cannot bind an act.
function narrativeStageMatches(stage, characterId, targetId, text, evidence, card, context) {
    if (stage === 0) return false;
    const start = evidence.passageStart ?? text.indexOf(evidence.quote);
    if (start < 0 || (!Number.isSafeInteger(evidence.passageStart) && text.indexOf(evidence.quote, start + 1) !== -1)) return false;
    const prefix = text.slice(0, start);
    if (prefix && !/[。！？.!?；;\r\n]\s*$/u.test(prefix)) return false;
    const suffix = text.slice(start + evidence.quote.length);
    if (!/[。！？.!?；;\r\n]\s*$/u.test(evidence.quote) && suffix.trimStart() && !/^\s*[。！？.!?；;\r\n]/u.test(suffix)) return false;

    const actor = namesOf(characterId, context, card && '{{char}}');
    const user = namesOf(targetId, context, card && '{{user}}');
    const uncertainFact = /如果|假如|假设|要是|或许|也许|可能|听说|据说|声称|玩笑|想象|梦见|假装|假扮|扮演|伪装|误以为|以为|误会|否认|设想|假定|希望|想要|计划|打算|并非|不是|没有|并没|从未|未曾|不再|还没|尚未|if\b|would\b|pretend|never\b/iu;
    const gameValue = /攻略值|好感度?\s*[:：%％\d]|(?:阶段|stage)\s*[一二三四五\d]+/iu;
    const repeated = /经常|时常|总是|常常|(?:近期|最近)常|多次|反复|每(?:周|天|晚)|照例|一向|多年|一直|often|regularly|every (?:day|week)/iu;
    const close = /(?:彼此|相互|互相)(?:信赖|信任|倾诉|依靠|扶持|照顾)|互诉心事|无话不谈|交心|分享秘密/u;
    const intimate = /相依为命|相濡以沫|相伴终生|相守多年/u;
    const joint = '(?:' + actor + '\\s*(?:跟|和|与|同|and)\\s*' + user + '|' + user + '\\s*(?:跟|和|与|同|and)\\s*' + actor + ')';
    const modifiers = '(?:先前|此前|随后|已经|刚刚|刚|开始|曾经|主动|特意|再次|也|又|仍然|近期|最近|常常|时常|经常|常|多次|反复|每周末?|每天|每晚|总是|一直|多年|照例|一向|都|会)*';
    const shared = new RegExp('^' + joint + '(?:两人|两个人)?' + modifiers + '(?:一起|一同|互相|相互|彼此|在一起)?'
        + '(?:见面|聊天|联系|通话|发消息|相处|碰面|赴约|约好|散步|吃饭|聚餐|练习|合作|倾诉|信赖|信任|依靠|扶持|照顾|交心|互诉心事|无话不谈|分享秘密|相依为命|相濡以沫|相伴终生|相守多年)', 'u');
    const sharedActivity = new RegExp('^' + joint + modifiers + '(?:一起|一同|共同|结伴|相约)(?=\\p{Script=Han})', 'u');
    const encounter = '(?:接近|联系|约见|邀请|约|结识|认识|碰到|遇见|去找|去接|接送|接|等候|探望|安慰|陪伴|陪|拜访|见到|找到)';
    const actOn = (who, whom) => who + modifiers + '(?:' + encounter + '(?:了|过)?' + whom + '(?!的)'
        + '|(?:给|向|跟|同|与)' + whom + '(?:发消息|发微信|写信|打电话|约好|聊天|谈心|商量|请教|道谢|见面|一起|带来|寄来|带了|借了|递了|送了))';
    const direct = new RegExp('^(?:' + actOn(actor, user) + '|' + actOn(user, actor) + ')', 'u');
    const english = new RegExp('^(?:' + actor + ' and ' + user + '|' + user + ' and ' + actor + ')\\s+'
        + '(?:(?:often|regularly)\\s+)?(?:meet|met|talk|have dinner|spend time together)(?:\\s+every (?:day|week))?\\b', 'iu');
    // A card may introduce its protagonist, give a scene setting, then resume
    // with a pronoun. Never infer the actor solely from ownership of the card.
    const antecedent = prefix.split(endMark).map(s => s.trim()).filter(Boolean).reverse()
        .find(s => !/^(?:原文开场|故事开场|故事背景|场景设定|时间[：:]|地点[：:])/u.test(s));
    const ownCardSubject = card && antecedent && new RegExp('^' + actor + '(?:[（(]|[，,]|是|今年|\\d+岁)', 'u').test(antecedent);
    for (const match of evidence.quote.matchAll(/([^。！？.!?；;\r\n]+)([。！？.!?；;\r\n]?)/gu)) {
        const [sentence, speech] = match[1].trim().split(/[：:]\s*[“「『"]/u, 2);
        if (!sentence || (speech === undefined && /[？?]/u.test(match[2])) || /(?:吗|么)\s*$/u.test(sentence)
            || gameValue.test(sentence) || uncertainFact.test(sentence)) continue;
        const clauses = sentence.split(/[，,]/u);
        for (let i = 0; i < clauses.length; i++) {
            let clause = clauses[i].trim();
            if (ownCardSubject && (i === 0 || (i === 1 && /^(?:为了|为帮助)/u.test(clauses[0])))) {
                clause = clause.replace(/^(?:他|她|TA)(?=开始|主动|已经|曾经)/u, '{{char}}');
            }
            // A named subject can report their own repeated contact in the next clause.
            const report = /^(?:老实|坦然|如实|坦白地?)?(?:交代|坦承|讲起|提到|回忆起)(.+)$/u.exec(clause);
            if (report && i) {
                const prior = clauses[i - 1];
                const subject = new RegExp('(?:^|的)(' + actor + '|' + user + ')([^的“「『：:]*)$', 'u').exec(prior);
                // A new addressee or speaking subject breaks the continuation.
                if (subject && !/(?:让|叫|问|要求|听|对|向|看着|望着|告诉)/u.test(subject[2])
                    && !new RegExp(actor + '|' + user, 'u').test(subject[2])) clause = subject[1] + report[1];
            }
            const fact = shared.exec(clause)?.[0] ?? sharedActivity.exec(clause)?.[0] ?? direct.exec(clause)?.[0] ?? english.exec(clause)?.[0];
            if (!fact) continue;
            if (stage === 1 || (stage === 2 && repeated.test(fact))
                || (stage === 3 && close.test(fact)) || (stage === 4 && intimate.test(fact))) return true;
        }
    }
    return false;
}

export function relationshipSource(raw, characterId, targetId, context, { currentIdentity = false } = {}) {
    if (!nonempty(targetId) || targetId !== context.currentUserId || targetId === characterId || targetId === '__user__'
        || (!(currentIdentity && raw?.source === 'current') && (context.allowRelationshipInitialization !== true
            || (context.relationshipInitIds && !context.relationshipInitIds.includes(characterId))))
        || !isRecord(raw) || !nonempty(raw.quote)) return null;
    if (context.cardOnlyInitialization && raw.source !== 'card') return null;
    let evidence, text;
    if (raw.source === 'card' && !Object.hasOwn(raw, 'messageRef')) {
        const role = context.roles.find(item => item.characterId === characterId);
        const materials = relationshipMaterialsOf(role);
        text = Number.isSafeInteger(raw.materialIndex) ? materials[raw.materialIndex] : null;
        raw = restoreQuoteFormatting(raw, text);
        if (!text || !text.includes(raw.quote) || text.indexOf(raw.quote) !== text.lastIndexOf(raw.quote)) return null;
        evidence = { materialIndex: raw.materialIndex, quote: raw.quote, evidenceId: sha256(JSON.stringify([
            'relationship-material', characterId, targetId, raw.materialIndex, text, raw.quote,
        ])) };
    } else if (raw.source === 'userBackground' && !Object.hasOwn(raw, 'materialIndex') && !Object.hasOwn(raw, 'messageRef')) {
        const background = context.confirmedBackground;
        if (background?.characterId !== characterId || background.targetId !== targetId || !nonempty(background.originRef)
            || (raw.originRef !== undefined && raw.originRef !== background.originRef) || !nonempty(background.text)) return null;
        text = background.text;
        if (!text.includes(raw.quote) || text.indexOf(raw.quote) !== text.lastIndexOf(raw.quote)) return null;
        const provenance = backgroundProvenance(context, background);
        if (!provenance) return null;
        evidence = { originRef: background.originRef, quote: raw.quote, ...provenance, evidenceId: sha256(JSON.stringify([
            'relationship-user-background', characterId, targetId, background.originRef, text, raw.quote,
            ...(background.animaFact ? [provenance] : []),
        ])) };
    } else if (['current', 'history'].includes(raw.source) && !Object.hasOwn(raw, 'materialIndex')) {
        const messages = raw.source === 'history' ? context.bootstrapByRef : context.current;
        if (!messages?.has(raw.messageRef) || (raw.source === 'history' && messages.get(raw.messageRef)?.relationshipEligible === false)) return null;
        raw = restoreQuoteFormatting(raw, messages.get(raw.messageRef)?.text);
        evidence = exactEvidence(raw, { ...context, current: messages, characterId });
        if (!evidence) return null;
        text = messages.get(evidence.messageRef).text;
        if (raw.source === 'history') {
            const row = messages.get(evidence.messageRef);
            evidence.messageIndex = row.messageIndex;
            if (row.sourceKind === 'animaSlice') Object.assign(evidence,{sourceKind:row.sourceKind,sliceId:row.sliceId});
        }
    } else return null;
    return { text, evidence };
}

export function readRelationshipInitialization(raw, characterId, targetId, context) {
    if (raw === undefined) return null;
    const invalid = (reason = 'assertion') => context.report('unverified-relationship-initialization', { characterId, reason });
    if (!isRecord(raw) || !Number.isInteger(raw.stage) || raw.stage < 0 || raw.stage > 4
        || !Number.isFinite(raw.position) || raw.position < 0 || raw.position > 1
        || (context.relationshipStageInitIds && !context.relationshipStageInitIds.includes(characterId))) return invalid();
    const source = relationshipSource(raw, characterId, targetId, context);
    if (!source) return invalid('quotation');
    const { text, evidence } = source;
    const card = raw.source === 'card';
    const located = locate(text, evidence.quote, evidence.passageStart);
    const explicit = located && stageMatches(raw.stage, characterId, targetId, located.sentence, card, context);
    if (raw.stageBasis?.observed === false ||
        (nonempty(raw.stageBasis?.owner) && ![...ownerNames(characterId,context), ...(raw.source === 'card' ? ['{{char}}'] : [])].includes(raw.stageBasis.owner)) ||
        (nonempty(raw.stageBasis?.target) && ![...ownerNames(targetId,context), ...(raw.source === 'card' ? ['{{user}}'] : [])].includes(raw.stageBasis.target))) return invalid('attribution');
    const fact = uniqueSourceQuote(evidence.quote, raw.stageBasis?.fact ?? evidence.quote);
    const indicator = fact && uniqueSourceQuote(fact, raw.stageBasis?.indicator ?? fact);
    const basis = fact && indicator ? { ...raw.stageBasis, fact, indicator } : raw.stageBasis;
    const reference = basis?.reference;
    const detail = fact && uniqueSourceQuote(fact, reference?.detail);
    const candidate = detail && /\p{L}/u.test(detail) && nonempty(reference?.reason) && nonempty(reference.quote)
        && reference.quote.includes(detail) ? relationshipSource(reference, characterId, targetId, context) : null;
    const linked = candidate && (!reference.evidenceId || reference.evidenceId === candidate.evidence.evidenceId) ? candidate : null;
    const issue = relationshipPairBasisIssue(basis, source, characterId, targetId, context, card, true, linked?.evidence);
    // Grounding the pair establishes whose fact it is. Open-ended depth judgments
    // are held for the independent baseline pass before they can become state.
    const direct = explicit || narrativeStageMatches(raw.stage, characterId, targetId, text, evidence, card, context);
    if (!direct && unsupportedDepth(raw.stage, source, fact, characterId, context)) return invalid('depth');
    if (!direct && located && stageWords.some((_, stage) => stage !== raw.stage
        && stageMatches(stage, characterId, targetId, located.sentence, card, context))) return invalid('depth');
    if (!issue) {
        if (!direct && context.reviewingRelationshipStage !== true
            && !witnessedDepth(raw.stage, basis, characterId, targetId, card, context, linked)) return invalid('depth');
        return { source: raw.source, stage: raw.stage, position: raw.position, ...evidence,
            ...(!explicit && !(context.reviewingRelationshipStage === true && basis.stated === true) && { basis: 'interaction' }),
            stageBasis: { owner: basis.owner, target: basis.target, observed: true, fact: basis.fact, indicator: basis.indicator,
                reason: basis.reason, ...(linked && { reference: { source: reference.source, detail,
                    reason: reference.reason, ...linked.evidence } }) } };
    }
    if (!direct) return invalid(issue);
    return { source: raw.source, stage: raw.stage, position: raw.position, ...evidence, ...(!explicit && { basis: 'interaction' }) };
}

export function reconcileRelationshipInitializations(characters, report) {
    const byRole = new Map();
    for (const row of characters.filter(item => item.initialization)) {
        if (!byRole.has(row.characterId)) byRole.set(row.characterId, []);
        byRole.get(row.characterId).push(row);
    }
    for (const group of byRole.values()) {
        const initial = group[0].initialization;
        if (group.some(row => row.initialization.stage !== initial.stage || row.initialization.position !== initial.position)) {
            group.forEach(row => { delete row.initialization; });
            report('conflicting-relationship-initialization');
        } else {
            const preferred = group.find(row => row.initialization.basis !== 'interaction') ?? group[0];
            for (const row of group) if (row !== preferred) delete row.initialization;
        }
    }
}
