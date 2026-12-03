import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseLook, readLook, sameLook, writeLook } from './look';

describe('parseLook', () => {
  it('keeps a dark look with a tone and palette colours', () => {
    const look = {
      dark: true,
      tone: 'slate',
      vars: { '--background': 'oklch(0.2 0 0)', '--brand': '#4ade80' },
    };
    expect(parseLook(look)).toEqual(look);
  });

  it('keeps a light look with no tone and no palette', () => {
    expect(parseLook({ dark: false, tone: null, vars: {} })).toEqual({ dark: false, tone: null, vars: {} });
  });

  it('refuses what could leave a style property or is not a look', () => {
    expect(parseLook(null)).toBeNull();
    expect(parseLook({ dark: 'yes', tone: null, vars: {} })).toBeNull();
    expect(parseLook({ dark: true, tone: 'Slate!', vars: {} })).toBeNull();
    expect(parseLook({ dark: true, tone: null, vars: [] })).toBeNull();
    expect(parseLook({ dark: true, tone: null, vars: { color: 'red' } })).toBeNull();
    expect(parseLook({ dark: true, tone: null, vars: { '--a': 'red; background: url(x)' } })).toBeNull();
    expect(parseLook({ dark: true, tone: null, vars: { '--a': 3 } })).toBeNull();
    const many = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`--v${i}`, 'red']));
    expect(parseLook({ dark: true, tone: null, vars: many })).toBeNull();
  });
});

describe('readLook and writeLook', () => {
  it('keep the look across a start, and read nothing from a missing or broken file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'leafbot-look-'));
    try {
      expect(readLook(dir)).toBeNull();
      const look = { dark: true, tone: null, vars: {} };
      writeLook(dir, look);
      expect(sameLook(readLook(dir), look)).toBe(true);
      writeFileSync(join(dir, 'look.json'), '{not json');
      expect(readLook(dir)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
