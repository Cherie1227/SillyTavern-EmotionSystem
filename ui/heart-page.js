import { findLast } from '../core/array-search.js';
import { createHeartReader } from '../core/heartbeat.js';
import { byId, make } from './elements.js';

function provenance(target, actor, floor, reading) {
    target.replaceChildren();
    if (!reading) {
        target.append(make('p','','还没有可归属于'+actor+'的心跳描写。'));
        return;
    }
    const source = reading.floor === floor ? '第 '+floor+' 楼原句' : '第 '+floor+' 楼沿用第 '+reading.floor+' 楼的记录';
    target.append(make('p','es-notes-pulse-origin',source),make('blockquote','',reading.quote),
        make('small','',reading.kind==='literal'?'原文读数 · '+reading.bpm:'按心跳'+(reading.trend==='faster'?'加快':'放缓')+'的描写估算 · '+reading.bpm));
}

export function createHeartPage(host) {
    const reader=createHeartReader();
    const history=make('details','es-notes-pulse-ledger');
    const summary=make('summary','','心跳出处');
    const floorLabel=make('span');summary.append(floorLabel);
    const picker=make('div','es-notes-floors');
    picker.setAttribute('role','group');picker.setAttribute('aria-label','查看心跳记录楼层');
    const proof=make('div','es-notes-pulse-proof');
    history.append(summary,picker,proof);host.append(history);
    const headerHost=byId('es-notebook-heart');
    const top = headerHost?.tagName === 'BUTTON' ? headerHost : make('button','es-notes-heart');
    top.type='button';top.classList.add('es-notes-heart');
    top.setAttribute('aria-haspopup','dialog');
    const symbol=make('span','es-notes-heart-symbol','♥');symbol.setAttribute('aria-hidden','true');
    const value=make('span','es-notes-heart-value');
    top.replaceChildren(symbol,value);
    if (headerHost && headerHost!==top) headerHost.replaceChildren(top);
    else if (!headerHost) summary.after(top);
    const popup=make('dialog','es-notes-pulse-dialog');
    popup.setAttribute('aria-label','心跳出处');
    const title=make('h4'),body=make('div','es-notes-pulse-proof'),close=make('button','','关闭');
    close.type='button'; close.onclick=()=>popup.close();popup.append(title,body,close);
    (byId('emotion-system-floating-panel') || host).append(popup);
    top.onclick=()=>{if(!popup.open)popup.showModal();};
    let latest,name='',viewFloor=null,headerName='';
    function showHistory() {
        picker.replaceChildren();
        if (!latest) return;
        const floors=[...new Set([...latest.history.map(r=>r.floor),latest.floor])].filter(n=>n>=0).reverse();
        const pos=Math.max(0,floors.indexOf(viewFloor));
        const start=Math.max(0,Math.min(pos-2,floors.length-5));
        const add=(label,n,selected)=>{
            const b=make('button','',label);b.type='button';
            b.setAttribute('aria-pressed',String(selected));
            b.onclick=()=>{viewFloor=n;showHistory();picker.querySelector('[aria-pressed=true]')?.focus({preventScroll:true});};
            picker.append(b);
        };
        if (start>0) add('较新',floors[start-1],false);
        for (const n of floors.slice(start,start+5)) add(n+' 楼',n,viewFloor===n);
        if (start+5<floors.length) add('较早',floors[start+5],false);
        const reading=findLast(latest.history, r => r.floor <= viewFloor) || null;
        floorLabel.textContent=viewFloor===null||viewFloor<0?'':name+' · 第 '+viewFloor+' 楼';
        provenance(proof,name,viewFloor,reading);
    }
    history.ontoggle=()=>{if(history.open)showHistory();};
    return {
        render(selected,context={}) {
            const chat=context.chat || [];
            const names=[...Object.values(context.state?.characters || {}).map(c=>c.characterName),context.playerName].filter(Boolean);
            const next=selected?.characterName || '';
            const newHeader=Object.hasOwn(context,'headerActorName') ? context.headerActorName : next;
            const packet=next ? reader.read(chat,next,names,context.preprocessRules) : null;
            const topPacket=newHeader===next ? packet : newHeader ? reader.read(chat,newHeader,names,context.preprocessRules) : null;
            if (name!==next || latest?.floor!==packet?.floor) viewFloor=packet?.floor ?? null;
            const actorChanged = name!==next;
            if (actorChanged) history.open=false;
            name=next;latest=packet;
            if (viewFloor!==packet?.floor && !packet?.history.some(r=>r.floor===viewFloor)) viewFloor=packet?.floor??null;
            if (packet) {
                floorLabel.textContent=viewFloor>=0?name+' · 第 '+viewFloor+' 楼':'';
                if (history.open) showHistory();
            }
            history.hidden=!packet;
            if (popup.open && headerName!==newHeader) popup.close();
            headerName=newHeader;
            top.hidden=!newHeader;
            const r=topPacket?.reading;
            value.textContent=r?String(r.bpm):'';
            top.setAttribute('aria-label',(newHeader||'角色')+'的心跳'+(r?' '+r.bpm:'')+'，查看出处');
            top.style.setProperty('--es-pulse-period',60/(r?.bpm||72)+'s');
            title.textContent=(newHeader||'角色')+(topPacket?.floor>=0?' · 第 '+topPacket.floor+' 楼':'');
            provenance(body,newHeader||'角色',topPacket?.floor,r);
        },
        reset() {
            if(popup.open)popup.close();
            reader.reset();history.open=false;viewFloor=null;latest=null;name='';headerName='';top.hidden=true;
            picker.replaceChildren();proof.replaceChildren();body.replaceChildren();value.textContent='';
        },
    };
}
