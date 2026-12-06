import { sha256 } from '../domain/history/digest.js';
import { exactEvidence, isRecord, nonempty, ownerNames } from './response-evidence.js';

const grades = new Set(['light', 'meaningful', 'major', 'decisive']);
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
    '陌生人?|素不相识|初次见面', '初识|刚认识|刚相识', '熟识|熟人|老相识|相识多年',
    '亲近|(?:多年|多年的)?好友|挚友', '亲密|恋人|夫妻|伴侣',
];
const endMark = /[。！？.!?；;\n]/u;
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
        && Object.hasOwn(attitudes, row.field) && nonempty(row.factKey) && nonempty(row.evidenceId)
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
        const other = readFact(raw, nonempty(raw.matter) ? raw.matter : effect.matter, context);
        if (!other) return null;
        const assessment = other.evidenceId === fact.evidenceId ? reading : classify(characterId, targetId, effect, other, context);
        if (!assessment || assessment.direction !== effect.direction || (role && !assessment[role])) return null;
        return identify(other, assessment, characterId, targetId, context);
    }
    for (const role of ['reaction', 'judgement', 'irreversible']) {
        if (!effect.proof?.[role]) continue;
        // A separate verified occurrence can corroborate, but cannot lend its grade to an unrelated main event.
        const candidate = accepted(effect.proof[role], role);
        if (candidate?.factKey === fact.factKey) proof[role] = candidate;
        else context.report('unverified-relationship-' + role);
    }
    for (const row of Array.isArray(effect.corroboration) ? effect.corroboration : []) {
        const candidate = accepted(row);
        if (candidate && candidate.factKey !== fact.factKey && !corroboration.some(item => item.factKey === candidate.factKey)) corroboration.push(candidate);
        else context.report('unverified-relationship-corroboration');
    }
    return { ...(Object.keys(proof).length && { proof }), ...(corroboration.length && { corroboration }) };
}

export function verifyRelationshipEffect(effect, targetId, context) {
    if (!isRecord(effect) || !Object.hasOwn(attitudes, effect.field) || ![1, -1].includes(effect.direction)
        || !nonempty(effect.matter) || (effect.grade !== undefined && !grades.has(effect.grade))
        || (effect.targetId !== undefined && effect.targetId !== targetId)) return context.report('invalid-relationship-effect');
    return true;
}

export function readRelationshipEvent(effect, characterId, targetId, context) {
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
    const pair = '(?:' + actor + '(?:与|和|跟)' + user + '|' + user + '(?:与|和|跟)' + actor + ')';
    const stagePattern = '(?:' + stageWords[stage] + ')';
    if (card && new RegExp('^(?:与|和)' + user + '(?:的)?关系\\s*[:：]\\s*' + stagePattern + '$', 'u').test(text)) return true;
    return new RegExp('^(?:' + pair + '(?:的关系)?(?:现在|目前|原本)?(?:是|为|处于|十分|很|相当|已是|已经|早已是)?'
        + stagePattern + '(?:阶段|关系)?|' + actor + '(?:与|和)' + user + '(?:关系)?' + stagePattern + ')$', 'u').test(text);
}

export function readRelationshipInitialization(raw, characterId, targetId, context) {
    if (raw === undefined) return null;
    const invalid = () => context.report('unverified-relationship-initialization');
    if (context.allowRelationshipInitialization !== true || (context.relationshipInitIds && !context.relationshipInitIds.includes(characterId))
        || !isRecord(raw) || !Number.isInteger(raw.stage)
        || raw.stage < 0 || raw.stage > 4 || !Number.isFinite(raw.position) || raw.position < 0 || raw.position > 1
        || !nonempty(raw.quote)) return invalid();
    let evidence, text;
    if (raw.source === 'card' && !Object.hasOwn(raw, 'messageRef')) {
        const role = context.roles.find(item => item.characterId === characterId);
        const materials = (Array.isArray(role?.materials) ? role.materials : [role?.materials]).filter(nonempty);
        text = Number.isSafeInteger(raw.materialIndex) ? materials[raw.materialIndex] : null;
        if (!text) return invalid();
        evidence = { materialIndex: raw.materialIndex, quote: raw.quote, evidenceId: sha256(JSON.stringify([
            'relationship-material', characterId, targetId, raw.materialIndex, text, raw.quote,
        ])) };
    } else if (raw.source === 'current' && !Object.hasOwn(raw, 'materialIndex')) {
        evidence = exactEvidence(raw, context);
        if (!evidence) return invalid();
        text = context.current.get(evidence.messageRef).text;
    } else return invalid();
    const located = locate(text, raw.quote, evidence.passageStart);
    if (!located || /[？?]\s*$/u.test(raw.quote) || !stageMatches(raw.stage, characterId, targetId, located.sentence, raw.source === 'card', context)) return invalid();
    return { source: raw.source, stage: raw.stage, position: raw.position, ...evidence };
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
            for (const duplicate of group.slice(1)) delete duplicate.initialization;
        }
    }
}
