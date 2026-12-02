/**
 * Small conveniences of the message box that work on the text and the caret alone, so they can be
 * tested without the box: arrows typed as two characters, and `:name` for an emoji.
 */

/** Whether the caret sits inside a fenced block or an inline code span, where text stays as typed. */
export function inCode(text: string, caret: number): boolean {
  const before = text.slice(0, caret);
  const fences = before.match(/^ {0,3}(```|~~~)/gm);
  if (fences && fences.length % 2 === 1) return true;
  const line = before.slice(before.lastIndexOf('\n') + 1);
  return (line.match(/`/g) ?? []).length % 2 === 1;
}

const ARROWS: ReadonlyArray<{ typed: string; arrow: string }> = [
  { typed: '->', arrow: '→' },
  { typed: '<-', arrow: '←' },
  { typed: '=>', arrow: '⇒' },
];

/**
 * The text with the arrow just completed before the caret put in place of its two characters,
 * and where the caret goes; null when the last typed characters are no arrow or are in code.
 * `-->`, `<->` and `==>` are drawn by hand in plain text and stay as typed.
 */
export function arrowAt(text: string, caret: number): { text: string; caret: number } | null {
  const pair = text.slice(Math.max(0, caret - 2), caret);
  const hit = ARROWS.find((a) => a.typed === pair);
  if (!hit) return null;
  const start = caret - 2;
  if (/[-<=>]$/.test(text.slice(0, start))) return null;
  if (inCode(text, start)) return null;
  return { text: text.slice(0, start) + hit.arrow + text.slice(caret), caret: start + 1 };
}

/** The `:name` being typed at the caret: where it starts and what follows the colon. */
export function emojiQuery(text: string, caret: number): { start: number; query: string } | null {
  const m = /(?:^|[\s(])(:[\p{L}\p{N}_+-]{2,})$/u.exec(text.slice(0, caret));
  if (!m) return null;
  const start = caret - m[1]!.length;
  if (inCode(text, start)) return null;
  return { start, query: m[1]!.slice(1).replace(/_+/g, ' ') };
}

/** The text with the `:name` before the caret replaced by the emoji, and the caret after it. */
export function pickEmoji(
  text: string,
  caret: number,
  emoji: string,
): { text: string; caret: number } | null {
  const q = emojiQuery(text, caret);
  if (!q) return null;
  return { text: text.slice(0, q.start) + emoji + text.slice(caret), caret: q.start + emoji.length };
}
