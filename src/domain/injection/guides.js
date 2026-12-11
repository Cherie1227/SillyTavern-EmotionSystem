import { injectionLimit } from './limits.js';
import { xmlText, lengthOf, containsNumber } from './xml.js';

// User draft v1 sections 5.1–5.6. The independent decision guide keeps its established version.
const defaults = Object.freeze({
    decision_guide: "根据上面的状态，写出角色在此刻实际作出的选择与动作。\n状态强度表示倾向的强烈程度。动作的规模由他此刻的处境决定。\n选择可以是主动行动，也可以是动手后又收回，或者给出时点与条件的暂缓。\n克制同样是一个完整的决定，落点要写成看得见的动作。\n若标注\"必须决定\"，本轮必须交出三者之一：做了什么；动手后又收回；给出时点或条件改到之后。",
    brief: "下方为角色当前状态，读完自主决定本轮演法。\n旁白一律转为言行与生理反馈，情绪、关系、性格的总结留给读者自行归纳。\n心理描写落脚在当下的躯体知觉与即时冲动，写到冷热、轻重、松紧这一层。\n角色口述感受属于台词，同一拍里并行写出身体反应，两者可以一致，也可以相反。\n标\"必须决定\"的项落在动作上，其余融入话音节律与细微举止，原剧情照常推进，状态只调整它的表现质感。\n档位文字表示强度，档位越高，这项状态占的分量越重，对语态与动作的支配越强。",
    read_emotion: "情绪界定当下瞬时感受，决定即时语态、注意力焦点与身体的本能初反应。实质动作由欲望与处境推动。\n档位在这三项上的分量：\n极强/满值 → 占满注意力，语态由它定调，反应先于思考\n强烈 → 注意力反复回到它，语态明显偏移\n明确 → 能被别的事分走，相关处才显露\n中等 → 被触及时才起来\n轻度 → 底色，安静的空档里露一点\n多股情绪并存时，最强的一项主导，其余渗进话音节律与细微举止。",
    read_desire: "欲望界定意图与急迫度，落点一律在动作。强度表示这股倾向有多强烈，动作的实际幅度由处境决定，强度高表现为急，不表现为动作大。\n时机值决定催促梯度：\n背景倾向 → 片语微态或一个念头，不占动作\n眼前的冲动 → 动作可以先于理由，这是唯一允许顺序颠倒的一档\n下个自主时点 → 等一个动作间隙就做，不另找理由\n当前相关场景 → 场景要素出现时把动作接上去，不主动挑起\n下次相关机会 → 这一次放过，机会再来时不放过\n必须决定 → 先权衡代价与成算，再择其一：直接执行；起势后撤回；给出时点或条件延后\n已行动，局面变化可再选择 → 不重复上轮动作，局面真变了才再动\n\"必须决定\"的三条都算完整的决定，失败、被拒、落空都算已经回应。",
    read_relationship: "关系是当前角色对关系节点上写明的那一个人的单向主观态度。\n它只写角色这一侧怎么看待这个人：称谓与敬语、身体距离、对同一句话的容忍阈值、主动接近还是回避。\n这个人如何看待角色、真实心意为何，都不在本段范围内。关系偏低不等于对方冷淡，关系偏高也不等于对方亲近。\n档位越高，上述四项越偏向亲近与接纳。趋势表示这一评价正在变强、持平还是变弱，变化方向会改变角色对同一举动的解读。",
    read_personality: "性格界定一贯特质。注入的只是相对基线发生偏离的几项，它们决定角色这一轮在哪些地方与平时不同。\n偏离表现在反应速度、习惯性小动作、话多话少、被冒犯时的默认反应。\n它解释为何如此反应，不提供行动理由。",
    read_author_game: "**玩法阶段**：作者设定的进度，用来决定这一阶段该怎么表现。",
});
const combine = [
    ["opening",[],"各维状态交织成同一角色此刻的切面。"],
    ["C1",["injectEmotion"],""],
    ["C7",["injectEmotion","injectDesire"],"先由情绪定表现形态，再由欲望定动与不动、动向何处，动作的实际幅度由处境收束。"],
    ["C2",["injectDesire"],"多条欲望并存时全数考量：按紧迫度排定主动作，其余化作动作之间的分神与滞涩。"],
    ["C3",["injectDesire"],""],
    ["C4",["injectEmotion","injectDesire"],"方向相悖的状态同时演出来，同一拍里既有靠近又有退开，两边都留着。"],
    ["C5",["injectRelationship"],"关系只决定对谁持何种态度，事件本身照常发生。"],
    ["C6",["injectPersonality"],"性格解释为何如此反应，动作本身由欲望推动。"],
    ["C0",[],"以上皆为本轮可用素材，写法由你决定。"],
];
const modules = { read_emotion: 'injectEmotion', read_desire: 'injectDesire',
    read_relationship: 'injectRelationship', read_personality: 'injectPersonality' };

export function defaultGuideText() {
    return { ...defaults, ...Object.fromEntries(combine.map(([key, , sentence]) => [key, sentence])) };
}

export function buildGuides(settings, hasAuthorGame, hasCharacterData = false, diagnostics = []) {
    const overrides = settings.readingGuide ?? {};
    const allowed = new Set([...Object.keys(defaults), ...combine.map(([key]) => key)]);
    for (const [key, value] of Object.entries(overrides)) {
        if (!allowed.has(key) || typeof value !== 'string' || containsNumber(value)) throw new RangeError('读法文案配置无效');
    }
    const read = (key, fallback = defaults[key]) => overrides[key] ?? fallback;
    const segments = [['brief', read('brief')]];
    for (const [tag, setting] of Object.entries(modules)) if (settings[setting] !== false) segments.push([tag, read(tag)]);
    const activeSentences = combine.filter(([, needs]) => needs.every(key => settings[key] !== false));
    segments.push(['combine', activeSentences.map(([key, , sentence]) => read(key, sentence)).filter(Boolean).join('\n')]);
    if (hasAuthorGame) segments.push(['read_author_game', read('read_author_game')]);
    const budget = injectionLimit(settings, 'injectionGuideChars');
    let remaining = budget;
    const kept = [];
    for (const [tag, value] of segments) {
        const size = lengthOf(value);
        if (size <= remaining) {
            kept.push('<' + tag + '>' + xmlText(value) + '</' + tag + '>');
            remaining -= size;
        } else {
            diagnostics.push({ code: 'reading-guide-omitted', tag, budget, remaining, actual: size });
        }
    }
    // Scope the data even when the user supplies a shorter style or action guide.
    const perspective = '逐人分清知情范围。每个人物块和署名的玩法只指导该人物的演绎。内心、意图、私下经历、关系判断及作者读数属于各自的私有信息。角色只知道自己亲历、实际感知或被告知的部分。同处一室、被提及或列在这里，都不等于已经感知。看到举止可以猜测，不能读出动机。后续收到消息或转述，从收到时起按其内容和可信度反应。特殊感知或共享记忆须有明确卡设，并在剧情中已生效，只按该渠道实际传达的内容演绎。身份或所知不明时，保留各自视角。';
    const decision = [read('decision_guide'), ...(hasCharacterData || hasAuthorGame ? [perspective] : [])].filter(Boolean).join('\n');
    return {
        reading: '<how_to_read>' + kept.join('') + '</how_to_read>',
        decision: '<decision_guide>' + xmlText(decision) + '</decision_guide>',
    };
}
