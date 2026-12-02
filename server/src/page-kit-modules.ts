/*
 * The modules a bot's `.jsx` page may import, read by the kit's builder (page-kit.mjs, run by plain Node, so
 * this file imports nothing) and by the server that serves the pages (page-kit.ts).
 */

/**
 * three.js add-ons a page may import, as `three/addons/<path>` (or `three/examples/jsm/<path>.js`). Only
 * those that work in the page's sandbox, which fetches nothing: loaders of files and anything decoding in
 * a worker are left out.
 */
export const THREE_ADDONS = [
  'controls/OrbitControls',
  'controls/TrackballControls',
  'environments/RoomEnvironment',
  'geometries/RoundedBoxGeometry',
  'geometries/ConvexGeometry',
  'math/ImprovedNoise',
  'math/SimplexNoise',
  'objects/Sky',
  'postprocessing/EffectComposer',
  'postprocessing/RenderPass',
  'postprocessing/UnrealBloomPass',
  'postprocessing/OutputPass',
  'renderers/CSS2DRenderer',
  'utils/BufferGeometryUtils',
] as const;

/** drei's helpers a page may import: those that draw from what the page has, with nothing to fetch. */
export const DREI = [
  'OrbitControls',
  'PerspectiveCamera',
  'OrthographicCamera',
  'RoundedBox',
  'Center',
  'Float',
  'Grid',
  'Html',
  'ContactShadows',
  'Sky',
  'Stars',
  'Edges',
  'Line',
  'Billboard',
  'Bounds',
  'MeshDistortMaterial',
  'MeshWobbleMaterial',
  'useHelper',
] as const;

/** What `leafbot/ui` gives a page (page-kit/ui.jsx), as the bot's guidance names it. */
export const UI = [
  'cx',
  'formatNumber',
  'formatMoney',
  'formatPercent',
  'formatDate',
  'formatRelative',
  'AppShell',
  'NavList',
  'Page',
  'Card',
  'Stat',
  'Grid',
  'Button',
  'IconButton',
  'Field',
  'Input',
  'Textarea',
  'Select',
  'Checkbox',
  'Switch',
  'Badge',
  'Tabs',
  'Table',
  'EmptyState',
  'Spinner',
  'Loading',
  'Dialog',
  'confirm',
  'toast',
  'useShortcut',
] as const;

/** What `leafbot/editor` gives a page (page-kit/editor.jsx). */
export const EDITOR = ['Editor', 'plainText'] as const;

/** The modules a `.jsx` page may import, by the name the kit keeps each under, and the kit file that brings it. */
export const KIT_MODULES: Record<string, string> = {
  react: 'react.js',
  'react/jsx-runtime': 'react.js',
  'react-dom': 'react.js',
  'react-dom/client': 'react.js',
  'lucide-react': 'lucide.js',
  recharts: 'recharts.js',
  three: 'three.js',
  ...Object.fromEntries(THREE_ADDONS.map((a) => [`three/addons/${a}`, 'three-addons.js'])),
  '@react-three/fiber': 'r3f.js',
  '@react-three/drei': 'drei.js',
  'motion/react': 'motion.js',
  d3: 'd3.js',
  'leafbot/ui': 'ui.js',
  'leafbot/editor': 'editor.js',
};

/** The kit files a file needs on the page before it, in the order they load. */
export const KIT_NEEDS: Record<string, readonly string[]> = {
  'three-addons.js': ['three.js'],
  'r3f.js': ['three.js'],
  'drei.js': ['three.js', 'r3f.js'],
};

/**
 * The name the kit keeps a module under, from the way a page writes it: three's add-ons under
 * `three/addons/<path>` with or without `.js`, or as `three/examples/jsm/…`; Motion as `motion/react`,
 * `motion` or `framer-motion`. The page's own `require` runs this same function, written into the page as
 * text, so it uses nothing from outside itself.
 */
export function kitName(spec: string): string {
  const addon = /^three\/(?:addons|examples\/jsm)\/(.+?)(?:\.js)?$/.exec(spec);
  if (addon) return `three/addons/${addon[1]}`;
  if (spec === 'motion' || spec === 'framer-motion') return 'motion/react';
  return spec;
}
