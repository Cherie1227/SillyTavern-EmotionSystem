import { EMOTION_ROOT_IDS, projectEmotionReadings } from './emotion/index.js';
import { createDesire, restoreDesire } from './desire/records.js';
import { goalTargetContext, reportedGoal, solelyAfterward } from './desire/goal.js';
import { DESIRE_ROOT_CATEGORIES } from './desire/emotion-links.js';
import { sha256 } from './history/digest.js';
import { restoreRealtimeOpening } from './realtime/index.js';
import { createPrivateEvidenceCheck } from './private-evidence.js';
import { authorEvidenceSpans, overlapsAuthorReadout } from './author-evidence.js';
import { claimDetail, evidenceAddress, resolveOpeningFacts } from './evidence-identity.js';

const supported = ['emotion', 'desire', 'state'];
const list = value => Array.isArray(value) ? value : [];
const score = (value, min = 0) => Number.isFinite(value) && value >= min && value <= 100;

export function openingGuide(frame, focus) {
    const actors = Object.fromEntries(list(focus).flatMap(({ characterId, modules }) => {
        const allowed = list(frame.openingActors?.[characterId]).filter(key => modules.includes(key));
        return allowed.length ? [[characterId, allowed]] : [];
    }));
    if (!Object.keys(actors).length) return {};
    return { openingActors: actors, openingGuide: [
        '首次接入的绝对起点另放顶层 opening:{characters:[{characterId,emotion:[],desire:[],state:[]}]}。只填 openingActors 获准的模块。',
        '判断时点为本轮刚开始。每项给 basis 和 still，各为 {messageRef,quote} 或 {materialIndex,quote}。basis 引本次建档来源（本聊天 Anima 切片或许可的历史正文）或本角色卡的既成设定。still 引证明本轮开始时仍然成立的最近原句，也可引 current 对已有状态的明示。证据同句可复用。最近原文已平复、完成、拒绝或转场的旧状态不能继续。当前新发生的刺激、行动、负荷增减走正常分区，严禁重复。',
        'emotion 每项 {rootId,sourceId,value,basis,still}，value 是接入时该来源仍存的强度 0–100。欲望的反馈性松一口气不在此补造。只接受角色仍存在的感受。可附 targetId 和 targetEvidence 明确指向。',
        'desire 每项 {type,rootCategory,polarity,target,drive,urgency,frustration,basis,still}，仅可复原原文已明确且仍未完成的目标。三项均为 0–100 的绝对量，分别按坚持投入、时间压力、受阻程度判，证据不足的项可省略。target 用已知对象 ID 或原文明示的事物。已采取行动待回应时另给 response="acted" 和 action:{messageRef,quote}。克制/暂缓同理用 restrained/deferred。',
        '简单目标填 type，含后续计划的按 desireGoalGuide 填 objective 即可。openingGoal 和 goalMatch.goal 照录相应的 type 或 objective.name，用本轮引文说明后续行动属于该目标。',
        ...(frame.evidenceIdentityVersion === 1 ? ['同一件事换称呼或被回忆，只报一项。basis 引这件事最初可核的出处，still 可换用最近的原文。情绪 factQuote 摘出一种实际反应，目标 objective.criterionQuote 摘出一个可独立完成的结果；同段有不同反应、对象、结果或期限时分别摘明。原文同句出现两次时可在 basis.passageStart 给该次起点。明确是回忆时填 occurrence=recalled，再给 sameAs:{messageRef 或 materialIndex,quote,detail}，detail 为两处共同、完整且可定位的反应或结果原话。没有据可核的同一性不强并。'] : []),
        'state 每项 {field,value,basis,still}，p/a/d 据原文程度取 −100…100 的整数，motion 据实际活动取 0…100 的整数，stress/fatigue 为 0…100。只取接入时仍成立的场景与负荷，不按旧楼数臆测时间。'
    ].join('\n') };
}

function evidence(frame, role, ref, allowCurrent = false) {
    const quote = ref?.quote;
    if (typeof quote !== 'string' || !quote.trim()) return null;
    if (Number.isInteger(ref.materialIndex) && ref.materialIndex >= 0 && ref.messageRef === undefined) {
        if (role.baselineOnlyMaterialIndexes?.includes(ref.materialIndex)) return null;
        if (!role.materials?.[ref.materialIndex]?.includes(quote)) return null;
        return { materialIndex: ref.materialIndex, quote };
    }
    if (typeof ref.messageRef !== 'string') return null;
    const rows = allowCurrent ? [...list(frame.bootstrapHistory), ...frame.current] : list(frame.bootstrapHistory);
    const source = rows.find(row => row.messageRef === ref.messageRef);
    if (!source || !(source.excerpts ?? [source.text]).some(text => text.includes(quote))) return null;
    if (source.sourceKind === 'animaSlice' && source.subjectId !== role.characterId) {
        const names = [role.name,role.characterId,...(role.aliases ?? [])].filter(Boolean);
        if (!names.some(name => quote.includes(name))) return null;
    }
    if (frame.canUsePrivateEvidence || frame.authorEvidenceSpans) {
        for (let at = source.text.indexOf(quote); at >= 0; at = source.text.indexOf(quote, at + quote.length)) {
            if (overlapsAuthorReadout(frame.authorEvidenceSpans, ref.messageRef, at, at + quote.length)
                || frame.canUsePrivateEvidence?.(role.characterId,source,at,at + quote.length) === false) return null;
        }
    }
    return { messageRef: source.messageRef, quote, messageIndex: source.messageIndex,
        ...(source.sourceKind === 'animaSlice' && {sourceKind:source.sourceKind,sliceId:source.sliceId}) };
}

function readOpening(kind, row, frame, role) {
    const basis = evidence(frame, role, row?.basis);
    const still = evidence(frame, role, row?.still, true);
    if (!basis || !still || (basis.messageIndex != null && still.messageIndex < basis.messageIndex)) return null;
    const refs = { basis, still };
    const targets = new Set([frame.currentUserId, ...list(frame.knownTargets).map(target => target.characterId)].filter(Boolean));
    const otherPlayer = ref => ref?.messageRef && list(frame.bootstrapHistory)
        .some(item => item.messageRef === ref.messageRef && item.relationshipEligible === false);
    if (kind === 'emotion') {
        if (!EMOTION_ROOT_IDS.includes(row.rootId) || row.rootId === 'relief' || !score(row.value) ||
            !row.value || typeof row.sourceId !== 'string' || !row.sourceId.trim()) return null;
        const targetEvidence = targets.has(row.targetId) && evidence(frame, role, row.targetEvidence, true);
        if (row.targetId && row.targetId === frame.currentUserId && [basis, still, targetEvidence].some(otherPlayer)) return null;
        return { rootId: row.rootId, sourceId: row.sourceId, value: row.value, ...refs,
            ...(targetEvidence && { targetId: row.targetId, targetEvidence }) };
    }
    if (kind === 'desire') {
        if (row.target && row.target === frame.currentUserId && [basis, still, row.action].some(otherPlayer)) return null;
        if (!DESIRE_ROOT_CATEGORIES.includes(row.rootCategory) || typeof row.target !== 'string' ||
            (row.target && !targets.has(row.target) && ![basis, still].some(ref => ref.quote.includes(row.target)))) return null;
        const source = basis.materialIndex !== undefined ? role.materials?.[basis.materialIndex] :
            frame.bootstrapHistory?.find(entry => entry.messageRef === basis.messageRef)?.text;
        const goal = frame.desireGoalVersion >= 2 ? reportedGoal(row, basis.quote, goalTargetContext(frame, row.target), source) : { type: row.type };
        if (!goal) return null;
        const desire = createDesire(role.characterId, { ...goal, rootCategory: row.rootCategory,
            polarity: row.polarity, target: row.target, quote: basis.quote,
            ...(frame.desireGoalVersion >= 1 && { goalOrigin: basis.messageRef ?? `material:${basis.materialIndex}` }) });
        if (!desire) return null;
        for (const key of ['drive', 'urgency', 'frustration']) {
            if (row[key] === undefined) continue;
            if (!score(row[key])) return null;
            desire[key] = row[key];
        }
        if (['acted', 'restrained', 'deferred'].includes(row.response)) {
            const action = evidence(frame, role, row.action);
            if (!action?.messageRef) return null;
            desire.motivation = { response: row.response, lastAction: action,
                lastActionEvidence: sha256(JSON.stringify([role.characterId, action.messageRef, action.quote])) };
        }
        return { ...refs, desire };
    }
    const { field, value } = row;
    if (!['p', 'a', 'd', 'motion', 'stress', 'fatigue'].includes(field)
        || !score(value, ['p', 'a', 'd'].includes(field) ? -100 : 0)) return null;
    return { field, value, ...refs };
}

function sliceOriginalAddress(frame,role,basis,fact,playerBound) {
    if(basis.sourceKind!=='animaSlice')return null;
    const history=list(frame.bootstrapHistory), slice=history.find(r=>r.messageRef===basis.messageRef);
    if(!Number.isSafeInteger(slice?.startFloor)||!Number.isSafeInteger(slice.endFloor)||slice.startFloor>slice.endFloor)return null;
    const matches=history.filter(r=>r.sourceKind!=='animaSlice'&&r.messageIndex>=slice.startFloor&&r.messageIndex<=slice.endFloor
        &&typeof r.text==='string'&&r.text.includes(basis.quote));
    if(matches.length!==1||(playerBound&&matches[0].relationshipEligible===false))return null;
    const original=evidence(frame,role,{messageRef:matches[0].messageRef,quote:basis.quote});
    return original&&evidenceAddress(original,matches[0].text,fact);
}

function identifyOpening(kind, value, row, frame, role) {
    const sourceText = ref => ref?.materialIndex !== undefined ? role.materials?.[ref.materialIndex]
        : frame.bootstrapHistory?.find(message => message.messageRef === ref?.messageRef)?.text;
    const record = kind === 'emotion' ? row : { ...value.desire, factQuote:row.factQuote };
    const fact = claimDetail(kind, record, value.basis);
    const source = sourceText(value.basis);
    const address = evidenceAddress(value.basis, source, fact, row.basis.passageStart);
    if (!address) return null;
    const linked = row.sameAs && evidence(frame, role, row.sameAs);
    const detail = row.sameAs?.detail;
    // An unsourced model assertion of equivalence never authorizes a merge.
    const specific = typeof detail === 'string' && [...detail.trim()].length >= 4
        && ![role.name,role.characterId,frame.currentUserName,frame.currentUserId,value.targetId,value.desire?.target,...(role.aliases??[])].includes(detail);
    const otherPlayer = linked?.messageRef && (value.targetId??value.desire?.target)===frame.currentUserId
        && frame.bootstrapHistory?.some(x=>x.messageRef===linked.messageRef && x.relationshipEligible===false);
    const linkedAddress = linked && !otherPlayer && row.occurrence==='recalled' && specific && fact && detail === fact
        && !(linked.messageIndex > value.basis.messageIndex)
        && evidenceAddress(linked, sourceText(linked), fact, row.sameAs.passageStart);
    return { ...value, ...(fact && {factQuote:fact}), ...(linkedAddress && {occurrence:'recalled',sameAs:{...linked,detail,
        ...(Number.isSafeInteger(row.sameAs.passageStart)&&{passageStart:row.sameAs.passageStart})}}),
        ...(Number.isSafeInteger(row.basis.passageStart) && { basis:{...value.basis,passageStart:row.basis.passageStart} }),
        identityAddress:linkedAddress || sliceOriginalAddress(frame,role,value.basis,fact,
            (value.targetId??value.desire?.target)===frame.currentUserId) || address };
}

export function normalizeOpening(raw, frame, { recheckStored = false, report = ()=>{} } = {}) {
    frame = { ...frame, canUsePrivateEvidence: createPrivateEvidenceCheck(frame),
        authorEvidenceSpans: frame.authorEvidenceSpans ?? authorEvidenceSpans(frame) };
    const result = [];
    for (const role of frame.roles) {
        const allowed = list(frame.openingActors?.[role.characterId]);
        const rows = list(raw?.characters).filter(row => row?.characterId === role.characterId);
        const actor = { characterId: role.characterId };
        for (const kind of supported.filter(key => allowed.includes(key) && role.modules.includes(key))) {
            const byField = new Map();
            const grounded = frame.evidenceIdentityVersion === 1 && kind !== 'state', nominations=[];
            for (const row of rows.flatMap(entry => list(entry[kind]))) {
                // Older archives could store fractional opening readings. Recheck their sources without quantizing them.
                if (kind === 'state' && !recheckStored && ['p', 'a', 'd', 'motion'].includes(row?.field)
                    && !Number.isInteger(row.value)) continue;
                const value = readOpening(kind, row, frame, role);
                if (!value) continue;
                if (grounded) {
                    const item=identifyOpening(kind,value,row,frame,role);
                    if (item) nominations.push(item); else report('invalid-opening-fact');
                    continue;
                }
                const key = kind === 'emotion' ? JSON.stringify([value.rootId, value.sourceId])
                    : kind === 'desire' ? value.desire.id : value.field;
                const prior = byField.get(key);
                if (prior === undefined) byField.set(key, value);
                else if (JSON.stringify(prior) !== JSON.stringify(value)) byField.set(key, null);
            }
            // A follow-up plan cannot vote as an independent purpose or erase its prerequisite when grouping.
            const seeds=kind==='desire' && grounded && frame.desireGoalVersion>=2
                ? nominations.filter(({desire,basis})=>!solelyAfterward(desire,nominations.map(n=>n.desire),
                    basis.materialIndex!==undefined?role.materials?.[basis.materialIndex]:frame.bootstrapHistory?.find(x=>x.messageRef===basis.messageRef)?.text))
                : nominations;
            let values = grounded ? resolveOpeningFacts(kind,seeds,{report}) : [...byField.values()].filter(Boolean);
            if (kind === 'desire' && frame.desireGoalVersion >= 2) {
                const peers = values.map(row => row.desire);
                values = values.filter(({ desire, basis }) => {
                    const text = basis.materialIndex !== undefined ? role.materials?.[basis.materialIndex] :
                        frame.bootstrapHistory?.find(row => row.messageRef === basis.messageRef)?.text;
                    return !solelyAfterward(desire, peers, text);
                });
            }
            if (values.length) actor[kind] = values;
        }
        if (Object.keys(actor).length > 1) result.push(actor);
    }
    return result.length ? result : undefined;
}

export function mergeOpening(prior, fresh, selected) {
    if (!prior?.length) return fresh.opening;
    const merged = new Map(list(fresh.opening).map(row => [row.characterId, { ...row }]));
    for (const old of prior) {
        const next = merged.get(old.characterId) ?? { characterId: old.characterId };
        for (const key of supported.filter(kind => old[kind]?.length)) {
            if (!selected.get(old.characterId)?.includes(key)) {
                next[key] = old[key];
                continue;
            }
            const inputs = key === 'desire' ? old[key].map(({ desire, basis, still }) => ({
                ...desire, basis, still, response: desire.motivation?.response, action: desire.motivation?.lastAction,
                ...(desire.goalCriterion && { objective: {name: desire.goalCriterion.name??desire.type, criterionQuote: desire.goalCriterion.quote,
                    afterwardQuote: desire.goalCriterion.afterwardQuote} }),
            })) : old[key];
            if (fresh.frame.evidenceIdentityVersion === 1 && key !== 'state') {
                const valid=[];
                for(const [i,raw] of inputs.entries()) {
                    const stored=old[key][i];
                    const checked=normalizeOpening({characters:[{characterId:old.characterId,[key]:[{...raw,
                        ...(stored.factQuote && {factQuote:stored.factQuote}),...(stored.sameAs && {sameAs:stored.sameAs,occurrence:stored.occurrence})}]}]},
                        fresh.frame,{recheckStored:true})?.[0]?.[key]?.[0];
                    if(!checked)continue;
                    if(key==='desire')checked.desire={...checked.desire,id:stored.desire.id,
                        ...(stored.desire.goalAliases&&{goalAliases:stored.desire.goalAliases}),...(stored.desire.aliasIds&&{aliasIds:stored.desire.aliasIds})};
                    else if(stored.sourceAliases)checked.sourceAliases=stored.sourceAliases;
                    // Revalidate alternate citations too before keeping them after a chat edit.
                    if(stored.evidenceReadings){
                        const role=fresh.frame.roles.find(r=>r.characterId===old.characterId);
                        const context={...fresh.frame,canUsePrivateEvidence:createPrivateEvidenceCheck(fresh.frame),
                            authorEvidenceSpans:fresh.frame.authorEvidenceSpans??authorEvidenceSpans(fresh.frame)};
                        checked.evidenceReadings=stored.evidenceReadings.filter(e=>evidence(context,role,e.basis)&&evidence(context,role,e.still,true));
                    }
                    valid.push(checked);
                }
                const values=resolveOpeningFacts(key,[...valid,...list(next[key])],{prior:new Set(valid)});
                if(values.length)next[key]=values; else delete next[key];
                continue;
            }
            const valid = normalizeOpening({ characters: [{ characterId: old.characterId, [key]: inputs }] },
                fresh.frame, { recheckStored: true })?.[0]?.[key];
            const identity = item => key === 'state' ? item.field : key === 'emotion'
                ? JSON.stringify([item.rootId, item.sourceId]) : item.desire.id;
            const replacements = new Map([...list(valid), ...list(next[key])].map(item => [identity(item), item]));
            if (replacements.size) next[key] = [...replacements.values()];
        }
        if (Object.keys(next).length > 1) merged.set(old.characterId, next);
    }
    return merged.size ? [...merged.values()] : undefined;
}

/** Restore an absolute starting state without producing feedback, deltas or historical votes. */
export function applyOpening(previous, opening, restored = new Map()) {
    if (!opening?.length) return previous;
    const characters = { ...previous?.characters };
    for (const row of opening) {
        const actor = { ...characters[row.characterId] };
        const missing = (kind, state) => {
            if (state && (!Array.isArray(actor.openedModules) || actor.openedModules.includes(kind))) return false;
            if (!restored.has(row.characterId)) restored.set(row.characterId, new Set());
            restored.get(row.characterId).add(kind);
            return true;
        };
        if (row.emotion && missing('emotion', actor.emotion)) {
            const roots = {};
            for (const { rootId, sourceId, value, basis, targetId, targetEvidence, identityAddress, factQuote, sourceAliases, evidenceReadings } of row.emotion) {
                const root = roots[rootId] ??= { sources: [] };
                root.sources.push({ sourceId, value, relevance: 1, ...basis,
                    evidenceId: sha256(JSON.stringify(identityAddress ? [row.characterId,rootId,targetId??'',identityAddress] : [row.characterId, rootId, basis])),
                    ...(identityAddress&&{identityAddress}),...(factQuote&&{factQuote}),...(sourceAliases&&{sourceAliases}),
                    ...(evidenceReadings&&{evidenceReadings}),...(targetId && { targetId, targetEvidence }) });
            }
            actor.emotion = projectEmotionReadings({ roots });
        }
        if (row.desire && missing('desire', actor.desire)) actor.desire = { desires: row.desire.map(item => restoreDesire({
            ...item.desire, ...(item.identityAddress && {identityAddress:item.identityAddress}),
            ...(item.evidenceReadings && {evidenceReadings:item.evidenceReadings}),
        })) };
        if (row.state && missing('state', actor.realtime)) actor.realtime = restoreRealtimeOpening(row.state);
        characters[row.characterId] = actor;
    }
    return { ...previous, characters };
}
