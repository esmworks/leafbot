// Every piece is built with textContent, never markup, so a title or a value from a table shows as text.
const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined&&text!==null&&text!=='')e.textContent=String(text);return e};
const add=(parent,parts)=>{for(const p of [parts].flat(Infinity)){if(p===null||p===undefined||p===false||p==='')continue;parent.append(p instanceof Node?p:document.createTextNode(String(p)))}return parent};
const lang=()=>document.documentElement.lang||navigator.language||'en';
const fmt=(o)=>{try{return new Intl.NumberFormat(lang(),o)}catch(e){return new Intl.NumberFormat('en',o)}};
const toNum=(v)=>typeof v==='number'?v:typeof v==='string'&&v.trim()!==''&&isFinite(Number(v))?Number(v):NaN;
const withUnit=(s,unit)=>unit?s+' '+unit:s;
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

// A table's date (2026-12-12) in the page's language, the year left out when it is this year's; a time with it when
// the value has one. Anything else stays as it was given.
const date=(v)=>{if(typeof v!=='string')return shown(v);const m=/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(v);if(!m)return v;
const d=m[4]?new Date(v):new Date(Number(m[1]),Number(m[2])-1,Number(m[3]));if(isNaN(d))return v;
const o={day:'numeric',month:'short'};if(d.getFullYear()!==new Date().getFullYear())o.year='numeric';if(m[4]){o.hour='2-digit';o.minute='2-digit'}
try{return new Intl.DateTimeFormat(lang(),o).format(d)}catch(e){return v}};
// A cell as its column's kind says: a number lined up, a date read out, a tick for a checked box.
const cellText=(v,kind,o={})=>kind==='date'?date(v):kind==='checkbox'?(v===true?'✓':''):shown(v,o);

// The few words the kit writes itself, in the page's language; a page sets others with ui.words({...}).
const WORDS={tr:{search:'Ara',add:'Ekle',save:'Kaydet',cancel:'Vazgeç',remove:'Sil',sure:'Bu kayıt silinsin mi?',edit:'Düzenle',
moveTo:'Taşı:',empty:'Henüz kayıt yok.',none:'Eşleşen kayıt yok.',loading:'Yükleniyor…',sent:'Bota iletildi.',failed:'Olmadı:',
updated:'Güncellendi',more:'Daha fazla göster',close:'Kapat',required:'Bu alan gerekli.',choose:'Seçin',total:'Toplam',other:'Diğer',fillOne:'En az bir alanı doldurun.'},
en:{search:'Search',add:'Add',save:'Save',cancel:'Cancel',remove:'Delete',sure:'Delete this record?',edit:'Edit',moveTo:'Move to',
empty:'No records yet.',none:'No matching records.',loading:'Loading…',sent:'Sent to the bot.',failed:'Not done:',updated:'Updated',
more:'Show more',close:'Close',required:'This field is needed.',choose:'Choose',total:'Total',other:'Other',fillOne:'Fill in at least one field.'}};
let ownWords={};
const word=(k)=>ownWords[k]||(lang().toLowerCase().startsWith('tr')?WORDS.tr:WORDS.en)[k]||k;
const words=(o)=>{ownWords=Object.assign({},ownWords,o||{})};
const failText=(e)=>word('failed')+' '+(e&&e.message?e.message:String(e));
