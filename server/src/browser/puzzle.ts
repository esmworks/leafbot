import type { Page } from 'playwright-core';

/**
 * Where the picture of a challenge is: the box a code is typed into, the control that is held
 * down, or the document that draws the puzzle. Only the box itself is pictured, so the bot reads a
 * small sharp image of the thing to answer rather than the whole page.
 */
const SHOT_AT = [
  'body > #captcha-container',
  '#captcha-container',
  '#px-captcha',
  'iframe[src*="captcha-delivery.com"]',
  'iframe[src*="_Incapsula_Resource"]',
  'iframe[src*="bframe"]',
  'iframe[src*="frame=challenge"]',
  '#sec-container',
];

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
    if (box.width > MAX_SIDE || box.height > MAX_SIDE) continue;
    const shot = await at
      .screenshot({ type: 'jpeg', quality: 80, timeout: 5_000, scale: 'css' })
      .catch(() => null);
    if (shot?.length) return shot;
  }
  return null;
}
