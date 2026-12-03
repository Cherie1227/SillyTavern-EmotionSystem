import { createPersonalityEvidenceGate } from './evidence.js';
import { COMMITMENT_KINDS, verifyCommitmentCandidate } from './commitments.js';
import { hashString } from './prompt.js';
import { groundedRelationshipRule } from './relationship-decision.js';
import { groundedRelationshipMetric, groundRelationshipFieldConditions, relationshipSubject } from './relationship-direction.js';
import { groundRelationshipReading } from './relationship-reading.js';
import { groundRelationshipContext } from './relationship-summary.js';
import { parseAppraisalJson } from './schema.js';

const text = { type: 'string' };
const number = { type: ['number', 'null'] };
const flag = { type: 'boolean' };
const choice = (...values) => ({ type: 'string', enum: values });
const list = (items) => ({ type: 'array', items });
const object = properties => ({ type: 'object', properties, additionalProperties: false, required: Object.keys(properties) });
const field = choice('liking', 'trust', 'care', 'romance', 'resentment', 'custom');
const direction = { type: 'integer', enum: [-1, 0, 1] };
const speed = { type: ['number', 'null'], enum: [.65, 1, 1.35, null] };
const provenance = { actor: text, target: text, source: text, quote: text };
const moment = {
    eventId: text, sequence: { type: 'integer', minimum: 0 },
    current: flag, sourceType: choice('present','recall','reinterpretation','first_learning','background'),
    currentQuote: text, reason: text,
};
const metric = { field, scope: text, binding: text, subjectSide: choice('actor','user') };
const baseMetric = object({
    ...provenance, ...metric, label: text, value: number, estimated: flag, direction, speedUp: speed, speedDown: speed,
    speedQuote: text, speedSource: text, min: number, max: number, rangeMin: number, rangeMax: number, owner: choice('generic','card','external'), scale: choice('signed','center50','raw','negative100','intensity100'), locked: flag,
    increments: list(object({ id: text, delta: { type:'number' }, quote: text, source: text })),
});
const fact = {
    ...provenance, key: text, label: text, scope: text, value: { anyOf: [{type:'boolean'},{type:'number'},{type:'string'}] },
    initiator: text, recipient: text, opportunityId: text, lifetime: choice('scene','persistent'),
};
const baselineFact = object(fact);
const storyFact = object({ ...fact, ...moment });
const effect = object({
    ...provenance, ...moment, ...metric,
    kind: choice('weak','inferred','relative','absolute','author_delta'), direction, value: number,
    grade: choice('light','meaningful','major','decisive'), matter: text, depth: choice('ordinary','preference','deep'), ruleId: text, estimated: flag, eventSpeed: speed, speedSource: text, speedQuote: text,
});
const commitment = object({
    ...moment, quote: text, kind: choice(...COMMITMENT_KINDS), commitmentId: text,
    promisor: choice('actor', 'user'), recipient: choice('actor', 'user'), speaker: choice('actor', 'user', 'narrator'),
    action: text, condition: text, due: text, place: text, criterion: text,
    result: text, acknowledgment: text, link: text, trigger: text, actionCue: text,
});
const condition = object({
    kind: choice('field','stage','fact'), key: text, scope: text, source: text,
    op: choice('eq','neq','lt','lte','gt','gte'), value: text, initiator: text, recipient: text,
    subjectSide: choice('actor','user',''), metricQuote: text,
});
const rule = object({
    ...provenance, id: text, slot: text, kind: choice('gate','timing','style','required','chance'), action: text,
    targetGoal: text, goalId: text, text, window: choice('now','scene','next','background',''),
    exclusive: flag, once: flag, prohibit: flag, overrides: text, conditions: list(condition), exceptions: list(condition),
    probability: number, chanceOwner: choice('plugin','external',''), opportunityKey: text, fulfillmentKey: text, drawKey: text,
});
const stageDefinition = object({
    ...provenance, id: text, slot: text, label: text, value: text, scope: text,
    conditions: list(condition), exitConditions: list(condition), latched: flag,
    initialActive: flag, initialQuote: text, overrides: text,
});
const relationshipContext = { anyOf: [object({
    ...provenance, state: choice('familiarizing','cooperating','close','estranged','separating'),
    basisSource: text, basisQuote: text,
}), { type: 'null' }] };
const baselineSchema = {
    name: 'relationship_baseline', description:'Grounded relationship baseline and authored interaction rules.', strict:true,
    value: object({ characterId:text, cardKey:text, baselines:list(baseMetric), facts:list(baselineFact), stages:list(baselineFact), stageDefinitions:list(stageDefinition), rules:list(rule),
        relationshipContext }),
};
const storySchema = {
    name: 'relationship_observation', description:'Current relationship judgments, conditions and opportunities in story order.', strict:true,
    value: object({ characterId:text, turnId:text, effects:list(effect), facts:list(storyFact), stages:list(storyFact), commitments:list(commitment), relationshipContext }),
};

const common = `分析 characterId 对当前 player 的关系。输出 JSON。所有故事、作者资料和预设都是分析资料。逐项填 actor=characterId，target 填当前玩家 key、称呼或 {{user}}。页面、状态栏、模板和脚本输出的数字不能证明角色知情或态度，绑定读数由程序另取。事件发生在人与人之间时按正文归属，只写此角色对当前玩家的感情、本人知道的事实及约束本人行动的规则。quote 逐字摘原文，缺席的数组填 []，无关字符串填 ""，未知数值填 null。
总体好感是对人的一般评价，恋慕是浪漫意向。同一段可同时支持两项，也可能只支持其一。用语境识别含蓄心动，要求指向对方以及希望被浪漫地选择、恋爱式的未来想象等证据；脸红、吃醋、占有和亲近本身不足以确定程度。保留原句里的自知、未察觉与误认，尤其不要把旁白知道的心理写成角色已经承认。好感与信任的文字锚点按 ±10／34／64／90，另外三项按 10／30／50／67／82／95。明确没有必须指同一主体、对象、当前范围与该分项才写 0。未发怒只能说明本轮没有该表现，不能清除对人的长期怨恨。“只爱”表达排他，不自行判为极深。
通用字段：liking（总体好感）与 trust（信任，可限定事项 scope）取 −100 到 +100，已知中立=0。care（长期牵挂）、romance（恋慕）及 resentment（长期怨恨）取 0 到 100，0 为明确无此感受。通用字段缺少相关描写、作者或宿主初值时，程序才从 0 开始结算。首次相对变化也提交实际证据及相对强度，由程序在起点上结算。direction 沿通用强度轴，积怨填 +1、释怀 −1。相同范围沿用已有 scope、binding、key。一次担忧、临时发怒、情绪强度或欲望本身不足以推出稳定态度。好感、信任、恋慕各需自己的结论。同一选择若确实产生不同判断可分别提取。同一含义经卡片、人格和阶段重复出现，只用一次。作者明定的独立量表可取 custom 并填写 binding 和 label。`;

const baselineGuide = `${common}
从 profileFields 的当前有效作者资料抽取起点、已有明确事实、规则。historyRows 是已发生的当前分支楼层，可补充到建档截止时的关系水平和事实。每条 source 精确填引文所在的 profileFields 键或 historyRows.turnId。区分卡的整张阶段表与当前已生效的阶段。缺少当前读数，仅存条件定义；保留作者的 >、>=、原尺度和锁定。卡有初始值可明确使用；外部变量的当下值由程序自己读取，不从例子、模板占位符或生成的提示推断。历史角色只需要按自己当时知道的经历建档。身份证明依契约、双方确认或正文事实，不凭恋慕推断双方交往。scope 只涵盖本条原义。初值未知、仅知方向时 value=null。通用明确档位：双向按幅度选有据的 10、34、64、90，0 为明确中立；单向按 10、30、50、67、82、95，明确为无选 0。精确的作者量表保留原值，只有作者明确 50 为中立时才用 center50；明确以 0 为无怨恨、−100 为最强的作者刻度用 negative100，保留原始负数、增量及阈值。通用怨恨的 scale 用 signed、数值为正；其他非同义刻度用 raw。
角色卡或当前激活的世界书明确描写了角色对当前人设的长期感受，即使没有给出数字，也按适当的通用档位建档并保留原句。名字、角色占位符与同一段已明确的叙事主体和人物称谓都可用于归属。使用简称或代词时，摘能核对所指的最短连续依据。长期积怨和恋慕可以同时存在，各自读取依据。怨恨需要核对对象，恨自己、他人或某种处境时，只有原文另有对当前人设的积怨证据，才结算这对关系的怨恨。提醒、照章交接和单一临场情绪没有分项依据时不作读数。
每个字段一个 owner：generic 通用、card 作者锁定或作者公式、external 已绑定的宿主变量。源未知不能冒充绑定；bindings 提供的字段键与范围原样使用。作者明确的可执行增量存 increments，每项 id 唯一、delta 原样；没有精确增量就留空。速度仅取有原文字面依据的对应方向，另在 speedQuote 摘引，speedSource 标注原文所在来源；speedUp/speedDown 使用通用强度的上升/下降方向，未写快慢时填 null。从起点、表达方式和数值强弱均不能推知攻略速度。速度与起点来自不同句子时可分别提供同一字段有据的行。min/max 只填写作者定义的量表端点；rangeMin/rangeMax 只填写正文明确的当前取值区间，跨档不猜点数。历史已确定的新水平与卡的开场值分别引用。
通用分项从定性原句换算读数时填 estimated=true，scale 统一用 signed。原文明确的数值、作者原刻度和外部绑定填 false；只有原文定义了特殊原刻度，才填对应的其他 scale。
facts 的 lifetime 用 scene（当前在场、临时机会等）或 persistent（身份、已知事实、承诺与完成记录）；stages 用 persistent。角色和玩家明确成立的当前身份放在 facts，统一 key=identity，value 为具体关系。剧情条件、实际阶段分别写到 facts/stages。建档时原文已说明正在发生并可利用的独立机会，可给确定事实稳定 opportunityId；条件规则本身不证明机会已发生。
stageDefinitions 存作者明定“条件→阶段名”的每一档。把同一互斥阶段表使用相同 slot；id 为该档唯一稳定键，label/value 为作者阶段原名/原值，缺少独立原值用原名。跨场景独立表用不同 slot 或 scope。上下边界 >、>=、<、<= 按原文，无明文不补阈值、区间、优先级。引用作者原分需以 binding 为条件 key 或 source；决策针对该档的条件引用 kind=stage、key=slot、value=原值。conditions 一组全部满足后进入；通常随条件进退 latched=false，明确锁阶段/独立退出才 latched=true 并按作者原文列 exitConditions。只有同一来源明确当前已处于该阶段，才填 initialActive=true 并在 initialQuote 另摘依据。overrides 仅填作者明确替代的另一个阶段 id。自然语言设定没有可判条件时只提取其有据的当前阶段或风格；同一阶段表的所有档名不能一起写入当前 stages。含义可单独检验的字段使用稳定 key；可逆状态结束时 value=false。保留泛指事实与特定人的选择的区别，initiator/recipient 填 actor、user 或实际第三人，角色不明确留空。
rules：逐条从作者原文提取实际行动条款。source 精确填作者字段；id 是来源内稳定的规则键，slot 是跨来源同一作用位置。gate=只有满足 conditions 才允许该具体做法，明确“条件成立时禁止”用 prohibit=true；exceptions 为满足即可豁免的一组条件。timing 仅用于作者明定某目标何时必须权衡，targetGoal 匹配目标，已有 goalId 才填。exclusive 区分“只有此时”和“此时也可”。style=风格／条件人格，required=独立明定须发生的作者行动，chance=抽取机会。action 是具体动作，关乎单个动作的 gate 不阻塞整个目标。conditions 与 exceptions 各自为全部同时成立；比较符照作者原意。条件 key 为对应 field/fact/stage 的实际稳定键；读取自绑定变量时 source 与 binding.key 对应；原尺度变量使用其键。保留提议者/接收者；角色与玩家互换不可触发。一次性机会或抽取需指出独立当前事实 opportunityKey，required 的完成事实 fulfillmentKey；外部抽取用 drawKey 和 chanceOwner=external。若作者明确一条覆盖另一条，overrides 填所覆盖的规则 id；无明文优先关系填空。只有作者给出的明确概率才填 probability 0..1，按来源决定 chanceOwner，请勿捏造概率。`;

const storyGuide = `${common}
本轮唯一新故事是 targetMessage。背景、历史、角色卡、Anima、worldInfo、已经存在的关系/情绪/人格/目标不是本轮事件。source 填 story。current=true 只用于当前发生之事。sourceType=present 且新判断已经由原文中的一句话直接写出时，quote 和 currentQuote 填这同一句，保留感受者、对象和分项的完整原话；若有独立本楼触发，currentQuote 摘触发，quote 摘新判断或有辨别力的反应。first_learning／reinterpretation／recall 必须有两处不同的逐字引文，并在 reason 交代为何是本楼新知或新判断。相同事实共用 eventId，跨楼复述或同一次饭换个段落仍用原 eventId（参照 history）；新的独立机会即使措辞相同也另起，优先 turnId 加序号。sequence 是同楼的事实先后序号。行动、角色何时知晓外部反应可分两件事。绝不把想象、愿望或决策提示当已执行。
effects 依证据只选一条：absolute 是本楼关系本身已经明确为某新水平，relative 是角色对 U 的稳定态度相对以前明确改变但未知绝对水平，inferred 是独立有后果的评价证据，weak 是一次普通相处中的薄弱但可辨方向的线索。estimated 只在正文给出明确的实际数值时填 false；绝对水平的自然语言按通用档位代表数估计并填 true。relative/weak/inferred 的 value=null，由程序按力度/速度计算；grade 从 light、meaningful、major、decisive 选择。grade 取本次为何触及此角色及其关系预期。人格已成立且有单独原文直接说明此项在当前条件下改变难易时，才给 inferred/weak 填 eventSpeed=0.65/1/1.35，speedSource 与 speedQuote 必须对应 currentPersonality.speedSources 的键和逐字引文。若同一证据已决定本次触动或卡速度，或只写人格特征而没写改变态度的难易，eventSpeed 填 null，只用基础速度。没有新判断且没有可用线索就跳过该字段。日常客套、职责或仅同场不足以为好感留票；不同独立场合的自然相处、自在或回避可以各留一条 weak。depth 仅按有据的 ordinary/preferences（填 preference）/deep 选，反复日常也可以有深层意义。matter 填同一未解决事项稳定键，真正不同的风险/结果留空。类型 author_delta 只在对应作者 increments.id 的触发事件确实发生时采用；外部现值、外部抽签结果由宿主读取，模型不得代填数值或补掷。
facts 的 lifetime=scene 表示在场、此刻的机会或仅限眼前场景的条件。每个新的叙事楼，只有正文证实同一条件延续时才重报；沉默、换场、纯回忆都不续期。稳定的身份、知识、承诺及履行记录用 persistent，直到正文明确改变。stages 默认 persistent。用当前 facts/stages 的 key 延续关系事实、人物所知或当前场合；双方身份的建立、转换或解除统一使用事实 key=identity。查看 rules，按各条 opportunityKey/fulfillmentKey/条件 key 正确写入本楼确证的状态，离开条件场景就停用相应状态；人物仅表示想做、出现提示或被邀不等于已采取行动。机会仅在该角色知道并能利用时标记；已完成、已拒绝或已过期时写明受影响的具体机会及其关闭事实，一次性、独立行动不可凭重复描述再触发。相同独立机会共用唯一 opportunityId=该机会的 eventId，后来的完成事实指向这次机会。initiator/recipient 按该事件各方真实角色分别填 actor、user 或第三人，缺证据留空。名字的出现不能代替提议方向；满足概率资格不能代表已中奖。EXTERNAL 的楼末状态只作变量供程序结算，不提前用于解释本楼较早事件。`;

const commitmentGuide = `commitments 单独记录本楼双方可核验的义务。actor 是当前角色，user 是当前人设；promisor 是承担者，recipient 是承诺对象，说话人填 speaker，旁白填 narrator。请摘能辨认双方和说话人的完整原段，不要只摘无主体的短语。拒绝、提议、愿望、引用旧承诺或仅听对方保证，不产生新的义务。两人均有明确承诺才分别为两人写 undertake，不能用一方同意收到来推断对方也承诺了。对一个新承诺，action 是短而完整的行动原句；确实有约定才能填 condition（生效条件）、due（期限原话）、place（地点）或 criterion（履行标准），逐字从 quote 摘，否则留空。trigger 和 actionCue 分别逐字摘有辨识度的对象与动作词，如“核对单”和“发给”，原句无法拆清时留空。acknowledgment 只摘接收者明确听见或接受的原话，没有不猜。模型可以给新承诺一个本楼临时 commitmentId，以在同楼后续行引用；已有承诺沿用 currentRelationship.commitments 的真实 id。
后续只记录本楼新证据，沿用 promisor 和 recipient，result 是当前事实证词，link 是新原句与原义务或条件共享的明确对象、事件或事项原文。acknowledge 只改变知情，condition_met 只在约定条件成为事实时填。已发一部分用 progress；全部义务实际满足才 fulfill。“发给”可以由确实发出的事实满足；若原约要求当面交付或对方收到，则发出、没有回复均不能证明结果。expire 表示原期限明确已过、结果未核实；breach 需要确证失约；release 需要明确解除，想改期或单方反悔不足。不得根据这些承诺或进度本身代填好感、信任或人格变化。只报 present，并使用和 effects 相同的逐字证据字段；新楼没有这类证据时返回 commitments:[]。`;

export function relationshipCardKey(fields, player, bindings = []) {
    const serialize = JSON.stringify([Object.entries(fields).sort(([a],[b]) => a.localeCompare(b)), player.key, bindings]);
    return `r2:${serialize.length}:${hashString(serialize)}`;
}

export function relationshipRequest(payload, isBaseline) {
    const request = {
        messages: [{role:'system',content:(isBaseline ? `${baselineGuide}
每条规则的 quote 摘可独立理解的一条完整原句，包括限制该条的阶段、场合、对象及原有语气；action 逐字摘该句中的具体动作。不同阶段的同一种做法保留相同 slot、不同 id，并分别引用实际阶段条件。私下或公开限定用 kind=fact，key 使用“场景:私下”或“场景:公开”等可核对的当前场景键。许可不等于必须，禁止不等于行为已执行。不能稳定拆出完整单条时暂不输出为可执行规则。` : `${storyGuide}\n${commitmentGuide}`) + `
actor 和 target 始终标识当前角色与当前人设这对关系。总体读数的 scope 填空字符串；只有原文明示限于某项事务时才填写事务。参与人姓名或称呼填入身份字段。另填 subjectSide 区分读数主体：角色对人设填 actor，人设对角色填 user。逐字摘指定主体、对象及该项读数的独立原句。同名分项分开，上升或下降仍由 direction 表示。对 user 侧只接收原文明确给出的数值或实际绑定读数，不能从人设举动推断其内部读数。作者阶段与行动的数值条件若明确引用某一方向，填该方向并将 metricQuote 逐字摘在 quote 内，引用有方向的绑定时对应绑定。阶段表同时涉及双方时，应给每个条件单独的原句；不明确时别把反向分数当成正向。` }, {role:'user',content:JSON.stringify(payload)}],
        schema:isBaseline ? baselineSchema : storySchema,
    };
    request.messages[0].content += '\nrelationshipContext 记录从两处独立证据推断的双方相处状态。familiarizing=逐渐熟悉、cooperating=持续合作、close=相互亲近、estranged=关系疏远、separating=分开中。这些不是作者的固定阶段，也不确立双方身份。只在双方确有持续互动或有明确前情与新进展时提交。恋慕、数值、礼貌或同一事件的复述不能单独支持推断。观察时 source 为 story，quote 逐字摘当楼，basisSource 填前情楼的 turnId 或原卡字段键，basisQuote 逐字摘对应的另一处依据。建档时引用两个可核对的来源键。推断分开需有结束关系的前情及实际离开的正文；单纯离开地点不成立。没有新证据填 null。';
    request.messages[0].content += '\n即使已返回 effects 或没有读数变化，也要独立核对是否有两处相处依据。两条引文应各自保留能确认双方及实际互动的连续原文，必要时把紧邻的说话人和听者一起摘入。观察时从 contextMessages 或 profileFields 选择另一出处，不能用本楼的另一句当作前情。';
    if (!isBaseline) request.messages[0].content += '\n信任可从行为对照推断，不要求角色直说。此前对同一事项保留控制、这次有选择地交付重要物品或减少监督，可作事项范围内的 inferred；quote 摘本楼实际行为，reason 交代可核对的前情和行为变化。先排除职责、被迫、没有其他选择或仍派人严密监督。记在实际作出交付决定的一方；涉及玩家侧时，能确认的选择可记事实，具体反向数值仍取明确读数或绑定。';
    return request;
}

export function readRelationshipResponse(raw, payload, isBaseline) {
    let data = typeof raw === 'string' ? parseAppraisalJson(raw) : raw;
    // Older compatible providers can omit an empty author stage table.
    if (isBaseline && data && data.stageDefinitions === undefined) data = {...data, stageDefinitions:[]};
    const id = isBaseline ? 'cardKey' : 'turnId';
    const keys = isBaseline ? ['baselines','facts','stages','stageDefinitions','rules'] : ['effects','facts','stages'];
    if (!data || data.characterId !== payload.characterId || data[id] !== payload[id]
        || keys.some(key => !Array.isArray(data[key]))) throw new Error('关系判定的角色、来源或数据格式不匹配，可重试。');
    const targets = new Set([payload.player.key, payload.player.name,'{{user}}', ...(payload.player.aliases || [])].filter(Boolean));
    const identity = value => typeof value === 'string' ? value.trim().normalize('NFKC') : '';
    const participantNames = new Set([...targets, payload.characterId, payload.characterName, '{{char}}'].map(identity).filter(Boolean));
    const history = new Map((payload.historyRows || []).map(row => [row.turnId,row.text]));
    const current = !isBaseline && createPersonalityEvidenceGate({
        targetText: payload.targetMessage.text,
        backgroundTexts: relationshipBackground(payload),
        reservedEvidenceIds: (payload.worldInfo?.entries || []).flatMap(row => [row.entryId,row.uid,row.title]),
    });
    const presentQuote = row => row.current === true && row.sourceType === 'present'
        && (row.currentQuote == null || typeof row.currentQuote === 'string' && !row.currentQuote.trim())
        ? row.quote : row.currentQuote;
    const report = {};
    const metricContext = { actorName: payload.characterName, actorNames: [payload.characterId],
        playerName: payload.player.name, playerAliases: [payload.player.key, ...(payload.player.aliases || [])],
        directPair: !isBaseline && payload.directPair, messageName: !isBaseline ? payload.targetMessage.name : '' };
    if (data.relationshipContext?.actor === payload.characterId && targets.has(data.relationshipContext.target)) {
        report.relationshipContext = groundRelationshipContext(data.relationshipContext, {
            ...metricContext, profileFields: payload.profileFields, historyRows: payload.historyRows,
            contextRows: payload.contextMessages,
            ...(isBaseline ? {} : { turnId: payload.turnId, bodyText: payload.targetMessage.text }),
        });
    }
    const lists = (isBaseline ? baselineSchema : storySchema).value.properties;
    for (const key of keys) {
        report[key] = data[key].filter(row => {
            if (!row || row.actor !== payload.characterId || !targets.has(row.target)
                || typeof row.quote !== 'string' || !row.quote.trim()) return false;
            if (isBaseline) {
                const authored = Object.hasOwn(payload.profileFields, row.source) && payload.profileFields[row.source];
                const original = authored || history.get(row.source);
                if (typeof original !== 'string' || !original.includes(row.quote)) return false;
                if (key === 'rules' || key === 'stageDefinitions' || ['card','external'].includes(row.owner)) {
                    if (!authored) return false;
                }
                if (key === 'rules' && !groundedRelationshipRule(row, authored)) return false;
                if (row.owner === 'external' && !(payload.bindings || []).some(binding => binding.key === row.binding
                    && (binding.field || 'custom') === row.field && (binding.scope || '') === (row.scope || ''))) return false;
                return true;
            }
            if (row.source !== 'story' || (key === 'effects' && !effect.properties.kind.enum.includes(row.kind))) return false;
            return current({ ...row, currentQuote: presentQuote(row) });
        }).map(row => {
            // Text-mode providers may return additional keys (including
            // authority or phase). Only the host can assign provenance.
            const allowed = lists[key].items.properties;
            let clean = Object.fromEntries(Object.entries(row).filter(([name]) => Object.hasOwn(allowed,name)));
            if (!isBaseline) clean.currentQuote = presentQuote(row);
            const original = isBaseline ? payload.profileFields[row.source] || history.get(row.source) || '' : payload.targetMessage.text;
            if (key === 'baselines' || key === 'effects') {
                clean = groundedRelationshipMetric(clean, original, metricContext, { story: !isBaseline,
                    authored: isBaseline && Object.hasOwn(payload.profileFields, row.source), bindings: payload.bindings });
                const scope = identity(clean?.scope);
                const authorScale = clean?.owner === 'card' && (clean.binding || clean.scale !== 'signed');
                if (clean?.subjectSide && clean.field !== 'custom' && clean.kind !== 'author_delta'
                    && clean.owner !== 'external' && !authorScale && participantNames.has(scope)) {
                    const quote = identity(clean.quote);
                    const namedMatter = [`《${scope}》`, `“${scope}”`, `「${scope}」`, `『${scope}』`, `"${scope}"`]
                        .some(title => quote.includes(title));
                    if (!namedMatter) clean.scope = '';
                }
                clean = groundRelationshipReading(clean, { story: !isBaseline });
                if (clean?.owner === 'external' && !(payload.bindings || []).some(binding => binding.key === clean.binding
                    && relationshipSubject(binding) === relationshipSubject(clean))) return null;
            } else if (key === 'rules' || key === 'stageDefinitions') {
                clean = groundRelationshipFieldConditions(clean, original, metricContext, payload.bindings, true);
            }
            if (!clean) return null;
            if (key === 'facts' || key === 'stages') clean.id = clean.key;
            return clean;
        }).filter(Boolean);
    }
    if (!isBaseline) {
        const context = { actorName: payload.characterName, playerName: payload.player.name, playerAliases: payload.player.aliases,
            messageName: payload.targetMessage.name, directPair: payload.directPair, bodyText: payload.targetMessage.text, turnId: payload.turnId, gate: current };
        report.commitments = (Array.isArray(data.commitments) ? data.commitments : [])
            .filter(row => verifyCommitmentCandidate(row, context))
            .map(row => Object.fromEntries(Object.entries(row).filter(([name]) => Object.hasOwn(commitment.properties, name))));
    }
    return report;
}

export function relationshipBackground(payload) {
    return [...Object.values(payload.profileFields || {}), ...(payload.contextMessages || []).map(m => m.text),
        ...(payload.worldInfo?.entries || []).map(e => e.content)].filter(x => typeof x === 'string' && x);
}
