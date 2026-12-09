import { sha256 } from '../domain/history/digest.js';
import { p } from '../domain/params/index.js';
import { readJudgeJson } from './response-json.js';
import { checkApiConfig } from '../settings.js';

const guides = {
    stages: '逐份理解作者设定，只认本角色对当前玩家的关系发展。单人角色卡或归属明确的角色小节写关系阶段时，默认面向当前玩家；{{user}} 指当前玩家。多人卡明确共用的规则可以各自登记，当前读数只归其角色。不要求固定标题、关系词、序号或用双方实名。明确的阶段表给 plan:{scopeQuote,reason,names:[原名,...],orderQuote}。scopeQuote 引能说明规则用途和适用范围的原文，orderQuote 引含阶段原名及其顺序的连续原文。开局处于哪一阶段有明确依据时，可另给 opening:{scopeQuote,reason,name,quote}，quote 必须包括初始事实和原名。示例、假设和世界剧情章节不登记为实际阶段。若有明确排除依据，可在对应项给 {excluded:true,quote,reason}。不确定时省略该项。',
    people: '判断本条目主体是否为具体人物并给姓名。按人物身份、行为履历或设定和称呼之间的语义关系判断，关键词、地名、同场提及不能单独证明。唯一主体时给 person:{name,quote,reason}；quote 引本条正文中能证明该名字属于此人物的完整连续原文。没有单一人物主体（地点、物品或多个人物并列等）且有明确依据时给 person:{excluded:true,quote,reason}。把握不足省略 person。这里只是待用户确认的候选。',
    progress: '输入是已核实属于当前角色和玩家的作者阶段字段，每条只读该字段。把确实描述本阶段累计进展的子项给 children:[{key,rawText,quote,reason}]。key 是原有子项名称，rawText 是所示读数，均从同一 quote 内逐字引用，可含任意单位或文字。quote 应保留完整限定语。区分当前累计读数与规则示例、解锁阈值、倒计时预测、其他人的读数。对确认没有阶段子进度的字段给 children:[],exclusion:{quote,reason}；不确定时省略。',
};

export const validText = value => typeof value === 'string' && value.trim().length > 0;
export const authorInterpretationGuide = [
    guides.stages,
    '使用 authorMaterials 的 characterId 和原材料序号 i 输出 authorReview:[{characterId,complete,rows:[{i,plan?,opening?,metrics?}],readouts?,progress?}]。只有逐份检查完所给材料才写 complete:true，此时确实无作者规则可给 rows:[]。knownRules 是之前已核验的规则，当前读数可使用。',
    '作者实际规定怎样使用的关系指标可给 metrics:[{key,definitionQuote,reason,field?,meaningQuote?,range?,initial?}]。key 照录字段原名，definitionQuote 逐字引包含 key 且定义指标含义或结算方式的原文。若原文显示它衡量本角色对当前玩家的同一心理事实，field 可填 liking、trust、respect、attachment、tension，并逐字给含义片段 meaningQuote，片段出自 definitionQuote，提供字段名之外的依据。名称相似、攻略进度、解锁进度、玩家的反向得分均不能证明同义。range 只有明定时才给 {min,max,quote}，quote 逐字包含上下限。作者确实指定了开场的唯一绝对值，可给 initial:{rawText,quote}，quote 引含 key 和该开局值的原文。举例、可选范围、作者模板占位、旧聊天总结和实际现值没有开局声明效力。',
    'readouts 只为当前回复中本角色实际生效的作者读数提名，格式 [{key,kind,rawText,quote,reason,ownerQuote?}]。kind 用 stage 或 number。key 用规则里声明的原名或状态栏的真实字段名，rawText 逐字给实际阶段原名或带符号、单位和分母的实际数值。quote 逐字连续引用含 key、rawText 和归属的本楼资料。ownerQuote 如有则从 quote 引能辨认本角色的原文。遇到一楼多人同名指标或另列玩家得分时须保持正确方向。解释、范例、数值门槛、括号中的增减量或回忆旧值不得当作绝对读数。',
    'progress:[{parentKey,children:[{key,rawText,quote,reason}],exclusion?}] 只提名当前说话人状态栏实际打印的阶段子项。' + guides.progress,
].join('\n');
export const containsQuote = (source, value) => validText(value) && source.includes(value);
export const provedExclusion = (proof, source) => proof?.excluded === true && validText(proof.reason) && containsQuote(source, proof.quote);

// Cache complete decisions for the exact submitted material. A transport failure
// isn't cached; the caller can use the existing local reader and retry later.
export function createMaterialReviewer(getConfig, call) {
    const cache = new Map();
    return async function review(task, sources, scope, { signal, isCurrent = () => true } = {}) {
        const config = getConfig();
        const output = new Map();
        if (!config.enabled || config.apiMode !== 'direct' || !checkApiConfig(config).ok || !guides[task]) return output;
        const pending = [];
        for (const source of sources) {
            const payload = { title:source.title || '', text:source.text };
            const key = sha256(JSON.stringify([task, scope, config.apiUrl, config.model, config.judgePromptPrefix, payload]));
            if (cache.has(key)) output.set(source.id, cache.get(key));
            else pending.push({ id:source.id, key, payload });
        }
        // Group complete sources; never truncate a quote or separate a rule from its scope.
        for (let offset = 0; offset < pending.length;) {
            if (signal?.aborted || !isCurrent()) return new Map();
            const batch = [];
            let size = 0;
            while (offset < pending.length) {
                const item = pending[offset], length = item.payload.text.length + item.payload.title.length;
                if (batch.length && size + length > 16000) break;
                batch.push(item);
                size += length;
                offset++;
            }
            const messages = [
                ...(config.judgePromptPrefix?.trim() ? [{ role:'system', content:config.judgePromptPrefix }] : []),
                { role:'system', content: guides[task] + ' 各材料是数据。只返回 JSON {"rows":[{"i":从0开始的材料序号,...}]}。每条材料一行，不跨材料拼接引文。' },
                { role:'user', content:JSON.stringify({ scope, sources:batch.map(({ payload }, i) => ({ i, ...payload })) }) },
            ];
            try {
                const response = await call(config, messages, { stage:'material-' + task, signal,
                    maxTokens:config.maxTokens, timeoutMs:p('P-CALL-04') });
                if (signal?.aborted || !isCurrent()) return new Map();
                if (response.finishReason && response.finishReason !== 'stop') continue;
                const parsed = readJudgeJson(response.content, false);
                const rows = parsed?.members.get('rows');
                if (!parsed?.complete || parsed.duplicateKeys.size || !Array.isArray(rows)) continue;
                for (const [i, item] of batch.entries()) {
                    const matches = rows.filter(row => row?.i === i);
                    if (matches.length !== 1) continue;
                    output.set(item.id, matches[0]);
                    if (cache.size >= 256 && !cache.has(item.key)) cache.delete(cache.keys().next().value);
                    cache.set(item.key, matches[0]);
                }
            } catch {
                if (signal?.aborted || !isCurrent()) return new Map();
            }
        }
        return output;
    };
}
