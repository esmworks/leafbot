/**
 * Pages that run their own scripts inside the app: a page a bot made, or an MCP app's view. The
 * server serves them sandboxed (no allow-same-origin, so an opaque origin) under a strict policy
 * that decides what they may load; they talk to the app only through messages the app checks.
 */

/** Libraries a bot's page may load. */
export const PAGE_LIBRARIES = [
  'https://cdn.jsdelivr.net',
  'https://unpkg.com',
  'https://cdnjs.cloudflare.com',
  'https://fonts.googleapis.com',
  'https://fonts.gstatic.com',
];

/** An https origin (a `*.` wildcard allowed); anything else could break out of the policy. */
const ORIGIN = /^https:\/\/(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?$/i;

export function frameCsp(o: {
  resources?: string[];
  connect?: string[];
  images?: string[];
  /** Scripts and styles from the server that serves the frame too: a bot page's kit. */
  self?: boolean;
}): string {
  const list = (v: string[] = []) => v.filter((x) => ORIGIN.test(x)).join(' ');
  const res = [o.self ? "'self'" : '', list(o.resources)].filter(Boolean).join(' ');
  const images = [...(o.images ?? []).filter((x) => x === 'https:'), res].filter(Boolean).join(' ');
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' ${res}`.trim(),
    `style-src 'unsafe-inline' ${res}`.trim(),
    `img-src data: blob: ${images}`.trim(),
    `font-src data: ${res}`.trim(),
    `media-src data: blob: ${res}`.trim(),
    `connect-src ${list(o.connect) || "'none'"}`,
    "frame-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ');
}

/**
 * Reports the page's height to the app, so the frame grows with it. The flow is measured with the
 * root and body freed to their content: a page laid out to the window (a map, a canvas, a layer at
 * inset 0, or html, body and #map at 100%) has almost none, and would shrink the frame to a strip.
 * Such a page reports `fallback` instead, until its flow needs more.
 */
function sizeReporter(fallback: number): string {
  return `<script>(()=>{const F=${fallback};const flow=()=>{const r=document.documentElement,b=document.body;if(!b)return r.scrollHeight;const a=[r.style.height,b.style.height,r.style.minHeight,b.style.minHeight];r.style.height=b.style.height='auto';r.style.minHeight=b.style.minHeight='0';const cs=getComputedStyle(b);const h=Math.ceil(b.getBoundingClientRect().height+(parseFloat(cs.marginTop)||0)+(parseFloat(cs.marginBottom)||0));[r.style.height,b.style.height,r.style.minHeight,b.style.minHeight]=a;return h};const layer=()=>{let e=document.elementFromPoint(innerWidth/2,innerHeight/2);while(e&&e!==document.body&&e!==document.documentElement){const q=e.getBoundingClientRect();if(q.width>=innerWidth/2&&q.height>=innerHeight/2)return true;e=e.parentElement}return false};const s=()=>{const f=flow();const h=f<120&&layer()?Math.max(F,f):f;parent.postMessage({jsonrpc:'2.0',method:'ui/notifications/size-changed',params:{height:h}},'*')};addEventListener('load',()=>{s();new ResizeObserver(s).observe(document.documentElement)})})()</script>`;
}

/**
 * Finds words in the page for the app's find bar, which cannot reach into the sandboxed frame. The
 * app sends `leafbot/find` ({ query, step }: 0 starts a new search, 1 and -1 move to the next and
 * the previous match) and gets `leafbot/find-result` ({ count, index }) back; an empty query clears
 * the marks. ⌘F / Ctrl+F pressed inside the page is passed up as `leafbot/find-open`, as the frame
 * keeps the key from the app. Only the app's own window is answered.
 */
export const FRAME_FIND = 'leafbot/find';
export const FRAME_FIND_RESULT = 'leafbot/find-result';
export const FRAME_FIND_OPEN = 'leafbot/find-open';
const FINDER = `<style>::highlight(lf-find){background:rgba(250,204,21,.55);color:inherit}::highlight(lf-cur){background:rgba(249,115,22,.7);color:inherit}</style><script>(()=>{let hits=[],at=-1,last='';const H=window.CSS&&CSS.highlights&&typeof Highlight!=='undefined'?CSS.highlights:null;const send=(m,p)=>parent.postMessage({jsonrpc:'2.0',method:m,params:p},'*');const clear=()=>{hits=[];at=-1;last='';if(H){H.delete('lf-find');H.delete('lf-cur')}const s=getSelection();if(s)s.removeAllRanges()};const collect=q=>{const out=[];const w=document.createTreeWalker(document.body||document.documentElement,NodeFilter.SHOW_TEXT,{acceptNode:n=>{const t=n.parentElement&&n.parentElement.tagName;return t==='SCRIPT'||t==='STYLE'||t==='NOSCRIPT'?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT}});const needle=q.toLowerCase();for(let n=w.nextNode();n;n=w.nextNode()){const raw=n.nodeValue||'';const low=raw.toLowerCase();if(low.length!==raw.length)continue;for(let i=low.indexOf(needle);i>=0;i=low.indexOf(needle,i+needle.length)){const r=document.createRange();r.setStart(n,i);r.setEnd(n,i+needle.length);out.push(r)}}return out};const show=()=>{const r=hits[at];if(!r)return;if(H){H.set('lf-find',new Highlight(...hits));H.set('lf-cur',new Highlight(r))}else{const s=getSelection();s.removeAllRanges();s.addRange(r)}const el=r.startContainer.parentElement;if(el&&el.scrollIntoView)el.scrollIntoView({block:'center',inline:'nearest'})};addEventListener('message',e=>{if(e.source!==parent)return;const m=e.data;if(!m||m.method!=='${FRAME_FIND}')return;const p=m.params||{};const q=typeof p.query==='string'?p.query.trim():'';if(!q){clear();return send('${FRAME_FIND_RESULT}',{count:0,index:-1})}if(q!==last||p.step===0){hits=collect(q);last=q;at=hits.length?0:-1}else if(hits.length){at=(at+(p.step<0?-1:1)+hits.length)%hits.length}show();send('${FRAME_FIND_RESULT}',{count:hits.length,index:at})});addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&!e.altKey&&!e.shiftKey&&e.key.toLowerCase()==='f'){e.preventDefault();send('${FRAME_FIND_OPEN}',{})}})})()</script>`;

/**
 * The frame's whole policy as a response header: sandboxed, framed only by the app itself.
 * `print` lets the page open the print dialog, which a sandbox refuses without allow-modals.
 */
export function frameHeader(csp: string, opts: { print?: boolean; embedder?: string | null } = {}): string {
  const ancestors = opts.embedder ? `'self' ${opts.embedder}` : "'self'";
  return `sandbox allow-scripts allow-forms${opts.print ? ' allow-modals' : ''}; ${csp}; frame-ancestors ${ancestors}`;
}

/**
 * The desktop app's own page (the account's servers, served from the app's files). It reaches its
 * servers through a tunnel, so a frame it shows is loaded from this computer's server's loopback
 * address, or from another server's public address, which then lets this page, and no other,
 * frame it.
 */
export const DESKTOP_PAGE_ORIGIN = 'leafbot-app://bots';

/**
 * Where the desktop app's page asks through a tunnel for a frame key: one load of one frame
 * address, as the person who asked, from loopback on this computer's own way in, or at the
 * server's public address through the account's (see `server/src/tunnel/frame-keys.ts`).
 */
export const FRAME_KEY_PATH = '/api/frame-key';
export const FRAME_KEY_PARAM = 'fk';

/** The frame address a key opens: the server-relative `path` with the key added as its last part. */
export function keyedFrameUrl(path: string, key: string): string {
  return `${path}${path.includes('?') ? '&' : '?'}${FRAME_KEY_PARAM}=${encodeURIComponent(key)}`;
}

/** Opens the print dialog once the page and its libraries have drawn, to save it as a PDF. */
const PRINTER = `<script>addEventListener('load',()=>setTimeout(()=>print(),600))</script>`;

/** The frame's document: the policy first, then the page (its own doctype dropped for ours). */
export function frameDocument(
  html: string,
  csp: string,
  opts: { reportSize?: boolean; fallbackHeight?: number; print?: boolean; title?: string } = {},
): string {
  const body = html.replace(/^\s*<!doctype[^>]*>/i, '');
  const policy = csp.replace(/"/g, '&quot;');
  // A page opened on its own (a shared link) names its tab, unless it names itself.
  const title =
    opts.title && !/<title[\s>]/i.test(body)
      ? `<title>${opts.title.replace(/[<&]/g, (c) => (c === '<' ? '&lt;' : '&amp;'))}</title>`
      : '';
  return `<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="${policy}">${title}${opts.reportSize ? sizeReporter(opts.fallbackHeight ?? 520) + FINDER : ''}${opts.print ? PRINTER : ''}${body}`;
}
