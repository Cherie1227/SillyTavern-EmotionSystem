import { claimDetail, evidenceAddress, factGroups, identityScope } from '../domain/evidence-identity.js';
import { desireId } from '../domain/desire/records.js';
import { sha256 } from '../domain/history/digest.js';

const key=JSON.stringify;
const cmp=(a,b)=>a<b?-1:a>b?1:0;
const size=a=>a.end-a.start;
const fields=['responseEvidence','silenceEvidence','driveDelta','outcome','abandon','readinessEvidence','replySignal'];
const order=(a,b)=>size(a.address)-size(b.address)||a.address.start-b.address.start||cmp(a.label,b.label);
function address(kind,row,context){
    return evidenceAddress(row,context.current.get(row.messageRef)?.text,claimDetail(kind,row,row),row.passageStart);
}

export function reconcileCurrentEmotion(characters,context){
    const items=[],keep=new Set(),seen=new Map();
    for (const actor of characters) for (const root of actor.roots) for (const op of ['stimulus','repair']) {
        for (const row of root[op]){
            const at=address('emotion',row,context);
            if(!at){context.report('ambiguous-current-fact');continue;}
            const bound=(context.emotionSources??[]).some(prior=>prior.characterId===actor.characterId&&prior.rootId===root.rootId&&prior.sourceId===row.sourceId);
            items.push({row,actor:actor.characterId,root,op,bound,address:at,label:row.sourceId,
                scope:[actor.characterId,root.rootId,row.targetId??'',op,op==='repair'?row.sourceId:'']});
        }
    }
    for(const group of factGroups(items,()=>context.report('ambiguous-current-fact'))){
        group.sort((a,b)=>Number(b.bound)-Number(a.bound)||Number(!!b.row.directedTarget)-Number(!!a.row.directedTarget)
            ||a.row.strength*(a.row.relevance??1)-b.row.strength*(b.row.relevance??1)||order(a,b)||cmp(key(a.row),key(b.row)));
        const chosen=group[0],row=chosen.row;
        const finest=[...group].sort(order)[0];
        row.identityAddress=finest.address;
        // Current IDs remain tied to verified source offsets throughout downstream consumption.
        row.evidenceId=finest.row.evidenceId;
        if(finest.row.factQuote)row.factQuote=finest.row.factQuote;
        const alias=[...new Set(group.map(i=>i.label))].sort().filter(label=>label!==row.sourceId);
        if(alias.length)row.sourceAliases=alias;
        if(group.length>1)row.evidenceReadings=group.map(i=>({name:i.label,quote:i.row.quote,messageRef:i.row.messageRef,
            strength:i.row.strength,...(i.row.relevance!==undefined&&{relevance:i.row.relevance})}));
        const base=key([chosen.actor,chosen.root.rootId,row.sourceId]);
        const priorTargets=(context.emotionSources??[]).filter(s=>s.characterId===chosen.actor&&s.rootId===chosen.root.rootId&&s.sourceId===row.sourceId);
        if (chosen.op==='stimulus' && row.targetId && (priorTargets.some(s=>s.targetId&&s.targetId!==row.targetId)
            || (seen.has(base)&&seen.get(base)!==(row.targetId??'')))) {
            row.sourceId=chosen.label+' · '+sha256(key([chosen.actor,chosen.root.rootId,chosen.label,row.targetId])).slice(0,12);
        }
        if(chosen.op==='stimulus')seen.set(base,row.targetId??'');
        keep.add(row);
    }
    for (const actor of characters) for (const root of actor.roots) for (const op of ['stimulus','repair'])root[op]=root[op].filter(row=>keep.has(row));
}

export function reconcileCurrentGoals(characters,context){
    const items=[],remove=new Set(),used=new Map();
    for(const actor of characters)for(const list of ['desires','inferredCandidates'])for(const row of actor[list]){
        if(row.id || !row.goalOrigin)continue;
        const at=address('desire',row,context);
        if(!at){remove.add(row);context.report('ambiguous-current-fact');continue;}
        items.push({row,actor:actor.characterId,list,address:at,label:row.type,scope:[actor.characterId,...identityScope('desire',row)]});
    }
    for(const group of factGroups(items,i=>{remove.add(i.row);context.report('ambiguous-current-fact');})){
        group.sort((a,b)=>Number(b.list==='desires')-Number(a.list==='desires')
            ||Number(!!b.row.goalCriterion)-Number(!!a.row.goalCriterion)||order(a,b)||cmp(key(a.row),key(b.row)));
        const chosen=group[0], finest=[...group].sort(order)[0], base=chosen.row;
        const same=(a,b)=>a&&b&&a.origin===b.origin&&
            ((a.start<=b.start&&a.end>=b.end)||(b.start<=a.start&&b.end>=a.end));
        const existing=context.existingDesires.filter(d=>d.characterId===chosen.actor&&d.rootCategory===base.rootCategory
            &&d.polarity===base.polarity&&d.target===base.target&&same(d.identityAddress,finest.address));
        if(existing.length){for(const i of group)remove.add(i.row);context.report('registered-desire-needs-id');continue;}
        const names=[...new Set(group.map(i=>i.label))].sort().filter(x=>x!==base.type);
        const id=desireId(chosen.actor,base);
        const suffix=used.has(id) ? finest.address : undefined;
        used.set(id,true);
        for(const i of group){
            // Retain proven actions and independent delta evidence on their own rows.
            if(chosen.list==='desires'&&i.list==='inferredCandidates'){remove.add(i.row);continue;}
            Object.assign(i.row,{type:base.type,goalOrigin:base.goalOrigin,identityAddress:finest.address,
                ...(names.length&&{goalAliases:names}),...(suffix&&{goalAddress:suffix}),
                ...(base.goalCriterion&&{goalCriterion:base.goalCriterion})});
            if(base.goalCriterion && !i.row.quote.includes(base.goalCriterion.quote)) {
                // The canonical purpose has its own verified excerpt; action evidence keeps its separate location.
                i.row.quote=base.quote;i.row.messageRef=base.messageRef;i.row.passageStart=base.passageStart;i.row.passageEnd=base.passageEnd;i.row.evidenceId=base.evidenceId;
            }
        }
    }
    const byActor=new Map();
    for(const actor of characters){
        actor.desires=actor.desires.filter(row=>!remove.has(row));
        actor.inferredCandidates=actor.inferredCandidates.filter(row=>!remove.has(row));
        const rows=byActor.get(actor.characterId)??[];rows.push(...actor.desires);byActor.set(actor.characterId,rows);
    }
    for(const [actor,rows] of byActor) protectGoalActions(rows,actor,context);
}

export function protectGoalActions(rows,actor,context){
    const owners=new Map();
    for(const row of rows)for(const field of fields){
        const evidence=row[field]?.evidenceId;
        if(evidence){const ids=owners.get(evidence)??new Set();ids.add(row.id??desireId(actor,row));owners.set(evidence,ids);}
    }
    for(const row of rows)for(const field of fields){
        if(!(owners.get(row[field]?.evidenceId)?.size>1))continue;
        context.report('ambiguous-desire-event');delete row[field];
        if(field==='responseEvidence'||field==='silenceEvidence'){
            delete row.opportunityPlan; delete row.responseStrength;row.response='none';row.silenceKind='none';
        }
        if(field==='readinessEvidence')row.readiness=0;
    }
}

// A rejudge replaces this floor, but later saved floors may still cite its original goal ID.
// Preserve a unique concrete purpose within the actor's authorized current text.
export function preserveCurrentGoalIds(before,after,frame,selected){
    if(!before?.characters?.length||!after?.characters?.length)return after;
    const byRef=new Map((frame.current??[]).map(m=>[m.messageRef,m.text]));
    return {...after,characters:after.characters.map(a=>{
        if(!selected.get(a.characterId)?.includes('desire'))return a;
        const previous=before.characters.filter(p=>p.characterId===a.characterId).flatMap(p=>[...(p.desires??[]),...(p.inferredCandidates??[])])
            .filter(p=>!p.id && p.goalOrigin && byRef.has(p.messageRef)).flatMap(p=>{
                const observed=evidenceAddress(p,byRef.get(p.messageRef),claimDetail('desire',p,p),p.passageStart);
                if(!observed)return [];
                const saved=p.identityAddress;
                const at=saved&&saved.origin===observed.origin&&observed.start<=saved.start&&observed.end>=saved.end?saved:observed;
                return [{p,at,id:desireId(a.characterId,p)}];
            });
        const remap=row=>{
            const at=row.identityAddress;
            if(row.id||!at)return row;
            const samePart=(x,y)=>x.origin===y.origin&&((x.start<=y.start&&x.end>=y.end)||(y.start<=x.start&&y.end>=x.end));
            const matches=previous.filter(({p,at:old})=>key(identityScope('desire',row))===key(identityScope('desire',p))&&samePart(old,at));
            if(!matches.length||new Set(matches.map(x=>x.id)).size!==1)return row;
            const peers=after.characters.filter(v=>v.characterId===a.characterId)
                .flatMap(v=>[...(v.desires??[]),...(v.inferredCandidates??[])]).filter(p=>!p.id&&p.identityAddress
                &&key(identityScope('desire',row))===key(identityScope('desire',p))&&samePart(matches[0].at,p.identityAddress));
            if(new Set(peers.map(p=>key(p.identityAddress))).size!==1)return row;
            const old=matches[0].p,aliases=[...new Set([row.type,...(row.goalAliases??[]),...(old.goalAliases??[])])].filter(n=>n!==old.type).sort();
            const updated={...row,type:old.type,goalOrigin:old.goalOrigin,...(aliases.length&&{goalAliases:aliases})};
            if(old.goalAddress)updated.goalAddress=old.goalAddress;else delete updated.goalAddress;
            return updated;
        };
        return {...a,...(a.desires&&{desires:a.desires.map(remap)}),...(a.inferredCandidates&&{inferredCandidates:a.inferredCandidates.map(remap)})};
    })};
}
