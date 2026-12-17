import { PERSONALITY_CATALOG } from './personality-catalog.js';
import { readAnchorValue, isPersonalityLevel } from '../domain/personality/anchor-values.js';

// Existing scoring protocol, with explicit coverage and attribution checks.
// Never expose internal event identifiers or raw archives to the judge.
const slice=(lo,hi)=>Object.keys(PERSONALITY_CATALOG).sort().filter(c=>Number(c)>=lo && Number(c)<=hi);
const sections=[slice(1,12),slice(13,24),[...slice(25,29),'56'],['59','60'],slice(31,43),[...slice(44,55),'57','58']];
export function reviewGroups(allowed) {
    return sections.map(group=>group.filter(code=>allowed.has(code))).filter(group=>group.length);

}

export const meaningGuide = [
    '通读每组的每个获准维度，再按事实合并回答。先判这是谁的长期倾向、选择所追求的结果及限定对象。直接设定、跨事件一致的选择都可证明，材料无需出现维度原名。不同措辞下的同一事件只算一次。确认本人后，判断在别的场合是否仍成立，仅某种情境成立就保留限制。',
    '同段中独立成立的各项都报，不能从一项推导相邻项。分别核实不确定时的担忧与遇事冷静、享受相处与社交数量、精力与日程、改变外部条件与内部调节。调节情感的发展速度本身不能证明回避亲密或掩饰外在信号。其他角色或宠物的行为不能当成本人特质。',
    '权力与影响要确认本人想掌握最终决定权，另判断权力适用的事务范围。仁爱看对身边人福祉的重视和取舍。情绪外显看真实感受如何被他人察觉。情绪名称本身不构成关系对象。只保留成立的结论，无法完成审查时列出实际检查的编号。',
].join(' ');

export const degreeGuide = '先判方向和程度。1 轻微，2 有一定倾向，3 明显，4 强烈，5 极强。用原文中选择、代价和例外定位档内轻重，给得出程度依据时在 reading 中写 value、scoreReason、scoreQuote。只够定档省略整数，只能判向用 direction。证据数量和把握度不能推高分数，允许真实同分。';

export function addBackfill(roster,frame,focus) {
    if (frame.personalityReferenceVersion!==1 || frame.cardOnlyInitialization || frame.personalityAuditCodes) return;
    const selected=focus??frame.roles;
    const tasks=(frame.personalityBackfill??[]).flatMap(({characterId,tasks})=>
        !selected.some(r=>r.characterId===characterId && r.modules.includes('personality')) ? [] :
        tasks.map(({code,rows,minTurns,minContexts})=>({characterId,code,minTurns,minContexts,criterion:PERSONALITY_CATALOG[code],
            rows:rows.map(({id,quote})=>({id,quote}))})));
    if (!tasks.length) return;
    roster.personalityBackfill=tasks;
    roster.backfillGuide='以下旧楼仅供补建，不能当本轮新事件。逐组核实同一人物跨场合的稳定表现、动机、反例与情境限制。只有足以支持通用程度才在该人物行补答 backfill:[{code,owner:"self",scope:"shared",refs:[全部支持的行号，至少覆盖 minTurns 个楼层和 minContexts 种场景],level,reason,stability,scoreQuote?,scoreReason?,value?}]。自评需本人自述，有限定、分歧或证据不足就省略。'+degreeGuide;
}

const text=v=>typeof v==='string' && !!v.trim();
export function readBackfill(person,context,anchors) {
    if (context.personalityAnchorValueVersion!==4 || context.truncated || context.sliceOnlyInitialization
        || !Array.isArray(person.backfill)) return [];
    const tasks=context.personalityBackfill?.find(x=>x.characterId===person.characterId)?.tasks??[];
    const accepted=[];
    for (const task of tasks) {
        const {code,direction,rows}=task;
        const matches=person.backfill.filter(item=>item?.code===code);
        if (!matches.length || anchors.some(a=>a.code===code)) continue;
        const item=matches[0];
        const ids=new Set(Array.isArray(item.refs)?item.refs:[]);
        const supporting=rows.filter(row=>ids.has(row.id) && direction===row.direction);
        if (matches.length!==1 || !text(item.reason) || item.owner!=='self' || item.scope!=='shared'
            || !['core','general','local'].includes(item.stability) || !isPersonalityLevel(item.level)
            || Math.sign(item.level)!==direction || item.limits!=null || item.targetId!=null || item.contextId!=null
            || ids.size!==supporting.length || new Set(supporting.map(r=>r.turnId)).size<task.minTurns
            || new Set(supporting.map(r=>r.contextId)).size<task.minContexts
            || (task.needsNonUser && !supporting.some(r=>r.sourceTag==='nonUser'))
            || new Set(supporting.map(r=>r.quote)).size<2) {
            context.report('invalid-personality-backfill',{characterId:person.characterId,facet:code});
            continue;
        }
        const primary=supporting.find(r=>text(item.scoreQuote) && r.quote.includes(item.scoreQuote))??supporting[0];
        let scores=readAnchorValue({...item,quote:primary.quote},4);
        if (!scores) {
            scores=readAnchorValue({code,level:item.level},4);
            context.report('unsupported-personality-estimate',{characterId:person.characterId,facet:code});
        }
        if (!scores) continue;
        const {evidenceId,quote,messageRef}=primary;
        accepted.push({characterId:person.characterId,code,...scores,evidenceId,quote,messageRef,
            baselineSource:'story',scope:'shared',stability:item.stability,
            basis:{kind:'pattern',factQuote:quote,reason:item.reason,observations:supporting.map(
                ({messageRef,evidenceId,quote})=>({messageRef,evidenceId,quote}))}});
    }
    return accepted;
}
