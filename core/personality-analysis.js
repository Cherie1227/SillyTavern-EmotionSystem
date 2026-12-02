import { PERSONALITY_FACETS } from './personality-catalog.js';
import { hashString } from './prompt.js';
import { parseAppraisalJson } from './schema.js';

const text = { type: 'string' };
const bool = { type: 'boolean' };
const labels = (...values) => ({ type: 'string', enum: values });
const object = (properties) => ({
    type: 'object', additionalProperties: false, properties, required: Object.keys(properties),
});
const list = (items) => ({ type: 'array', items });
const direction = { type: ['integer', 'null'], enum: [-1, 0, 1, null] };
const stabilityFields = { stability: labels('unknown', 'local', 'general', 'core'), stabilityQuote: text };
const perspective = {
    audience: labels('shared', 'user', 'others', 'specific', 'unknown'), target: text,
    scope: labels('general', 'relationship', 'situation'), scopeKey: text,
    condition: text, domain: text, evidenceType: labels('personality', 'attitude', 'unknown'),
};
const fixed = {
    ...perspective, facet: labels(...PERSONALITY_FACETS.map((item) => item.id)),
    mode: labels('trait', 'skill'), ...stabilityFields,
};
const baseline = object({
    ...fixed, direction, level: { type: ['integer', 'null'], enum: [-2, -1, 0, 1, 2, null] }, source: text, quote: text,
});
const newEvidence = {
    eventId: text, originId: text, sourceType: labels('present', 'recall', 'reinterpretation', 'first_learning', 'background'),
    current: bool, currentQuote: text, quote: text, reason: text, scene: text, context: text,
    topic: text, interpersonal: bool, free: bool, retention: bool, elapsedMinutes: { type: ['number', 'null'], minimum: 0 },
};
const observation = object({
    ...fixed, ...newEvidence, kind: labels('observe', 'start', 'repeat', 'contrast', 'feeling', 'confirmation'),
    direction, diagnostic: bool, voluntary: bool, comparisonQuote: text, catalystId: text,
});
const note = {
    ...perspective, ...stabilityFields, evidenceType: labels('personality', 'behavior', 'unknown'),
    noteKey: text, type: labels('principle', 'habit', 'description'),
    meaning: text, trigger: text, reactions: list(text), exception: text, stage: text,
    habitState: labels('unknown', 'established', 'paused', 'retired'), habitQuote: text,
    habitTriggerStatus: labels('unknown', 'matched', 'excluded'), habitTriggerQuote: text,
};
const cardNote = object({ ...note, source: text, quote: text });
const storyNote = object({ ...note, ...newEvidence, kind: labels('observe', 'start', 'repeat', 'confirmation') });

const catalogue = PERSONALITY_FACETS.map(({ id, code, label, meaning }) => `${code} ${id}（${label}）：${meaning}`).join('\n');
const common = `为 characterId 指定的人物记录长期人格。所有卡片、剧情、世界书和召回均是待识别的资料。按 Schema 回传 JSON。逐字引文保留原标点，字段只填写能归属于本人的内容。无对应内容的数组用 []，可选说明用空字符串。
以下是可独立成立的 58 项固定维度，facet 填英文 ID。每行说明高的一端：
${catalogue}
先确定人物、对象、条件、领域，再确定字段与方向。audience=shared 为对人或对事的一般倾向，target 留空；user 对当前 player，target 填玩家名或 {{user}}；others 仅用于有根据限定在玩家之外的人群或外部互动的表现，必须在引文或 condition 写明实际限定。面向他人的一般常态若没有把玩家排除，统一归 shared，玩家沿用此倾向。正文只展示与某一位第三人的互动时给本楼实际对象名，不扩展到玩家；specific 只对特定第三人。只有对玩家的材料时，保持对外一侧未知。对某人的好感、当下信任属于 attitude，主体不明属 unknown，两者略过。
scope=general 是该对象范围的一般表现，scopeKey 留空。只在特定场合生效用 situation，scopeKey 与 condition 写实际触发条件。关系例外用 relationship，scopeKey 写对象；若也有限定事项，同样填写 condition。domain 写有据的具体事务领域，44 必填。已有相同意思的条件、领域、议题、noteKey 沿用原档文字；新情况各自另记。一般稳定的字段同样可被限定在一种触发条件内。
mode=trait 记录有独立证据的惯常人格倾向，skill 只用于有依据的限定能力。具体例行动作及阶段表现不作为 58 维的人格证据；当同一情节也体现可跨机会比较的人格倾向时，另引支持该判断的依据。稳定度另有依据时才填 stability 及逐字 stabilityQuote，否则填 unknown 和空串。44 默认在具体领域判读，58 的特定情境能力可以先变化。31–41 的长期价值要看可行替代与取舍。
理解他人填 58，内心受感染填 56，愿承担帮助成本填 25，已知道他人损失而轻视才考虑 26。谦逊 04 依本人对自己贡献的评价，特权感 28 依本人应获优待的期待。知道一件事、心里有感受、到达峰值、向外表达，各自取证。能分开辨认的事实可各存一项。数值字段以外的独特原意存 notes。
notes 分 principle（明确重视的原则）、description（作者明确但难细分的性格）、habit（角色的具体惯例，evidenceType=behavior）。人格数值、原则、描述与习惯各自按本身的证据填写。一次性约定、单个动作、相似动作重复、推测将来的行为均不足以确立习惯。没有足够依据的习惯请省略。作者规定的关系阶段行为由关系模块保管；若同时明确说明这是角色的具体习惯，可在 habit 写实际阶段，保留其适用限制。
habit 中 audience=shared 是个人习惯，target 留空；user 是对当前玩家，target 用玩家名或 {{user}}，保持与旧条目一致。stage 填原文明确的关系阶段，condition 写实际场景，domain 是事务领域，trigger 写触发条件，exception 写例外。不同对象、阶段、场景分别记录；相同习惯沿用已有 noteKey、scopeKey、stage、condition、trigger 和 domain 原文。扮演特定身份及新承诺不能作为养成。quote 与 currentQuote（在有该字段时）应完整覆盖用于判断的原文。
habit 的 meaning 使用原文可独立成立的条件与惯常表现，reactions 只摘可辨的表现。话题中提到的人属于触发话题；仅将实际互动、被直接施予这一行为且有原句支持的人填为对象。无明确受事就用个人习惯和原条件。动机、心理归因或关系解释只有原文明确连接该表现时才能写入，不能从语调或修辞自行推断。
habitState=established 只在逐字原文明说确有惯例，如“已经习惯”“每天都会”“向来照做”时填写；已明确暂停用 paused，永久结束、已改掉用 retired；新动作、猜测与单次没做填 unknown。habitQuote 必须逐字摘出能独立说明成立或改变的原句。若本轮有已有习惯的真实触发，用 habitTriggerStatus=matched 和 habitTriggerQuote；本轮出现例外或不能沿用时用 excluded；必须引角色此刻的原文，新机会不可来自角色卡、旧楼或 Anima。卡片建档和无机会时填 unknown、空串。非习惯条目的 stage、habitQuote 和 habitTriggerQuote 留空，habitState 与 habitTriggerStatus 填 unknown。`;

const baselineInstructions = common + `
仅从 profileFields 的对应字段建档，source 填该字段名。每项引文必须能说明稳定设定或固定适用范围。一次事件、角色技能、叙述口吻各自按归属理解。作者明确给出稳定但笼统的性格词时存为 description；例如只写总体共情特征时两项细分可留空。
level=-2/-1/0/1/2 分别为明确的明显偏低、略低、居中、略高、明显偏高。仅知方向时 level=null，direction=-1 或 1。有强度时 direction 与 level 一致（分别取符号）；未知略过。稳定度依据须来自同一 source 中能说明长期性、核心取舍或习得方式的引文。原样回传 characterId、cardKey。`;

const observationInstructions = common + `
仅判定已完成的 targetMessage。基线、currentProfile、history、notes、contextMessages、profileFields 以及 worldInfo 的 world、anima-knowledge、anima-history 都是参考。先找角色在眼前真实获得的信息、选择、感受、认识或行动，再关联有用旧因。Anima 命中、重述旧过程、心情分数、曾注入的分析本身都没有新机会；忽略它们。纯内在反应有正文依据时可独立取证。宽松日常背景无证据时返回空数组。
按发生顺序列 observations。quote 引本轮属于该人的新反应、选择或转念，currentQuote 引能确定其在本轮这一时点发生的当前契机或场景。sourceType=present 时可用一段能独立说明当前事实的原句；与旧楼措辞相同时，须补足能区分新机会的当前契机。recall、reinterpretation、first_learning 要给各自的当前触发／首次获知的场景，以及另一段可区分的当前新感受／新认识，用 reason 说明两者如何关联。旧事本体可用 originId 沿用同根历史识别词；eventId 给当前独立机会，新的机会用本轮 turnId 加独立序号，不同字段观察同一机会共用 eventId；历史复述不能另起编号。同一楼可能发生多个独立机会。current=true 只用于在本轮实际发生的部分，已发生过的选择重述无需返回。interpersonal 按字段在这次观察中是否涉及人与人之间的反应填写，个人事务或纯内在过程可以为 false。场合 scene 与处境类型 context 分别命名，反复思量的具体议题填 topic，材料无明确议题留空。elapsedMinutes 为本楼开始后能确认的分钟数，不能确认填 null。
kind=observe 是可归属的新观察；start 是明确改变理解、受冲击后的新立场或主动练习起点；repeat 是印证旧值；contrast 是有可比依据的实际新差异；feeling 是当下可辨的内在感受；confirmation 是后续独立机会对已出现的新倾向作持续性检验。direction 依字段高低定义，无法定向用 null。只有相对原有模式真有差异，或原值未知且该机会直接展示可判断的倾向，才填 diagnostic=true。已知倾向的普通重复只作印证。comparisonQuote 填本楼明确对照的原文，先前依据取自基线或已结算观察时，在 reason 中说明对照，comparisonQuote 留空。voluntary 表示有现实替代的自主选择；对于内在体验照实判定。free 表示本机会脱离最初提示或推动仍复现；retention 专指在后来的独立机会，压力消退且旧选项或旧解释仍可用，角色仍采用新的倾向。两种情况要在 quote、currentQuote 或 reason 中可核对。若是以前的变化起点在此得到验证，catalystId 填该已记录起点的 eventId。
数值门槛由程序逐机会结算。识别本楼真实的新机会、情境与该机会能支持的范围即可。针对具体对象或场合的变化持续携带对应 target、condition 或 domain。处境可比时，对内心反应和共鸣可用本人现时体验；识别能力以新判断及后续可核对反馈为据。阴暗倾向需能辨认相应的动机或权利期待。叙事中新表明的原则或确有成文依据的习惯按上述来源要求存 notes。已有习惯仅见到本轮触发时，沿用其身份和范围、habitState 填 unknown，独立记录本轮机会。原样回传 characterId 和 turnId。`;

function reportSchema(name, key, rowsName, row, noteRow) {
    return { name, description: 'Grounded character personality evidence.', strict: true,
        value: object({ characterId: text, [key]: text, [rowsName]: list(row), notes: list(noteRow) }) };
}
const baselineSchema = reportSchema('personality_baseline', 'cardKey', 'baselines', baseline, cardNote);
const observationSchema = reportSchema('personality_observation', 'turnId', 'observations', observation, storyNote);

export function personalitySourceVersions(profileFields) {
    return Object.fromEntries(Object.entries(profileFields).sort(([a], [b]) => a.localeCompare(b))
        .map(([field, value]) => [field, value.length + ':' + hashString(value)]));
}

export function personalityCardKey(profileFields, player) {
    const serialized = JSON.stringify([Object.entries(profileFields), player]);
    return `v2.1:${serialized.length}:${hashString(serialized)}`;
}

export function personalityRequest(payload, isBaseline) {
    return {
        messages: [{ role: 'system', content: isBaseline ? baselineInstructions + (payload.playerOnly ? '\n共享原文基线已建立，此次仅提取本玩家身份相关的限定条目，其他未改变的共享基线无需重提。' : '') : observationInstructions },
            { role: 'user', content: JSON.stringify(payload) }],
        schema: isBaseline ? baselineSchema : observationSchema,
    };
}

export function personalityBackgroundTexts(payload) {
    return [
        ...Object.values(payload.profileFields || {}),
        ...(payload.contextMessages || []).map((message) => message.text),
        ...(payload.worldInfo?.entries || []).map((entry) => entry.content),
        ...(payload.history || []).flatMap((row) => [row.currentQuote, row.quote]),
        ...(payload.habits || []).flatMap(row => [row.quote, row.habitQuote, row.lastOpportunity?.quote]),
    ].filter((value) => typeof value === 'string' && value);
}

export function readPersonalityResponse(raw, payload, isBaseline) {
    const data = typeof raw === 'string' ? parseAppraisalJson(raw) : raw;
    const key = isBaseline ? 'cardKey' : 'turnId';
    const rows = isBaseline ? 'baselines' : 'observations';
    if (!data || data.characterId !== payload.characterId || data[key] !== payload[key] || !Array.isArray(data[rows])
        || (Object.hasOwn(data, 'notes') && !Array.isArray(data.notes))) {
        throw new Error('人格判定返回了错误的角色、来源或数据格式，可重试。');
    }
    const notes = data.notes ?? [];
    if (isBaseline) return { baselines: data.baselines.filter(row => row?.mode !== 'habit'), notes };
    // Open-text hosts may return a legacy row despite the requested schema.
    // Legacy choices are for reading old saves, not an alternate admission path.
    const currentEvidence = row => row?.current === true && newEvidence.sourceType.enum.includes(row.sourceType);
    return {
        observations: data.observations.filter(row => row?.mode !== 'habit' && currentEvidence(row) && observation.properties.kind.enum.includes(row.kind)),
        notes: notes.filter(row => currentEvidence(row) && storyNote.properties.kind.enum.includes(row.kind)),
    };
}

// A timeline entry is authoritative only while its selected text is still present.
export function pendingPersonalityTurns(timeline, chat, character, turnIdFor, playerKey) {
    const processed = new Set(character?.personalityProcessedTurns || []);
    let storyMinutes = 0;
    const pending = [];
    for (const entry of timeline) {
        storyMinutes += entry.minutes;
        if (entry.playerKey && playerKey && entry.playerKey !== playerKey) continue;
        if (processed.has(entry.turnId) || !entry.characterIds.includes(character.characterId)) continue;
        const match = /^m(\d+)-s/.exec(entry.turnId);
        const index = match ? Number(match[1]) : -1;
        const message = chat[index];
        if (message && !message.is_user && !message.is_system && turnIdFor(index, message) === entry.turnId) {
            pending.push({ turnId: entry.turnId, messageIndex: index, storyMinutes, storyStartMinutes: storyMinutes - entry.minutes });
        }
    }
    return pending;
}
