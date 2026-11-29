import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The strip at the top of the screen: a black shape that hangs from the top edge of the main
 * display, over the menu bar, and shows what the bots wait on the person for, so a question is
 * seen and answered without switching to the app. The window under it is transparent and lets
 * clicks through wherever the shape is not. These are the parts that need no Electron.
 */

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Room for the shape at its largest, with its shadow; the shape itself is drawn by the page. */
export const ISLAND_SIZE = { width: 600, height: 480 };

/** Centred across the top edge of the display, over the menu bar, never wider or taller than it. */
export function islandBounds(display: { bounds: Rect }, size = ISLAND_SIZE): Rect {
  const { bounds } = display;
  const width = Math.min(size.width, bounds.width);
  const height = Math.min(size.height, bounds.height);
  return { x: bounds.x + Math.round((bounds.width - width) / 2), y: bounds.y, width, height };
}

/** The menu bar's height used when the display shows none (hidden, or a full-screen app). */
const DEFAULT_BAR = 32;

/**
 * Taller than this, the menu bar is the one of a display with a camera notch: a Mac without one
 * has a bar of about 24 points, one with a notch about 37. No API says so; the height is the sign.
 */
const NOTCH_BAR = 32;

export interface IslandShape {
  /** The height of the menu bar, which the small shape matches so it sits in it. */
  bar: number;
  /** Whether the middle of the bar is the camera notch, which the shape keeps clear. */
  notch: boolean;
}

/** What the page needs of the display to draw the shape around the menu bar. */
export function islandShape(display: { bounds: Rect; workArea: Rect }): IslandShape {
  const top = display.workArea.y - display.bounds.y;
  // A Dock at the top, or no menu bar at all, leaves no sign of the bar's height.
  const bar = top > 0 && top < 60 ? top : DEFAULT_BAR;
  return { bar, notch: top > NOTCH_BAR && top < 60 };
}

/** The page URL of the strip on the server at `origin`. */
export function islandUrl(origin: string, shape: IslandShape): string {
  const url = new URL(origin);
  url.searchParams.set('island', '1');
  url.searchParams.set('bar', String(Math.round(shape.bar)));
  if (shape.notch) url.searchParams.set('notch', '1');
  return url.toString();
}

const SETTING_FILE = 'island.json';

/** Whether the person keeps the strip; on until they turn it off. */
export function readIslandOn(dir: string): boolean {
  try {
    return (JSON.parse(readFileSync(join(dir, SETTING_FILE), 'utf8')) as { on?: unknown }).on !== false;
  } catch {
    return true;
  }
}

export function writeIslandOn(dir: string, on: boolean) {
  writeFileSync(join(dir, SETTING_FILE), JSON.stringify({ on }));
}
