import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { translator } from '../src/i18n';
import { jsxPage } from '../src/page-kit';
import { DREI, EDITOR, KIT_MODULES, THREE_ADDONS, UI, kitName } from '../src/page-kit-modules';

/**
 * Runs a `.jsx` page's own script against a kit of stand-ins, and returns what the page put on
 * `globalThis.got` and what it wrote in place of itself when it could not start.
 */
async function runPage(
  source: string,
): Promise<{ got: unknown; shown: string; rendered: boolean; ui: unknown }> {
  const html = await jsxPage(source, translator('en'), 'en');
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
      'leafbot/ui': { Button: 'Button-stand-in' },
    },
  };
  ctx.globalThis = ctx;
  runInNewContext(script, ctx);
  return { got: ctx.got, shown: root.innerHTML, rendered, ui: ctx.__leafbotUi };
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

  it('botun yönergesi kitteki her drei yardımcısını, three eklentisini, hazır parçayı, düzenleyiciyi ve tablo yöntemlerini adıyla söyler', () => {
    for (const locale of ['tr', 'en'] as const) {
      const text = translator(locale)('tool.show_page');
      for (const name of [
        ...DREI,
        ...THREE_ADDONS,
        ...UI,
        ...EDITOR,
        'leafbot/editor',
        'data.define',
        'data.query',
      ])
        expect(text, `${locale}: ${name}`).toContain(name);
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

  it('sayfa leafbot/ui’yi kitten alır ve parçaların sözcükleriyle dilini sayfaya verir', async () => {
    const page = await runPage(
      `import { Button } from 'leafbot/ui';\nglobalThis.got = Button;\nexport default () => null;`,
    );
    expect(page.got).toBe('Button-stand-in');
    expect(page.ui).toMatchObject({
      locale: 'en-US',
      text: { cancel: 'Cancel', empty: 'Nothing here yet.', 'editor.h1': 'Heading 1' },
    });
  }, 60_000);
});

describe('leafbot/ui', () => {
  // Loaded by names the type checker does not follow: the parts are plain JSX for the page kit, and the
  // server has no React types.
  const load = async <M>(file: string) => (await import(/* @vite-ignore */ file)) as M;
  const parts = () => load<Record<string, unknown>>('../page-kit/ui.jsx');

  it('verdiği parçalar botun yönergesinde adı geçenlerle aynıdır', async () => {
    expect(Object.keys(await parts()).sort()).toEqual([...UI].sort());
  });

  it('tablo sayıları kişinin dilinde biçimler, sağa yaslar; boş tablo sayfanın sözcüğünü gösterir', async () => {
    const { Table } = (await parts()) as { Table: unknown };
    const { createElement } = await load<{ createElement: (type: unknown, props: object) => unknown }>(
      'react',
    );
    const { renderToStaticMarkup } = await load<{ renderToStaticMarkup: (el: unknown) => string }>(
      'react-dom/server',
    );
    (globalThis as { __leafbotUi?: unknown }).__leafbotUi = {
      locale: 'tr-TR',
      text: { empty: 'Henüz bir şey yok.' },
    };
    try {
      const columns = [
        { key: 'name', label: 'Ad' },
        { key: 'amount', label: 'Tutar', type: 'money' },
        { key: 'day', label: 'Gün', type: 'date' },
      ];
      const html = renderToStaticMarkup(
        createElement(Table, {
          columns,
          rows: [{ id: 1, name: 'Kira', amount: 12500.5, day: '2026-12-01' }],
        }),
      );
      expect(html).toContain('₺12.500,50');
      expect(html).toContain('1 Ara 2026');
      expect(html).toMatch(/<td class="[^"]*text-right[^"]*tabular-nums[^"]*">₺12\.500,50/);
      expect(html).toMatch(/<td class="[^"]*text-left[^"]*">Kira/);
      expect(renderToStaticMarkup(createElement(Table, { columns, rows: [] }))).toContain(
        'Henüz bir şey yok.',
      );
    } finally {
      delete (globalThis as { __leafbotUi?: unknown }).__leafbotUi;
    }
  });
});

describe('leafbot/editor', () => {
  it('verdiği adlar botun yönergesindekilerle aynıdır; plainText belgeyi tek satır sözcüğe çevirir', async () => {
    // Loaded by a name the type checker does not follow, as leafbot/ui is above.
    const file = '../page-kit/editor.jsx';
    const mod = (await import(/* @vite-ignore */ file)) as Record<string, unknown> & {
      plainText: (md: string, max?: number) => string;
    };
    expect(Object.keys(mod).sort()).toEqual([...EDITOR].sort());
    expect(mod.plainText('# Başlık\n\n- [ ] *iş* ve [site](https://a.b)\n\n```\nkod\n```')).toBe(
      'Başlık iş ve site',
    );
    expect(mod.plainText('uzun bir cümle', 6)).toBe('uzun…');
  });
});
