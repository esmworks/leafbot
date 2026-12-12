// A table to read and work through: searched, sorted by a header, shown fifty rows at a time, a row opened by a press
// when the page says what opening does. `update(rows)` puts new rows in, keeping the search and the order.
const table=(o={})=>{const cols=(o.columns||[]).map((c,i)=>Object.assign({i},typeof c==='string'?{label:c,key:c}:c));let all=o.rows||[];
const cell=(r,c)=>Array.isArray(r)?r[c.i]:r?r[c.key!==undefined?c.key:c.label]:undefined;
const shape=()=>{for(const c of cols){const vs=all.map((r)=>cell(r,c));c.decimals=c.places!==undefined?c.places:places(vs);
if(c.numeric===undefined){const filled=vs.filter((v)=>v!==null&&v!==undefined&&v!=='');c.isNum=c.kind==='number'||(c.kind===undefined&&filled.length>0&&filled.every((v)=>typeof v==='number'))}else c.isNum=c.numeric}};
for(const c of cols){if(c.decimals!==undefined)c.places=c.decimals;if(c.number!==undefined)c.numeric=c.number}
shape();
const text=(r,c)=>cellText(cell(r,c),c.kind,{unit:c.unit,decimals:c.decimals,compact:c.compact});
const td=(r,c)=>{const d=el('td',c.isNum?'lb-num':'');const v=cell(r,c);
if(c.format)add(d,c.format(v,r));else if(c.badge&&v!==null&&v!==undefined&&v!=='')d.append(el('span','lb-badge',v));else d.textContent=text(r,c);return d};
let q='',by=null,dir=1,limit=Math.max(1,Number(o.pageSize)||50);
if(o.sort&&o.sort.by!==undefined){by=cols.find((c)=>c.label===o.sort.by||c.key===o.sort.by)||null;dir=o.sort.desc?-1:1}
const box=el('div','lb-table-box');let search=null;
if(o.search===true||(o.search!==false&&all.length>10)){search=el('input','lb-input lb-search');search.type='search';search.placeholder=word('search');search.setAttribute('aria-label',word('search'));
search.addEventListener('input',()=>{q=search.value.trim().toLocaleLowerCase(lang());limit=Math.max(1,Number(o.pageSize)||50);render()});box.append(search)}
const t=el('table','lb-table');const head=el('tr');const sortable=o.sort!==false;
const arrows=cols.map((c)=>{const th=el('th',c.isNum?'lb-num':'');if(!sortable){th.textContent=c.label;head.append(th);return null}
const b=el('button','lb-sort');b.type='button';const a=el('span','lb-sort-dir');b.append(c.label,a);b.addEventListener('click',()=>{dir=by===c?-dir:1;by=c;render()});th.append(b);head.append(th);return a});
t.append(add(el('thead'),head));const body=el('tbody');t.append(body);
if(o.total){const tr=el('tr');for(const c of cols)tr.append(td(o.total,c));t.append(add(el('tfoot'),tr))}
const more=button('',()=>{limit+=Math.max(1,Number(o.pageSize)||50);render()},{kind:'plain'});more.classList.add('lb-more');
const order=(a,b)=>{const x=cell(a,by),y=cell(b,by);const ex=x===null||x===undefined||x==='',ey=y===null||y===undefined||y==='';
if(ex||ey)return ex&&ey?0:ex?1:-1;if(typeof x==='number'&&typeof y==='number')return (x-y)*dir;return String(x).localeCompare(String(y),lang(),{numeric:true})*dir};
const render=()=>{let rows=all;if(q)rows=rows.filter((r)=>cols.some((c)=>String(text(r,c)).toLocaleLowerCase(lang()).includes(q)));
if(by)rows=rows.slice().sort(order);
arrows.forEach((a,i)=>{if(!a)return;a.textContent=by===cols[i]?(dir>0?' ▲':' ▼'):'';a.parentNode.parentNode.setAttribute('aria-sort',by===cols[i]?(dir>0?'ascending':'descending'):'none')});
body.replaceChildren();if(!rows.length){const tr=el('tr','lb-none');const d=el('td','',all.length?word('none'):word('empty'));d.colSpan=Math.max(1,cols.length);tr.append(d);body.append(tr)}
for(const r of rows.slice(0,limit)){const tr=el('tr');for(const c of cols)tr.append(td(r,c));
if(o.onRow){tr.className='lb-click';tr.tabIndex=0;const open=()=>o.onRow(r);tr.addEventListener('click',open);tr.addEventListener('keydown',(e)=>{if(e.key==='Enter')open()})}body.append(tr)}
more.hidden=rows.length<=limit;more.textContent=word('more')+' ('+Math.min(limit,rows.length)+' / '+rows.length+')'};
box.append(add(el('div','lb-table-wrap'),t),more);render();
box.update=(rows)=>{all=rows||[];shape();render()};return box};

// A form made from a table's columns (as openrustbot.table gives them): a field of the column's kind for each, the
// row's values filled in. `onSubmit(values)` gets the values with an emptied field as null; a refusal it throws is
// shown on the form, and the form stays open to fix it.
const form=(o={})=>{const f=el('form','lb-form');f.noValidate=true;const fields=(o.columns||[]).map((c)=>typeof c==='string'?{name:c,kind:'text'}:c);
const values=o.values||{};const req=new Set(o.required||[]);const long=new Set(o.long||[]);const labels=o.labels||{};const inputs=[];
for(const c of fields){const id='lb-f-'+Math.random().toString(36).slice(2);const row=el('div','lb-field'+(c.kind==='checkbox'?' lb-check':''));
const lab=el('label','',(labels[c.name]||c.name)+(req.has(c.name)?' *':''));lab.htmlFor=id;const v=values[c.name];let inp;
if(c.kind==='choice'){inp=el('select','lb-input');inp.append(new Option(word('choose'),''));for(const op of c.options||[])inp.append(new Option(op,op));
if(v!==null&&v!==undefined&&!(c.options||[]).includes(v))inp.append(new Option(String(v),String(v)));inp.value=v===null||v===undefined?'':String(v)}
else if(c.kind==='checkbox'){inp=el('input');inp.type='checkbox';inp.checked=v===true}
else if(long.has(c.name)){inp=el('textarea','lb-input');inp.rows=3;inp.value=v===null||v===undefined?'':String(v)}
else{inp=el('input','lb-input');inp.type=c.kind==='number'?'number':c.kind==='date'?'date':'text';if(c.kind==='number')inp.step='any';
inp.value=v===null||v===undefined?'':c.kind==='date'?String(v).slice(0,10):String(v)}
inp.id=id;inp.name=c.name;const err=el('div','lb-field-error');err.hidden=true;
if(c.kind==='checkbox')row.append(inp,lab,err);else row.append(lab,inp,err);f.append(row);inputs.push({c,inp,err})}
const note=el('div','lb-form-error');note.hidden=true;note.setAttribute('role','alert');
const save=button(o.submit||word('save'),null,{kind:'primary',type:'submit'});const foot=el('div','lb-form-foot');
add(foot,[o.extra||null,el('span','lb-grow'),o.onCancel?button(word('cancel'),o.onCancel,{kind:'plain'}):null,save]);f.append(note,foot);
f.addEventListener('submit',(e)=>{e.preventDefault();if(save.disabled)return;let first=null;
for(const {c,inp,err} of inputs){const miss=req.has(c.name)&&c.kind!=='checkbox'&&inp.value.trim()==='';err.hidden=!miss;err.textContent=miss?word('required'):'';if(miss&&!first)first=inp}
if(first){first.focus();return}
const out={};for(const {c,inp} of inputs){if(c.kind==='checkbox'){out[c.name]=inp.checked;continue}const s=inp.value.trim();out[c.name]=s===''?null:c.kind==='number'?Number(s):s}
note.hidden=true;save.disabled=true;Promise.resolve().then(()=>o.onSubmit?o.onSubmit(out):undefined)
.catch((er)=>{note.textContent=failText(er);note.hidden=false}).finally(()=>{save.disabled=false})});
return f};

// The window a row is added or changed in, with its delete button behind a second press.
const editor=(name,cols,row,o,done)=>{let d;const close=()=>d&&d.close();
const del=row&&o.remove!==false?button(word('remove'),()=>{if(!del.dataset.sure){del.dataset.sure='1';del.textContent=word('sure');return}
return T.deleteRow(name,row.id).then(()=>{close();done()})},{kind:'danger'}):null;
const fields=o.form?o.form.map((n)=>cols.find((c)=>c.name===n)).filter(Boolean):cols;
const f=form({columns:fields,values:row?row.values:Object.assign({},o.defaults||{}),required:o.required,long:o.long,labels:o.labels,extra:del,onCancel:close,
onSubmit:(v)=>{if(!row){for(const k of Object.keys(v))if(v[k]===null||v[k]===false)delete v[k];if(!Object.keys(v).length)throw new Error(word('fillOne'))}return (row?T.updateRow(name,row.id,v):T.addRow(name,v)).then(()=>{close();done()})}});
d=dialog({title:row?(o.itemTitle?o.itemTitle(row.values):word('edit')):word('add')},f);const first=f.querySelector('input,select,textarea');if(first)first.focus()};

// Re-reads every `every` seconds (none under 10) while the page is in view and no window is open over it, so what the
// bot or someone else changed shows without a reload.
const every=(seconds,run)=>{const s=seconds===undefined?60:Number(seconds);if(!(s>0))return;
setInterval(()=>{if(document.visibilityState==='visible'&&!document.querySelector('dialog.lb-dialog'))run()},Math.max(10,s)*1000)};
const columnOf=(c,o)=>({label:(o.labels||{})[c.name]||c.name,key:c.name,kind:c.kind,badge:c.kind==='choice',unit:(o.units||{})[c.name]});

// A table of the bot's, whole: its rows listed and searched, a row opened to change or delete it, new ones added from
// a form of its columns. `onChange(rows, columns)` is called after each read, for figures and charts beside it.
const records=(o={})=>{const name=String(o.table||'');let cols=[],rows=[],view=null;
const status=el('div','lb-note',word('loading'));const done=()=>load();
const addBtn=o.add===false?null:button(word('add'),()=>editor(name,cols,null,o,done),{kind:'primary'});if(addBtn)addBtn.disabled=true;
const box=card({title:o.title===undefined?name:o.title,wide:o.wide!==false,actions:addBtn?[addBtn]:null},status);
const load=()=>T.table(name).then((t)=>{cols=t.columns;if(addBtn)addBtn.disabled=false;rows=o.filter?t.rows.filter((r)=>o.filter(r.values,r)):t.rows;status.hidden=true;
const data=rows.map((r)=>Object.assign({},r.values,{'\u0000row':r}));
if(!view){const shownCols=o.columns?o.columns.map((n)=>cols.find((c)=>c.name===n)).filter(Boolean):cols;
view=table({columns:shownCols.map((c)=>columnOf(c,o)),rows:data,search:o.search,sort:o.sort,pageSize:o.pageSize,onRow:o.edit===false?null:(r)=>editor(name,cols,r['\u0000row'],o,done)});box.append(view)}
else view.update(data);if(o.onChange)o.onChange(rows,cols)},(e)=>{status.textContent=failText(e);status.hidden=false});
load();every(o.every,load);box.reload=load;return box};

// A table's rows as cards in lanes, one lane for each choice of its stage column: each card moves a lane along with
// its buttons, or dragged on a computer; pressing it opens the row. A lane tells how many it holds and the sum of
// `sum` in it.
const board=(o={})=>{const name=String(o.table||'');let cols=[];const per=Math.max(1,Number(o.laneSize)||20);const limits=new Map();
const status=el('div','lb-note',word('loading'));const done=()=>load();
const addBtn=o.add===false?null:button(word('add'),()=>editor(name,cols,null,o,done),{kind:'primary'});if(addBtn)addBtn.disabled=true;
const lanes=el('div','lb-board');const box=card({title:o.title===undefined?name:o.title,wide:true,actions:addBtn?[addBtn]:null},status,lanes);
const move=(row,stage)=>T.updateRow(name,row.id,{[o.stage]:stage}).then(done);
const load=()=>T.table(name).then((t)=>{cols=t.columns;if(addBtn)addBtn.disabled=false;const col=cols.find((c)=>c.name===o.stage);
if(!col||col.kind!=='choice')throw new Error('"'+o.stage+'" is not a choice column of '+name);
const stages=o.stages||col.options;const rows=o.filter?t.rows.filter((r)=>o.filter(r.values,r)):t.rows;
const itemCol=o.item||(cols.find((c)=>c.kind==='text')||cols[0]||{}).name;const sumCol=cols.find((c)=>c.name===o.sum);
const loose=rows.filter((r)=>!stages.includes(r.values[o.stage]));const groups=(loose.length?[['—',loose]]:[]).concat(stages.map((s)=>[s,rows.filter((r)=>r.values[o.stage]===s)]));
lanes.replaceChildren();status.hidden=true;
for(const [stage,items] of groups){const lane=el('section','lb-lane');const head=el('div','lb-lane-head');head.append(el('h3','lb-lane-title',stage),el('span','lb-badge',items.length));
if(sumCol)head.append(el('span','lb-lane-sum',compact(items.reduce((s,r)=>s+(typeof r.values[sumCol.name]==='number'?r.values[sumCol.name]:0),0),{unit:(o.units||{})[sumCol.name]})));
lane.append(head);const list=el('div','lb-lane-items');lane.append(list);
lane.addEventListener('dragover',(e)=>{if(stage!=='—'){e.preventDefault();lane.classList.add('lb-drop')}});lane.addEventListener('dragleave',()=>lane.classList.remove('lb-drop'));
lane.addEventListener('drop',(e)=>{e.preventDefault();lane.classList.remove('lb-drop');const id=e.dataTransfer.getData('text/plain');const r=rows.find((x)=>x.id===id);if(r&&r.values[o.stage]!==stage)move(r,stage).catch((er)=>toast(failText(er),{error:true}))});
if(!items.length)list.append(el('div','lb-lane-empty','—'));
// A long lane shows its first cards and the rest on request, so one stage does not make the page endless.
const limit=limits.get(stage)||per;
if(items.length>limit){const more=button(word('more')+' ('+limit+' / '+items.length+')',()=>{limits.set(stage,limit+per);load()},{kind:'plain'});more.classList.add('lb-more');lane.append(more)}
for(const r of items.slice(0,limit)){const it=el('article','lb-item');it.tabIndex=0;it.draggable=true;it.append(el('div','lb-item-title',r.values[itemCol]));
for(const fname of o.fields||[]){const c=cols.find((x)=>x.name===fname);const v=r.values[fname];if(!c||v===null||v===undefined||v==='')continue;
const line=el('div','lb-item-field');line.append(el('span','lb-item-label',(o.labels||{})[fname]||fname),el('span','',cellText(v,c.kind,{unit:(o.units||{})[fname]})));it.append(line)}
const at=stages.indexOf(stage);const nav=el('div','lb-item-move');
const step=(to,arrow)=>{if(to<0||to>=stages.length)return;const b=button(arrow,()=>move(r,stages[to]),{kind:'plain',title:word('moveTo')+' '+stages[to]});b.setAttribute('aria-label',word('moveTo')+' '+stages[to]);nav.append(b)};
if(at<0)step(0,'→');else{step(at-1,'←');step(at+1,'→')}it.append(nav);
it.addEventListener('dragstart',(e)=>{e.dataTransfer.setData('text/plain',r.id);e.dataTransfer.effectAllowed='move'});
if(o.edit!==false){const open=(e)=>{if(e.target.closest('button'))return;editor(name,cols,r,o,done)};it.addEventListener('click',open);it.addEventListener('keydown',(e)=>{if(e.key==='Enter')open(e)})}
list.append(it)}
lanes.append(lane)}
if(o.onChange)o.onChange(rows,cols)}).catch((e)=>{status.textContent=failText(e);status.hidden=false});
load();every(o.every,load);box.reload=load;return box};
