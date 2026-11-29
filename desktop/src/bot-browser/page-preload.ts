/**
 * Runs before each page of a bot's browser, in the page's own world, and changes only what makes
 * the app's window unlike a Chrome window or would reach past the page:
 *
 * - `window.print()` does nothing. The page runs inside the app on the person's computer, and a
 *   page that prints would put the system's print dialog in front of them for a window they never
 *   see.
 *
 * The replaced function is a Proxy of the original, so it still reads as native code.
 */
import { contextBridge } from 'electron';

contextBridge.executeInMainWorld({
  func: () => {
    const print = window.print;
    const quiet = new Proxy(print, { apply: () => undefined });
    Object.defineProperty(window, 'print', {
      value: quiet,
      writable: true,
      configurable: true,
      enumerable: true,
    });
  },
});
