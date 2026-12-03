// Habit evidence is stored with the character's dated notes so branch rollback and
// card replacement use the same source history as other character observations.
const text = value => typeof value === 'string' ? value.trim() : '';
const regular = /习惯|惯例|惯常|惯于|历来|素有|每天|每日|每早|每到|定期|天天|从来都|从不|照例|照旧|一向|一贯|总是|总会|通常|往往|素来|向来|每(?:逢|次|回|天|日|晚|早|年|周|当|餐|隔)|逢.{1,18}(?:便|就|都)|常常|经常|久而久之|雷打不动|成了常态|例行|打卡多年|(?:睡前|醒来后|起床后|临睡前|出门前|下班后|开会前).{0,18}(?:都|总|会)|\b(?:habit(?:ual(?:ly)?)?|routinely|routine|always|usually|typically|(?:each|every)\s+\w+|used to|as usual|whenever)\b/iu;
const tentative = /(?:打算|想要|准备|希望|试图|计划|也许|或许|如果|假如|能否|能不能|还没|尚未|未曾|从未|并未|没有|并非).{0,12}(?:形成|养成|习惯|每天|每次|总是|坚持)|(?:想|要|想要|希望|试着|试图|努力|开始练习).{0,4}养成|(?:希望|要是|如果|假如).{0,25}(?:就好了|就会|会.{0,5}吗)|\b(?:trying|hoping|planning|wants?|unlikely)\s+to\b|\b(?:not yet|never (?:formed|developed)|would like to)\b/iu;
const denied = /(?:没(?:有)?|并无|毫无|还未|尚未|从未|不是|并非|不曾|不)(?:.{0,4}养成|.{0,3}形成|这种|这样的)?习惯|不算.{0,4}(?:习惯|惯例)|只是偶尔|偶尔才|\b(?:not (?:a |in the )?habit|no such habit|not used to|only occasionally)\b/iu;
const singleOccasion = /今天|今晚|今日|这一次|这次|这回|此次|这一回|当晚|\b(?:today|tonight|this time|on this occasion)\b/iu;
const lastingChange = /从此|从今|以后|今后|再也不|永[远久]|彻底|废止|取消.{0,10}(?:惯例|习惯)|改掉.{0,8}(?:习惯|惯例)|(?:习惯|惯例).{0,8}(?:取消|废止|改掉)|\b(?:for good|permanent\w*|no longer a habit|from now on)\b/iu;
const pause = /暂停|暂缓|暂时.{0,8}(?:停|搁置|不再)|先停|中断|\b(?:suspend(?:ed)?|paus(?:e|ed)|on hold|temporarily stopped)\b/iu;
const end = /不再|停止|取消|作废|废止|戒掉|戒了|放弃|结束|废除|改掉|改为|终止|再也不|\b(?:no longer|quit|gave up|abandoned|permanently stopped|ended|retired|dropped)\b/iu;
const question = /[?？]|(?:吗|么|是否|能否|是不是|有没有)(?:[，。！!?？\s]|$)|^\s*(?:does|did|do|would|is|was)\b/iu;
const stoppedRoutine = /不再|再也不|戒掉|戒了|改掉|(?:停止|取消|终止|放弃|结束)(?:了)?(?:原来|原有的)?(?:每天|每日|每晚|每周|每次|每回|每年)|(?:停止|取消|作废|废止|放弃|结束|废除|改为|终止|暂停|中断).{0,8}(?:习惯|惯例|例行)|(?:习惯|惯例).{0,8}(?:停止|取消|废止|结束|中断|暂停|暂缓)|\b(?:no longer|quit|gave up|abandoned|permanently stopped|retired)\b/iu;
const historical = /(?:以前|此前|从前|曾经|儿时|小时候|当年).{0,16}(?:习惯|总是|常常|每[天次])|\b(?:used to|formerly)\b/iu;
const ongoing = /(?:至今|现在仍|仍然|一直到现在|直到今天|如今仍|依然|仍旧)|\b(?:still|continues to)\b/iu;

export function habitDetails(row) {
    return {
        stage: text(row.stage),
        habitState: ['established', 'paused', 'retired'].includes(row.habitState) ? row.habitState : 'unknown',
        habitQuote: text(row.habitQuote),
        habitTriggerStatus: ['matched', 'excluded'].includes(row.habitTriggerStatus) ? row.habitTriggerStatus : 'unknown',
        habitTriggerQuote: text(row.habitTriggerQuote),
    };
}

export function habitIdentity(note) {
    return JSON.stringify([note.audience, note.audienceKey || '', note.audience === 'specific' ? note.target : '',
        note.scope, note.scope === 'situation' ? note.scopeKey : '', note.condition, note.stage || '', note.domain,
        note.trigger, note.noteKey]);
}

export function habitStageApplies(habit, view) {
    const key = value => text(value).normalize('NFKC').replace(/\s+/gu, ' ').toLowerCase();
    const required = key(habit.stage);
    if (!required) return true;
    const rows = (view?.stages || []).filter(row => !row.scope || row.scope === habit.scopeKey || row.scope === habit.condition);
    const name = row => key(row.stageLabel || (row.value === true ? row.label : String(row.value ?? '')));
    const candidates = rows.filter(row => row.value != null && row.value !== false
        && (name(row) === required || key(row.definitionId) === required));
    return candidates.length === 1 && !rows.some(other => other !== candidates[0]
        && (other.key || other.id) === (candidates[0].key || candidates[0].id) && other.scope === candidates[0].scope
        && (other.value == null || other.value === false || name(other) !== name(candidates[0])));
}

export function partitionCurrentHabits(records, playerKey, relationship) {
    const personal = [], directed = [], history = [];
    for (const habit of records) {
        if (habit.audience === 'user' && (!playerKey || habit.audienceKey && habit.audienceKey !== playerKey)) continue;
        const stageInactive = !habitStageApplies(habit, relationship);
        if (habit.status !== 'established' || stageInactive) history.push({ ...habit, stageInactive });
        else if (habit.audience === 'shared') personal.push(habit);
        else if (habit.audience === 'user') directed.push(habit);
        else history.push(habit);
    }
    return { personal, directed, history };
}

// The quoted passage must establish a routine or an explicit change to it.
// A pile of separate incidents never authorizes a new standing tendency.
function evidencedState(note) {
    const grounded = note.habitQuote && (note.quote.includes(note.habitQuote) || note.currentQuote.includes(note.habitQuote));
    const proof = grounded ? note.habitQuote : note.quote;
    if (note.habitState !== 'unknown' && !grounded) return '';
    const surrounding = note.quote.match(/[^。！？.!?；;\n]+[。！？.!?；;]?/gu)?.find(sentence => sentence.includes(proof)) || proof;
    if (question.test(surrounding) || tentative.test(surrounding)) return '';
    if (note.habitState === 'retired') {
        return end.test(proof) && stoppedRoutine.test(proof) && (!singleOccasion.test(surrounding) || lastingChange.test(surrounding)) ? 'retired' : '';
    }
    if (note.habitState === 'paused') return pause.test(proof) && !singleOccasion.test(surrounding) ? 'paused' : '';
    if (note.habitState === 'established' || note.legacyHabit) {
        if (denied.test(surrounding) || (historical.test(surrounding) && !ongoing.test(surrounding))) return '';
        if (regular.test(proof) && !stoppedRoutine.test(proof)) return 'established';
    }
    return '';
}

// A saved fixed-facet habit lacks an independent, stable trait measurement.
// Preserve its original wording and scope without inventing a recurring action.
export function legacyHabitNote(row, fromStory) {
    if (row?.mode !== 'habit' || row.evidenceType !== 'personality' || !text(row.quote)) return null;
    return { ...row, type: 'habit', legacyHabit: true, meaning: row.quote, noteKey: text(row.noteKey) || row.quote,
        source: fromStory ? 'story' : row.source, turnId: fromStory ? row.turnId : '',
        kind: 'observe', current: fromStory, currentQuote: text(row.currentQuote) || row.quote };
}

const mentionsTopic = /提(?:起|及|到)|谈(?:起|论|及|到)|说起|聊(?:起|到)|说到|\b(?:mentions?|mentioned|talk(?:s|ed)? about|bring(?:s)? up|brought up)\b/iu;
const toward = /(?:和|同|与|跟|给|对|向|替|帮|问|陪|告诉|招呼|迎接|回应|安慰|递给|挡在|当着|面对|陪伴|\b(?:with|toward[s]?|to|for|tells?|asks?)\s*)$/iu;
const acting = /^(?:一[同起]|来访|来找|开口|发来|来信|来电|叫住|问[他她我]|跟[他她我]|和[他她我]|向[他她我]|请[他她我]|\s+(?:asks?|speaks?|arrives?|calls?|tells?|joins?)\b)/iu;
const compact = value => text(value).normalize('NFKC').replace(/\s+/gu,'').replace(/[。.!！]$/u,'');

// A name in the topic of a conversation is not evidence that this person
// participated in it. Preserve unambiguous dialogue or a directed action.
function topicHasParticipant(note, proof, names) {
    if (!mentionsTopic.test(proof) || note.audience === 'shared') return true;
    const targets = note.audience === 'user' ? [note.target, ...names, '{{user}}', '你', 'you'] : [note.target];
    // Within “提起和某人的往事时”, the embedded “和某人” still belongs
    // to the topic. A separately attested recipient can occur in another clause.
    const source = proof.toLowerCase().replace(/(?:提起|提及|提到|谈起|谈论|谈及|谈到|说起|聊起|聊到|说到)[^，,。；;！？!?\n]*?(?=(?:的时候|时)(?:[，,。她他便就总会仍把]|$)|[，,。；;！？!?\n]|$)/gu, ' ');
    for (const target of new Set(targets.map(text).filter(Boolean))) {
        const name = target.toLowerCase();
        for (let i = source.indexOf(name); i >= 0; i = source.indexOf(name, i + name.length)) {
            if (toward.test(source.slice(Math.max(0, i - 20), i)) || acting.test(source.slice(i + name.length))) return true;
        }
    }
    return false;
}

function supportedHabit(record, names) {
    const quoted = text(record.quote);
    const proof = record.habitQuote && quoted.includes(record.habitQuote) ? record.habitQuote : quoted;
    const grounded = value => Boolean(compact(value) && compact(proof).includes(compact(value)));
    // Keep a concise literal action when available. If an interpreter supplied
    // a motive or an unsupported paraphrase, use the author's own passage.
    const keepContext = /(?:每当|每逢|当.{1,60}时|因为|由于|出于|之所以|不|没|未必|假装|装作|佯装|看似|似乎|\b(?:whenever|because|every time|not|never|pretends?)\b)/iu.test(proof);
    const meaning = grounded(record.meaning) && !keepContext ? record.meaning : proof;
    const concerned = topicHasParticipant(record, quoted, names);
    const displayConditions = [record.condition, record.trigger, record.scope === 'situation' ? record.scopeKey : '']
        .filter(grounded);
    return { ...record, meaning, reactions: record.reactions.filter(grounded), displayConditions,
        ...(concerned ? {} : { audience: 'unknown', target: '' }) };
}

export function collectHabitRecords(notes, playerKey, names = []) {
    const grouped = new Map();
    const evidence = new Set();
    // A fresh card reading may have been appended after story rows in storage.
    // Its definition precedes the dated changes in the current branch.
    const habits = notes.filter(n => n.type === 'habit' && (n.audience === 'shared' || (playerKey && n.audienceKey === playerKey)));
    const floor = n => Number(/^m(\d+)-s/.exec(n.turnId)?.[1] ?? Infinity);
    const story = habits.filter(n => n.turnId).sort((a, b) => floor(a) - floor(b));
    for (const note of [...habits.filter(n => !n.turnId), ...story]) {
        const id = habitIdentity(note);
        const evidenceId = JSON.stringify([id, note.source, note.turnId, note.eventId, note.quote, note.habitState, note.habitTriggerStatus]);
        if (evidence.has(evidenceId)) continue;
        evidence.add(evidenceId);
        let record = grouped.get(id);
        if (!record) {
            record = { ...note, id, status: 'observed', evidenceCount: 0, lastOpportunity: null };
            grouped.set(id, record);
        }
        record.evidenceCount++;
        const state = evidencedState(note);
        if (state) Object.assign(record, note, {status: state});
        if (note.turnId && note.habitTriggerStatus !== 'unknown' && note.habitTriggerQuote && note.currentQuote.includes(note.habitTriggerQuote)) {
            if (record.lastOpportunity?.turnId === note.turnId && record.lastOpportunity.status === 'excluded') continue;
            record.lastOpportunity = { turnId: note.turnId, status: note.habitTriggerStatus,
                quote: note.habitTriggerQuote, eventId: note.eventId, reason: note.reason };
        }
    }
    return [...grouped.values()].map(record => supportedHabit(record, names));
}
