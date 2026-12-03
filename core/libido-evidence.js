// The judge supplies the actor and type of experience. An independent quotation
// check keeps general arousal, attraction, and commentary from becoming a score.
const experience = /性欲|性慾|性冲动|性衝動|性唤起|性喚起|性兴奋|性興奮|情欲|情慾|肉欲|肉慾|欲火|性方面的(?:欲望|渴望|冲动)|sexual (?:urge|desire|arousal)|sex drive|libido|sexually aroused|turned on|horny/iu;
const personal = /感到|感受|感觉|察觉|感覺|察覺|意识到|意識到|体会|體會|涌起|湧起|升起|渐强|漸強|萌生|强烈|強烈|减退|減退|消退|增强|增強|减弱|減弱|很强|很強|平复|平復|压下|高涨|熄灭|旺盛|一股|有(?:些|点|點|了|着|著)?(?:明确的|明確的|轻微的|輕微的)?(?:性欲|性慾|性冲动|性衝動|情欲|情慾)|\b(?:felt?|feels?|experienc\w*|notic\w*|ha(?:s|d)|arous\w*|rang\w*|grew|increas\w*|decreas\w*|faded|subsid\w*|less|more|horny|turned on)\b/iu;
const wantsContact = /(?:渴望|想要|很想|想和|想与|想跟|想與).{0,22}(?:做爱|做愛|发生性关系|發生性關係|性接触|性接觸|肌肤相亲|肌膚相親)|\b(?:wants?|wanted|long(?:s|ed)?|desir(?:es?|ed))\b.{0,35}\b(?:sex|sexual contact|make love)\b/iu;
const reference = /(?:这|那|原先|先前|方才|刚才|剛才)(?:一)?(?:股|份|阵|陣)(?:身体欲求|身體欲求|欲念|情动|情動)|\b(?:that|the earlier|the same) (?:physical urge|carnal feeling)\b/iu;
const changed = /又|再|仍|更|升|增|减|減|强|強|弱|退|消|压|壓|平复|平復|平息|褪|\b(?:again|still|stronger|weaker|grew|faded|subsided)\b/iu;
const denied = /不(?:想|愿|願).{0,18}(?:做爱|做愛|发生性关系|發生性關係)|(?:没有|沒有|毫无|毫無|并无|並無|从未|從未|全无|全無)(?:任何|一点|一點|丝毫|絲毫)?(?:性欲|性慾|性冲动|性衝動|情欲|情慾)|\b(?:no|without|never felt|not feeling) (?:any )?(?:sexual (?:desire|urge|arousal)|libido)|\b(?:not|never) (?:sexually aroused|horny|turned on)/iu;
const unrelated = /(?:与|與|和|跟)(?:性欲|性慾|性兴奋|性興奮)无关|(?:并非|並非|不是)(?:性欲|性慾|性冲动|性衝動)|\bunrelated to (?:sexual desire|sexual arousal|libido)\b/iu;
const hypothetical = /如果|假如|假设|假設|倘若|是否|有没有|有沒有|[？?]|\b(?:what if|whether|suppos(?:e|ing))\b/iu;

export function hasLibidoEvidence(update, fact, previous) {
    if (update.origin !== 'observed' || !fact || !update.evidenceQuote) return false;
    const cue = update.evidenceQuote.trim();
    const self = !fact.awareness || fact.awareness === 'self';
    const passages = fact.type === 'present' && self ? [fact.anchorQuote, fact.reactionQuote] : [fact.reactionQuote];
    const rising = Number.isFinite(update.salience) ? update.salience > (previous?.value || 0) : update.delta > 0;
    return passages.filter(Boolean).some(passage => (passage.match(/[^。！？.!?；;\n]*[。！？.!?；;\n]|[^。！？.!?；;\n]+/gu) || []).some(sentence => {
        if (!sentence.includes(cue) && !cue.includes(sentence.trim())) return false;
        if (hypothetical.test(sentence) || unrelated.test(sentence)) return false;
        if (denied.test(sentence)) return !rising && Boolean(previous?.value);
        return (experience.test(sentence) && personal.test(sentence)) || wantsContact.test(sentence)
            || (Boolean(previous?.value) && reference.test(sentence) && changed.test(sentence));
    }));
}
