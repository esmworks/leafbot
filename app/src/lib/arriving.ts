import { OBJECT_AVATARS } from '@leafbot/shared';

/**
 * The bots that run in while a server opens, shared by the web app and the phone so that both show
 * the same scene: who runs, how large, and the steps of the run.
 */

/** The app's own colours, those of its icon: its round green bot stands in for the wordmark's "o". */
export const MASCOT_COLOR = '#56b47f';

/** How many run in at most: one row that still fits a narrow window. */
export const ARRIVING_COUNT = 9;

/** Colours that read well on the light and the dark page, one per bot. */
const COLORS = [
  '#2b8152',
  '#f97316',
  '#0ea5c6',
  '#4f5bd5',
  '#1f8a70',
  '#7c4dff',
  '#e91e7a',
  '#d4a017',
  '#e5484d',
  '#3b82f6',
  '#14b8a6',
  '#a855f7',
];

export interface Runner {
  id: string;
  avatar: string;
  color: string;
}

/** `count` different objects in different colours, picked at random. */
export function pickRunners(count = ARRIVING_COUNT, random: () => number = Math.random): Runner[] {
  const shuffle = <T>(list: readonly T[]) => {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  };
  // The round bot is the wordmark's own; it does not run in as well.
  const objects = shuffle(OBJECT_AVATARS.filter((id) => id !== 'circle'));
  const colors = shuffle(COLORS);
  return objects.slice(0, Math.min(count, objects.length)).map((id, i) => ({
    id,
    avatar: `object:${id}`,
    color: colors[i % colors.length]!,
  }));
}

/** How long one bot takes to run in, and how far apart they set off. */
export const RUN_MS = 950;
export const GAP_MS = 110;
/** How large a bot is drawn at most and at least; the space between them is a quarter of that. */
const MAX_SIZE = 96;
const MIN_SIZE = 40;
/** A bot smaller than this reads as a dot on a phone, so fewer run in instead. */
const MIN_READABLE = 56;

/** As large as the row lets them be across `width`, inside `padding` in all, up to `MAX_SIZE`. */
export function arrivingSize(count: number, width: number, padding = 64): number {
  if (count <= 0) return MAX_SIZE;
  // n bots and n - 1 gaps of a quarter bot.
  const fit = Math.floor((width - padding) / (count + (count - 1) / 4));
  return Math.max(MIN_SIZE, Math.min(MAX_SIZE, fit));
}

/** As many as fit across `width` while each stays large enough to read, at most `ARRIVING_COUNT`. */
export function arrivingCount(width: number, padding = 64): number {
  for (let n = ARRIVING_COUNT; n > 3; n--) if (arrivingSize(n, width, padding) >= MIN_READABLE) return n;
  return 3;
}
