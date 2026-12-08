import { injectionLimit } from './limits.js';
import { xmlText, lengthOf, containsNumber } from './xml.js';

// Verbatim default text from B.9 and B.9b. Dependencies follow the canonical sentence order.
const defaults = Object.freeze({
    decision_guide: "根据上面的状态，写出角色在此刻实际作出的选择与动作。\n状态强度表示倾向的强烈程度。动作的规模由他此刻的处境决定。\n选择可以是主动行动，也可以是动手后又收回，或者给出时点与条件的暂缓。\n克制同样是一个完整的决定，落点要写成看得见的动作。\n若标注\"必须决定\"，本轮必须交出三者之一：做了什么；动手后又收回；给出时点或条件改到之后。",
    brief: "以下是这个角色此刻的状态。读完后由你自主裁量本轮的演绎方式。\n状态一律外显化：只呈现可观察的言语、动作与生理反馈，状态名、情绪词、关系定性、性格标签都由读者自行归纳。\n心理描写走内省具象化：落脚于当下的躯体知觉与即时行为冲动，具体到冷热、轻重、松紧。\n口头表达的感受归属台词层面，与身体反应双线并行，两者同步呈现。\n标\"必须决定\"的本轮必须落地，交出处置。\n其余状态在有自然交互契机时渗入对白节律与细微举止；场景中不存在这样的接触点，整段可以留白。\n既有剧情照常推进，状态调控的是它的表现质感。",
    read_emotion: "**情绪**：他此刻正在感受什么。它决定语气、注意力落在哪、身体的第一反应。动作由欲望和处境决定。\n**底色**：整体基调，影响整段的语气与节奏，均匀铺在细节里。",
    read_desire: "**欲望**：他想做什么、有多急。强度表示这股倾向有多强烈。动作多大，由他此刻的处境决定。\n标\"背景倾向\"的属于底色：一句语气、一个念头，让它渗进去即可。\n标\"必须决定\"的，本轮必须交出三者之一：**做了什么**；**动手后又收回**；**给出时点或条件改到之后**。\n这三者都要写成**动作**，收手那一支同样是动作。\n**回应落在动作上**，读者要能看见他做了什么。只写内心的犹豫与挣扎，读者看不到动作。\n要求\"必须决定\"的是**给出处置**。失败、被拒、落空，都算已经回应。",
    read_relationship: "**关系**：写的是\"这个角色怎么看对方\"。你手上只有他对别人的态度。",
    read_personality: "**性格**：他一贯如此的地方。用来解释\"为什么他会这样反应\"。行动理由由欲望提供。",
    read_author_game: "**玩法阶段**：作者设定的进度，用来决定这一阶段该怎么表现。",
});
const combine = [
    ["opening",[],"同一人物块里的状态**合在一起**起作用，构成他此刻的样子。"],
    ["C1",["injectEmotion"],"几种情绪同时存在时，它们叠成一个整体：最强的那条主导，其余渗进语气与细节。"],
    ["C7",["injectEmotion","injectDesire"],"先由情绪决定怎么表现，再由欲望决定动不动、动什么。"],
    ["C2",["injectDesire"],"几条欲望同时存在时，**全部都要进入考虑**。按紧迫程度决定先动哪个，其余的渗进这一轮的动作。"],
    ["C3",["injectDesire"],"它们会变成犹豫、分神、话说一半停住、手在做 A 心里想着 B。"],
    ["C4",["injectEmotion","injectDesire"],"方向相反的状态**必须同时演出来**：想靠近又想退、气着却仍然在意、想开口又怕听见答案。两边都在，这个角色才有厚度。"],
    ["C5",["injectRelationship"],"关系决定他对谁用什么态度，事情本身照常发生。"],
    ["C6",["injectPersonality"],"性格解释他为什么这样反应，动作本身由欲望推动。"],
    ["C0",[],"这些只是素材，最终怎么写由你决定。"],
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
    segments.push(['combine', activeSentences.map(([key, , sentence]) => read(key, sentence)).join('\n')]);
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
