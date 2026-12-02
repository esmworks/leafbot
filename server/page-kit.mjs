// The libraries a bot's page may use, built into files the server hands out itself (see src/page-kit.ts):
// React, lucide icons, Recharts, Tailwind, three.js with some of its add-ons, React Three Fiber with some of
// drei's helpers, Motion, d3, Leaf Bot's own ready-made parts (page-kit/ui.jsx) and its rich text editor
// (page-kit/editor.jsx). Pages run in a sandbox that reaches no CDN when the computer is offline or a
// network blocks it, and the same versions are served to every page.
//
// Each file is a plain script that adds its library to `globalThis.__leafbotKit`; the others take React, three
// and Fiber from there, so a page holds one copy of each however many files it loads.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { DREI, THREE_ADDONS } from './src/page-kit-modules.ts';

const require = createRequire(import.meta.url);

/** The React modules the other files share, by the names pages import them under. */
const SHARED = ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'];

/** Modules one file puts on the page and later files take from there instead of bundling their own copy. */
const SHARED_ALL = [...SHARED, 'three', '@react-three/fiber'];

/** Resolves the shared modules, but for the one the file brings itself, to the copy an earlier file put on the page. */
const shared = (own) => ({
  name: 'shared-modules',
  setup(b) {
    const names = SHARED_ALL.filter((s) => s !== own);
    const filter = new RegExp(`^(${names.map((s) => s.replace(/[/@.-]/g, '\\$&')).join('|')})$`);
    b.onResolve({ filter }, (args) => ({ path: args.path, namespace: 'kit' }));
    b.onLoad({ filter: /.*/, namespace: 'kit' }, (args) => ({
      contents: `module.exports = globalThis.__leafbotKit[${JSON.stringify(args.path)}];`,
      loader: 'js',
    }));
  },
});

async function bundle(contents, plugins = []) {
  // Each library's own licence comments go at the end of its file.
  const out = await build({
    stdin: { contents, resolveDir: import.meta.dirname, loader: 'js' },
    bundle: true,
    write: false,
    format: 'iife',
    minify: true,
    target: 'es2020',
    jsx: 'automatic',
    legalComments: 'eof',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins,
    logLevel: 'silent',
  });
  return out.outputFiles[0].text;
}

const put = (entries) =>
  `const k = (globalThis.__leafbotKit = globalThis.__leafbotKit || {});\n${entries
    .map(
      ([name, mod], i) =>
        `import * as m${i} from ${JSON.stringify(mod)};\nk[${JSON.stringify(name)}] = m${i};`,
    )
    .join('\n')}`;

/** The kit's files by name; src/page-kit.ts says which module each brings and what it needs first. */
export async function buildPageKit() {
  // drei's Html makes a new React root when Fiber hands its events to another element after the first
  // render, and draws only into the first root, so its content never shows. Keyed on that element, by
  // its identity as it may change more than once, it starts over and draws into the new one.
  const others = DREI.filter((n) => n !== 'Html');
  const drei = `const k = (globalThis.__leafbotKit = globalThis.__leafbotKit || {});
import { createElement, forwardRef } from 'react';
import { useThree } from '@react-three/fiber';
import { Html as DreiHtml, ${others.join(', ')} } from '@react-three/drei';
const ids = new WeakMap();
let last = 0;
const idOf = (el) => {
  if (!el) return 0;
  if (!ids.has(el)) ids.set(el, ++last);
  return ids.get(el);
};
const Html = forwardRef((props, ref) =>
  createElement(DreiHtml, { ...props, ref, key: idOf(useThree((s) => s.events.connected)) }),
);
Html.displayName = 'Html';
k['@react-three/drei'] = { Html, ${others.join(', ')} };`;
  return {
    'react.js': await bundle(put(SHARED.map((s) => [s, s]))),
    'lucide.js': await bundle(put([['lucide-react', 'lucide-react']]), [shared()]),
    'recharts.js': await bundle(put([['recharts', 'recharts']]), [shared()]),
    'tailwind.js': readFileSync(require.resolve('@tailwindcss/browser'), 'utf8'),
    'three.js': await bundle(put([['three', 'three']])),
    'three-addons.js': await bundle(
      put(THREE_ADDONS.map((a) => [`three/addons/${a}`, `three/examples/jsm/${a}.js`])),
      [shared()],
    ),
    'r3f.js': await bundle(put([['@react-three/fiber', '@react-three/fiber']]), [
      shared('@react-three/fiber'),
    ]),
    'drei.js': await bundle(drei, [shared()]),
    'motion.js': await bundle(put([['motion/react', 'motion/react']]), [shared()]),
    'd3.js': await bundle(put([['d3', 'd3']])),
    'ui.js': await bundle(put([['leafbot/ui', './page-kit/ui.jsx']]), [shared()]),
    'editor.js': await bundle(put([['leafbot/editor', './page-kit/editor.jsx']]), [shared()]),
  };
}
