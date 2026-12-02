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
/** Keys waiting at once, of each kind; the oldest go first, as a page asks for a few at a time. */
const MAX_KEYS = 200;

/**
 * Where a key may be used. `local`: from loopback, asked for on this computer's own way in.
 * `public`: at the server's public address, asked for through the account's tunnel by the desktop
 * app's page on another computer or by the website's page.
 */
export type FrameKeyKind = 'local' | 'public';

/**
 * Where a frame asked for through the account's tunnel loads from: the server's public address,
 * only over HTTPS, as the key travels in the frame's address. Null when the server has none, and
 * the desktop app then says the page opens at the server's own address.
 */
export function publicFrameBase(publicUrl: string | null): string | null {
  return publicUrl?.startsWith('https://') ? publicUrl : null;
}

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
 * Keys for the desktop app's page to load a frame from a server it reaches through a tunnel, which a
 * frame cannot go through: it is a document the browser loads by its address. A key opens exactly
 * one address once, as the person who asked, for a minute: from loopback when this computer's own
 * server, or at the server's public address when another computer's. Each kind is kept apart, so
 * the keys asked for through the account's tunnel never push out this computer's own.
 */
export class FrameKeys {
  private keys: Record<FrameKeyKind, Map<string, Entry>> = { local: new Map(), public: new Map() };

  constructor(private now: () => number = Date.now) {}

  issue(userId: string, path: string, kind: FrameKeyKind = 'local'): string {
    const keys = this.keys[kind];
    this.sweep(keys);
    while (keys.size >= MAX_KEYS) keys.delete(keys.keys().next().value!);
    const key = randomBytes(24).toString('base64url');
    keys.set(key, { userId, url: asSent(keyedFrameUrl(path, key)), expires: this.now() + KEY_MS });
    return key;
  }

  /**
   * The person a key stands for, and its kind, when `url` is the very address it was asked for and
   * the request comes the way the key allows (`fromLoopback` for a local key). The key is used up
   * either way, so a wrong guess at the address does not leave it for another try.
   */
  take(key: string, url: string, fromLoopback: boolean): { userId: string; kind: FrameKeyKind } | null {
    for (const kind of ['local', 'public'] as const) {
      const e = this.keys[kind].get(key);
      if (!e) continue;
      this.keys[kind].delete(key);
      if (kind === 'local' && !fromLoopback) return null;
      return e.expires > this.now() && e.url === asSent(url) ? { userId: e.userId, kind } : null;
    }
    return null;
  }

  private sweep(keys: Map<string, Entry>) {
    const now = this.now();
    for (const [key, e] of keys) if (e.expires <= now) keys.delete(key);
  }
}
