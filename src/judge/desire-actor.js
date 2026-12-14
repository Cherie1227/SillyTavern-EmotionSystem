import { wholeNameAt } from '../domain/roles/mentions.js';
import { nonempty, ownerNames } from './response-evidence.js';

// Only veto an explicit actor of a concrete action. More complex subjects remain
// the responsibility of the evidence-backed model observation.
const actionVerb = /^(?:(?:轻轻|慢慢|立刻|随即|随手|顺手|亲手|已经|终于|又|便|就|先|将|把){0,2})(?:挑出|挑了|买|拿起|拿出|拿了|提起|拎起|递|打开|推开|拨通|发出|发了|发送|端起|端来|付了|付清|握住|松开|伸手|收回|答应|拒绝|咽回|点头|摇头|走到|走进|走出|说[道着了]?|\s+(?:bought|buys?|picked|picks|handed|hands|sent|sends|opened|opens|paid|pays|agreed|declined|said|says)\b)/iu;
const boundary = /[，,。！？!?；;\n]/u;

function beforeQuote(message, quote) {
    const at = message.text.indexOf(quote);
    if (at < 0 || message.text.indexOf(quote, at + 1) >= 0) return '';
    return message.text.slice(0, at).split(boundary).at(-1);
}

export function createDesireActorCheck(context) {
    const ids = [...context.roles, ...context.knownTargets].map(role => role.characterId);
    ids.push(context.currentUserId, ...Array.from(context.current.values(), message => message?.speakerId));
    const names = [];
    for (const id of new Set(ids.filter(nonempty))) {
        for (const name of ownerNames(id, context)) names.push({ id, name });
    }
    names.sort((a, b) => b.name.length - a.name.length);
    const registered = names.map(row => row.name);
    return (characterId, evidence) => {
        const message = context.current.get(evidence.messageRef);
        const clauses = (beforeQuote(message, evidence.quote) + evidence.quote)
            .split(boundary).map(clause => clause.trim()).filter(Boolean);
        if (!clauses.length) return true;
        const explicitlyOther = clause => {
            const head = clause.replace(/^[“「『"'（(\s]+/u, '');
            // An embedded acting subject can be the tracked role in a player's
            // report, e.g. “甲说乙推开了门”.
            for (const { id, name } of names) {
                if (id !== characterId) continue;
                const position = head.lastIndexOf(name);
                if (position >= 0 && actionVerb.test(head.slice(position + name.length))
                    && wholeNameAt(head, name, position, registered)) return false;
            }
            const actor = names.find(({ name }) => wholeNameAt(head, name, 0, registered)
                && actionVerb.test(head.slice(name.length)));
            return actor !== undefined && actor.id !== characterId;
        };
        return !clauses.every(explicitlyOther);
    };
}
