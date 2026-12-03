const text = value => typeof value === 'string' ? value.trim() : '';
const literal = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const genericFields = new Set(['liking', 'trust', 'care', 'concern', 'romance', 'resentment', '好感', '信任', '长期牵挂', '恋慕', '长期怨恨']);
const clauseEnd = /[。！？!?；;\r\n]/u;
const clausePart = /[。！？!?；;，,\r\n]/u;
const secondPerson = '(?:你|you\\b)';
const thirdPerson = '(?:她|他|对方)';
const textBlock = /\r?\n[ \t]*\r?\n|\r?\n\s*(?=[#【])/u;
const hasPairNames = context => Boolean(context.actorName || context.actorNames?.some(Boolean))
    && Boolean(context.playerName || context.playerKey || context.playerNames?.some(Boolean) || context.playerAliases?.some(Boolean));

// The signed `direction` field still means increase/decrease. This is the
// subject of the reading, not the sign of the score or its latest change.
export const relationshipSubject = row => row?.subjectSide === 'user' ? 'user' : 'actor';
export const relationshipSubjectFields = row => relationshipSubject(row) === 'user' ? { subjectSide: 'user' }
    : row?.field === 'custom' && row.subjectSide === 'actor' ? { subjectSide: 'actor' } : {};
export const relationshipBindingIdentity = row => relationshipSubject(row) === 'user'
    ? JSON.stringify([row.binding || row.key || row.id, 'user']) : row.binding || row.key || row.id;

function nameAlternatives(names, builtins) {
    return [...new Set([...names, ...builtins].map(text).filter(Boolean))]
        .sort((a, b) => b.length - a.length).map(name => {
            const named = literal(name.normalize('NFKC'));
            return /^[\da-z_]+$/iu.test(name) ? `(?<![\\w])${named}(?![\\w])` : named;
        }).join('|');
}

function describedRelationshipSubject(quote, block, actor, user) {
    if (!/(?:^|[，,。！？；\n])\s*(?:她|他)(?:\s|反复|频频|总|都|常|仍|一直|对|惦记|牵挂|希望|记恨|想|留)/u.test(quote)) return '';
    const role = quote.match(/(?:那位|这位|那名|这名|对)([\p{Script=Han}]{2,5})者/u)?.[1];
    if (!role) return '';
    const narrated = name => new RegExp(`(?:叙事|视角|镜头)[^。！？；\\n]{0,22}(?:跟随|跟着|聚焦(?:于)?|转向|移到)[^。！？；，,\\n]{0,12}(?:${name})(?=[。！？；，,\\n]|$)`, 'iu');
    const focusActor = narrated(actor).test(block), focusUser = narrated(user).test(block);
    if (focusActor === focusUser || /(?:视角|镜头|叙事)(?:另|又|后来|突然)?(?:切换|转到|移开|改为)/u.test(block)) return '';
    const introduced = block.split(clausePart).filter(part => part.includes(role) && !part.includes(`${role}者`));
    const start = new RegExp(`^\\s*(?:${focusActor ? user : actor})[^。！？；，,\\n]{0,24}${literal(role)}`, 'iu');
    return introduced.length && introduced.every(part => start.test(part)) ? focusActor ? 'actor' : 'user' : '';
}

function spokenRelationshipSubject(source, offset, length, attribution) {
    const found = new Set();
    let precedingSpeechEnd = 0;
    for (const span of source.matchAll(/“[^”\r\n]{1,520}”|「[^」\r\n]{1,520}」|『[^』\r\n]{1,520}』|"[^"\r\n]{1,520}"|‘[^’\r\n]{1,520}’/gu)) {
        const start = span.index + 1;
        const end = span.index + span[0].length - 1;
        const intro = source.slice(precedingSpeechEnd, span.index).split(clauseEnd).at(-1).normalize('NFKC');
        precedingSpeechEnd = end + 1;
        if (offset >= end || offset + length <= start) continue;
        const reaction = source.slice(Math.max(start, offset), Math.min(end, offset + length)).normalize('NFKC');
        if (!attribution.voice.test(reaction)) {
            if (attribution.reported.test(reaction)) found.add('unrelated');
            continue;
        }
        const speaker = attribution.speaker(intro, reaction);
        if (speaker) found.add(speaker);
    }
    return found.size > 1 ? 'ambiguous' : [...found][0] || '';
}

export function authoredRelationshipSubject(quote, original, context = {}) {
    const actor = nameAlternatives([context.actorName, ...(context.actorNames || [])], ['{{char}}', 'char', 'actor', '角色']);
    const user = nameAlternatives([context.playerName, context.playerKey, ...(context.playerNames || []), ...(context.playerAliases || [])],
        ['{{user}}', 'user', '玩家', '人设']);
    const directional = '(?:对(?:于)?|面向|向|→|->|⇒|to\\b|towards?\\b)';
    const modifier = '(?:(?:现在|如今|如今已|确实|一向|一直|始终|永远|早就|早已|已|已经|反复|经常|常常|偶尔|比(?:过去|以前|从前)|更加?|更愿意|尤为|极为|特别|非常|无比|很|完全|只是|只|仅|深深地|愿意|不再|并不|从来没|从未|从不|没|不)\\s*){0,5}';
    const selfView = `(?:(?:发现|意识到|察觉|明白|说|承认|记得)(?:了)?自己(?:(?:这段时间|这些天|近来|最近)(?:会|仍会|一直)?)?${modifier})?`;
    const attitude = `(?:信任|信赖|相信|喜欢|爱慕|恋慕|深爱|爱上(?:了)?|爱|牵挂|挂念|惦记|在乎|在意|怨恨|记恨|怨着|恨着|憎恨|恨|反感|厌恶|讨厌|依赖|trusts?\\b|loves?\\b|likes?\\b)(?:过)?`;
    const separator = `${modifier}${selfView}(?:${directional}|${attitude})`;
    const expression = (from, to) => new RegExp(`(?:${from})\\s*(?:的\\s*)?${modifier}${selfView}(?:${directional}\\s*(?:${to})|${attitude}\\s*(?:${to})(?!\\s*的)|(?:牵挂|惦记|挂念)\\s*(?:${to})的(?:安危|近况|处境|健康|状况|下落))`, 'iu');
    const forward = expression(actor, user), reverse = expression(user, actor);
    const firstPerson = '(?:我|I\\b)';
    const speech = '(?:(?:低声|轻声|终于|郑重|坦率地|直截了当|私下|又|则)\\s*)?(?:说道|说|答道|回答|坦言|直言|承认|表示|补充|开口)';
    const opening = '[“「『"‘]?\\s*';
    const utterance = (from, to) => new RegExp(`(?:${from})\\s*(?:(?:${speech})\\s*[：:，,]|[：:])\\s*${opening}${firstPerson}\\s*(?:${separator})\\s*(?:${to})`, 'iu');
    const actorSays = utterance(actor, user), userSays = utterance(user, actor);
    const addressed = (from, to) => new RegExp(`(?:${from})\\s*(?:看着|望向|面对|朝着|对着|对|向)\\s*(?:${to})\\s*[,，]?\\s*${speech}\\s*[,，:：]\\s*${opening}${firstPerson}\\s*(?:${separator})\\s*${secondPerson}`, 'iu');
    const actorAddresses = addressed(actor, user), userAddresses = addressed(user, actor);
    const reflected = (from, to) => new RegExp(`(?:${from})\\s*(?:的(?:底色|内心|心里|感受|心意|执念|选择|态度)(?:是|仍是|就是)\\s*)?${modifier}(?:仍然|总是|始终|从(?:来)?)?(?:放不下|没有放下|(?:不会|不能|不愿|不肯|舍不得)(?:放下|松开|离开|失去)|依恋|怨着|恨着)\\s*(?:${to})`, 'iu');
    const actorReflects = reflected(actor,user), userReflects = reflected(user,actor);
    const experienced = (from, to) => new RegExp(`(?:${from})\\s*${modifier}${selfView}(?:(?:在|每次|每当)?(?:看|见到|看见|想到|想起)(?:${to})(?:时|的时候)|(?:和|与|跟)(?:${to})(?:相处|在一起)(?:时|的时候)?)(?:\\s*[，,])?${modifier}(?:总|就|都)?\\s*(?:觉得|感到|意识到|发现|会想|感觉)`, 'iu');
    const actorExperiences = experienced(actor,user), userExperiences = experienced(user,actor);
    const socialEvaluation = (from, to) => new RegExp(`(?:${from})[^。！？；，,\\n]{0,20}[，,]?\\s*(?:却|仍|也)?(?:觉得|感觉|发现)(?:和|与|跟)(?:${to})[^。！？；，,\\n]{0,20}(?:自在|舒心|放松|不舒服|不自在)`, 'iu');
    const actorEvaluates = socialEvaluation(actor,user), userEvaluates = socialEvaluation(user,actor);
    const statedTrust = (from, to) => new RegExp(`(?:${from})\\s*(?:告诉|跟|向)(?:${to})(?:说|表示)?[，,:：]?\\s*(?:${thirdPerson}|自己|我)?${modifier}(?:放心|信得过)(?:让|由)\\s*(?:${to})`, 'iu');
    const actorStatesTrust = statedTrust(actor,user), userStatesTrust = statedTrust(user,actor);
    const personalDegree = '(?:(?:确实|如今|还是|始终|偶尔|经常|反复|多少|能|会|比较|真的|仍然|不再|再也不|并不|并没|没有|已经|很|完全)\\s*){0,6}';
    const voiceAction = `(?:${attitude}|信得过|放不下|怨(?!气))`;
    const voiceRelation = target => new RegExp(`(?:^|[。！？；，,!?:：]\\s*)${firstPerson}\\s*${modifier}${selfView}${personalDegree}(?:${voiceAction}\\s*(?:${target})|(?:为|对)\\s*(?:${target})\\s*(?:有|没有|并无|深感|心里|还)?(?:好感|信任|心动|恋慕|感到心动|牵挂|怨恨|不再怨恨))`, 'iu');
    const voiceToPlayer = voiceRelation(`${user}|${secondPerson}`), voiceToActor = voiceRelation(`${actor}|${secondPerson}`);
    const namesPlayer = voiceRelation(user), namesActor = voiceRelation(actor);
    const speakerLead = name => new RegExp(`^\\s*(?:${name})`, 'iu');
    const leadsActor = speakerLead(actor), leadsUser = speakerLead(user);
    const addressee = name => new RegExp(`(?:对着?|向|朝着?|往|看向|看着|面向|面对)\\s*(?:${name})`, 'iu');
    const addressesPlayer = addressee(user), addressesActor = addressee(actor);
    const speechEnding = new RegExp(`${speech}\\s*[:：]\\s*$`, 'iu');
    const speakerLabel = new RegExp(`^\\s*(?:${actor}|${user})\\s*[:：]\\s*$`, 'iu');
    const bareSpeech = new RegExp(`^\\s*${speech}\\s*$`, 'iu');
    const addressedSpeech = (name, target) => new RegExp(`^\\s*(?:${name}\\s*)?(?:对着?|向|朝着?|看向|看着|面对)\\s*(?:${target})\\s*${speech}\\s*$`, 'iu');
    const actorAddressedSpeech = addressedSpeech(actor,user), userAddressedSpeech = addressedSpeech(user,actor);
    const directPair = context.directPair === true && context.actorName && context.messageName === context.actorName;
    const quotation = {
        voice: voiceRelation(`${actor}|${user}|${secondPerson}`),
        reported: /(?:转述|引用|原话|据说|听(?:他|她|别人|人)说|[\p{L}]{2,8}说(?:过|自己|[他她])|[“”「」『』‘’"])/u,
        speaker(intro, reaction) {
            if (!speechEnding.test(intro) && !speakerLabel.test(intro)) return '';
            const clauses = intro.trim().replace(/[:：]\s*$/u, '').split(/[，,]/u).map(part => part.trim()).filter(Boolean);
            const last = clauses.at(-1) || '';
            const actorLed = leadsActor.test(intro), userLed = leadsUser.test(intro);
            if (actorLed === userLed || /转述|据说|引用|原话|模仿|学着|想起|回忆|[“”「」『』‘’"]/u.test(reaction)) return 'unrelated';
            const focalLead = actorLed ? leadsActor : leadsUser;
            const namedRecipient = actorLed ? addressesPlayer : addressesActor;
            const namedVoice = actorLed ? namesPlayer : namesActor;
            const directedSpeech = actorLed ? actorAddressedSpeech : userAddressedSpeech;
            if (!focalLead.test(last) && !bareSpeech.test(last) && !directedSpeech.test(last)) return 'unrelated';
            const voiced = actorLed ? voiceToPlayer : voiceToActor;
            if (!voiced.test(reaction)) return 'unrelated';
            if (namedRecipient.test(intro) || namedVoice.test(reaction)) return actorLed ? 'actor' : 'user';
            // The host can establish the interlocutor of a named speaker in a direct chat.
            // An explicitly named addressee elsewhere in the narration takes precedence.
            const otherAddress = /(?:对着|向着|朝着|面向|面对|看着|看向|望向|对|向|朝|往)[\p{L}]{2,10}/u.test(intro);
            return actorLed && directPair && !otherAddress ? 'actor' : 'unrelated';
        },
    };
    const directPlayerVoice = new RegExp(`^${opening}${firstPerson}\\s*(?:${separator})\\s*${secondPerson}`, 'iu');
    const pronounOnly = new RegExp(`^(?:对${thirdPerson}|${thirdPerson}(?:却|仍|也|对|${attitude}))`, 'iu');
    const pronounView = `(?:她|他)${modifier}(?:(?:发现|意识到|察觉|明白)(?:了)?[，,：:]?\\s*)?${modifier}`;
    const inward = '(?:想象(?:着)?|希望|向往|渴望|想(?:着)?|盼望|设想(?:着)?|打算|觉得|感到)';
    const nearby = '(?:在|陪着|靠近|见到|和|与|同|跟)';
    const namedPronounObject = name => new RegExp(`^${pronounView}(?:(?:${directional}|${attitude})\\s*(?:${name})|${inward}[^。！？；，,\\n]{0,35}?(?:${directional}|${nearby})\\s*(?:${name}))`, 'iu');
    const narrates = (from, to) => {
        const actions = `(?:(?!${to}|说|回答|开口|想起|回忆|转述|另外一人|另一个人|有人|旁人|[，,“「『"]).)`;
        const continuation = '(?:把|将|又|便|一直|仍|然后|随后|接着|继续|再|就|立刻|重新|转身|低头|抬头)';
        return new RegExp(`^\\s*(?:${from})${actions}{1,160}(?:[，,]\\s*${continuation}${actions}{1,100}){0,2}$`, 'iu');
    };
    const toPlayer = namedPronounObject(user), toActor = namedPronounObject(actor);
    const narratesActor = narrates(actor,user), narratesUser = narrates(user,actor);
    const carriesActor = (prior, next) => narratesActor.test(prior) && toPlayer.test(next);
    const carriesUser = (prior, next) => narratesUser.test(prior) && toActor.test(next);
    const known = `(?:${actor}|${user})`;
    const directedHeading = (from, to) => new RegExp(`^[#*【\\s]*(?:${from})\\s*${directional}\\s*(?:${to})[】:\\s]*$`, 'iu');
    const headingForward = directedHeading(actor,user), headingReverse = directedHeading(user,actor);
    const external = new RegExp(`(?:${known}\\s*${directional}\\s*[\\p{L}\\p{N}_]{1,18}(?:的)?|[\\p{L}\\p{N}_]{1,18}\\s*${directional}\\s*${known}(?:的)?)\\s*(?:好感|信任|恋慕|牵挂|怨恨|affection|trust|romance)`, 'iu');
    const namedElsewhere = new RegExp(`(?:${known}|我|自己)\\s*${modifier}(?:怨恨|记恨|爱慕|恋慕|信任|信赖|牵挂|惦记|喜欢|讨厌)\\s*(?:的(?:是|仍是))?(?!${known}|自己|别人|你|她|他|这|那)[\\p{Script=Han}]{2,5}(?=[。！？；;!?]|$)`, 'iu');
    const direct = part => {
        const clean = part.normalize('NFKC');
        const lines = clean.split(/\r?\n/u).map(line => line.split(/[。！？!?；;]/u).map(sentence => sentence.trim()));
        const continues = carry => lines.some(sentences => sentences.some((sentence, index) => index > 0 && carry(sentences[index - 1], sentence)));
        const first = forward.test(clean) || actorSays.test(clean) || actorAddresses.test(clean) || actorReflects.test(clean)
            || actorExperiences.test(clean) || actorEvaluates.test(clean) || actorStatesTrust.test(clean)
            || continues(carriesActor);
        const second = reverse.test(clean) || userSays.test(clean) || userAddresses.test(clean) || userReflects.test(clean)
            || userExperiences.test(clean) || userEvaluates.test(clean) || userStatesTrust.test(clean)
            || continues(carriesUser);
        if ((first || second) && /转述|据说|旧事重提|举例|上一轮|样例|示例|\b(?:recounted|for example|previous round)\b/iu.test(clean)) return 'ambiguous';
        if (hasPairNames(context) && namedElsewhere.test(clean)) return 'unrelated';
        return first && second ? 'ambiguous' : first ? 'actor' : second ? 'user'
            : hasPairNames(context) && external.test(clean) ? 'unrelated' : '';
    };
    const exact = text(quote);
    if (!exact) return '';
    const source = text(original);
    const local = direct(exact);
    if (local === 'unrelated' || local === 'ambiguous') return local;
    const speechSides = new Set();
    for (let i = source.indexOf(exact); i >= 0; i = source.indexOf(exact, i + exact.length)) {
        const spoken = spokenRelationshipSubject(source, i, exact.length, quotation);
        if (spoken) speechSides.add(spoken);
    }
    if (speechSides.size) return speechSides.size > 1 ? 'ambiguous' : [...speechSides][0];
    if (local) return local;
    const sides = new Set();
    for (let i = source.indexOf(exact); i >= 0; i = source.indexOf(exact, i + exact.length)) {
        const prefix = source.slice(0, i), suffix = source.slice(i + exact.length);
        const before = prefix.split(clausePart).at(-1);
        const after = suffix.split(clausePart)[0];
        const local = direct(before + exact + after);
        const sameSentence = direct(prefix.split(clauseEnd).at(-1) + exact + suffix.split(clauseEnd)[0]);
        const pronounToPlayer = toPlayer.test(exact), pronounToActor = toActor.test(exact);
        const priorSentence = (pronounOnly.test(exact) || pronounToPlayer || pronounToActor)
            && !/[\r\n]/u.test(prefix.slice(prefix.trimEnd().length - 1))
            ? prefix.trimEnd().split(clauseEnd).filter(part => part.trim()).at(-1) : '';
        const adjacent = priorSentence && priorSentence.length <= 240 ? direct(priorSentence)
            || (carriesActor(priorSentence, exact) ? 'actor' : carriesUser(priorSentence, exact) ? 'user' : '') : '';
        const precedingLine = !before.trim() ? prefix.trimEnd().split(/\r?\n/u).at(-1) || '' : '';
        const heading = headingForward.test(precedingLine) ? 'actor' : headingReverse.test(precedingLine) ? 'user' : '';
        const block = (prefix + exact).split(textBlock).at(-1).slice(-600);
        const described = describedRelationshipSubject(exact, block, actor, user);
        sides.add(local || sameSentence || adjacent || heading || described);
    }
    if (sides.size > 1) return 'ambiguous';
    const [inSource] = sides;
    if (inSource) return inSource;
    // Bare 我/你 identifies the pair only for a direct actor reply that
    // starts in that very voice. Dialogue embedded under a narrator does not.
    if (context.directPair === true && context.actorName && context.messageName === context.actorName
        && directPlayerVoice.test(exact) && source.replace(/^[“「『"‘]\s*/u, '').startsWith(exact.replace(/^[“「『"‘]\s*/u, ''))) return 'actor';
    return '';
}

function exactNumber(quote, value) {
    return Number.isFinite(value) && (quote.normalize('NFKC').replace(/−/gu, '-').match(/[+-]?\d+(?:\.\d+)?/gu) || [])
        .some(amount => Number(amount) === value);
}

function delegationSubject(quote, context) {
    const actor = nameAlternatives([context.actorName, ...(context.actorNames || [])], ['{{char}}']);
    const user = nameAlternatives([context.playerName, context.playerKey, ...(context.playerNames || []), ...(context.playerAliases || [])], ['{{user}}']);
    const delegation = (from, to) => new RegExp(`(?:${from})\\s*(?:主动|亲手|终于|这才|直接)?\\s*(?:把|将)[^。！？\n]{1,38}?(?:托付给|交给|交到|交还给|递给|递到)\\s*(?:${to})`, 'iu');
    const forward = delegation(actor,user).test(quote), reverse = delegation(user,actor).test(quote);
    return forward && reverse ? 'ambiguous' : forward ? 'actor' : reverse ? 'user' : '';
}

export function groundedRelationshipMetric(row, original, context, { story = false, authored = false, bindings = [] } = {}) {
    if (!row || (row.subjectSide && !['actor', 'user'].includes(row.subjectSide))) return null;
    const proof = authoredRelationshipSubject(row.quote, original, context)
        || (story && row.field === 'trust' ? delegationSubject(text(row.quote), context) : '');
    const binding = row.owner === 'external' && row.binding && bindings.filter(item => item.key === row.binding
        && (item.scope || '') === (row.scope || '') && (item.field || 'custom') === row.field);
    const bound = binding && binding.length === 1 ? relationshipSubject(binding[0]) : '';
    const fromSource = proof || bound;
    const needsPair = hasPairNames(context) && genericFields.has(row.field) && row.kind !== 'author_delta'
        && (story || row.value != null || row.rangeMin != null || row.rangeMax != null || row.direction);
    if (fromSource === 'ambiguous' || fromSource === 'unrelated' || (proof && bound && proof !== bound)
        || (!fromSource && needsPair)
        || (!fromSource && row.subjectSide === 'user')
        || (!fromSource && story && row.kind === 'absolute'
            && (row.estimated === false && row.value !== 0 || exactNumber(text(row.quote), row.value)))
        || (!fromSource && authored && row.field !== 'custom' && (row.value != null || row.rangeMin != null || row.rangeMax != null))) return null;
    if (fromSource === 'user') {
        if ((story && row.kind !== 'absolute') || (!bound && row.value != null && !exactNumber(row.quote, row.value))) return null;
        return { ...row, subjectSide: 'user', ...(story ? { estimated: false } : {}) };
    }
    const { subjectSide, ...fields } = row;
    return fromSource === 'actor' ? { ...fields, subjectSide: 'actor' } : fields;
}

export function groundRelationshipFieldConditions(row, original, context, bindings = [], strict = false) {
    const grounded = { ...row };
    for (const list of ['conditions', 'exceptions', 'exitConditions']) {
        if (!Array.isArray(row[list])) continue;
        grounded[list] = [];
        for (const test of row[list]) {
            if (test?.kind !== 'field') {
                grounded[list].push(test);
                continue;
            }
            const quote = text(test.metricQuote);
            if (quote && !text(row.quote).includes(quote)) return null;
            const direction = authoredRelationshipSubject(quote || row.quote, original, context);
            const named = bindings.filter(binding => [test.key, test.source].includes(binding.key)
                && (binding.scope || '') === (test.scope || ''));
            const explicit = ['actor', 'user'].includes(test.subjectSide) ? test.subjectSide
                : test.initiator === 'user' && test.recipient === 'actor' ? 'user' : '';
            const bound = new Set(named.map(relationshipSubject));
            if (direction === 'ambiguous' || direction === 'unrelated' || bound.size > 1 && !explicit && !direction) return null;
            const resolved = direction || (explicit && bound.has(explicit) ? explicit : bound.size === 1 ? [...bound][0] : '');
            if (explicit && resolved && explicit !== resolved || explicit === 'user' && !resolved
                || strict && !resolved && genericFields.has(test.key)) return null;
            grounded[list].push({ ...test, ...(resolved === 'user' ? { subjectSide: 'user' } : {}) });
        }
    }
    return grounded;
}
