import { habitStageApplies } from './habits.js';

// Only the latest visible message can establish a current opportunity.
function normalized(value) {
    return typeof value === 'string' ? value.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase() : '';
}

const pastOrHypothetical = /回忆|回想|想起|记起|记得|曾经|那时|那天|当时|昨天|上次|从前|如果|假如|要是|万一|以后|明天|不是现在|复述|转述|写着|\b(?:remember(?:ed)?|recall(?:ed)?|yesterday|last time|used to|if|tomorrow)\b/iu;
const unavailable = /不用|不必|不需(?:要)?|不再|不要|不准|不能|不想|不打算|不愿|不该|不去|不方便|无法|改天|推迟|拒绝|作罢|稍后|等会再|还未|并未|没(?:有|到)|还没|尚未|取消|结束|已完成|已经.{0,8}(?:完|过|走|离开)|别再|\b(?:cancelled|canceled|finished|ended|not|never|already|cancel|postponed|later)\b/iu;
const presentInvitation = /现在|此刻|眼前|开始|准备|轮到|请|要不要|我们来|一起来|一起去|正要|正在|到了|\b(?:now|please|let['’]s|about to|time to|ready to)\b/iu;
const stateMarkup = /<\/?(?:角色状态集|习惯|anima[_:-][\w:-]+)(?=[\s/>])|anima_(?:knowledge|chat_history)_container/iu;
const directAddress = /你|咱|我们|一起|\b(?:you|your|we|us|together|let['’]s)\b/iu;
const differentActor = /旁人|别人|其他人|他(?:们)?|她(?:们)?|在旁|旁观|离开|独自|\b(?:he|she|they|someone else|alone)\b/iu;
// A later sentence can keep an invitation open, but an unrelated scene, a
// cancellation or an unidentified continuation must not carry it forward.
const continuity = /^(?:我|我们|我俩|咱们|你)?(?:已经|刚刚|刚|就|正)?(?:到(?:了)?(?:门口|现场|那儿|这里|楼下)|在(?:门口|现场|楼下)(?:了|等你)?|等你|准备好了)[了呢呀吧啊]*$|^(?:i(?:'m| am) (?:here|waiting|ready|at the door)|i(?:'ll| will) wait(?: here)?)[.]?$/iu;

function literalCue(value) {
    const cue = normalized(value).replace(/^(?:每当|每逢|当)/u, '').replace(/(?:的时候|之时|时)$/u, '').trim();
    return cue.length >= 2 && !['现在','此时','平时','通常','日常','一般','always','now'].includes(cue) ? cue : '';
}

function userSentences(text) {
    // Preserve paragraph boundaries during normalization. Keep the trailing
    // scene plus directly connected lead-in, never all remembered narration.
    const units = text.normalize('NFKC').split(/[。！？!?；;\n]|\.(?=\s|$)/u)
        .map(value => normalized(value.replace(/^[“”‘’「」『』"']+|[“”‘’「」『』"']+$/gu,''))).filter(Boolean);
    const result = [];
    for (let index = units.length - 1; index >= 0; index--) {
        result.push(units[index]);
        if (!continuity.test(units[index])) break;
    }
    return result;
}

function currentAudience(habit, sentence, context, options) {
    const target = normalized(habit.target);
    const names = [options.playerKey, options.playerName, ...(options.playerAliases || []), '{{user}}', 'user', '玩家']
        .map(normalized).filter(Boolean);
    if (habit.audience === 'user') {
        if (!options.playerKey || habit.audienceKey !== options.playerKey || (target && !names.includes(target))) return false;
        if (context.isUser && !/我|咱|一起|\b(?:i|my|me|we|us|our|together|let['’]s)\b/iu.test(sentence) &&
            !names.some(n => sentence.includes(n))) return false;
        return true;
    }
    if (habit.audience === 'specific') return Boolean(target) && sentence.includes(target);
    if (habit.audience === 'others') return Boolean(target) && !names.includes(target) && sentence.includes(target);
    return habit.audience === 'shared' && (!target || sentence.includes(target));
}

function explicitOpening(habit, sentence, character, context) {
    if (pastOrHypothetical.test(sentence) || unavailable.test(sentence.replace(/要不要/gu,'')) ||
        !presentInvitation.test(sentence) || differentActor.test(sentence)) return false;
    const actor = normalized(character.characterName);
    const cue = literalCue(habit.trigger || habit.condition);
    // A model's unsourced trigger must not open this routine on a player's message.
    if (habit.displayConditions && !habit.displayConditions.some(value => literalCue(value) === cue)) return false;
    const exception = literalCue(normalized(habit.exception).replace(/^(?:除非|除了|但在|unless\s+)/iu, ''));
    if (!actor || !cue || !sentence.includes(cue) || exception && sentence.includes(exception)) return false;
    const beforeCue = sentence.slice(0, sentence.indexOf(cue));
    if (/(?:不|别|莫|没)$/u.test(beforeCue.trim())) return false;
    const mentionsActor = beforeCue.includes(actor);
    if (!mentionsActor) {
        if (context.directCharacterId !== character.characterId || !directAddress.test(sentence)) return false;
        // A one-on-one chat can still address a named third party.
        const lead = beforeCue.split(/[,，:：]/u);
        if (lead.length > 1 && !directAddress.test(lead[0]) && !presentInvitation.test(lead[0])) return false;
    }
    const addressed = beforeCue.match(/(?:转告|告诉|提醒|通知|邀请|拜托|委托|让|问)([^,，:：]{1,20})$/u);
    if (addressed && !addressed[1].startsWith(actor) && !/^(?:你|咱|我们)/u.test(addressed[1])) return false;
    if (mentionsActor) {
        const [sameClause, ...earlier] = beforeCue.split(/[,，、:：]/u).reverse();
        // A separate clause with another named subject can mention the
        // character without giving that character an opportunity.
        if (!sameClause.includes(actor) && earlier.length && !directAddress.test(sameClause) &&
            !/^(?:现在|此刻)?(?:轮到|请|准备|开始|正在|到了)/u.test(sameClause.trim())) return false;
    }
    for (const requirement of [habit.condition, habit.domain]) {
        if (requirement && !sentence.includes(literalCue(requirement) || normalized(requirement))) return false;
    }
    return true;
}

function ownedByAuthor(habit, view, currentText) {
    const actions = [habit.meaning,...(habit.reactions || [])].map(normalized).filter(Boolean);
    const describesAction = value => actions.some(action => action === value ||
        (Math.min(action.length, value.length) >= 4 && (value.includes(action) || action.includes(value))));
    // An exact copy of an author clause belongs to that clause, even when
    // inactive. Separately observed routines only overlap applicable clauses.
    if (habit.source !== 'story' && habit.quote && (view?.rules || []).some(rule => normalized(rule.quote) === normalized(habit.quote))) return true;
    if ((view?.authorApplicableRules || []).some(rule => {
        const contexts = [currentText, habit.scopeKey, habit.trigger, habit.condition, habit.domain].map(normalized);
        const scopedFacts = (rule.conditions || []).filter(test => test?.kind === 'fact' && test.scope);
        if (scopedFacts.some(test => !contexts.some(value => value.includes(normalized(test.scope))))
            && !(view.authorEntries || []).some(entry => entry.action === rule.action && entry.text === rule.quote)) return false;
        return [rule.text, rule.action].map(normalized).filter(Boolean).some(describesAction);
    })) return true;
    return (view?.stages || []).some(row => row.value != null && row.value !== false &&
        [row.stageLabel, row.value === true ? row.label : row.value].map(normalized).filter(Boolean).some(describesAction));
}

function specificity(habit) {
    return [habit.audience !== 'shared', Boolean(habit.stage), habit.scope && habit.scope !== 'general',
        Boolean(habit.condition), Boolean(habit.domain), Boolean(habit.exception)].map(Boolean);
}

function moreSpecific(a, b) {
    // Inclusion of restrictions, not numerical weights: two disjoint
    // qualifications (e.g. a field of work and a relationship stage) can tie.
    const left = specificity(a), right = specificity(b);
    return right.every((present,i) => !present || left[i]) && left.some((present,i) => present && !right[i]);
}

export function selectCurrentHabits(records, character, context, scene, relationship, options) {
    const sourceText = normalized(context?.text);
    if (!sourceText || stateMarkup.test(sourceText) || character.characterKind === 'user') return [];
    const currentUser = context.isUser === true;
    if (!currentUser && (!context.turnId || context.turnId !== scene.latestTurnId)) return [];
    const sentences = currentUser ? userSentences(context.text) : [];
    const topics = new Map();
    for (const habit of records) {
        if (habit.status === 'observed' || !habit.meaning || !habitStageApplies(habit, relationship)) continue;
        const opportunity = habit.lastOpportunity;
        const current = Boolean(context.turnId && opportunity?.turnId === context.turnId);
        if (current && opportunity.status === 'excluded') continue;
        const anchor = normalized(opportunity?.quote);
        if (currentUser) {
            if (!sentences.some(sentence => currentAudience(habit, sentence, context, options) &&
                explicitOpening(habit, sentence, character, context))) continue;
        } else {
            if (!current || opportunity.status !== 'matched' || !anchor || !sourceText.includes(anchor) ||
                pastOrHypothetical.test(anchor) || unavailable.test(anchor.replace(/要不要/gu,'')) ||
                !currentAudience(habit, anchor, context, options)) continue;
            // The opening can be withdrawn after the quoted phrase in the same reply.
            const tail = sourceText.slice(sourceText.lastIndexOf(anchor) + anchor.length);
            if (unavailable.test(tail)) continue;
        }
        const key = normalized(habit.noteKey || habit.meaning);
        if (!topics.has(key)) topics.set(key, []);
        topics.get(key).push(habit);
    }
    const selected = new Map();
    for (const group of topics.values()) {
        const winners = group.filter(habit => !group.some(other => moreSpecific(other, habit)));
        const meanings = new Set(winners.map(habit => normalized(habit.meaning)));
        if (meanings.size !== 1 || winners.some(habit => ownedByAuthor(habit, relationship, currentUser ? sentences.join(' ') : sourceText))) continue;
        if (winners.some(habit => habit.status !== 'established')) continue;
        for (const habit of winners) {
            const key = JSON.stringify([normalized(habit.meaning), normalized(habit.target)]);
            if (!selected.has(key)) selected.set(key, habit);
        }
    }
    return [...selected.values()];
}

function currentCommitmentRecipient(sentence, cue, action, options) {
    const recipients = [options.playerName, ...(options.playerAliases || []), '我', 'me'].map(normalized).filter(Boolean);
    const isRecipient = (fragment, name) => {
        if (!fragment.startsWith(name)) return false;
        const tail = fragment.slice(name.length);
        return !/^[的们]/u.test(tail) && (!/^[a-z]/iu.test(name) || !/^[a-z0-9_]/iu.test(tail));
    };
    const clauses = sentence.split(/[，,、:：]/u);
    return clauses.some(clause => {
        const at = clause.indexOf(action);
        if (at < 0 || !clause.includes(cue)) return false;
        const before = clause.slice(0, at), after = clause.slice(at + action.length).trim();
        const namesDestination = /(?:给|向|到|\bto)$/iu.test(action);
        return recipients.some(name => isRecipient(after, name) || ['给', '到', '向', 'to '].some(mark => after.startsWith(mark)
            && isRecipient(after.slice(mark.length), name)) || !namesDestination && ['跟', '陪', '与', '和', '同', '给', '向', 'with '].some(mark => {
            const target = before.indexOf(mark + name);
            return target >= 0 && isRecipient(before.slice(target + mark.length), name);
        }));
    });
}

export function selectCurrentCommitments(records, character, context, options) {
    // Wait for a visible request by the current player. A remembered promise,
    // deadline on its own or an obligation of another party cannot open work.
    if (!options.playerKey || !context?.isUser || typeof context.text !== 'string'
        || stateMarkup.test(context.text) || character.characterKind === 'user') return [];
    const sentences = userSentences(context.text);
    return records.filter(commitment => {
        if (commitment.promisor !== 'actor' || commitment.recipient !== 'user'
            || !['pending', 'partial'].includes(commitment.status)) return false;
        const cue = literalCue(commitment.trigger);
        const action = literalCue(commitment.actionCue);
        if (!cue || !action || cue === action) return false;
        const original = normalized(commitment.events?.[0]?.quote);
        const privateOnly = /私下|独处|只有两人|\b(?:in private|when alone)\b/iu.test(original);
        if (/(?:如果|除非|只有.{1,25}才|\b(?:if|unless|only when)\b)/iu.test(original) && !commitment.condition) return false;
        const opportunity = { audience: 'user', audienceKey: options.playerKey, target: options.playerName,
            trigger: cue, condition: commitment.condition, displayConditions: [cue] };
        return sentences.some(sentence => currentCommitmentRecipient(sentence, cue, action, options)
            && (!privateOnly || /私下|独处|只有两人|\b(?:in private|when alone)\b/iu.test(sentence)
                && !/公开|当众|所有人|\b(?:publicly|in public)\b/iu.test(sentence))
            && (!commitment.due || sentence.includes(normalized(commitment.due)))
            && (!commitment.place || sentence.includes(normalized(commitment.place)))
            && currentAudience(opportunity, sentence, context, options)
            && explicitOpening(opportunity, sentence, character, context));
    });
}
