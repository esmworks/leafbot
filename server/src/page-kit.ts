import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transform } from 'sucrase';
import { INTL_LOCALE, type Locale } from '@leafbot/shared';
import type { T } from './i18n';
import { DREI, KIT_MODULES, KIT_NEEDS, kitName, THREE_ADDONS } from './page-kit-modules';

/*
 * What a bot's page gets to look and work like an app: a theme (colours, font, light and dark),
 * `window.leafbot` to keep its own data, read and change the bot's tables, call the person's
 * connected apps and write to its bot through the host that shows it, and for a `.jsx` page React with Tailwind, lucide
 * icons, Recharts, three.js (with React Three Fiber and some of drei), Motion and d3, served by this server so
 * they load without reaching any CDN.
 */

/** Where the kit's files are served, outside /api: a page opened by its share link loads them too. */
export const PAGE_KIT_PATH = '/page-kit';

/** The kit file that brings a module a page imports, however the page writes its name. */
/** The words leafbot/editor shows, under `page.ui.editor.<word>`. */
const EDITOR_WORDS = [
  'placeholder',
  'text',
  'h1',
  'h2',
  'h3',
  'bullet',
  'ordered',
  'task',
  'quote',
  'code',
  'divider',
  'bold',
  'italic',
  'strike',
  'inlineCode',
  'link',
  'linkPlaceholder',
  'undo',
  'redo',
  'noBlock',
] as const;

const fileOf = (spec: string): string | undefined => KIT_MODULES[kitName(spec)];

/** The modules a page may import, for the message of a page that imports another. */
const ALLOWED = [
  'react',
  'react-dom',
  'lucide-react',
  'recharts',
  'three',
  ...THREE_ADDONS.map((a) => `three/addons/${a}`),
  '@react-three/fiber',
  '@react-three/drei',
  'motion/react',
  'd3',
  'leafbot',
  'leafbot/ui',
  'leafbot/editor',
].join(', ');

interface Kit {
  files: Map<string, string>;
  /** Changes with the files, so a browser may keep them for good under one address. */
  version: string;
}

let kit: Promise<Kit> | null = null;

/** The kit, prebuilt beside the bundled server (dist/page-kit), else built now (run from source). */
export function pageKit(): Promise<Kit> {
  kit ??= (async () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const built = join(here, 'page-kit');
    let files: Record<string, string>;
    if (existsSync(built)) {
      files = Object.fromEntries(readdirSync(built).map((f) => [f, readFileSync(join(built, f), 'utf8')]));
    } else {
      // Run from source: esbuild is there to build it. The name is not written out, so the bundle
      // does not take the builder in.
      const builder = join(here, '..', 'page-kit.mjs');
      const mod = (await import(builder)) as { buildPageKit(): Promise<Record<string, string>> };
      files = await mod.buildPageKit();
    }
    const hash = createHash('sha256');
    for (const [name, text] of Object.entries(files).sort()) hash.update(name).update(text);
    return { files: new Map(Object.entries(files)), version: hash.digest('hex').slice(0, 12) };
  })();
  kit.catch(() => (kit = null));
  return kit;
}

/** The arrow a drop-down list draws once its browser's own look is turned off, in each theme's muted colour. */
const chevron = (colour: string) =>
  `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='${encodeURIComponent(colour)}' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m4 6 4 4 4-4'/%3E%3C/svg%3E")`;

/**
 * Drop-down lists look the same in every browser: Safari draws its own grey, glossy box and ignores
 * the page's border, colours and radius until its own look is turned off. The space on the right
 * keeps the arrow off the text even when the page sets its own padding.
 */
const CONTROLS_CSS = `select:not([multiple]):not([size]){-webkit-appearance:none;appearance:none;background-image:${chevron('#6b6b70')};background-repeat:no-repeat;background-position:right .6rem center;background-size:1rem;padding-inline-end:2.25rem!important}
:root[data-theme=dark] select:not([multiple]):not([size]){background-image:${chevron('#a1a1a8')}}`;

/**
 * Charts follow the page's theme: the chart library draws its tooltip, hover band, axes and grid
 * in fixed light greys, a white box on a dark page. Only those defaults are replaced, so colours a
 * page gives its chart itself stay.
 */
const CHARTS_CSS = `.recharts-default-tooltip{background-color:var(--lb-surface)!important;border:1px solid var(--lb-line)!important;border-radius:10px;color:var(--lb-text);box-shadow:0 4px 16px rgb(0 0 0/.12)}
.recharts-tooltip-label{color:var(--lb-muted)}
.recharts-tooltip-cursor[fill="#ccc"]{fill:var(--lb-text);fill-opacity:.07}
.recharts-tooltip-cursor[stroke="#ccc"]{stroke:var(--lb-line)}
.recharts-cartesian-grid [stroke="#ccc"],.recharts-polar-grid [stroke="#ccc"],.recharts-polar-radius-axis [stroke="#ccc"]{stroke:var(--lb-line)}
.recharts-cartesian-axis-line[stroke="#666"],.recharts-cartesian-axis-tick-line[stroke="#666"]{stroke:var(--lb-line)}
.recharts-cartesian-axis-tick-value[fill="#666"],.recharts-polar-angle-axis-tick-value[fill="#666"]{fill:var(--lb-muted)}
.recharts-active-dot [stroke="#fff"],.recharts-pie-sector [stroke="#fff"]{stroke:var(--lb-surface)}
.recharts-line-dots [fill="#fff"]{fill:var(--lb-surface)}`;

/**
 * Colours and type every page starts from, in light and dark, as CSS variables, and the same
 * names as Tailwind colours (`bg-surface`, `text-muted`, `border-line`, `bg-accent`). The host says
 * which theme it shows; without it the system's is used.
 */
const THEME_CSS = `:root{color-scheme:light;--lb-bg:#f7f7f5;--lb-surface:#ffffff;--lb-surface-2:#f0f0ed;--lb-text:#1c1c1e;--lb-muted:#6b6b70;--lb-line:#e3e3df;--lb-accent:#2f7d4f;--lb-accent-text:#ffffff;--lb-danger:#d14343;--lb-radius:14px;--lb-font:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;--lb-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
:root[data-theme=dark]{color-scheme:dark;--lb-bg:#161618;--lb-surface:#1f1f22;--lb-surface-2:#2a2a2e;--lb-text:#ececee;--lb-muted:#a1a1a8;--lb-line:#34343a;--lb-accent:#5cb37f;--lb-accent-text:#0d1f14;--lb-danger:#f07070}
html{background:var(--lb-bg);color:var(--lb-text);font-family:var(--lb-font);-webkit-font-smoothing:antialiased}
body{margin:0}
@layer base{${CONTROLS_CSS}${CHARTS_CSS}}`;

/** Tailwind's own theme on the page's variables, and dark: following the host's theme. */
const TAILWIND_THEME = `@custom-variant dark (&:where([data-theme=dark], [data-theme=dark] *));
@theme inline{--color-bg:var(--lb-bg);--color-surface:var(--lb-surface);--color-surface-2:var(--lb-surface-2);--color-fg:var(--lb-text);--color-muted:var(--lb-muted);--color-line:var(--lb-line);--color-accent:var(--lb-accent);--color-accent-fg:var(--lb-accent-text);--color-danger:var(--lb-danger);--font-sans:var(--lb-font);--font-mono:var(--lb-mono)}`;

/** What the helper's calls reject with where nothing shows the page (a share link, an image). */
const NO_HOST =
  'This page is open on its own: it cannot keep data, read tables, call connected apps or write to its bot here.';

/**
 * `window.leafbot`: the page's calls, sent to the host that shows it as JSON-RPC requests
 * (`leafbot/<method>`). The host checks each and asks the server, which checks again.
 */
function helper(theme: 'light' | 'dark' | null): string {
  const set = theme
    ? `document.documentElement.dataset.theme=${JSON.stringify(theme)};`
    : `if(matchMedia('(prefers-color-scheme: dark)').matches)document.documentElement.dataset.theme='dark';`;
  return `<script>(()=>{${set}let n=0;const w=new Map();const host=window.parent!==window;addEventListener('message',(e)=>{if(e.source!==parent)return;const m=e.data;if(!m||m.jsonrpc!=='2.0'||typeof m.id!=='string'||!w.has(m.id))return;const p=w.get(m.id);w.delete(m.id);if(m.error)p[1](new Error(m.error.message||'Failed'));else p[0](m.result)});const call=(method,params)=>new Promise((ok,no)=>{if(!host)return no(new Error(${JSON.stringify(NO_HOST)}));const id='leafbot:'+ ++n;w.set(id,[ok,no]);parent.postMessage({jsonrpc:'2.0',id,method:'leafbot/'+method,params:params||{}},'*')});const list=(v)=>Array.isArray(v)?v:[v];window.leafbot={theme:document.documentElement.dataset.theme==='dark'?'dark':'light',state:{get:(key)=>call('state.get',{key}),set:(key,value)=>call('state.set',{key,value}),remove:(key)=>call('state.set',{key}),keys:()=>call('state.keys')},data:{tables:()=>call('data.tables'),define:(table,columns,view)=>call('data.define',view===undefined?{table,columns}:{table,columns,view}),rows:(table)=>call('data.rows',{table}),query:(table,q)=>call('data.query',{...(q||{}),table}),row:(table,id)=>call('data.row',{table,id}),add:(table,rows)=>call('data.add',{table,rows:list(rows)}),update:(table,id,values)=>call('data.update',{table,id,values}),remove:(table,ids)=>call('data.remove',{table,ids:list(ids)})},connectors:{list:()=>call('connectors.list'),call:(tool,args)=>call('connectors.call',{tool,args:args||{}})},bot:{tell:(text)=>call('bot.tell',{text:String(text)})}}})()</script>`;
}

/** The theme and helper every bot page starts with, before its own markup. */
export function pageHead(theme: 'light' | 'dark' | null): string {
  return `<style>${THEME_CSS}</style>${helper(theme)}`;
}

const scriptText = (s: string) => s.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');

/** The modules a page's code imports, in the order it names them. */
function importsOf(source: string): string[] {
  const found = new Set<string>();
  for (const m of source.matchAll(
    /(?:\bimport\b[^'"`;]*?\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"]([^'"]+)['"]/g,
  ))
    found.add(m[1]!);
  return [...found];
}

const escapeText = (text: string) => text.replace(/[<&]/g, (c) => (c === '<' ? '&lt;' : '&amp;'));

/** A page that cannot run, saying why, in its place. */
const failedPage = (t: T, why: string) =>
  `<div style="padding:24px;font-family:var(--lb-font);color:var(--lb-danger)"><b>${escapeText(t('page.couldNotStart'))}</b><pre style="white-space:pre-wrap;font-family:var(--lb-mono);font-size:12px;color:var(--lb-muted)">${escapeText(why)}</pre></div>`;

/**
 * A `.jsx` page: one React component file whose default export is the page. It is turned into
 * plain script here; the kit files it needs load first, Tailwind styles its classes, and
 * `import { useStored, useRows } from 'leafbot'` gives it state and tables as React hooks. `t` says
 * why a page cannot start in the person's language, and gives `leafbot/ui` its words; `locale` is the
 * language its numbers and dates are written in.
 */
export async function jsxPage(source: string, t: T, locale: Locale): Promise<string> {
  const { version } = await pageKit();
  const url = (file: string) => `${PAGE_KIT_PATH}/${version}/${file}`;
  const wanted = importsOf(source);
  const unknown = wanted.filter((m) => m !== 'leafbot' && !fileOf(m));
  if (unknown.length)
    return failedPage(t, t('page.importsOther', { modules: unknown.join(', '), allowed: ALLOWED }));
  let code: string;
  try {
    code = transform(source, {
      transforms: ['jsx', 'typescript', 'imports'],
      jsxRuntime: 'automatic',
      production: true,
    }).code;
  } catch (err) {
    return failedPage(t, (err as Error).message);
  }
  // React first, then each file after the ones it takes its libraries from.
  const files = new Set(['react.js']);
  for (const m of wanted) {
    const file = fileOf(m);
    if (!file) continue;
    for (const need of KIT_NEEDS[file] ?? []) files.add(need);
    files.add(file);
  }
  const scripts = [...files].map((f) => `<script src="${url(f)}"></script>`).join('');
  const ui = {
    locale: INTL_LOCALE[locale],
    text: {
      close: t('page.ui.close'),
      cancel: t('page.ui.cancel'),
      confirm: t('page.ui.confirm'),
      loading: t('page.ui.loading'),
      empty: t('page.ui.empty'),
      ...Object.fromEntries(EDITOR_WORDS.map((w) => [`editor.${w}`, t(`page.ui.editor.${w}`)])),
    },
  };
  const run = `(()=>{globalThis.__leafbotUi=${scriptText(JSON.stringify(ui))};const K=globalThis.__leafbotKit||{};const R=K.react;const L=window.leafbot;
const useStored=(key,initial)=>{const[v,setV]=R.useState(initial);const[ready,setReady]=R.useState(false);R.useEffect(()=>{let on=true;L.state.get(key).then((x)=>{if(on){if(x!==undefined&&x!==null)setV(x);setReady(true)}},()=>on&&setReady(true));return()=>{on=false}},[key]);const set=R.useCallback((next)=>{setV((cur)=>{const val=typeof next==='function'?next(cur):next;L.state.set(key,val).catch((e)=>console.error(e));return val})},[key]);return[v,set,ready]};
const useRows=(table,query)=>{const q=query?JSON.stringify(query):'';const[s,setS]=R.useState({rows:[],total:0,titles:{},loading:true,error:null});const load=R.useCallback(()=>(q?L.data.query(table,JSON.parse(q)):L.data.rows(table).then((rows)=>({rows,total:rows.length,titles:{}}))).then((r)=>setS({rows:r.rows,total:r.total,titles:r.titles||{},loading:false,error:null}),(e)=>setS((c)=>({...c,loading:false,error:e.message}))),[table,q]);R.useEffect(()=>{load()},[load]);return{...s,reload:load}};
const kit={...L,useStored,useRows};
const name=${String(kitName)};
const drei=K['@react-three/drei']&&new Proxy(K['@react-three/drei'],{get(t,p){if(typeof p==='string'&&!(p in t)&&/^(?:[A-Z]|use[A-Z])/.test(p))throw new Error(${JSON.stringify(t('page.dreiMissing', { list: DREI.join(', ') }))}.replace('{name}',p));return t[p]}});
const require=(n)=>{if(n==='leafbot')return kit;const k=name(n);if(!(k in K))throw new Error('Cannot load '+n);return k==='@react-three/drei'?drei:K[k]};
const module={exports:{}};const exports=module.exports;
const show=(e)=>{document.getElementById('root').innerHTML=${JSON.stringify(failedPage(t, '__WHY__'))}.replace('__WHY__',String(e&&e.message||e).replace(/[<&]/g,(c)=>c==='<'?'&lt;':'&amp;'))};
try{(function(require,module,exports){${scriptText(code)}
})(require,module,exports);const Page=module.exports.default||module.exports;if(typeof Page!=='function')throw new Error('The file has no default export: export default function App() {…}');
class Guard extends R.Component{constructor(p){super(p);this.state={e:null}}static getDerivedStateFromError(e){return{e}}componentDidCatch(e){show(e)}render(){return this.state.e?null:this.props.children}}
K['react-dom/client'].createRoot(document.getElementById('root')).render(R.createElement(Guard,null,R.createElement(Page)))}catch(e){show(e)}})()`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><script src="${url('tailwind.js')}"></script><style type="text/tailwindcss">${TAILWIND_THEME}</style>${scripts}</head><body><div id="root"></div><script>${run}</script></body></html>`;
}

/**
 * The connected-app tools a page says it calls: `<meta name="leafbot:connectors" content="a b">`
 * in an HTML page, `// leafbot:connectors a, b` in a `.jsx` one. A page may call only these.
 */
export function declaredConnectors(text: string): string[] {
  const found = new Set<string>();
  const add = (list: string) => {
    for (const name of list.split(/[\s,]+/)) if (/^[\w.:-]{1,200}$/.test(name)) found.add(name);
  };
  for (const m of text.matchAll(/<meta\b[^>]*\bname=["']leafbot:connectors["'][^>]*>/gi)) {
    const content = /\bcontent=["']([^"']*)["']/i.exec(m[0])?.[1];
    if (content) add(content);
  }
  for (const m of text.matchAll(/^\s*\/\/\s*leafbot:connectors\s+(.+)$/gm)) add(m[1]!);
  return [...found].slice(0, 24);
}

/** Whether a page file is a React component page rather than an HTML one. */
export const isJsxPage = (file: string) => /\.(jsx|tsx)$/i.test(file);
/** Whether a file is a page a bot may show: HTML, or a React component. */
export const isPageFile = (file: string) => /\.(html?|jsx|tsx)$/i.test(file);
