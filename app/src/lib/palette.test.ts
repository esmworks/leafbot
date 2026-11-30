import { describe, expect, it } from 'vitest';
import { PALETTE_COLORS, type Palette } from '@leafbot/shared/palette';
import { PALETTE_VARIABLES, paletteVariables, palettesFrom } from './palette';

const colors = Object.fromEntries(
  PALETTE_COLORS.map((k, i) => [k, `#0000${i.toString(16).padStart(2, '0')}`]),
);
const palette: Palette = { id: 'dusk', name: 'Dusk', appearance: 'dark', colors } as Palette;

describe('paletteVariables', () => {
  it('sets each variable from its colour', () => {
    const v = paletteVariables(palette);
    expect(v['--background']).toBe(colors.canvas);
    expect(v['--card']).toBe(colors.surface);
    expect(v['--sidebar']).toBe(colors.sidebar);
    expect(v['--foreground']).toBe(colors.text);
    expect(v['--muted-foreground']).toBe(colors.textMuted);
    expect(v['--border']).toBe(colors.border);
    expect(v['--primary']).toBe(colors.accent);
    expect(v['--primary-foreground']).toBe(colors.accentForeground);
    expect(v['--destructive']).toBe(colors.danger);
    expect(v['--success']).toBe(colors.success);
    expect(v['--warning']).toBe(colors.warning);
  });

  it('uses every colour of the palette at least once', () => {
    const used = new Set(Object.values(paletteVariables(palette)));
    for (const c of PALETTE_COLORS) expect(used.has(colors[c]!)).toBe(true);
  });

  it('lists the variables it sets, so they can be cleared again', () => {
    expect(PALETTE_VARIABLES.sort()).toEqual(Object.keys(paletteVariables(palette)).sort());
  });
});

describe('palettesFrom', () => {
  it('keeps the valid palettes and drops anything else the shell might send', () => {
    const bad = { ...palette, colors: { ...colors, text: 'red; x' } };
    expect(palettesFrom([palette, bad, null, 3, { name: 'x' }])).toEqual([palette]);
    expect(palettesFrom('nope')).toEqual([]);
  });
});
