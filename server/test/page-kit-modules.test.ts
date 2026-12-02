import { describe, expect, it } from 'vitest';
import { translator } from '../src/i18n';
import { DREI, KIT_MODULES, THREE_ADDONS, kitName } from '../src/page-kit-modules';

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
});
