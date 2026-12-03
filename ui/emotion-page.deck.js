import { make } from './elements.js';
import { emotionSeries } from './emotion-page.series.js';

const NS = 'http://www.w3.org/2000/svg';
let nextPlot = 0;

function svg(tag, attributes) {
    const node = document.createElementNS(NS, tag);
    for (const [key,value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
}

function button(label, cls = '') {
    const node = make('button', cls, label);
    node.type = 'button';
    return node;
}

function drawTrend(points, current) {
    const graph = svg('svg',{viewBox:'0 0 300 81',class:'es-notes-plot', 'aria-hidden':'true',preserveAspectRatio:'none'});
    const numbered = points.filter(p=>p.floor !== null);
    if (numbered.length < 2) return null;
    const span = numbered.at(-1).floor - numbered[0].floor || 1;
    const x = p => 8 + 284 * (p.floor - numbered[0].floor) / span;
    const y = n => 72 - n * .64;
    const id = 'es-notes-trend-' + ++nextPlot;
    const defs = svg('defs', {});
    const gradient = svg('linearGradient', {id, gradientUnits:'userSpaceOnUse', x1:8, x2:292, y1:0, y2:0});
    for (const [offset, ink] of [['0%', '--aff-ink'], ['55%', '--aff-mid'], ['100%', '--aff-end']]) {
        gradient.append(svg('stop', {offset, 'stop-color':`var(${ink})`}));
    }
    defs.append(gradient);
    graph.append(defs, svg('path',{d:'M8 8H292M8 40H292M8 72H292',class:'plot-grid'}));
    const instantPoints = numbered.map(p=>x(p)+','+y(p.instant)).join(' ');
    const paint = 'url(#' + id + ')';
    graph.append(svg('polygon', {points:'8,72 '+instantPoints+' 292,72', fill:paint, opacity:'.14'}));
    if (current.floor !== null) {
        graph.append(svg('path', {d:`M${x(current)} 5V76`, class:'plot-selected-floor'}));
    }
    for (const key of ['long','instant']) {
        const points = key === 'instant' ? instantPoints : numbered.map(p=>x(p)+','+y(p.long)).join(' ');
        const line = svg('polyline',{class:'plot-'+key,fill:'none',points});
        if (key === 'instant') line.style.stroke = paint;
        graph.append(line);
        if (current.floor !== null) graph.append(svg('circle',{cx:x(current),cy:y(current[key]),r:key==='instant'?3:2,class:'point-'+key}));
    }
    return graph;
}

export function createEmotionDeck(host) {
    const header = make('div','es-notes-deck-head');
    const title = make('h4','','情绪变化');
    const labels = make('div','es-notes-deck-tabs');
    labels.setAttribute('role','group');
    labels.setAttribute('aria-label','切换情绪卡');
    header.append(title,labels);
    const pile = make('div','es-notes-stack');
    const card = make('article','es-notes-topcard');
    card.tabIndex = 0;
    pile.append(card);
    host.append(header,pile);
    let cards = [], front = 0, perActor = null, gesture = null, lastCard = null;
    let clickUntil = 0;
    function display() {
        const record = cards[front];
        if (!record) return;
        const target = perActor.floors.get(record.id);
        const point = record.points.find(p=>p.floor===target) || record.points.at(-1);
        card.dataset.valence = record.valence;
        card.dataset.emotionId = record.id;
        card.setAttribute('aria-label', record.label+'，情绪卡');
        pile.classList.toggle('has-next',cards.length>1);
        const line = make('div','es-notes-card-title');
        const english = make('small','es-notes-emotion-en',record.id.charAt(0).toUpperCase()+record.id.slice(1));
        english.lang = 'en';
        const name = make('div'); name.title = record.group; name.append(english,make('h5','',record.label));
        const score = make('div','es-notes-frontscore');
        const instant = point.instant > 0 || !point.long;
        score.append(make('b','',instant?point.instant:point.long),make('small','',(instant?'即时':'长线')+' / 100'));
        line.append(name,score);
        const key = make('div','es-notes-plot-key');
        key.append(make('span','','即时 '+point.instant+(point.roots>1?' · 最强一条':'')),make('span','','长线 '+point.long));
        card.replaceChildren(line);
        const trend = drawTrend(record.points,point);
        if (trend) card.append(trend);
        const floors = make('div','es-notes-floors');
        floors.setAttribute('role','group');floors.setAttribute('aria-label','情绪记录楼层');
        for (const p of record.points) {
            const choice=button(p.floor === null ? '当前' : p.floor+' 楼');
            choice.setAttribute('aria-pressed',String(p===point));
            choice.onclick=()=>{
                perActor.floors.set(record.id,p.floor);display();
                card.querySelector('.es-notes-floors [aria-pressed=true]')?.focus({preventScroll:true});
            };
            floors.append(choice);
        }
        card.append(floors,key);
        const {reasons,quotes} = record.evidence(point);
        if (reasons.length || quotes.length) {
            const source=make('details','es-notes-deck-source');
            source.append(make('summary','',quotes.length?'查看本楼依据':'查看结算原因'));
            for (const quote of quotes) source.append(make('blockquote','',quote));
            for (const reason of reasons) source.append(make('p','',reason));
            card.append(source);
        }
        for (const item of labels.children) item.setAttribute('aria-pressed',String(item.dataset.emotionId===record.id));
    }
    const quiet=()=>globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches
        || Boolean(host.closest('[data-tide-still]'));
    function show(index, direction) {
        if (!cards.length) return;
        front=(index+cards.length)%cards.length;
        perActor.front=cards[front].id;
        if (lastCard) { lastCard.remove(); lastCard=null; }
        if (direction && !quiet() && typeof card.animate === 'function') {
            const outgoing=card.cloneNode(true);
            outgoing.classList.add('is-departing');outgoing.inert=true; outgoing.setAttribute('aria-hidden','true');
            pile.append(outgoing);
            lastCard=outgoing;
            const from=card.style.transform || 'translateX(0) rotate(0)';
            const width=card.offsetWidth || 280;
            const anim=outgoing.animate([{transform:from,opacity:1},{transform:'translateX('+(-direction*width*.78)+'px) rotate('+(-direction*10)+'deg)',opacity:0}],
                {duration:235,easing:'cubic-bezier(.22,.7,.35,1)'});
            anim.onfinish=()=>{outgoing.remove();if(lastCard===outgoing)lastCard=null;};
            card.animate([{transform:'translate(6px,4px) rotate(.7deg)',opacity:.84},{transform:'none',opacity:1}],{duration:235});
        }
        card.style.transform='';
        display();
        const currentTab=labels.children[front];
        if (currentTab) labels.scrollLeft += currentTab.getBoundingClientRect().left - labels.getBoundingClientRect().left - labels.clientWidth/2 + currentTab.offsetWidth/2;
    }
    card.addEventListener('keydown',e=>{
        if (!['ArrowLeft','ArrowRight'].includes(e.key) || cards.length<2) return;
        e.preventDefault();const d=e.key==='ArrowRight'?1:-1;show(front+d,d);card.focus({preventScroll:true});
    });
    card.addEventListener('pointerdown',e=>{
        if (!e.isPrimary || e.button!==0 || cards.length<2 || e.target.closest('summary,button,details')) return;
        gesture={id:e.pointerId,x:e.clientX,y:e.clientY,drag:false};
    });
    card.addEventListener('pointermove',e=>{
        if (!gesture || e.pointerId!==gesture.id) return;
        const dx=e.clientX-gesture.x,dy=e.clientY-gesture.y;
        if (!gesture.drag && Math.abs(dy)>9 && Math.abs(dy)>Math.abs(dx)) {gesture=null;return;}
        if (!gesture.drag && Math.abs(dx)>9 && Math.abs(dx)>1.35*Math.abs(dy)) {
            gesture.drag=true;card.setPointerCapture?.(e.pointerId);
        }
        if (gesture.drag && !quiet()) card.style.transform='translateX('+dx*.7+'px) rotate('+Math.max(-12,Math.min(12,dx/18))+'deg)';
    });
    // A fast horizontal flick can otherwise consume the next tap as a fling stop.
    card.addEventListener('touchmove', event => {
        if (gesture?.drag && event.cancelable) event.preventDefault();
    }, { passive: false });
    function release(e) {
        if (!gesture || e.pointerId!==gesture.id) return;
        const dx=e.clientX-gesture.x;
        if (e.type==='pointerup' && gesture.drag && Math.abs(dx)>Math.min(65,card.offsetWidth*.2)) {
            const d=dx<0?1:-1;clickUntil=performance.now()+300;show(front+d,d);
        } else card.style.transform='';
        gesture=null;
    }
    card.addEventListener('pointerup',release);
    card.addEventListener('pointercancel',release);
    card.addEventListener('lostpointercapture',e=>{if(e.target===card && gesture?.id===e.pointerId){gesture=null;card.style.transform='';}});
    card.addEventListener('click',e=>{if(performance.now()<clickUntil){e.stopPropagation();e.preventDefault();}},true);
    return function render(selected, context, state) {
        cards=emotionSeries(selected,context);
        host.hidden=!cards.length;
        if (!cards.length) {card.replaceChildren();labels.replaceChildren();return;}
        perActor=state;front=Math.max(0,cards.findIndex(s=>s.id===state.front));
        labels.replaceChildren(...cards.map((record,i)=>{
            const tag=button(record.label);
            tag.dataset.emotionId=record.id;
            tag.onclick=()=>{if(i!==front)show(i,i>front?1:-1);};
            return tag;
        }));
        display();
    };
}
