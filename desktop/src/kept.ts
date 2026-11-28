import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SessionFile } from './sign-in';

/**
 * What the page of an account server showed last (its lists and the latest messages of the
 * conversations read last), kept so that the next time the server opens its screens are drawn at
 * once and read again behind them. One file per server in the app's data folder, encrypted with the
 * system's keychain; nothing is kept where the keychain is missing, and the folder goes whenever the
 * person signs out or in as someone else.
 */
const DIR = 'kept';

/** The most one server's copy may be; a larger one is not written. */
export const KEPT_MAX_CHARS = 8_000_000;

/** A server id as the account names servers: anything else is not a server and keeps nothing. */
const SERVER_ID = /^[A-Za-z0-9_-]{1,100}$/;

interface Stored {
  /** The app version that wrote it: another version's copy may not match what the page expects. */
  version: string;
  text: string;
}

function fileOf(dir: string, serverId: string) {
  return join(dir, DIR, createHash('sha256').update(serverId).digest('hex').slice(0, 40));
}

/** The copy kept for `serverId` by this app version, or null. */
export function readKept(dir: string, serverId: unknown, crypt: SessionFile, version: string): string | null {
  if (typeof serverId !== 'string' || !SERVER_ID.test(serverId)) return null;
  const file = fileOf(dir, serverId);
  if (!existsSync(file)) return null;
  try {
    const stored = JSON.parse(crypt.decrypt(readFileSync(file))) as Partial<Stored>;
    return stored.version === version && typeof stored.text === 'string' ? stored.text : null;
  } catch {
    return null;
  }
}

/** Keeps `text` for `serverId`; false when it was not kept (too large, no keychain, not a server). */
export function writeKept(
  dir: string,
  serverId: unknown,
  crypt: SessionFile,
  version: string,
  text: unknown,
): boolean {
  if (typeof serverId !== 'string' || !SERVER_ID.test(serverId)) return false;
  if (typeof text !== 'string' || text.length > KEPT_MAX_CHARS) return false;
  const file = fileOf(dir, serverId);
  try {
    const data = crypt.encrypt(JSON.stringify({ version, text } satisfies Stored));
    mkdirSync(join(dir, DIR), { recursive: true, mode: 0o700 });
    // Written aside and moved into place, so a copy cut off half way is never read.
    writeFileSync(`${file}.new`, data, { mode: 0o600 });
    renameSync(`${file}.new`, file);
    return true;
  } catch {
    return false;
  }
}

/** Forgets the copy of one server, or of every server. */
export function forgetKept(dir: string, serverId?: unknown) {
  if (serverId === undefined) return rmSync(join(dir, DIR), { recursive: true, force: true });
  if (typeof serverId !== 'string' || !SERVER_ID.test(serverId)) return;
  rmSync(fileOf(dir, serverId), { force: true });
}
