import { sha256 } from './history/digest.js';

const text = v => typeof v === 'string' && v.trim().length > 0;
const cmp = (a,b) => a < b ? -1 : a > b ? 1 : 0;
const key = o => JSON.stringify(o);
const uniq = items => [...new Map(items.map(x => [key(x), x])).values()];
const refId = ref => Number.isInteger(ref?.materialIndex) ? 'card:'+ref.materialIndex
    : text(ref?.messageRef) ? 'story:'+ref.messageRef : null;

// Locate against the authorized original. A repeated literal needs an address;
// an ambiguous location must never connect two different occurrences.
export function evidenceAddress(ref, source, fact, exactStart) {
    const origin = refId(ref);
    if (!origin || !text(ref.quote) || !text(source)) return null;
    let offset = exactStart ?? source.indexOf(ref.quote);
    if (!Number.isInteger(offset) || offset < 0 || source.slice(offset,offset+ref.quote.length)!==ref.quote
        || (exactStart===undefined && offset!==source.lastIndexOf(ref.quote))) return null;
    if (fact !== undefined) {
        const start=text(fact)?ref.quote.indexOf(fact):-1;
        if (start<0 || start!==ref.quote.lastIndexOf(fact)) return null;
        offset+=start;
    }
    return {origin,start:offset,end:offset+(fact??ref.quote).length};
}
const contains = (a,b) => a.origin===b.origin && a.start<=b.start && a.end>=b.end;
const overlapsFact = (a,b) => contains(a,b)||contains(b,a);
const length = a=>a.end-a.start;

// Smaller, verified facts establish the groups first. A broad quote that covers
// two independent facts cannot join either or create a third observation.
export function factGroups(items, onAmbiguous=()=>{}) {
    const groups=[], buckets=new Map();
    for (const item of items) {
        if (!item.address) {groups.push([item]);continue;}
        const k=key([item.scope,item.address.origin]);if(!buckets.has(k))buckets.set(k,[]);buckets.get(k).push(item);
    }
    for (const bucket of buckets.values()) {
        const local=[];
        bucket.sort((a,b)=>length(a.address)-length(b.address)||a.address.start-b.address.start||cmp(a.label,b.label));
        for (const item of bucket) {
            const matches=local.filter(g=>overlapsFact(g[0].address,item.address));
            if(matches.length===1) matches[0].push(item);
            else if(!matches.length)local.push([item]);
            else onAmbiguous(item);
        }
        groups.push(...local);
    }
    return groups;
}

export function identityScope(kind,item) {
    return kind==='emotion' ? [item.rootId,item.targetId??''] :
        [item.rootCategory,item.polarity,item.target??''];
}

// Legacy single-purpose nominations often have only a label. Within a compound
// quote a verbatim label can locate its clause; a paraphrase cannot claim one.
export function claimDetail(kind, row, basis) {
    if (kind==='emotion') return row.factQuote;
    if (row.goalCriterion?.quote) return row.goalCriterion.quote;
    if (row.factQuote!==undefined) return row.factQuote;
    const label=row.type, quote=basis.quote;
    if(!text(label)||!quote.includes(label)||quote.indexOf(label)!==quote.lastIndexOf(label))return undefined;
    const clauses=quote.split(/[。！？!?；;，,、\r\n]|并且|同时还要|还要|以及|和|\band also\b|\band\b/iu).map(z=>z.trim()).filter(Boolean);
    return clauses.length>1 ? clauses.find(s=>s.includes(label)) : undefined;
}

const nameOf=(kind,x)=>kind==='emotion'?x.sourceId:x.desire.type;
const idOf=(kind,x)=>kind==='emotion'?x.sourceId:x.desire.id;
const namesOf=(kind,x)=>[nameOf(kind,x),...(kind==='emotion'?x.sourceAliases??[]:x.desire.goalAliases??[])];
const idsOf=(kind,x)=>kind==='emotion'?[x.sourceId]:[x.desire.id,...(x.desire.aliasIds??[])];
const rename=(kind,row,id)=>kind==='emotion'?{...row,sourceId:id}:{...row,desire:{...row.desire,id}};
const indexOf=e=>Number.isSafeInteger(e?.messageIndex)?e.messageIndex:-1;
const sourceOrder=(a,b)=>cmp(a.address?.origin??'',b.address?.origin??'')||(a.address?.start??0)-(b.address?.start??0)
    ||(a.address?.end??0)-(b.address?.end??0)||cmp(a.label,b.label);
function snapshots(kind, row) {
    const d=row.desire;
    const current={name:nameOf(kind,row),basis:row.basis,still:row.still,
        ...(row.factQuote&&{factQuote:row.factQuote}),
        ...(kind==='emotion'?{value:row.value}:{drive:d.drive,urgency:d.urgency,frustration:d.frustration}),
    };
    return row.evidenceReadings?.length ? row.evidenceReadings : [current];
}
function preferred(kind, a,b) {
    const l=a.row,r=b.row;
    return indexOf(r.still)-indexOf(l.still) || Number(b.fresh)-Number(a.fresh)
        || (kind==='desire'?(indexOf(r.desire.motivation?.lastAction)-indexOf(l.desire.motivation?.lastAction)
            || Number(Boolean(r.desire.goalCriterion))-Number(Boolean(l.desire.goalCriterion))):l.value-r.value)
        || sourceOrder(a,b) || cmp(key(l),key(r));
}

// Each row has already passed permission and quotation checks. Use an old ID
// for a revisited fact; select a single whole estimate, never sum the aliases.
export function resolveOpeningFacts(kind, rows, {prior=new Set(), report=()=>{}}={}) {
    const picks=rows.map(row=>({row,scope:identityScope(kind,kind==='emotion'?row:row.desire),
        address:row.identityAddress,label:nameOf(kind,row),fresh:!prior.has(row)}));
    const groups=factGroups(picks,()=>report('ambiguous-opening-fact'));
    const resolved=groups.map(group=>{
        group.sort((a,b)=>preferred(kind,a,b));
        const chosen=group[0], old=group.filter(x=>!x.fresh).sort((a,b)=>preferred(kind,a,b))[0];
        const first=old??chosen;
        // Keep the finest address. A later broad rewording must not bridge two other facts.
        const address=group.map(x=>x.address).filter(Boolean).sort((a,b)=>length(a)-length(b)||a.start-b.start)[0];
        const names=[...new Set(group.flatMap(x=>namesOf(kind,x.row)))].sort();
        const ids=[...new Set(group.flatMap(x=>idsOf(kind,x.row)))].sort();
        const readings=uniq(group.flatMap(x=>snapshots(kind,x.row))).sort((x,y)=>cmp(key(x),key(y)));
        const row={...chosen.row,...(address&&{identityAddress:address})};
        if (readings.length>1)row.evidenceReadings=readings; else delete row.evidenceReadings;
        if (kind==='emotion') {
            row.sourceId=first.row.sourceId;
            if(names.length>1)row.sourceAliases=names.filter(n=>n!==row.sourceId);
        } else {
            row.desire={...chosen.row.desire,id:first.row.desire.id,type:first.row.desire.type};
            // A stable title from an earlier reading may not be literal in the new basis.
            // Keep the verified criterion name separately for revalidation.
            if(row.desire.goalCriterion)row.desire.goalCriterion={...row.desire.goalCriterion,name:chosen.row.desire.goalCriterion.name??chosen.row.desire.type};
            if(names.length>1)row.desire.goalAliases=names.filter(n=>n!==row.desire.type);
            if(ids.length>1)row.desire.aliasIds=ids.filter(id=>id!==row.desire.id);
        }
        return {row,scope:chosen.scope,address,label:nameOf(kind,row),prior:!!old};
    }).sort((a,b)=>Number(b.prior)-Number(a.prior)||sourceOrder(a,b));
    // Coincident labels may also name independent facts. Do not let the
    // previous label-only map erase them (or synthesize an existing ID).
    const seen=new Set(),out=[];
    for (const pick of resolved) {
        let row=pick.row,id=idOf(kind,row);
        const addressKey=key([kind==='emotion'?row.rootId:null,id]);
        if(seen.has(addressKey)){
            if(!pick.address){report('ambiguous-opening-fact');continue;}
            const hash=sha256(key([id,pick.scope,pick.address]));
            id=kind==='emotion'?id+' · '+hash.slice(0,12):'desire:'+hash;
            row=rename(kind,row,id);
        }
        seen.add(key([kind==='emotion'?row.rootId:null,id]));out.push(row);
    }
    return out;
}
