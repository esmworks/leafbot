import { readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/** playwright-core as the server has it, for the scripts that drive a real browser. */
export { chromium } from '../server/node_modules/playwright-core/index.mjs';

const CACHE =
  process.env.PLAYWRIGHT_BROWSERS_PATH ||
  (process.env.HOME ? join(process.env.HOME, 'Library', 'Caches', 'ms-playwright') : '');

/**
 * A Chromium to launch: the headless shell the Playwright cache holds. The version playwright-core
 * names may not be the one installed here, and the check only needs a page. Never a binary inside
 * an `.app` bundle: on a Mac that shows a Dock icon even headless, over the person's work.
 */
export function chromiumExecutable() {
  if (!CACHE || !existsSync(CACHE)) return undefined;
  const names = readdirSync(CACHE).sort().reverse();
  const shell = /^chromium_headless_shell-\d+$/;
  for (const name of names.filter((one) => shell.test(one))) {
    for (const suffix of [
      'chrome-mac-arm64/chrome-headless-shell-mac-arm64/chrome-headless-shell',
      'chrome-mac-x64/chrome-headless-shell-mac-x64/chrome-headless-shell',
      'chrome-headless-shell-mac-arm64/chrome-headless-shell',
      'chrome-headless-shell-mac-x64/chrome-headless-shell',
      'chrome-linux/headless_shell',
      'chrome-headless-shell-linux64/chrome-headless-shell',
      'chrome-win/headless_shell.exe',
      'chrome-headless-shell-win64/chrome-headless-shell.exe',
    ]) {
      const path = join(CACHE, name, suffix);
      if (existsSync(path)) return path;
    }
  }
  return undefined;
}
