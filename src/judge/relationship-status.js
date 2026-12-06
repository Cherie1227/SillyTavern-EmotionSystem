import { sha256 } from '../domain/history/digest.js';
import { exactEvidence, indexCurrentMessages, nonempty, ownerNames } from './response-evidence.js';
import { relationshipMaterialsOf } from './relationship.js';

const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const statementEnd = /[。！？.!?；;\r\n]/u;
const quotePairs = new Map([['“', '”'], ['「', '」'], ['『', '』'], ['‘', '’'], ['"', '"']]);

// Rules match the complete assertion after the pair, or the value of a card's
// own relationship field. Event forms can change an established identity.
const lines = {
    acquaintance: [
        ['陌生人', '尚无往来', '是陌生人|素不相识|从未见过面|have never met', '陌生人|尚无往来'],
        ['初识', '初次接触', '初识|初次见面|第一次见面|刚刚?(?:认识|相识|结识)|met for the first time', '初识|初次接触|初次见面|第一次见面|刚刚?(?:认识|相识|结识)', 'transition'],
        ['相识', '相识', '彼此认识|已经认识|know each other', '相识'],
        ['熟人', '熟识', '(?:是|已经是)熟人|很熟悉|彼此熟识|相识多年|认识已久|have known each other for years', '熟识|很熟悉|熟人|相识多年|认识已久', 'refinement'],
    ],
    friendship: [
        ['朋友', '友谊建立', '是朋友|成为了?朋友|正式成了朋友|are friends|became friends', '朋友|友谊建立'],
        ['好友', '稳定朋友', '是(?:多年的?|长期的?)?好友|是多年的朋友|have been friends for years', '(?:多年的?)?好友|多年的朋友|稳定朋友', 'refinement'],
        ['密友', '密友', '是(?:最好的朋友|密友|挚友)|成为了?(?:密友|挚友)|are close friends|are best friends', '密友|挚友|最好的朋友', 'refinement'],
    ],
    romance: [
        ['暧昧对象', '互有好感', '互有好感|互相喜欢|彼此喜欢|like each other romantically', '互有好感|暧昧'],
        ['恋人', '交往已确立', '是恋人|是情侣|是伴侣|互为伴侣|正在交往|are dating|are a couple', '恋人|情侣|伴侣|交往已确立'],
        ['恋人', '交往已确立', '正式交往(?:了)?|确认交往(?:了)?|确定了恋爱关系|正式成为了?(?:恋人|情侣)|恢复了恋爱关系|started dating', '交往已确立', 'transition'],
        ['恋人', '稳定伴侣', '是稳定伴侣|是多年的伴侣|相恋多年|交往多年|have been together for years', '稳定伴侣|多年伴侣', 'refinement'],
        ['前任', '已分手', '是前任|已经是前任|are exes', '前任|已分手'],
        ['前任', '已分手', '已经分手(?:了)?|正式分手(?:了)?|和平分手(?:了)?|分手了|结束了恋爱关系|have broken up|broke up', '已分手', 'transition'],
    ],
    family: [
        ['亲属', '家属身份已确立', '是家人|是亲属|是血亲|are relatives', '亲属|家人'],
        ['亲属', '疏远', '是疏远的亲属|虽然是亲属[，,](?:但(?:已)?疏远|但不再往来)', '疏远的亲属', 'refinement'],
    ],
    marriage: [
        ['配偶', '婚姻已确立', '是夫妻|互为配偶|已婚|are married', '配偶|夫妻|已婚'],
        ['配偶', '婚姻已确立', '已经结婚(?:了)?|正式结婚(?:了)?|登记结婚(?:了)?|got married', '婚姻已确立', 'transition'],
        ['配偶', '分居中', '已经分居(?:了)?|开始分居(?:了)?|是分居中的配偶|are living separately', '分居中的配偶', 'transition', '配偶'],
        ['前配偶', '已离婚', '已经离婚(?:了)?|正式离婚(?:了)?|办理了离婚登记|got divorced', '前配偶|已离婚', 'transition'],
    ],
    work: [
        ['同事', '同事', '是同事|are colleagues', '同事'],
    ],
    cooperation: [
        ['合作者', '合作建立', '已经结盟(?:了)?|达成了合作协议|建立了合作关系|are working together', '合作者|合作建立', 'transition'],
        ['合作者', '持续合作', '一直在合作|正在长期合作|长期合作', '持续合作', 'refinement'],
        ['搭档', '稳定搭档', '是(?:稳定的|长期的|多年的)搭档|是固定搭档', '固定搭档|稳定搭档', 'refinement'],
    ],
    competition: [
        ['竞争对手', '竞争确立', '是竞争对手|开始竞争(?:了)?|are rivals', '竞争对手|竞争确立'],
        ['竞争对手', '竞争持续', '仍是竞争对手|继续竞争(?:了)?', '竞争持续', 'refinement'],
        ['曾为竞争对手', '竞争结束', '已结束竞争|结束了竞争|不再是竞争对手', '竞争结束', 'transition', '竞争对手'],
    ],
    hostility: [
        ['仇敌', '敌对已确立', '是仇敌|互为仇敌|是死敌|are enemies', '仇敌|死敌|敌对'],
        ['仇敌', '敌对已确立', '结下了深仇|(?:正式|重新)宣战(?:了)?|结为仇敌', '敌对已确立', 'transition'],
        ['仇敌', '敌对已确立', '仍是仇敌', '仍是仇敌'],
        ['仇敌', '持续对抗', '仍在对抗|持续对抗|are still fighting', '持续对抗', 'refinement', '仇敌'],
        ['仇敌', '已停战', '(?:正式)?(?:签订|签署|达成)了?(?:停火|停战)(?:协议|协定)|正式停战(?:了)?|agreed to a ceasefire', '已停战', 'transition', '仇敌'],
        ['仇敌', '和谈中', '已开始和谈|正进行和谈|正在进行和谈', '和谈中', 'transition', '仇敌'],
        ['曾为仇敌', '已和解', '已经和解(?:了)?|正式和解(?:了)?|达成了和解|have reconciled', '已和解', 'transition', '仇敌'],
    ],
};

function namePattern(id, context, macro) {
    const names = ownerNames(id, context);
    if (macro) names.push(macro);
    return names.length ? '(?:' + names.sort((a, b) => b.length - a.length).map(escapeRegex).join('|') + ')' : '(?!)';
}

function createReader(context, characterId, isCard) {
    const actor = namePattern(characterId, context, isCard && '{{char}}');
    const player = namePattern(context.currentUserId, context, isCard && '{{user}}');
    const connector = '\\s*(?:与|和|跟|同)\\s*';
    const chinesePair = '(?:' + actor + connector + player + '|' + player + connector + actor + ')';
    const englishPair = '(?:' + actor + ' and ' + player + '|' + player + ' and ' + actor + ')';
    const pairStatement = new RegExp('^(?:关系[：:]\\s*)?(?:' + chinesePair + '|' + englishPair
        + ')(?:\\s*(?:现在|目前|如今))?\\s*(.*)$', 'u');
    const cardField = isCard && new RegExp('^(?:与|和)' + player + '(?:的)?关系\\s*[：:]\\s*(.*)$', 'u');
    const unilateral = new RegExp('^' + actor + '(?:单方面|仍然单方面)?(?:敌视|仇视)' + player + '$', 'u');
    const read = (value, field) => {
        for (const [line, stages] of Object.entries(lines)) {
            for (const [order, stage] of stages.entries()) {
                const [identity, label, assertion, cardValue, mode = 'affirmed', requires] = stage;
                if (new RegExp('^(?:' + (field ? cardValue : assertion) + ')$', 'u').test(value)) {
                    return { line, identity, label, mode, order, requires: field ? undefined : requires };
                }
            }
        }
        return null;
    };
    return sentence => {
        if (unilateral.test(sentence)) return [{ line: 'attitude', identity: '角色单方敌视', label: '敌视', mode: 'affirmed' }];
        const field = cardField && cardField.exec(sentence);
        const match = field || pairStatement.exec(sentence);
        if (!match) return [];
        const single = read(match[1], field);
        if (single) return [single];
        const parts = field ? match[1].split(/、/u)
            : match[1].replace(/^既是/u, '是').split(/\s*(?:[，,]\s*)?(?:同时也是|也是|又是)\s*/u)
                .map((part, index) => index === 0 ? part : '是' + part);
        const statuses = parts.map(part => read(part.trim(), field));
        return statuses.every(Boolean) ? statuses : [];
    };
}

// Scan whole statements and ignore quoted dialogue, examples in fenced blocks,
// comments, and questions. Offsets remain relative to the original body.
function* statements(text) {
    let start = 0;
    let closing = [];
    let quoted = false;
    for (let at = 0; at < text.length; at++) {
        if (!closing.length && (text.startsWith('```', at) || text.startsWith('<!--', at))) {
            const fence = text.startsWith('```', at) ? '```' : '-->';
            const end = text.indexOf(fence, at + fence.length);
            if (end < 0) return;
            at = end + fence.length - 1;
            quoted = true;
            continue;
        }
        const token = text[at];
        if (closing.at(-1) === token) closing.pop();
        else if (quotePairs.has(token)) {
            closing.push(quotePairs.get(token));
            quoted = true;
        }
        if (closing.length || !statementEnd.test(token)) continue;
        const fragment = text.slice(start, at).trim();
        if (!quoted && fragment && token !== '?' && token !== '？') {
            const end = '\r\n'.includes(token) ? at : at + 1;
            yield { sentence: fragment, quote: text.slice(start, end).trim() };
        }
        quoted = false;
        start = at + 1;
    }
    if (!quoted && !closing.length && text.slice(start).trim()) {
        const fragment = text.slice(start).trim();
        yield { sentence: fragment, quote: fragment };
    }
}

function sourceFindings(text, read, evidence) {
    const findings = [];
    for (const { sentence, quote } of statements(text)) {
        const statuses = read(sentence);
        if (!statuses.length) continue;
        const proof = evidence(quote);
        if (proof) findings.push(...statuses.map(status => ({ ...status, ...proof })));
    }
    return findings;
}

const descriptiveLines = new Set(['acquaintance', 'friendship', 'cooperation']);

function refines(row, previous) {
    return row.mode === 'refinement' && row.label !== previous.label && row.order > previous.order
        && (row.identity === previous.identity || descriptiveLines.has(row.line));
}

function applyFindings(states, findings, isCard) {
    // An explicit story event splits conflicting claims into before and after.
    // Contradictory claims in one interval without a transition give no new status.
    const activeGroups = new Map();
    const groupByFact = new Map();
    for (const row of findings) {
        if (row.mode === 'transition' && !isCard) {
            activeGroups.delete(row.line);
            continue;
        }
        if (!activeGroups.has(row.line)) activeGroups.set(row.line, []);
        const group = activeGroups.get(row.line);
        group.push(row);
        groupByFact.set(row, group);
    }
    for (const row of findings) {
        const previous = states.get(row.line);
        if (row.requires && previous?.identity !== row.requires) continue;
        const group = groupByFact.get(row);
        const contradicts = group?.some(other => other.identity !== row.identity
            && !refines(row, other) && !refines(other, row));
        if (contradicts) continue;
        if (!previous || (row.mode === 'transition' && !isCard) || refines(row, previous)
            || (!isCard && row.label === previous.label && row.identity === previous.identity)) states.set(row.line, row);
    }
}

/** Project only relationship status asserted by the frozen pair's current story or own card. */
export function readRelationshipStatus(frame, characterId) {
    const targetId = frame?.currentUserId;
    if (!nonempty(characterId) || !nonempty(targetId) || characterId === targetId
        || characterId === '__user__' || targetId === '__user__') return null;
    const role = frame.roles?.find(row => row.characterId === characterId);
    if (!role?.modules?.includes('relationship')) return null;
    const context = {
        roles: frame.roles,
        knownTargets: frame.knownTargets ?? [],
        current: indexCurrentMessages(frame.current ?? []),
        currentUserId: targetId,
        currentUserName: frame.currentUserName,
        report() {},
    };
    const cardReader = createReader(context, characterId, true);
    const currentReader = createReader(context, characterId, false);
    const states = new Map();
    const materials = relationshipMaterialsOf(role);
    const fromCard = materials.flatMap((text, materialIndex) => sourceFindings(text, cardReader, quote => ({
        source: 'card', materialIndex, quote, evidenceId: sha256(JSON.stringify([
            'relationship-status-material', characterId, targetId, materialIndex, text, quote,
        ])),
    })));
    applyFindings(states, fromCard, true);
    const current = [...context.current.values()].filter(Boolean);
    const fromStory = current.flatMap(message => sourceFindings(message.text, currentReader, quote => {
        const proof = exactEvidence({ messageRef: message.messageRef, quote }, context);
        return proof && { ...proof, source: 'current' };
    }));
    applyFindings(states, fromStory, false);
    return states.size ? {
        characterId, targetId, states: [...states.values()].map(({ mode, order, requires, ...status }) => status),
    } : null;
}
