const UI=(()=>{
// Every piece is built with textContent, never markup, so a title or a value from a table shows as text.
const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined&&text!==null&&text!=='')e.textContent=String(text);return e};
const add=(parent,parts)=>{for(const p of [parts].flat(Infinity)){if(p===null||p===undefined||p===false||p==='')continue;parent.append(p instanceof Node?p:document.createTextNode(String(p)))}return parent};
const lang=()=>document.documentElement.lang||navigator.language||'en';
const fmt=(o)=>{try{return new Intl.NumberFormat(lang(),o)}catch(e){return new Intl.NumberFormat('en',o)}};
const toNum=(v)=>typeof v==='number'?v:typeof v==='string'&&v.trim()!==''&&isFinite(Number(v))?Number(v):NaN;
const withUnit=(s,unit)=>unit?s+' '+unit:s;
// Whole from a thousand up, where kuruş or cents are noise; two decimals below it unless the number is whole.
const number=(v,o={})=>{const n=toNum(v);if(!isFinite(n))return v===null||v===undefined?'':String(v);
const d=o.decimals!==undefined?o.decimals:Math.abs(n)>=1000||Number.isInteger(n)?0:2;
return withUnit(fmt({minimumFractionDigits:d,maximumFractionDigits:d}).format(n),o.unit)};
// Short for reading at a glance (2,13 Mn; 519 B): three significant digits from ten thousand up.
const compact=(v,o={})=>{const n=toNum(v);if(!isFinite(n)||Math.abs(n)<10000)return number(v,o);
return withUnit(fmt({notation:'compact',maximumSignificantDigits:3}).format(n),o.unit)};
// Only a number is written as one: text such as a date (25.11) or a code stays as it was given.
// One count of decimals for a whole column or list, so its amounts line up: none when they reach a thousand or are
// all whole.
const places=(vs)=>{const ns=vs.filter((v)=>typeof v==='number'&&isFinite(v));return ns.some((v)=>Math.abs(v)>=1000)||ns.every((v)=>Number.isInteger(v))?0:2};
const shown=(v,o={})=>typeof v==='number'&&isFinite(v)?(o.compact?compact(v,o):number(v,o)):v===null||v===undefined?'':String(v);
const opts=(o)=>typeof o==='string'?{title:o}:o||{};

const page=(o,...parts)=>{o=opts(o);document.body.classList.add('lb-body');const p=el('main','lb-page');
if(o.title||o.subtitle){const h=el('header','lb-head');if(o.title)h.append(el('h1','lb-title',o.title));if(o.subtitle)h.append(el('p','lb-sub',o.subtitle));p.append(h)}
return add(p,parts)};
const grid=(...parts)=>add(el('div','lb-grid'),parts);
const card=(o,...parts)=>{o=opts(o);const c=el('section','lb-card'+(o.wide?' lb-wide':''));
if(o.title||o.badge){const h=el('div','lb-card-head');h.append(el('h2','lb-card-title',o.title));if(o.badge)h.append(el('span','lb-badge'+(o.warn?' lb-warn':''),o.badge));c.append(h)}
add(c,parts);if(o.note)c.append(el('p','lb-note',o.note));if(o.source)c.append(el('p','lb-source',o.source));return c};
const stat=(o={})=>{const s=el('div','lb-stat');if(o.label)s.append(el('div','lb-stat-label',o.label));
s.append(el('div','lb-stat-value',shown(o.value,o)));if(o.sub)s.append(el('div','lb-stat-sub',o.sub));return s};
const stats=(list)=>add(el('div','lb-stats'),(list||[]).map((s)=>stat(s)));
const rows=(list,o={})=>{const d=el('dl','lb-rows');const dec=o.decimals!==undefined?o.decimals:places([...(list||[]),o.total||{}].map((r)=>r.value));
const line=(r,cls)=>{const row=el('div','lb-row'+(cls||''));const dt=el('dt','',r.label);if(r.note)dt.append(el('span','lb-row-note',r.note));
row.append(dt,el('dd','',shown(r.value,{unit:r.unit!==undefined?r.unit:o.unit,decimals:r.decimals!==undefined?r.decimals:dec,compact:o.compact})));d.append(row)};
for(const r of list||[])line(r);if(o.total)line(o.total,' lb-total');return d};
const table=(o={})=>{const cols=(o.columns||[]).map((c,i)=>Object.assign({i},typeof c==='string'?{label:c,key:c}:c));const list=o.rows||[];
const cell=(r,c)=>Array.isArray(r)?r[c.i]:r?r[c.key!==undefined?c.key:c.label]:undefined;
for(const c of cols){if(c.decimals===undefined)c.decimals=places(list.map((r)=>cell(r,c)));if(c.number!==undefined)continue;const vs=list.map((r)=>cell(r,c)).filter((v)=>v!==null&&v!==undefined&&v!=='');c.number=vs.length>0&&vs.every((v)=>typeof v==='number')}
const td=(r,c)=>{const v=cell(r,c);return el('td',c.number?'lb-num':'',c.number?shown(v,{unit:c.unit,decimals:c.decimals,compact:c.compact}):v)};
const t=el('table','lb-table');const head=el('tr');for(const c of cols)head.append(el('th',c.number?'lb-num':'',c.label));t.append(add(el('thead'),head));
const body=el('tbody');for(const r of list){const tr=el('tr');for(const c of cols)tr.append(td(r,c));body.append(tr)}t.append(body);
if(o.total){const tr=el('tr');for(const c of cols)tr.append(td(o.total,c));t.append(add(el('tfoot'),tr))}
return add(el('div','lb-table-wrap'),t)};
const list=(items)=>{const u=el('ul','lb-list');for(const i of items||[])u.append(el('li','',i));return u};

// A clean step for the axis: 1, 2, 2.5 or 5 times a power of ten.
const nice=(x)=>{if(!(x>0))return 1;const p=Math.pow(10,Math.floor(Math.log10(x)));const f=x/p;return (f<=1?1:f<=2?2:f<=2.5?2.5:f<=5?5:10)*p};
const bars=(o={})=>{const data=(o.data||[]).map((d)=>Array.isArray(d)?{label:d[0],value:d[1]}:d||{}).filter((d)=>isFinite(toNum(d.value)))
.map((d)=>({label:d.label===null||d.label===undefined?'':String(d.label),value:toNum(d.value)}));
const box=el('div','lb-chart');if(o.title)box.setAttribute('aria-label',o.title);
if(!data.length){box.append(el('div','lb-empty','—'));return box}
const full=(v)=>number(v,{unit:o.unit,decimals:o.decimals});const short=(v)=>compact(v,{});
const n=data.length;const longLabels=data.reduce((s,d)=>s+d.label.length,0)/n>10;
if(o.horizontal||(o.horizontal===undefined&&longLabels)){const top=Math.max(...data.map((d)=>Math.abs(d.value)))||1;const h=el('div','lb-hbars');
for(const d of data){const r=el('div','lb-hbar');r.title=d.label+': '+full(d.value);const label=el('span','lb-hbar-label',d.label);label.title=d.label;
const track=el('span','lb-hbar-track');const fill=el('span','lb-hbar-fill');fill.style.width=(Math.abs(d.value)/top*100)+'%';track.append(fill);
r.append(label,track,el('span','lb-hbar-value',short(d.value)));h.append(r)}
box.append(h);return box}
const vals=data.map((d)=>d.value);const lo0=Math.min(0,...vals),hi0=Math.max(0,...vals);const step=nice((hi0-lo0)/4);
const lo=Math.floor(lo0/step)*step;let hi=Math.ceil(hi0/step)*step;if(hi===lo)hi=lo+step;
const y=(v)=>(v-lo)/(hi-lo)*100;const height=Math.max(120,Math.min(Number(o.height)||200,320));
const wrap=el('div','lb-vbars');const ticks=el('div','lb-yticks');ticks.style.height=(height+14)+'px';
const plot=el('div','lb-plot');plot.style.height=height+'px';
for(let i=0;lo+i*step<=hi+step/2;i++){const v=lo+i*step;ticks.append(el('span','',short(v)));const g=el('div','lb-gridline'+(Math.abs(v)<step/2?' lb-zero':''));g.style.bottom=y(v)+'%';plot.append(g)}
// Only the highest bar and the last one carry their number; the axis, the tooltip and the bar's name carry the rest.
let most=0;vals.forEach((v,i)=>{if(Math.abs(v)>Math.abs(vals[most]))most=i});
const labelled=o.labels==='all'?null:new Set(o.labels==='none'?[]:[most,n-1]);
const tip=el('div','lb-tip');tip.hidden=true;
const slots=el('div','lb-slots');
data.forEach((d,i)=>{const s=el('div','lb-slot');s.tabIndex=0;s.setAttribute('role','img');s.setAttribute('aria-label',d.label+': '+full(d.value));
const b=el('div','lb-bar'+(d.value<0?' lb-neg':''));b.style.bottom=y(Math.min(0,d.value))+'%';b.style.height='max('+(Math.abs(d.value)/(hi-lo)*100)+'%, '+(d.value===0?0:2)+'px)';s.append(b);
if(!labelled||labelled.has(i)){const t=el('span','lb-bar-value',short(d.value));t.style.bottom=y(Math.max(0,d.value))+'%';s.append(t)}
const show=()=>{tip.textContent='';tip.append(el('b','',full(d.value)),document.createTextNode(d.label));tip.hidden=false;
const at=box.getBoundingClientRect(),br=b.getBoundingClientRect();tip.style.left=Math.min(Math.max(br.left+br.width/2-at.left,tip.offsetWidth/2),at.width-tip.offsetWidth/2)+'px';tip.style.top=(br.top-at.top-6)+'px'};
const hide=()=>{tip.hidden=true};
s.addEventListener('pointerenter',show);s.addEventListener('focus',show);s.addEventListener('pointerleave',hide);s.addEventListener('blur',hide);
slots.append(s)});
plot.append(slots);
// Labels thinned to every k-th, counted from the last so the latest always shows, so they never touch: by the room
// each one has, once the chart is laid out.
const xs=el('div','lb-xlabels');const spans=data.map(()=>xs.appendChild(el('span')));
const longest=Math.max(...data.map((d)=>d.label.length));
const label=()=>{const room=xs.clientWidth/n;const every=room>0?Math.max(1,Math.ceil((longest*7+10)/room)):n<=12?1:Math.ceil(n/10);
spans.forEach((s,i)=>{s.textContent=(n-1-i)%every===0?data[i].label:''})};
label();if(typeof ResizeObserver==='function')new ResizeObserver(label).observe(xs);
wrap.append(ticks,plot,el('div'),xs);box.append(wrap,tip);return box};

return {page,grid,card,stat,stats,rows,table,list,bars,number,compact}})();
