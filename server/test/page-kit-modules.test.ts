import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { translator } from '../src/i18n';
import { jsxPage } from '../src/page-kit';
import { DREI, KIT_MODULES, THREE_ADDONS, kitName } from '../src/page-kit-modules';

/**
 * Runs a `.jsx` page's own script against a kit of stand-ins, and returns what the page put on
 * `globalThis.got` and what it wrote in place of itself when it could not start.
 */
async function runPage(source: string): Promise<{ got: unknown; shown: string; rendered: boolean }> {
  const html = await jsxPage(source, translator('en'));
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map((m) => m[1]!)
    .find((s) => s.includes('const kit='));
  if (!script) throw new Error('no page script');
  const root = { innerHTML: '' };
  let rendered = false;
  class Component {}
  const ctx: Record<string, unknown> = {
    window: { leafbot: {} },
    document: { getElementById: () => root },
    __leafbotKit: {
      react: {
        Component,
        createElement: () => null,
        useState: () => [],
        useEffect: () => {},
        useCallback: (f: unknown) => f,
      },
      'react-dom/client': { createRoot: () => ({ render: () => (rendered = true) }) },
      'motion/react': { motion: 'motion-stand-in' },
      '@react-three/drei': Object.fromEntries(DREI.map((n) => [n, `${n}-stand-in`])),
    },
  };
  ctx.globalThis = ctx;
  runInNewContext(script, ctx);
  return { got: ctx.got, shown: root.innerHTML, rendered };
}

describe('page kit modules', () => {
  it('kitName, sayfaya metin olarak yazıldığında da aynı adları verir', () => {
    // The page's require runs the function from its text, away from this module.
    const name = new Function(`return (${String(kitName)});`)() as (spec: string) => string;
    for (const [spec, want] of [
      ['three/examples/jsm/controls/OrbitControls.js', 'three/addons/controls/OrbitControls'],
      ['three/addons/controls/OrbitControls.js', 'three/addons/controls/OrbitControls'],
      ['three/addons/math/SimplexNoise', 'three/addons/math/SimplexNoise'],
      ['framer-motion', 'motion/react'],
      ['motion', 'motion/react'],
      ['three', 'three'],
      ['@react-three/drei', '@react-three/drei'],
    ] as const) {
      expect(name(spec)).toBe(want);
      expect(kitName(spec)).toBe(want);
      expect(KIT_MODULES[want]).toBeTruthy();
    }
  });

  it('botun yönergesi kitteki her drei yardımcısını ve three eklentisini adıyla söyler', () => {
    for (const locale of ['tr', 'en'] as const) {
      const text = translator(locale)('tool.show_page');
      for (const name of [...DREI, ...THREE_ADDONS]) expect(text, `${locale}: ${name}`).toContain(name);
    }
  });

  it('sayfanın require’ı farklı yazılan adları kitteki kopyaya bağlar', async () => {
    const page = await runPage(
      `import { motion } from 'framer-motion';\nimport { OrbitControls } from '@react-three/drei';\nglobalThis.got = [motion, OrbitControls];\nexport default () => null;`,
    );
    expect(page.got).toEqual(['motion-stand-in', 'OrbitControls-stand-in']);
    expect(page.rendered).toBe(true);
  }, 60_000);

  it('kitte olmayan bir drei yardımcısı sayfayı olanları sayarak durdurur', async () => {
    const page = await runPage(
      `import { Environment } from '@react-three/drei';\nglobalThis.got = Environment;\nexport default () => null;`,
    );
    expect(page.rendered).toBe(false);
    expect(page.shown).toContain('This page could not start.');
    expect(page.shown).toContain('has no Environment on this page');
    expect(page.shown).toContain('OrbitControls');
  }, 60_000);
});
