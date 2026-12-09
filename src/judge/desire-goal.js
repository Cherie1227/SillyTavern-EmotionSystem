import { ownerNames } from './response-evidence.js';
import { desireDecision } from './desire-decision.js';

// Ending a goal is permanent. Resolve the complete local utterance, including negation
// immediately outside a model-selected quote. Never infer retirement from a lack of action.
export function confirmsGoalRetirement(raw, evidence, goal, context) {
    const semantic = desireDecision(raw, 'wholeGoal', evidence, goal, context);
    if (semantic !== undefined) return semantic;
    const message = context.current.get(evidence.messageRef);
    if (!message) return false;
    const start = evidence.passageStart;
    const end = evidence.passageEnd;
    const before = message.text.slice(0, start).split(/[。！？!?；;\n]/u).at(-1);
    const after = message.text.slice(end).split(/[。！？!?；;\n]/u)[0];
    const scope = (before + evidence.quote + (/[。！？!?；;\n]$/u.test(evidence.quote) ? '' : after)).trim();
    const decision = /放弃|放下(?:了)?(?:这个|那个|此前的|原先的)?(?:目标|愿望|念头|打算|计划)|打消(?:了)?(?:这个|那个|原先的)?(?:念头|打算)|不再(?:打算|追求|争取|追查|寻找|坚持)|gave up|give up|abandon(?:ed)?|dropped (?:the |my |his |her )?(?:goal|plan|idea)|no longer (?:intend|wish|want)/iu;
    const matched = decision.exec(scope);
    if (!matched || !decision.test(evidence.quote) || !ownsDecision(goal.characterId, scope.slice(0, matched.index), message, context)) return false;
    const hypothetical = /如果|假如|假设|要是|万一|是否|会不会|难道|莫非|也许|可能|暂且|暂时|考虑|犹豫|[?？]|\b(?:if|unless|might|maybe|perhaps|whether|temporarily|consider(?:s|ed|ing)?)\b/iu;
    const negated = /(?:没有|没(?:有)?|并未|从未|未曾|不曾|不想|不肯|不会|不能|不愿|不能说|别|不该|不必|无需|绝不|勿|未|不)(?:.{0,10})(?:放弃|放下|打消|不再)|(?:不再|放弃|放下|打消).{0,8}(?:才怪|是假的)|\b(?:not|never|won't|cannot|didn't|wouldn't|don't)\b.{0,32}(?:give up|abandon|drop)|还(?:是|要|想|得)继续/iu;
    if (hypothetical.test(scope) || negated.test(scope)) return false;
    const subject = raw.goalQuote;
    const object = scope.slice(matched.index + matched[0].length).split(/[，,。！？!?；;\n]|但是|仍然|却仍|而是/u)[0];
    const method = /(?:方式|方法|办法|做法|手段|策略|路线)(?:[了。！\s]|$)/u;
    return typeof subject === 'string' && subject.trim().length >= 2 && evidence.quote.includes(subject) && object.includes(subject)
        && (!method.test(object) || method.test(subject))
        && [goal.description, goal.anchorQuote].some(text => typeof text === 'string' && text.includes(subject));
}

export function ownsDecision(characterId, prefix, message, context) {
    const ids = new Set([characterId, context.currentUserId, ...context.roles.map(r => r.characterId), ...context.knownTargets.map(r => r.characterId)]);
    const people = [...ids].filter(Boolean).flatMap(id => ownerNames(id, context).map(name => ({ name, id })));
    const modifier = /^(?:已经|明确|最后|终于|亲自|自己|本人|真的|彻底|还是|果断|毅然|下定决心|下决心|决定|选择|要|也|已|又|想|\s+|decided to|finally|has|had)*$/iu;
    const speech = /[“「『"]([^”」』"]*)$/u.exec(prefix);
    const clause = (speech?.[1] ?? prefix).split(/[，,。！？!?；;\n]/u).at(-1);
    const owners = (phrase, test) => people.filter(({name}) => {
        const at = phrase.lastIndexOf(name);
        return at !== -1 && test.test(phrase.slice(at + name.length));
    });
    const named = owners(clause, modifier);
    if (named.length) return named.every(person => person.id === characterId);
    if (speech) {
        const intro = prefix.slice(0, speech.index).split(/[。！？!?；;\n]/u).at(-1);
        const attributed = owners(intro, /^(?:(?:对|向|跟).{1,16}?)?(?:轻声|低声|亲口)?(?:说(?:道)?|答道|回答|表示|坦言)[：:,，\s]*$/u);
        // “甲对乙说” identifies one speaker and an addressee.
        const speakers = attributed.filter(({name}) => !/(?:对|向|跟)$/u.test(intro.slice(0, intro.lastIndexOf(name))));
        if (speakers.length && /^(?:我|我们|I\b|we\b)/iu.test(clause.trim())) return speakers.every(person => person.id === characterId);
    }
    // An unattributed decision can belong to the active speaker. A different
    // speaker reporting this actor's decision must explicitly identify them.
    if (message.isUser || message.speakerId !== characterId) return false;
    return modifier.test(clause.trim().replace(/^(?:我们?|他|她|I\b|he\b|she\b)/iu, ''));
}
