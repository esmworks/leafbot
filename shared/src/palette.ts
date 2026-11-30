/**
 * A colour palette another program can drop into the desktop app's `themes` folder as `<id>.json`.
 * The desktop app validates each file with `parsePalette` before the page sees it, so the page
 * only ever gets names and `#rrggbb[aa]` strings, which are safe to put in a style attribute.
 */
export const PALETTE_COLORS = [
  'canvas',
  'frame',
  'sidebar',
  'surface',
  'text',
  'textMuted',
  'border',
  'accent',
  'accentForeground',
  'success',
  'warning',
  'danger',
] as const;

export type PaletteColor = (typeof PALETTE_COLORS)[number];

export interface Palette {
  /** The file's name without `.json`. */
  id: string;
  name: string;
  /** Which of the app's own light or dark colours the palette goes over. */
  appearance: 'light' | 'dark';
  colors: Record<PaletteColor, string>;
}

const ID = /^[a-z0-9-]+$/;
const HEX = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const NAME_MAX = 60;

export const isPaletteId = (id: string) => ID.test(id);

/** The palette in a file's text, or null when the id, the JSON or any of its parts is not valid. */
export function parsePalette(id: string, text: string): Palette | null {
  if (!isPaletteId(id)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const name = typeof o.name === 'string' ? o.name.trim() : '';
  if (!name || name.length > NAME_MAX) return null;
  if (o.appearance !== 'light' && o.appearance !== 'dark') return null;
  if (!o.colors || typeof o.colors !== 'object' || Array.isArray(o.colors)) return null;
  const given = o.colors as Record<string, unknown>;
  const colors = {} as Record<PaletteColor, string>;
  for (const key of PALETTE_COLORS) {
    const v = given[key];
    if (typeof v !== 'string' || !HEX.test(v)) return null;
    colors[key] = v;
  }
  return { id, name, appearance: o.appearance, colors };
}
