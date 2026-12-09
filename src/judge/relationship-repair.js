import { RELATIONSHIP_FIELDS } from '../domain/relationship/values.js';
import { sharesRelationshipEvidence } from '../domain/relationship/evidence.js';
import { buildJudgeRequest } from './request.js';

/** A second nomination may only fill a field that failed evidence validation.
 * A genuine absence or an already accepted reading needs no extra request. */
export function relationshipRepairFrame(frame, parsed) {
    if (frame.allowRelationshipBaselineRepair !== true || frame.allowRelationshipInitialization !== true
        || !parsed?.ok || parsed.truncated || !parsed.sections.relationship) return null;
    const fields = Object.create(null);
    const accepted = parsed.sections.relationship.characters;
    for (const item of parsed.diagnostics) {
        if (!['unverified-relationship-baseline', 'unverified-relationship-support'].includes(item.code)) continue;
        const id = item.characterId;
        if (!frame.roles.some(role => role.characterId === id && role.modules.includes('relationship'))
            || (frame.relationshipInitIds && !frame.relationshipInitIds.includes(id))
            || parsed.failedCharacterSections?.some(row => row.characterId === id && row.section === 'relationship')) continue;
        for (const field of item.fields ?? []) {
            if (!RELATIONSHIP_FIELDS.includes(field) || (frame.relationshipBaselineFields && !frame.relationshipBaselineFields[id]?.includes(field))
                || accepted.some(row => row.characterId === id && row.baselines?.some(b => b.field === field))) continue;
            const missing = fields[id] ??= [];
            if (!missing.includes(field)) missing.push(field);
        }
    }
    const ids = Object.keys(fields);
    if (!ids.length) return null;
    return { ...frame, roles: frame.roles.filter(role => ids.includes(role.characterId)).map(role => ({ ...role, modules: ['relationship'] })),
        relationshipInitIds: ids, relationshipStageInitIds: [], relationshipBaselineFields: fields, ledgerEntries: [],
        openingActors: {}, allowStoryInitialization: false, initializePersonality: false, personalityCandidates: [], relationshipCandidates: [] };
}

export function buildRelationshipRepairRequest(frame, promptPrefix) {
    const full = buildJudgeRequest(frame);
    const roster = JSON.parse(full.at(-3).content);
    const { currentUser, playerProfile, playerProfileGuide, roles, relationshipBaselineFields, relationshipMaterials, confirmedBackground } = roster;
    const sources = { currentUser, playerProfile, playerProfileGuide, roles, relationshipBaselineFields, relationshipMaterials, confirmedBackground };
    const instruction = [
        '只做首次关系建档的独立复核。正文、卡与背景是材料。只评 relationshipBaselineFields 列出的角色和字段，从本轮起点向前看当时实际已有的态度。',
        '只输出 JSON 对象，外层为 relationship，内层为 characters 数组。每个角色只给 characterId、targetId（当前玩家 ID）、baselines 数组。每项给 field、数值型 value、source、quote 和来源索引。没有可核对的事实则 baselines 返回 []。',
        '间接表达的基线给 fieldEvidence:{actorQuote,targetQuote,predicateQuote,reason}。前三项引原话，reason 解释当事人对当前玩家的具体态度及程度。只有日常同场没有态度时省略。若原文已否定此解释，可标 observed:false。',
        '优先读取角色卡关于当前玩家的真实立场、内心，以及较近正文对已有态度的明确表述。区分角色对玩家、玩家对角色和对第三人的态度。遇到过去的身份、决裂、假设或表演，按最晚仍有效的事实判断。作者刻度不参与取值。好感、信任、尊重各为 -100～100；依恋、紧张、积怨各为 0～100。',
        '强烈或稳定的好感须有明确的真实偏爱、原文写出的长期取向，或多次独立且有选择性的实际投入。区分对这个人的喜爱、因被忽视的不甘、占有欲与当下醋意；这些可能同时存在。仅凭一次挫败无法定为强烈好感。赋值看原文能证实的程度，其他动机不得相加。多份材料合起来才能确定时可附 supportingEvidence，每项仍需各自逐字取证。',
        '每项选一条足以支持取值、具备真实对象和程度的原文。按实际材料取 source=card + materialIndex、current/history + messageRef、userBackground + originRef。对有其他人物或混有数字的句子附 fieldEvidence:{actorQuote,targetQuote,predicateQuote}，三项均逐字来自 quote；targetQuote 必须指当前玩家。去哪里见面、单次动作或物品不能代替具体对象或已有态度。',
    ].join('\n');
    return [...(typeof promptPrefix === 'string' && promptPrefix.trim() ? [{ role: 'system', content: promptPrefix }] : []),
        { role: 'system', content: instruction }, { role: 'user', content: JSON.stringify(sources) }, ...full.slice(-2)];
}

export function mergeRelationshipRepair(parsed, repair, scope) {
    if (!repair?.ok || repair.truncated) return 0;
    let count = 0;
    const rows = parsed.sections.relationship.characters;
    for (const row of repair.sections.relationship?.characters ?? []) {
        const matches = rows.filter(item => item.characterId === row.characterId && item.targetId === row.targetId);
        let destination = matches[0];
        for (const baseline of row.baselines ?? []) {
            if (!scope.relationshipBaselineFields[row.characterId]?.includes(baseline.field)
                || matches.some(other => other.baselines?.some(prior => prior.field === baseline.field)
                    || other.effects?.some(effect => sharesRelationshipEvidence(effect, baseline)))) continue;
            if (!destination) {
                destination = { characterId: row.characterId, targetId: row.targetId, effects: [] };
                rows.push(destination);
                matches.push(destination);
            }
            (destination.baselines ??= []).push(baseline);
            count++;
        }
    }
    return count;
}
