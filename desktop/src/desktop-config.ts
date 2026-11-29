import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The choices this app keeps. The window always shows one page, the page of the person's servers
 * (see `bots-page.ts`): this computer's own server first, opened on loopback, and the account's
 * servers through the account. A server elsewhere is reached only through the person's Leaf Bot
 * account; nothing about one (address, key) is stored here.
 */
export interface DesktopConfig {
  /** This computer's own server runs. */
  local: boolean;
  /**
   * The account server (its id at the account service) the window opens and this computer is
   * offered to, or null while none was chosen.
   */
  server: string | null;
}

export const LOCAL_ONLY: DesktopConfig = { local: true, server: null };

/**
 * Version 3 is what is written. Earlier ones kept servers by address and access key; `shown` said
 * whether the window showed this computer's server or the account's page, back when those were two
 * pages, and is still written as the account's page for a copy of the app from before.
 */
interface Stored {
  version?: number;
  local?: boolean;
  shown?: string;
  server?: string | null;
  /** Version 1 only. */
  mode?: 'local' | 'remote';
}

/** Turns this computer's own server on or off. */
export function setLocal(cfg: DesktopConfig, on: boolean): DesktopConfig {
  return { ...cfg, local: on };
}

/** Chooses the account server the window opens and this computer is offered to; null for none. */
export function chooseServer(cfg: DesktopConfig, id: string | null): DesktopConfig {
  return { ...cfg, server: id || null };
}

function readStored(dir: string): Stored | null {
  const file = join(dir, 'desktop.json');
  if (!existsSync(file)) return null;
  try {
    const s = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    return s && typeof s === 'object' ? (s as Stored) : null;
  } catch {
    return null;
  }
}

export function readDesktopConfig(dir: string): DesktopConfig {
  const s = readStored(dir);
  if (!s) return LOCAL_ONLY;
  if (s.version === 3) {
    return { local: s.local !== false, server: typeof s.server === 'string' && s.server ? s.server : null };
  }
  // Earlier versions kept servers elsewhere by address and access key. They are dropped: those
  // servers are reached through the account now. A computer that ran no server of its own keeps none.
  return { local: s.version === 2 ? s.local !== false : s.mode !== 'remote', server: null };
}

export function writeDesktopConfig(dir: string, cfg: DesktopConfig) {
  const stored: Stored = { version: 3, local: cfg.local, shown: 'account', server: cfg.server };
  writeFileSync(join(dir, 'desktop.json'), JSON.stringify(stored, null, 2), { mode: 0o600 });
}
