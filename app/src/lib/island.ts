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

/**
 * How a card is answered in the strip: a step is allowed or refused, every question is answered
 * there one at a time, and a sign-in opens the chat, which has the page to sign in on.
 */
export function islandCardKind(kind: 'tool' | 'question' | 'login'): 'tool' | 'question' | 'open' {
  return kind === 'login' ? 'open' : kind;
}

/**
 * Where answering question `step` of a card leads: the next one still open, after this one first,
 * or, with all of them answered, the answers to send.
 */
export function afterAnswer(
  answers: readonly string[],
  step: number,
  value: string,
): { answers: string[]; next: number | null } {
  const next = answers.map((x, i) => (i === step ? value : x));
  const open = next.map((x, i) => (x ? -1 : i)).filter((i) => i >= 0);
  return { answers: next, next: open.find((i) => i > step) ?? open[0] ?? null };
}

/** A card in the strip, which may come from any of the person's servers: its key names both. */
export function islandKey(serverId: string, approvalId: string): string {
  return `${serverId}:${approvalId}`;
}

/**
 * The servers the strip watches: this computer's own first when the desktop app runs one, then the
 * account's, without this computer's server a second time where the account lists it too, and
 * without those turned off.
 */
export function islandServers<S extends { id: string }>(
  here: { entry: S; hostId: string | null } | null,
  fromAccount: readonly S[],
  shown: (id: string) => boolean = () => true,
): S[] {
  const all = here ? [here.entry, ...fromAccount.filter((s) => s.id !== here.hostId)] : [...fromAccount];
  return all.filter((s) => shown(s.id));
}

/**
 * The cards in the order the strip shows them: those of the server open in the window first, as
 * that is where the person works, then the rest; within each, the one that waits longest first.
 */
export function orderIslandCards<C extends { serverId: string; createdAt: string }>(
  cards: readonly C[],
  active: string | null,
): C[] {
  return [...cards].sort(
    (a, b) =>
      Number(b.serverId === active) - Number(a.serverId === active) || a.createdAt.localeCompare(b.createdAt),
  );
}

/**
 * How long the strip waits before it tries a server again: a few seconds after a restart, then
 * longer, up to five minutes for a server that stays out of reach.
 */
export function islandRetryDelay(attempt: number): number {
  return Math.min(2000 * 2 ** attempt, 5 * 60_000);
}
