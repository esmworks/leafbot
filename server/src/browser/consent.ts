import { CONSENT_SCRIPT, CONSENT_STOP, mayRefuse } from '@leafbot/shared/browser-consent';
import type { Page } from 'playwright-core';

/**
 * The bot's page refuses a cookie box over it (see the shared script for what counts as one). Run
 * when a document has been read into the page, and left alone on a page that is not http(s).
 *
 * The script is its own guard: it sets a flag on the document and a new document has a fresh
 * global, so a document is never handled twice and no bookkeeping is needed here.
 */
export async function refuseBanner(page: Page): Promise<void> {
  if (page.isClosed() || !mayRefuse(page.url())) return;
  await page.evaluate(CONSENT_SCRIPT).catch(() => undefined);
}

/** Stops the script of the page's current document: a person who took the browser keeps its box. */
export function stopBanner(page: Page): void {
  if (page.isClosed()) return;
  void page.evaluate(CONSENT_STOP).catch(() => undefined);
}
