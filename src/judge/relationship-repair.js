import { sharesRelationshipEvidence } from '../domain/relationship/evidence.js';
import { relationshipInitializationTargets } from './relationship.js';
import { buildJudgeRequest } from './request.js';
import { bootstrapMessages, ownerNames } from './response-evidence.js';
import { hasName } from './relationship-effect-basis.js';

// A missing answer can warrant a second request, but an unrelated turn is
// insufficient reason to send every available source a second time. This
// screens the availability of a pair's material, never the value of a trait.
function pairMaterialAvailable(frame, id) {
    const role = frame.roles.find(item => item.characterId === id);
    const current = frame.cardOnlyInitialization ? [] : frame.current ?? [];
    const context = { ...frame, knownTargets: frame.knownTargets ?? [], current };
    const player = ownerNames(frame.currentUserId, context);
    const actor = ownerNames(id, context);
    const names = (text, values) => typeof text === 'string' && values.some(name => hasName(text.toLowerCase(), name.toLowerCase()));
    const userMacro = /\{\{user\}\}|\buser\b/iu;
    const addressee = /你|您|\b(?:you|your|yours)\b/iu;
    const self = /\{\{char\}\}/iu;
    if (frame.confirmedBackground?.characterId === id && frame.confirmedBackground.targetId === frame.currentUserId
        && frame.confirmedBackground.text?.trim() && !frame.cardOnlyInitialization) return true;
    if ([...(Array.isArray(role?.materials) ? role.materials : [role?.materials]), ...(role?.relationshipMaterials ?? [])]
        .some(text => names(text, player) || (typeof text === 'string' && (userMacro.test(text) || addressee.test(text))))) return true;
    const rows = frame.cardOnlyInitialization ? [] : [...current, ...bootstrapMessages(frame).filter(row => row.relationshipEligible !== false)];
    return rows.some(row => {
        const excerpts = Array.isArray(row.excerpts) ? row.excerpts.map(s => typeof s === 'string' ? s : s?.text) : [row.text];
        const selectedForRole = row.relationshipBackgroundFor === id
            || (Array.isArray(row.relationshipBackgroundFor) && row.relationshipBackgroundFor.includes(id));
        return excerpts.some(text => {
            if (typeof text !== 'string' || !text.trim()) return false;
            if (selectedForRole) return true;
            const targetInText = names(text, player) || userMacro.test(text);
            const actorInText = names(text, actor) || self.test(text);
            return (targetInText && (actorInText || row.speakerId === id))
                || (actorInText && row.isUser) || (row.speakerId === id && addressee.test(text));
        });
    });
}

/** Review unverified or omitted opening readings together. */
export function relationshipRepairFrame(frame, parsed) {
    if (frame.allowRelationshipBaselineRepair !== true || !parsed?.ok || parsed.truncated
        || !parsed.sections.relationship) return null;
    const fields = Object.create(null);
    const stages = new Set();
    const issues = [];
    for (const { characterId, stage, fields: requested } of relationshipInitializationTargets(frame, frame.roles)) {
        if (parsed.failedCharacterSections?.some(row => row.characterId === characterId && row.section === 'relationship')) continue;
        const accepted = parsed.sections.relationship.characters.filter(row => row.characterId === characterId);
        const diagnostics = parsed.diagnostics.filter(row => row.characterId === characterId && row.section === 'relationship');
        const insufficient = (parsed.relationshipInsufficient ?? []).filter(row => row.characterId === characterId);
        const establishedPair = accepted.some(row => row.initialization || row.baselines?.length || row.effects?.length || row.identities?.length);
        const checkOmissions = frame.relationshipCompletenessVersion === 1 && (establishedPair || pairMaterialAvailable(frame, characterId));
        const stageIssue = diagnostics.find(row => row.code === 'unverified-relationship-initialization');
        if (stage && !accepted.some(row => row.initialization) && (stageIssue || (checkOmissions && !insufficient.some(row => row.stage)))) {
            stages.add(characterId);
            issues.push({ characterId, reason: stageIssue?.reason ?? 'omitted', stage: true });
        }
        for (const field of requested) {
            if (accepted.some(row => row.baselines?.some(baseline => baseline.field === field))) continue;
            const issue = diagnostics.find(row => ['unverified-relationship-baseline', 'unverified-relationship-support'].includes(row.code)
                && row.fields?.includes(field));
            if (!issue && (!checkOmissions || insufficient.some(row => row.fields.includes(field)))) continue;
            (fields[characterId] ??= []).push(field);
            issues.push({ characterId, field, reason: issue?.reason ?? 'omitted' });
        }
    }
    const ids = [...new Set([...stages, ...Object.keys(fields)])];
    if (!ids.length) return null;
    return { ...frame, roles: frame.roles.filter(role => ids.includes(role.characterId)).map(role => ({ ...role, modules: ['relationship'] })),
        relationshipInitIds: ids, relationshipStageInitIds: [...stages], relationshipBaselineFields: fields,
        relationshipRepairIssues: issues, ledgerEntries: [], authorReviewRequests: [],
        openingActors: {}, allowStoryInitialization: false, initializePersonality: false, personalityCandidates: [], relationshipCandidates: [] };
}

export function buildRelationshipRepairRequest(frame, promptPrefix) {
    // Approved history and current sources carry quote references. Do not resend
    // the unquotable conversation window or per-turn recall for this opening review.
    const full = buildJudgeRequest({ ...frame, context: [], animaRecall: undefined });
    const roster = JSON.parse(full.at(-3).content);
    const { currentUser, playerProfile, playerProfileGuide, roles, relationshipBaselineFields, relationshipMaterials, confirmedBackground } = roster;
    const sources = { currentUser, playerProfile, playerProfileGuide, roles, relationshipBaselineFields,
        relationshipStageInitIds: frame.relationshipStageInitIds, relationshipMaterials, confirmedBackground,
        relationshipRepairIssues: frame.relationshipRepairIssues };
    const instruction = [
        '只做首次关系建档的独立复核。正文、卡与背景是材料。只评 relationshipBaselineFields 列出的六维字段和 relationshipStageInitIds 列出的通用熟悉度，从本轮起点向前核实已有状态。',
        'relationshipRepairIssues 标出需要复核的项。omitted 表示尚未作答。quotation 需要找准出处和完整分句。witness 需要逐字原文片段，概述只写 reason。attribution 先厘清说话者、指代和关系方向。assertion 或 depth 要独立判断事实能证明的态度或相处深度，可换出处或给原文支持的较浅层级。找不到就省略。',
        '只输出 JSON 对象，外层为 relationship，内层为 characters 数组。每个角色给 characterId、targetId（当前玩家 ID），只附已获准的 baselines 或 initialization。baselines 每项给 field、数值型 value、source、quote 和来源索引。没有可核对的事实就省略对应项。',
        '复核熟悉度时，initialization 给 stage（0陌生、1初识、2熟识、3亲近、4亲密）、position（0–1）、source、quote 和来源索引。stageBasis 给 owner、target、observed:true、fact、indicator 和 reason。owner 与 target 用名册中可对应的称谓。quote 逐字抄连续原句，指代不清时可连引有归属线索的紧邻叙述。fact 抄实际相处的完整分句，indicator 抄能说明深度的连续片段，reason 解释为何能到该档。识别双方只是取证的第一步。一次邀约只能说明已有接触，约定的未来行动尚未发生。原文一句话明确交代目前的相处深度即可采用，并标 stageBasis.stated:true。作者阶段、单独身份和设想不能证明通用熟悉度。',
        '若同一条具体往来在另一处可读原文中明确同时写了双方，可为指代提供 stageBasis.reference:{source,quote,detail,reason,messageRef 或 materialIndex 或 originRef}。detail 从两段共同抄出同一次往来的可辨认细节，reason 写明为何是同一个对象。两处出处分别引用，不能把多人同场、代词或泛称当作同一往来。fact 和 indicator 与 quote 完全相同时可省略，原文片段仍须能证明既有相处深度。',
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
        function destinationRow() {
            if (!destination) {
                destination = { characterId: row.characterId, targetId: row.targetId, effects: [] };
                rows.push(destination);
                matches.push(destination);
            }
            return destination;
        }
        if (row.initialization && scope.relationshipStageInitIds?.includes(row.characterId)
            && !matches.some(other => other.initialization)) {
            destinationRow().initialization = row.initialization;
            count++;
        }
        for (const baseline of row.baselines ?? []) {
            if (!scope.relationshipBaselineFields[row.characterId]?.includes(baseline.field)
                || matches.some(other => other.baselines?.some(prior => prior.field === baseline.field)
                    || other.effects?.some(effect => sharesRelationshipEvidence(effect, baseline)))) continue;
            (destinationRow().baselines ??= []).push(baseline);
            count++;
        }
    }
    return count;
}
