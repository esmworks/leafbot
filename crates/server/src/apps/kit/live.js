// A part of the page drawn from fresh data: `render()` gives what to show (or a promise of it) and runs again every
// `every` seconds (30 unless set, none under 10) while the page is in view, and when the person comes back to it. The
// time of the last reading shows under it; a failed reading keeps what was shown and says why.
const live=(render,o={})=>{const box=el('div','lb-live');const body=el('div');const foot=el('div','lb-live-foot');box.append(body,foot);let last=0,busy=false;
const time=()=>{try{return new Intl.DateTimeFormat(lang(),{hour:'2-digit',minute:'2-digit'}).format(new Date())}catch(e){return new Date().toTimeString().slice(0,5)}};
const run=()=>{if(busy)return Promise.resolve();busy=true;
return Promise.resolve().then(render).then((parts)=>{body.replaceChildren();add(body,parts);last=Date.now();foot.classList.remove('lb-error');foot.textContent=o.stamp===false?'':word('updated')+' '+time()})
.catch((e)=>{foot.classList.add('lb-error');foot.textContent=failText(e)}).finally(()=>{busy=false})};
const s=Math.max(10,Number(o.every)||30);
setInterval(()=>{if(document.visibilityState==='visible')run()},s*1000);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&Date.now()-last>s*1000)run()});
run();box.refresh=run;return box};
