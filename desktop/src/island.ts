import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The strip at the top of the screen: a black shape that hangs from the top edge of the main
 * display, over the menu bar, and shows what the bots wait on the person for, so a question is
 * seen and answered without switching to the app, and, while nothing waits, which bots are at work.
 * The window under it is transparent and lets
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

/**
 * The id the strip gives this computer's own server among the account's, as the page of the
 * account's servers does; no account server has it.
 */
export const THIS_COMPUTER = 'this-computer';

/** The strip's page at `page`: the page of the account's servers, with the shape of the bar. */
export function islandUrl(page: string, shape: IslandShape): string {
  const url = new URL(page);
  url.searchParams.set('island', '1');
  url.searchParams.set('bar', String(Math.round(shape.bar)));
  if (shape.notch) url.searchParams.set('notch', '1');
  return url.toString();
}

const SETTING_FILE = 'island.json';

/** The THIS_COMPUTER id stands for this computer's own server in `servers` too. */
export interface IslandSetting {
  /** Whether the person keeps the strip; on until they turn it off. */
  on: boolean;
  /** The servers the person chose to show or not, by id. */
  servers: Record<string, boolean>;
  /** Whether a server not chosen yet shows: one added later, or any before a choice was made. */
  newServers: boolean;
}

const DEFAULT_SETTING: IslandSetting = { on: true, servers: {}, newServers: true };

export function readIsland(dir: string): IslandSetting {
  try {
    const raw = JSON.parse(readFileSync(join(dir, SETTING_FILE), 'utf8')) as Partial<
      Record<keyof IslandSetting, unknown>
    >;
    const servers: Record<string, boolean> = {};
    if (raw.servers && typeof raw.servers === 'object')
      for (const [id, shown] of Object.entries(raw.servers))
        if (typeof shown === 'boolean') servers[id] = shown;
    return { on: raw.on !== false, servers, newServers: raw.newServers !== false };
  } catch {
    return { ...DEFAULT_SETTING, servers: {} };
  }
}

export function writeIsland(dir: string, setting: IslandSetting) {
  writeFileSync(join(dir, SETTING_FILE), JSON.stringify(setting));
}

/** Whether the strip shows a server's cards: as the person chose, or as for servers added later. */
export function islandServerShown(setting: IslandSetting, serverId: string): boolean {
  return Object.hasOwn(setting.servers, serverId) ? setting.servers[serverId] === true : setting.newServers;
}

/** Whether the person keeps the strip; on until they turn it off. */
export function readIslandOn(dir: string): boolean {
  return readIsland(dir).on;
}

export function writeIslandOn(dir: string, on: boolean) {
  writeIsland(dir, { ...readIsland(dir), on });
}
