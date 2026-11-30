import { randomBytes } from 'node:crypto';
import { keyedFrameUrl } from '@leafbot/shared';

/**
 * The frame routes a key may open: a bot's page, a saved app's page and an MCP app's view. Each
 * serves its document sandboxed with an opaque origin, so what runs in it never holds the key's
 * sign-in; the key only lets the frame's own document load.
 */
export const FRAME_ROUTES: ReadonlySet<string> = new Set([
  '/api/bots/:id/library/page',
  '/api/page-apps/:id/page',
  '/api/apps/:id/frame',
]);

/** Long enough for the page to set the frame's address, short enough that a key left over is useless. */
const KEY_MS = 60_000;
/** Keys waiting at once; the oldest go first, as a page asks for a few at a time. */
const MAX_KEYS = 200;

/**
 * An address as the browser sends it: its parser escapes some characters an encoded path keeps
 * (`'` in a query becomes `%27`), so both sides are read the same way before they are compared.
 */
function asSent(url: string): string {
  const u = new URL(url, 'http://frame.invalid');
  return u.pathname + u.search;
}

interface Entry {
  /** Who asked; read again when the key is used, so someone removed in between gets nothing. */
  userId: string;
  /** The whole address the key opens: the path it was asked for, with the key on the end. */
  url: string;
  expires: number;
}

/**
 * Keys for the desktop app's page to load a frame from this computer's server. The page reaches the
 * server through the tunnel, and a frame cannot: it is a document the browser loads by its address.
 * A key, asked for over the local way in, opens exactly one address once, from loopback, as the
 * person who asked, for a minute.
 */
export class FrameKeys {
  private keys = new Map<string, Entry>();

  constructor(private now: () => number = Date.now) {}

  issue(userId: string, path: string): string {
    this.sweep();
    while (this.keys.size >= MAX_KEYS) this.keys.delete(this.keys.keys().next().value!);
    const key = randomBytes(24).toString('base64url');
    this.keys.set(key, { userId, url: asSent(keyedFrameUrl(path, key)), expires: this.now() + KEY_MS });
    return key;
  }

  /**
   * The person a key stands for, when `url` is the very address it was asked for; the key is used
   * up either way, so a wrong guess at the address does not leave it for another try.
   */
  take(key: string, url: string): string | null {
    const e = this.keys.get(key);
    if (!e) return null;
    this.keys.delete(key);
    return e.expires > this.now() && e.url === asSent(url) ? e.userId : null;
  }

  private sweep() {
    const now = this.now();
    for (const [key, e] of this.keys) if (e.expires <= now) this.keys.delete(key);
  }
}
