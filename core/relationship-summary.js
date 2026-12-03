export const relationshipContextKey = 'relationship_context';

const descriptions = {
    familiarizing: { label: '逐渐熟悉', activity: /见面|碰面|谈话|交谈|聊天|认识|相处|熟悉|熟络|寒暄/u },
    cooperating: { label: '持续合作', activity: /一同|一起|共同|合作|搭档|分工|协作|各自负责|接手|交接/u },
    close: { label: '相互亲近', activity: /相互|互相|彼此|两人都|都愿意|两人主动|各自坦白|双方都/u },
    estranged: { label: '关系疏远', activity: /疏远|回避对方|不再联系|不再联络|很少来往|各走各的|减少往来/u },
    separating: { label: '分开中' },
};
const unconfirmed = /(?:如果|假如|倘若|想象)[^。！？]{0,15}(?:分开|离开|搬走|合作|交往)|(?:根本|其实|始终)?没有(?:真的|真正)?(?:离开|搬走|分开|结束关系)|(?:打算|计划|考虑|等以后|如果)[^。！？]{0,8}(?:搬走|搬离|离开)|只是梦|从未发生|(?:旁人|同事|室友)(?:猜测|以为)/u;
const ending = /(?:决定|提出|明确说要|正式)(?:结束(?:这段|两人|彼此的)?关系|分手|分开)|(?:旧关系|两人的关系|这段关系)(?:已经|就此|正式)结束|决定放手/u;
const departure = /(?:提着|带着|拿着|拎着)[^。！？]{0,12}(?:行李|箱子)[^。！？]{0,18}(?:离开|出门|走出|搬走)|搬离|搬出|(?:拖着|带走)[^。！？]{0,10}(?:行李|箱子)|两人(已经|正式)分开/u;
const text = value => typeof value === 'string' ? value.trim() : '';
const namesIn = (passage, names) => names.some(name => name && passage.toLocaleLowerCase().includes(String(name).toLocaleLowerCase()));
const namesPattern = names => [...new Set(names.map(text).filter(Boolean))]
    .sort((a,b) => b.length - a.length).map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');

// Recover only the attribution on the same, uniquely located speech. Pair
// names from neighbouring sentences or a different speaker cannot supply it.
function attributedDialogue(original, quote, actorNames, playerNames) {
    const at = original.indexOf(quote);
    if (at < 0 || original.indexOf(quote, at + 1) !== -1 || !/你|我们|咱们|彼此|\byou\b|\bwe\b/iu.test(quote)) return '';
    const actor = namesPattern(actorNames), player = namesPattern(playerNames);
    const directsSpeech = (speaker, target, intro) => new RegExp(
        `^(?:${speaker})\\s*(?:(?:对(?:着)?|向|朝(?:着)?|跟)\\s*(?:${target})|(?:把|将)[^，,。！？；：:]{1,48}(?:递给|交给|送给|推给|递到|交到)\\s*(?:${target})(?:手里|手中)?)`
        + '(?:[，,]\\s*)?(?:笑着|笑了笑|低声|轻声|认真地|点头)?\\s*(?:说(?:道)?|答道|回答|开口道)\\s*[:：]$',
        'iu').test(intro);
    for (const span of original.matchAll(/“[^”\r\n]{1,520}”|「[^」\r\n]{1,520}」|『[^』\r\n]{1,520}』|"[^"\r\n]{1,520}"/gu)) {
        if (at <= span.index || at + quote.length >= span.index + span[0].length) continue;
        const intro = original.slice(0, span.index).split(/[。！？!?；;\r\n”」』"]/u).at(-1);
        if (directsSpeech(actor, player, intro.trim()) || directsSpeech(player, actor, intro.trim())) {
            return original.slice(span.index - intro.length, span.index + span[0].length).trim();
        }
    }
    return '';
}

// This is an evidence-backed description of the pair, not a slot in an
// author's progression table and not a fact that establishes an identity.
export function groundRelationshipContext(raw, source) {
    if (!raw || !Object.hasOwn(descriptions, raw.state)) return null;
    let primary = text(raw.quote), supporting = text(raw.basisQuote);
    const basisSource = text(raw.basisSource), mainSource = text(raw.source);
    if (!primary || !supporting || supporting.includes(primary) || primary.includes(supporting)
        || !basisSource || basisSource === mainSource || basisSource === source.turnId
        || unconfirmed.test(primary) || unconfirmed.test(supporting)) return null;
    const rows = source.contextRows || source.historyRows || [];
    const prior = rows.find(row => row.turnId === basisSource);
    const card = source.profileFields || {};
    const previousText = prior?.text || card[basisSource];
    const current = source.turnId ? (mainSource === 'story' && source.bodyText)
        : card[mainSource] || rows.find(row => row.turnId === mainSource)?.text;
    if (typeof current !== 'string' || typeof previousText !== 'string'
        || !current.includes(primary) || !previousText.includes(supporting)) return null;
    const actorNames = [source.actorName, ...(source.actorNames || []), '{{char}}'];
    const playerNames = [source.playerName, ...(source.playerNames || []), ...(source.playerAliases || []), '{{user}}'];
    const description = descriptions[raw.state];
    const refersToPair = passage => (namesIn(passage, actorNames) && namesIn(passage, playerNames))
        || (source.directPair && /(?:两人|双方|彼此|互相|我们俩|二人)/u.test(passage));
    if (raw.state === 'separating') {
        if (!ending.test(supporting) || !departure.test(primary)
            || !(namesIn(primary, playerNames) || source.directPair && /你(?:已经|已|就|随后|把|提着|带着|拎着)/u.test(primary))) return null;
    } else {
        primary = refersToPair(primary) ? primary : attributedDialogue(current, primary, actorNames, playerNames);
        supporting = refersToPair(supporting) ? supporting : attributedDialogue(previousText, supporting, actorNames, playerNames);
        if (!primary || !supporting || unconfirmed.test(primary) || unconfirmed.test(supporting)
            || !description.activity.test(primary) || !description.activity.test(supporting)) return null;
    }
    const combined = primary + '\n' + supporting;
    if (supporting.includes(primary) || primary.includes(supporting)
        || !(source.directPair || namesIn(combined, actorNames)) || !namesIn(combined, playerNames)) return null;
    return { state: raw.state, value: description.label, source: mainSource, quote: primary, basisSource, basisQuote: supporting };
}
