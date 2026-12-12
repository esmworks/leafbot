const page=(o,...parts)=>{o=opts(o);document.body.classList.add('lb-body');const p=el('main','lb-page');
if(o.title||o.subtitle||o.actions){const h=el('header','lb-head');const t=el('div','lb-head-text');if(o.title)t.append(el('h1','lb-title',o.title));if(o.subtitle)t.append(el('p','lb-sub',o.subtitle));
h.append(t);if(o.actions)h.append(add(el('div','lb-actions'),o.actions));p.append(h)}
return add(p,parts)};
const grid=(...parts)=>add(el('div','lb-grid'),parts);
const card=(o,...parts)=>{o=opts(o);const c=el('section','lb-card'+(o.wide?' lb-wide':''));
if(o.title||o.badge||o.actions){const h=el('div','lb-card-head');h.append(el('h2','lb-card-title',o.title));if(o.badge)h.append(el('span','lb-badge'+(o.warn?' lb-warn':''),o.badge));
if(o.actions)h.append(add(el('div','lb-actions'),o.actions));c.append(h)}
add(c,parts);if(o.note)c.append(el('p','lb-note',o.note));if(o.source)c.append(el('p','lb-source',o.source));return c};
// A change is told by its arrow and sign as well as its colour; `good` says which way is good news.
const change=(o)=>{const v=toNum(o.change);if(!isFinite(v))return null;const unit=o.changeUnit!==undefined?o.changeUnit:'%';
const tone=v===0?'':(v>0)===((o.good||'up')==='up')?' lb-good':' lb-bad';
const d=Math.abs(v)<10&&!Number.isInteger(v)?1:0;
// A percent as the page's language writes it (%17 in Turkish, 17% in English), its sign always shown.
const told=unit==='%'?fmt({style:'percent',signDisplay:'exceptZero',minimumFractionDigits:d,maximumFractionDigits:d}).format(v/100):(v>0?'+':'')+number(v,{decimals:d,unit});
const s=el('div','lb-change'+tone);s.append(el('span','lb-arrow',v>0?'▲':v<0?'▼':'■'),told);
if(o.changeLabel)s.append(el('span','lb-change-label',o.changeLabel));return s};
const stat=(o={})=>{const s=el('div','lb-stat');if(o.label)s.append(el('div','lb-stat-label',o.label));
const v=el('div','lb-stat-line');v.append(el('div','lb-stat-value',shown(o.value,o)));if(Array.isArray(o.trend)&&o.trend.length>1)v.append(spark(o.trend));s.append(v);
const c=change(o);if(c)s.append(c);if(o.sub)s.append(el('div','lb-stat-sub',o.sub));return s};
const stats=(list)=>add(el('div','lb-stats'),(list||[]).map((s)=>stat(s)));
// How far along: a value against its goal, with both written out.
const meter=(o={})=>{const v=toNum(o.value),max=toNum(o.max)||100;const m=el('div','lb-meter');
const head=el('div','lb-meter-head');head.append(el('span','lb-meter-label',o.label),el('span','lb-meter-value',number(v,{unit:o.unit})+' / '+number(max,{unit:o.unit})));
const track=el('div','lb-meter-track');const fill=el('div','lb-meter-fill'+(v>max?' lb-over':''));fill.style.width=Math.max(0,Math.min(100,v/max*100))+'%';track.append(fill);
track.setAttribute('role','meter');track.setAttribute('aria-valuenow',String(v));track.setAttribute('aria-valuemax',String(max));if(o.label)track.setAttribute('aria-label',o.label);
m.append(head,track);if(o.note)m.append(el('div','lb-stat-sub',o.note));return m};
const rows=(list,o={})=>{const d=el('dl','lb-rows');const dec=o.decimals!==undefined?o.decimals:places([...(list||[]),o.total||{}].map((r)=>r.value));
const line=(r,cls)=>{const row=el('div','lb-row'+(cls||''));const dt=el('dt','',r.label);if(r.note)dt.append(el('span','lb-row-note',r.note));
row.append(dt,el('dd','',shown(r.value,{unit:r.unit!==undefined?r.unit:o.unit,decimals:r.decimals!==undefined?r.decimals:dec,compact:o.compact})));d.append(row)};
for(const r of list||[])line(r);if(o.total)line(o.total,' lb-total');return d};
const list=(items)=>{const u=el('ul','lb-list');for(const i of items||[])u.append(add(el('li'),i));return u};
const empty=(text)=>el('div','lb-empty',text||word('empty'));

// A message at the foot of the window for a few seconds: what was saved, or why not.
let toasts=null;
const toast=(text,o={})=>{if(!toasts){toasts=el('div','lb-toasts');toasts.setAttribute('role','status');document.body.append(toasts)}
const t=el('div','lb-toast'+(o.error?' lb-error':''),text);toasts.append(t);setTimeout(()=>t.remove(),o.error?6000:3000);return t};
// A button whose work may take a moment: pressed again only once it is done; a failure is told, not swallowed.
const button=(label,onClick,o={})=>{const b=el('button','lb-btn'+(o.kind?' lb-'+o.kind:''),label);b.type=o.type||'button';
if(o.title)b.title=o.title;
b.addEventListener('click',(ev)=>{if(b.disabled)return;const run=o.tell!==undefined?()=>tell(o.tell):onClick;if(!run)return;
let r;try{r=run(ev)}catch(e){toast(failText(e),{error:true});return}
if(r&&typeof r.then==='function'){b.disabled=true;r.catch((e)=>toast(failText(e),{error:true})).finally(()=>{b.disabled=false})}});
return b};
// Tells the bot what the person chose, in their chat with it. Called from a button press: the page sends nothing on
// its own.
const tell=(text)=>T.tell(text).then(()=>{toast(word('sent'))});
const tabs=(list)=>{const box=el('div','lb-tabs');const bar=el('div','lb-tabbar');bar.setAttribute('role','tablist');const panel=el('div','lb-tabpanel');
const items=(list||[]).map((t)=>({label:t.label,content:t.content,made:null}));
const pick=(i)=>{items.forEach((t,j)=>{t.btn.setAttribute('aria-selected',String(i===j));t.btn.tabIndex=i===j?0:-1});
const t=items[i];if(!t.made)t.made=add(el('div'),typeof t.content==='function'?t.content():t.content);panel.replaceChildren(t.made)};
items.forEach((t,i)=>{t.btn=el('button','lb-tab',t.label);t.btn.type='button';t.btn.setAttribute('role','tab');t.btn.addEventListener('click',()=>pick(i));bar.append(t.btn)});
box.append(bar,panel);if(items.length)pick(0);return box};
// A window over the page; Esc or the close button ends it. Gives {node, close}.
const dialog=(o,...parts)=>{o=opts(o);const d=el('dialog','lb-dialog');const head=el('div','lb-dialog-head');head.append(el('h2','lb-card-title',o.title));
const x=el('button','lb-btn lb-plain','×');x.type='button';x.setAttribute('aria-label',word('close'));head.append(x);
const body=add(el('div','lb-dialog-body'),parts);d.append(head,body);document.body.append(d);
const close=()=>{if(d.open)d.close();d.remove();if(o.onClose)o.onClose()};x.addEventListener('click',close);d.addEventListener('cancel',(e)=>{e.preventDefault();close()});
if(typeof d.showModal==='function')d.showModal();else d.setAttribute('open','');return {node:d,body,close}};
