import type { Page } from 'playwright-core';
import { PUZZLE_AT } from './vendors';

/**
 * Where the picture of a challenge is: the box a code is typed into, the control that is held
 * down, or the document that draws the puzzle. Only the box itself is pictured, so the bot reads a
 * small sharp image of the thing to answer rather than the whole page. The vendored boxes are named
 * in `vendors.ts`, so a vendor's markup is written once.
 */
const SHOT_AT = PUZZLE_AT;

/** The largest a pictured box may be, in points, before it is more page than puzzle. */
const MAX_SIDE = 900;

/**
 * A picture of the challenge in front of the bot, as a JPEG, or null when no box is found or the
 * box is too large to be the puzzle itself. Read by the bot with its own eyes: no solver service
 * sees the page.
 */
export async function puzzleShot(page: Page): Promise<Buffer | null> {
  for (const selector of SHOT_AT) {
    const at = page.locator(selector).first();
    if ((await at.count().catch(() => 0)) === 0) continue;
    const box = await at.boundingBox().catch(() => null);
    if (!box || box.width < 40 || box.height < 20) continue;
    if (box.width <= MAX_SIDE && box.height <= MAX_SIDE) {
      const shot = await at
        .screenshot({ type: 'jpeg', quality: 80, timeout: 5_000, scale: 'css' })
        .catch(() => null);
      if (shot?.length) return shot;
      continue;
    }
    // A box as wide as the page that holds the puzzle: the picture is of what is drawn inside it.
    // It is brought on to the screen first, since the cut is made in the screen's own points.
    await at.scrollIntoViewIfNeeded?.({ timeout: 2_000 })?.catch?.(() => {});
    const clip = (await at.evaluate(CONTENT_BOX, MAX_SIDE).catch(() => null)) as Clip | null;
    if (!clip) continue;
    const shot = await page
      .screenshot({ type: 'jpeg', quality: 80, timeout: 5_000, scale: 'css', clip })
      .catch(() => null);
    if (shot?.length) return shot;
  }
  return null;
}

interface Clip {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The few page types the measuring below uses; the server is built without the DOM's own. */
interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}
interface PageNode {
  nodeType: number;
  textContent: string | null;
  matches(selector: string): boolean;
  getBoundingClientRect(): Rect;
}
interface PageWindow {
  innerWidth: number;
  innerHeight: number;
  document: {
    createTreeWalker(root: unknown, show: number): { nextNode(): PageNode | null };
    createRange(): { selectNodeContents(node: unknown): void; getBoundingClientRect(): Rect };
  };
}

/**
 * The part of a box that holds what is drawn in it, in the screen's points: its text, pictures and
 * controls, not the wrappers that stretch across the page. Null when it is empty, off the screen,
 * or still larger than a puzzle. Runs in the page, so it names nothing outside itself.
 */
const CONTENT_BOX = (element: unknown, max: number): Clip | null => {
  const box = element as PageNode;
  const win = globalThis as unknown as PageWindow;
  const outer = box.getBoundingClientRect();
  // No function is named inside: a build that keeps names would wrap it in a helper the page lacks.
  const rects: Rect[] = [];
  const drawn = 'img, canvas, svg, video, iframe, input, button, select, textarea';
  // Elements and text (NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT); a text node is type 3.
  const walker = win.document.createTreeWalker(box, 1 | 4);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === 3) {
      if (!node.textContent?.trim()) continue;
      const range = win.document.createRange();
      range.selectNodeContents(node);
      rects.push(range.getBoundingClientRect());
    } else if (node.matches(drawn)) rects.push(node.getBoundingClientRect());
  }
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const rect of rects) {
    if (rect.width <= 0 || rect.height <= 0) continue;
    left = Math.min(left, rect.left);
    top = Math.min(top, rect.top);
    right = Math.max(right, rect.right);
    bottom = Math.max(bottom, rect.bottom);
  }
  if (!Number.isFinite(left)) return null;
  // A margin around it, kept inside the box and the screen.
  const pad = 8;
  const x = Math.max(outer.left, left - pad, 0);
  const y = Math.max(outer.top, top - pad, 0);
  const width = Math.min(outer.right, right + pad, win.innerWidth) - x;
  const height = Math.min(outer.bottom, bottom + pad, win.innerHeight) - y;
  if (width < 40 || height < 20 || width > max || height > max) return null;
  return { x, y, width, height };
};
