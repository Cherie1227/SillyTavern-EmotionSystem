import { sha256 } from '../domain/history/digest.js';
import { backgroundProvenance, bootstrapMessages, exactEvidence, indexCurrentMessages, nonempty, ownerNames } from './response-evidence.js';
import { relationshipMaterialsOf, relationshipSource } from './relationship.js';
import { verifiedPairBasis } from './relationship-effect-basis.js';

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
        ['朋友', '恢复友谊', '重新成为了?朋友|恢复了?友谊|重建了?友谊', '恢复友谊', 'transition'],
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

// These aliases select an existing lifecycle (e.g. divorce replaces marriage).
// A card may also declare its own role name without defining a lifecycle for it.
const cardAliases = [
    [/^(?:丈夫|妻子|老公|老婆|夫君|妻|夫|配偶)$/u, 'marriage', '配偶', '婚姻已确立'],
    [/^(?:前夫|前妻|前配偶)$/u, 'marriage', '前配偶', '已离婚'],
    [/^(?:未婚夫|未婚妻)$/u, 'marriage', null, '已订婚'],
    [/^(?:前任|前男友|前女友|前男朋友|前女朋友)$/u, 'romance', '前任', '已分手'],
    [/^(?:男朋友|女朋友|男友|女友|恋人|情侣)$/u, 'romance', '恋人', '交往已确立'],
    [/^(?:亲生|养|继)?(?:父亲|母亲|父母|兄长|姐姐|弟弟|妹妹|儿子|女儿)$/u, 'family', '亲属', '家属身份已确立'],
    [/^(?:好友|挚友|密友|朋友)$/u, 'friendship', null, null],
];
const roleWord = /(?:人|者|师|尊|官|使|长|员|友|助理|同桌|同窗|同门|师兄|师弟|师姐|师妹|竹马|青梅)$/u;
const nonAssertion = /如果|假如|假设|设想|举例|例如|示例|样例|假装|假冒|假扮|冒充|自称|误以为|误传|传闻|谎称|据说|听说|也许|可能|或许|希望|将来|未来|有望|打算|想成为|曾经|曾是|并非|不是|并不|仍未|不再|尚未|还没|并未|[?？]/u;
const roleText = /^[\p{L}][\p{L}\p{N}·・\- ]*$/u;

function statusFromCardLabel(title, dedicatedField, cardReader) {
    if (!roleText.test(title) || /的|成为|拥有|拿着|喜欢|之一|\b(?:would|might|maybe|not)\b/iu.test(title)) return [];
    const result = [];
    for (const part of title.split(/兼/u)) {
        if (!part) return [];
        const standard = cardReader('与{{user}}的关系：' + part);
        if (standard.length) {
            result.push(...standard.map(row => ({...row,cardTitle:part})));
            continue;
        }
        const alias = cardAliases.find(([pattern]) => pattern.test(part));
        if (alias) {
            const [,line,identity,label] = alias;
            result.push({line,identity:identity ?? part,label:label ?? part,cardTitle:part,mode:'affirmed'});
        } else if (dedicatedField || roleWord.test(part)) {
            result.push({line:'card-role:' + part,identity:part,label:part,mode:'affirmed'});
        }
    }
    return result;
}

function cardRoleFindings(text, context, characterId, cardReader, evidence) {
    const actor = namePattern(characterId, context, '{{char}}');
    const player = namePattern(context.currentUserId, context, '{{user}}');
    const isActor = new RegExp('^(?:' + actor + ')$', 'u');
    const pairField = new RegExp('^(?:与|和|对)\\s*' + player
        + '\\s*(?:的)?(?:关系(?:身份|称谓|名称|定位)?|身份称谓)\\s*[:：]\\s*(.*)$','u');
    const ownedByPlayer = player + '\\s*的\\s*';
    const actorAsserts = new RegExp('^' + actor + '\\s*(?:身份[：:]\\s*|是|为)\\s*' + ownedByPlayer + '(.+)$','u');
    const playerIsSpouse = new RegExp('^' + player + '\\s*(?:是|为)\\s*' + actor
        + '\\s*的\\s*(?:丈夫|妻子|老公|老婆|夫君|配偶)[。.!！]?$','u');
    const possessive = new RegExp('^' + ownedByPlayer + '(.+)$','u');
    const apposition = new RegExp(ownedByPlayer + '([\\p{Script=Han}]+?)\\s*' + actor + '(?=[，,。.!！\\s]|将|正|曾|已|$)','u');
    const pairNoun = new RegExp('^与\\s*' + ownedByPlayer + '([\\p{L}·]+)关系(?=[，,。；;]|$)','u');
    const symmetric = new RegExp('^(?:' + actor + '\\s*(?:和|与)\\s*' + player + '|' + player
        + '\\s*(?:和|与)\\s*' + actor + ')\\s*互为(.+)$','u');
    const targetInRoster = new RegExp('^' + player + '\\s*[:：,，]\\s*(.+)$','u');
    const personField = /^(?:姓名|名字|name)\s*[:：]\s*(.+?)\s*$/iu;
    const roleField = /^(?:身份|人物身份|角色身份|identity|identities|role_in_story)\s*[:：]\s*(.*)$/iu;
    const identityXml = /^<role_in_story\s*>$/iu;
    const owners = [];
    const knownOwners = new Set([...context.roles,...context.knownTargets]
        .flatMap(person => ownerNames(person.characterId, context)));
    const rows = text.replace(/<!--[\s\S]*?(?:-->|$)|```[\s\S]*?(?:```|$)|“[^”]*(?:”|$)|「[^」]*(?:」|$)|『[^』]*(?:』|$)|(?:说|问|喊|答道)[：:]\s*"[^"]*(?:"|$)/gu,
        match => match.replace(/[^\r\n]/gu,' ')).split(/\r?\n/u);
    const originals = text.split(/\r?\n/u);
    const findings = [];
    const foreignLines = new Set(), excluded = new Set();
    const starts = [0,...Array.from(text.matchAll(/\r?\n/gu),match => match.index + match[0].length)];
    let section, rosterIndent, exampleBlock;
    for (const [i,raw] of rows.entries()) {
        const indent = raw.search(/\S/u);
        if (indent < 0) { if (!originals[i].trim()) exampleBlock = undefined; continue; }
        const trimmed = raw.trim();
        const line = trimmed.replace(/^(?:[-*]\s+)?/u,'').replaceAll('**','')
            .replace(/^["']([^"']+)["']\s*:/u,'$1:').replace(/^["']|["'],?$/gu,'').trim();
        if (/^(?:示例|范例|例如|举例|样例|例子|假设|example)\s*[:：]\s*$/iu.test(line)) {
            exampleBlock = {indent, hasRows:false, indented:false};
            continue;
        }
        if (exampleBlock) {
            const profileStart = personField.test(line) || /^(?:#{1,6}\s|【)/u.test(line);
            const nextSection = indent < exampleBlock.indent || (indent === exampleBlock.indent
                && (exampleBlock.indented || (exampleBlock.hasRows && profileStart)));
            if (!nextSection) {
                exampleBlock.hasRows = true;
                if (indent > exampleBlock.indent) exampleBlock.indented = true;
                excluded.add(i);
                continue;
            }
            exampleBlock = undefined;
        }
        while (owners.length && owners.at(-1).indent > indent) owners.pop();
        if (section && (indent <= section.indent || /^<\//u.test(line))) section = undefined;
        if (rosterIndent !== undefined && indent <= rosterIndent) rosterIndent = undefined;
        if (/^#?(?:人物关系|人际关系|relationships?)\s*[:：]\s*$/iu.test(line)) rosterIndent = indent;
        let nextIndex = i + 1;
        while (nextIndex < rows.length && !rows[nextIndex].trim()) nextIndex++;
        const next = (rows[nextIndex] ?? '').trim();
        const nextIsProfile = roleField.test(next) || personField.test(next) || pairField.test(next)
            || /^(?:生日|性别|年龄|birthday|gender|age)\s*[:：]/iu.test(next);
        const namedHeading = /^(?:#{1,6}\s+([^#]+?)\s*|【([^【】]+)】)$/u.exec(line);
        const headingName = namedHeading?.[1] ?? namedHeading?.[2];
        const profileTopic = /身份|关系|人物|角色|人设|资料|档案|设定|介绍|背景|基本|概况|profile|identity|character|overview/iu;
        const named = personField.exec(line)?.[1]?.replace(/^["']|["'],?$/gu,'').trim()
            ?? /^(?:<name>)?([^<]+)<\/name>$/iu.exec(line)?.[1]
            ?? /^#{1,6}\s*\d+[.、]\s*[^·]+·([^·\s]+)$/u.exec(line)?.[1]
            ?? /^【([^\s【】]+)\s*[-·]\s*[^】]+】$/u.exec(line)?.[1]
            ?? (headingName && (knownOwners.has(headingName) || isActor.test(headingName)
                || (nextIsProfile && !profileTopic.test(headingName))) ? headingName : undefined)
            ?? (/^[\p{L}·]+$/u.test(line) && nextIsProfile ? line : undefined);
        if (named) {
            while (owners.length && owners.at(-1).indent >= indent) owners.pop();
            owners.push({ indent, matched:isActor.test(named) });
            continue;
        }
        const owned = owners.at(-1)?.matched !== false;
        if (!owned) foreignLines.add(i);
        if (/^>|^<\//u.test(line) || /[，,](?:但|其实|实际上|却)?\s*(?:只是|仅仅是|并不是|并非|是假的|是谎言|是误报|只是扮演)/u.test(line)) continue;
        if (!section && rosterIndent === undefined && /^["'][^"']+["'][,。.]?$/u.test(trimmed)) continue;
        const role = roleField.exec(line);
        const specific = pairField.exec(line);
        if (role || identityXml.test(line)) section = {indent};
        let title, dedicated = false;
        let value = specific?.[1] ?? role?.[1] ?? line;
        if (specific || role) {
            const original = originals[i].trim().replace(/^[-*]\s+/u,'').replaceAll('**','');
            const scalar = (specific ? pairField : roleField).exec(original)?.[1].trim().replace(/[。.!！]$/u,'');
            if (scalar && quotePairs.get(scalar[0]) === scalar.at(-1)) value = scalar.slice(1,-1).trim();
        }
        const direct = actorAsserts.exec(value);
        const targetLabel = rosterIndent === undefined ? null : targetInRoster.exec(value);
        const namedRelation = pairNoun.exec(value);
        // Later sentences in the same field may concern another fact ("尚未认出他").
        // A qualification on the proposed identity itself always applies.
        if (nonAssertion.test(direct || targetLabel || namedRelation ? value.split(/[，,。；;]/u)[0] : value)) continue;
        const reciprocal = symmetric.exec(value);
        if (direct) {
            title = direct[1].split(/[，,。；;/／]/u)[0];
        } else if (playerIsSpouse.test(value)) {
            title = '配偶';
        } else if (reciprocal) {
            title = reciprocal[1];
            dedicated = true;
        } else {
            const namedRole = apposition.exec(value);
            if (namedRole) title = namedRole[1];
            else if (owned) {
                if (specific) {
                    title = possessive.exec(value)?.[1] ?? value;
                    dedicated = /(?:关系身份|关系称谓|关系名称|身份称谓)\s*[:：]/u.test(line);
                } else if (section) {
                    const member = value.split(/[,，/／]/u).map(part => part.trim()).map(part => possessive.exec(part)).find(Boolean);
                    title = member?.[1];
                } else if (rosterIndent !== undefined) {
                    const relative = targetLabel?.[1].split(/[，,。；;]/u)[0];
                    // These describe the player in the actor's own roster. Only invert
                    // an explicit, directional kinship/mentorship, or a symmetric tie.
                    if (relative && /^(?:最珍视的|亲传|唯一的?)?弟子(?:兼继承人)?$/u.test(relative)) title = '师尊';
                    else if (relative && /^(?:青梅竹马|好友|朋友|同窗|同事|同桌)$/u.test(relative)) title = relative;
                } else {
                    title = namedRelation?.[1];
                }
            }
        }
        if (!title) continue;
        const name = title.replace(/[。.!！]$/u,'').replace(/\s*[（(][^()（）]*[）)]$/u,'').trim();
        for (const status of statusFromCardLabel(name,dedicated,cardReader)) {
            const proof = evidence(originals[i].trim());
            if (proof) findings.push({ ...status,...proof });
        }
    }
    // A repeated field may occur verbatim under two different owners. Match its
    // source location rather than its wording when passing it to the legacy reader.
    let row = 0;
    function acceptStatement(item) {
        const offset = item.start + text.slice(item.start,item.end).search(/\S/u);
        while (row + 1 < starts.length && starts[row + 1] <= offset) row++;
        return !excluded.has(row) && !(foreignLines.has(row) && /^(?:与|和)/u.test(item.sentence));
    }
    return {findings, acceptStatement};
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
    // A prior tie and its end may be asserted in adjacent narrative sentences.
    // Keep both in the citation so a former relationship cannot look current.
    const formerTies = [
        { line: 'friendship', noun: '朋友|好友|密友|挚友|竹马|青梅竹马', past: '昔日好友', ended: '已决裂',
            end: '决裂|绝交|断交|断绝了?友谊|友谊破裂' },
        { line: 'romance', noun: '恋人|情侣|爱人|伴侣|男友|女友|男女朋友', past: '前任', ended: '已分手',
            end: '分手|分开|结束了?恋爱关系' },
    ].map(tie => {
        const noun = '(?:' + tie.noun + ')', before = '(?:曾经|曾|昔日|过去|从前|往日|以前)';
        const attributed = (first, second) => first + '\\s*(?:'
            + connector + before + '的' + noun + '\\s*' + second
            + '|' + before + '(?:经)?是' + second + '的' + noun
            + '|(?:是)?' + second + '(?:的)?' + before + '的?' + noun + ')';
        return { ...tie,
            prior: new RegExp('(?:' + chinesePair + '\\s*' + before + '(?:经)?是' + noun + '|'
                + attributed(actor, player) + '|' + attributed(player, actor) + ')', 'u'),
            end: new RegExp('(?:' + chinesePair + '|双方|二人|两人|彼此)(?:(?:早|已|曾|经|正式|彻底|最终|终于|后来|就)\\s*)*(?:'
                + tie.end + ')(?:了)?(?:[，,。.!！；;]|$)', 'u') };
    });
    const uncertainPast = /[?？]|如果|假如|要是|听说|据说|否认|假装|编造|想象|以为|误会|除非|也许|可能|或许|并未|从未|并非|并没|没有|还没有|并不|并不是|并不会|并没有/u;
    const pastEnding = (prior, current) => {
        if (uncertainPast.test(prior) || uncertainPast.test(current)) return null;
        for (const tie of formerTies) {
            const past = tie.prior.exec(prior), ended = tie.end.exec(current);
            if (!past || !ended) continue;
            if (prior === current && past.index + past[0].length >= ended.index) continue;
            // For an anaphoric “两人/双方”, only a time transition may precede
            // it. A new acting pair in between breaks the reference.
            const between = current.slice(prior === current ? past.index + past[0].length : 0, ended.index).trim();
            if (/^(?:双方|二人|两人|彼此)/u.test(ended[0]) && between
                && !/^(?:[，,；;\s]*|[^，,。；;和与跟同]*(?:之后|以后|后|以来|之时|时|之际|起)[，,；;\s]*)$/u.test(between)) continue;
            return { line: tie.line, identity: tie.past, label: tie.ended, mode: 'transition' };
        }
        return null;
    };
    const samePair = new RegExp(chinesePair + '|' + englishPair, 'iu');
    const actorPerspective = new RegExp('^(?:[→➜>\\s]+|(?:答|回答)\\s*[:：]\\s*)?(?:在)?' + actor
        + '(?:(?:的)?(?:主观)?(?:认知|眼里|眼中|视角|印象|看来|理解)(?:中|里)?)[，,:：\\s]*(.+)$', 'u');
    const otherPeople = [...context.roles, ...context.knownTargets].filter(role => role.characterId !== characterId && role.characterId !== context.currentUserId)
        .map(role => new RegExp(namePattern(role.characterId, context), 'u'));
    // A paired relationship heading can bind a subjectless answer. Cite the
    // heading and actor's own statement; never take the counterpart's appraisal.
    function pastPerspective(heading, sentence) {
        if (!heading || !/(?:关系|relationship)/iu.test(heading) || !samePair.test(heading) || uncertainPast.test(heading)
            || /例如|举例|示例|假定|假设|设想/u.test(heading)) return null;
        const assertion = actorPerspective.exec(sentence)?.[1];
        if (!assertion || uncertainPast.test(assertion) || /不(?:是|再是|会是)|并非|从未|假扮|有望|幻想|将来|将会|当成|自称/u.test(assertion)
            || otherPeople.some(pattern => pattern.test(heading) || pattern.test(assertion))
            || /(?:亲人|家人|朋友|父母|兄长|哥哥|姐姐|妹妹|同事|同学)的(?:前任|前男友|前女友|前夫|前妻)/u.test(assertion)) return null;
        if (/(?:前任|前男友|前女友)$/u.test(assertion)) return { line: 'romance', identity: '前任', label: '角色视角', mode: 'affirmed' };
        if (/(?:前夫|前妻|前配偶)$/u.test(assertion)) return { line: 'marriage', identity: '前配偶', label: '角色视角', mode: 'affirmed' };
        return null;
    }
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
    return (sentence, previous) => {
        const perspective = pastPerspective(previous, sentence);
        if (perspective) return [{ ...perspective, previousSentence: true }];
        const here = pastEnding(sentence, sentence);
        if (here) return [here];
        const adjacent = previous && pastEnding(previous, sentence);
        if (adjacent) return [{ ...adjacent, previousSentence: true }];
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
            yield { sentence: fragment, quote: text.slice(start, end).trim(), start, end };
        }
        quoted = false;
        start = at + 1;
    }
    if (!quoted && !closing.length && text.slice(start).trim()) {
        const fragment = text.slice(start).trim();
        yield { sentence: fragment, quote: fragment, start, end: text.length };
    }
}

function sourceFindings(text, read, evidence, acceptStatement) {
    const findings = [];
    let previous;
    for (const item of statements(text)) {
        if (acceptStatement && !acceptStatement(item)) {
            previous = undefined;
            continue;
        }
        const adjacent = previous && !text.slice(previous.end, item.start).trim();
        for (const { previousSentence, ...status } of read(item.sentence, adjacent && previous.sentence)) {
            const quote = previousSentence ? text.slice(previous.start, item.end).trim() : item.quote;
            const proof = evidence(quote);
            if (proof) findings.push({ ...status, ...proof });
        }
        previous = item;
    }
    return findings;
}

const descriptiveLines = new Set(['acquaintance', 'friendship', 'cooperation']);

// Source validation is shared with relationship initialization. A fresh current identity
// can also change on any later floor, independently of the initialization switch.
export function readIdentityEvidence(raw, characterId, targetId, context) {
    if (!raw || !nonempty(raw.identity) || !nonempty(raw.line) || !nonempty(raw.label)
        || [raw.identity, raw.line, raw.label].some(text => text !== text.trim() || /[<>\p{Cc}]/u.test(text))
        || typeof raw.basis?.observed !== 'boolean') return null;
    const source = relationshipSource(raw, characterId, targetId, context, { currentIdentity: true });
    if (!verifiedPairBasis({ ...raw.basis, observed: true }, source, characterId, targetId, context, raw.source === 'card')) return null;
    const line = Object.hasOwn(lines, raw.line) || raw.line === 'attitude' ? raw.line : 'card-role:' + raw.line;
    const proof = source.evidence;
    const status = { source: raw.source, ...proof, line, identity: raw.identity, label: raw.label,
        semantic: true, sourcePosition: proof.passageStart ?? source.text.indexOf(proof.quote),
        mode: 'affirmed', ...(raw.basis.observed === false && { suppressed: true }) };
    if (raw.changeQuote !== undefined) {
        if (!nonempty(raw.changeQuote) || !raw.basis.fact.includes(raw.changeQuote) || raw.source === 'card') return null;
        status.mode = 'transition';
    }
    if (raw.basis.observed && raw.basis.reason.trim() === raw.basis.indicator.trim()) return null;
    return status;
}

function withSemanticRows(lexical, readings, text) {
    if (!readings.length) return lexical;
    const start = row => row.sourcePosition ?? row.passageStart ?? text.indexOf(row.quote);
    const overlaps = (a, b) => start(a) < start(b) + b.quote.length && start(b) < start(a) + a.quote.length;
    const retained = lexical.filter(row => !readings.some(other => row.line === other.line && overlaps(row, other)));
    const accepted = readings.filter(row => !row.suppressed && !readings.some(other => other !== row
        && other.line === row.line && overlaps(row, other) && (other.suppressed || other.identity !== row.identity)));
    return [...retained, ...accepted].sort((a, b) => start(a) - start(b));
}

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
export function readRelationshipStatus(frame, characterId, previous, identities = []) {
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
    const fromCard = materials.flatMap((text, materialIndex) => {
        const evidence = quote => ({source:'card', materialIndex, quote, evidenceId:sha256(JSON.stringify([
            'relationship-status-material', characterId, targetId, materialIndex, text, quote,
        ]))});
        const structured = cardRoleFindings(text,context,characterId,cardReader,evidence);
        const standard = sourceFindings(text,cardReader,evidence,structured.acceptStatement);
        const saved = previous?.targetId === targetId && previous.characterId === characterId
            ? (previous.states ?? []).filter(row => row.semantic && row.source === 'card' && row.materialIndex === materialIndex
                && text.slice(row.sourcePosition, row.sourcePosition + row.quote.length) === row.quote) : [];
        const fresh = identities.filter(row => row.source === 'card' && row.materialIndex === materialIndex);
        return withSemanticRows([...standard, ...structured.findings],
            [...saved.filter(row => !fresh.some(n => n.line === row.line)), ...fresh], text);
    });
    applyFindings(states, fromCard, true);
    if (previous?.characterId === characterId && previous.targetId === targetId && Array.isArray(previous.states)) {
        for (const status of previous.states) {
            if (status?.source === 'card' || !nonempty(status?.evidenceId) || !nonempty(status.quote)
                || (!Object.hasOwn(lines, status.line) && status.line !== 'attitude'
                    && !(status.semantic && status.line?.startsWith('card-role:')))) continue;
            const order = lines[status.line]?.findIndex(([identity, label]) => identity === status.identity && label === status.label);
            states.set(status.line, order >= 0 ? { ...status, order } : status);
        }
    }
    if (frame.cardOnlyInitialization !== true && frame.allowRelationshipInitialization && (!frame.relationshipInitIds || frame.relationshipInitIds.includes(characterId))) {
        const note = frame.confirmedBackground;
        const provenance = backgroundProvenance(frame, note);
        if (note?.characterId === characterId && note.targetId === targetId && nonempty(note.originRef) && nonempty(note.text) && provenance) {
            const notes = sourceFindings(note.text, currentReader, quote => ({
                source: 'userBackground', originRef: note.originRef, quote, ...provenance, evidenceId: sha256(JSON.stringify([
                    'relationship-status-background', characterId, targetId, note.originRef, note.text, quote,
                    ...(note.animaFact ? [provenance] : []),
                ])),
            }));
            applyFindings(states, withSemanticRows(notes, identities.filter(row => row.source === 'userBackground'
                && row.originRef === note.originRef), note.text), false);
        }
        const history = indexCurrentMessages(bootstrapMessages(frame).filter(row => row.relationshipEligible !== false));
        for (const message of [...history.values()].filter(Boolean).sort((a, b) => a.messageIndex - b.messageIndex)) {
            const findings = sourceFindings(message.text, currentReader, quote => {
                const proof = exactEvidence({ messageRef: message.messageRef, quote }, { ...context, current: history, characterId });
                return proof && { ...proof, source: 'history', messageIndex: message.messageIndex };
            });
            const rows = withSemanticRows(findings, identities.filter(row => row.source === 'history' && row.messageRef === message.messageRef), message.text);
            applyFindings(states, rows.filter(row => !(states.get(row.line)?.messageIndex >= row.messageIndex)), false);
        }
    }
    const current = frame.cardOnlyInitialization === true ? [] : [...context.current.values()].filter(Boolean);
    const fromStory = current.flatMap(message => withSemanticRows(sourceFindings(message.text, currentReader, quote => {
        const proof = exactEvidence({ messageRef: message.messageRef, quote }, context);
        return proof && { ...proof, source: 'current',
            ...(Number.isSafeInteger(message.messageIndex) && { messageIndex: message.messageIndex }) };
    }), identities.filter(row => row.source === 'current' && row.messageRef === message.messageRef), message.text));
    applyFindings(states, fromStory, false);
    return states.size ? {
        characterId, targetId, states: [...states.values()].map(({ mode, order, requires, ...status }) => status),
    } : null;
}
