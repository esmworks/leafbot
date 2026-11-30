import { parsePalette, type Palette } from '@leafbot/shared/palette';

/**
 * The style variables a palette sets, by the palette colour each takes. The variables are the ones
 * the stylesheet already draws everything with, so a palette needs no styles of its own:
 * - `canvas` is the page behind everything, `surface` the cards and menus laid on it;
 * - `frame` is the quieter fill of inputs, chips and hovered rows;
 * - `accent` is the main button and the focus ring, `accentForeground` the text on it;
 * - `success` and `warning` have no variable of their own in the stylesheet yet; they are set
 *   as `--success` and `--warning` for what draws them.
 */
const MAP: Record<string, (keyof Palette['colors'])[]> = {
  '--background': ['canvas'],
  '--card': ['surface'],
  '--popover': ['surface'],
  '--sidebar': ['sidebar'],
  '--bubble': ['sidebar'],
  '--muted': ['frame'],
  '--secondary': ['frame'],
  '--accent': ['frame'],
  '--foreground': ['text'],
  '--card-foreground': ['text'],
  '--popover-foreground': ['text'],
  '--secondary-foreground': ['text'],
  '--accent-foreground': ['text'],
  '--muted-foreground': ['textMuted'],
  '--border': ['border'],
  '--input': ['border'],
  '--primary': ['accent'],
  '--ring': ['accent'],
  '--primary-foreground': ['accentForeground'],
  '--success': ['success'],
  '--warning': ['warning'],
  '--destructive': ['danger'],
};

export const PALETTE_VARIABLES = Object.keys(MAP);

/** The variable values a palette sets on the page's root. */
export function paletteVariables(p: Palette): Record<string, string> {
  return Object.fromEntries(Object.entries(MAP).map(([name, [color]]) => [name, p.colors[color!]]));
}

/**
 * The palettes in what the desktop app sent. The app has checked them already; checking again
 * keeps a page that gets something else from putting it in a style.
 */
export function palettesFrom(raw: unknown): Palette[] {
  if (!Array.isArray(raw)) return [];
  const out: Palette[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || typeof (item as { id?: unknown }).id !== 'string') continue;
    const p = parsePalette((item as { id: string }).id, JSON.stringify(item));
    if (p) out.push(p);
  }
  return out;
}
