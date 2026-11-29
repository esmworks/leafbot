/**
 * The shapes of the desktop app's strip at the top of the screen (`features/Island.tsx`): small
 * while something waits, a little taller while a card that just arrived is shown, and open to
 * answer one. These are the parts that need no window, so they can be tested.
 */

export type IslandMode = 'compact' | 'peek' | 'open' | 'sent';

export interface IslandShape {
  /** The menu bar's height, which the small shape matches so it sits in it. */
  bar: number;
  /** Whether the middle of the bar is the camera notch, which the small shape keeps clear. */
  notch: boolean;
}

/** The notch's width, with a little room on each side. */
const NOTCH_WIDTH = 204;
/** Room on each side of the notch for the faces and the count. */
const WING = 54;

/** The shape the desktop shell measured, from the page's address; a sane one when it says none. */
export function islandShapeOf(search: string): IslandShape {
  const params = new URLSearchParams(search);
  const bar = Number(params.get('bar'));
  return {
    bar: Number.isFinite(bar) && bar >= 20 && bar <= 60 ? bar : 32,
    notch: params.get('notch') === '1',
  };
}

/** The shape's size and the round of its lower corners; no height means as tall as the card. */
export function islandLayout(
  mode: IslandMode,
  shape: IslandShape,
): { width: number; height: number | null; radius: number } {
  const small = shape.notch ? NOTCH_WIDTH + 2 * WING : 216;
  switch (mode) {
    case 'compact':
    case 'sent':
      return { width: small, height: shape.bar, radius: Math.round(Math.min(shape.bar / 2, 16)) };
    case 'peek':
      return { width: Math.max(small, 400), height: shape.bar + 38, radius: 22 };
    case 'open':
      return { width: 520, height: null, radius: 28 };
  }
}

/** The cards in `ids` that were not there before; none on the first look, when all are already there. */
export function newArrivals(before: ReadonlySet<string> | null, ids: string[]): string[] {
  if (!before) return [];
  return ids.filter((id) => !before.has(id));
}

/** Whether this page is the strip, as the desktop shell opens it. */
export function isIslandView(search = typeof location === 'undefined' ? '' : location.search): boolean {
  return new URLSearchParams(search).get('island') === '1';
}
