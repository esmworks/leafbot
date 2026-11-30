import { fromB64url } from './device';

/**
 * The server keys this client has seen, kept per (account, server id), so a ticket that later brings a
 * different key for the same server is stopped and asked about instead of being trusted. The account
 * service hands out each server's key with the ticket; without a pin, a service that was taken over
 * could name a key of its own and the client would verify the wrong server's proof against it.
 */
export interface PinStorage {
  /** The kept text, or null when nothing is kept (or it cannot be read). */
  read(): Promise<string | null>;
  /** Keeps the text; may fail, which only means the next visit trusts the account again. */
  write(text: string): Promise<void>;
}

/** What a key found for a server means against what was pinned. */
export type PinVerdict = { status: 'first' } | { status: 'same' } | { status: 'changed'; pinned: string };

/** A server showed another key than the one pinned; nothing was opened. */
export class PinChangedError extends Error {
  constructor(
    readonly serverId: string,
    readonly oldKey: string,
    readonly newKey: string,
    readonly oldFingerprint: string,
    readonly newFingerprint: string,
  ) {
    super('pin-changed');
  }
}

type Pins = Record<string, Record<string, string>>;

function parse(text: string | null): Pins {
  if (!text) return {};
  try {
    const raw: unknown = JSON.parse(text);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Pins = {};
    for (const [account, servers] of Object.entries(raw)) {
      if (!servers || typeof servers !== 'object' || Array.isArray(servers)) continue;
      const kept: Record<string, string> = {};
      for (const [id, key] of Object.entries(servers)) if (typeof key === 'string') kept[id] = key;
      out[account] = kept;
    }
    return out;
  } catch {
    return {};
  }
}

export interface PinStore {
  /** The key pinned for the server, or null when none is. */
  pinned(account: string, serverId: string): Promise<string | null>;
  check(account: string, serverId: string, hkey: string): Promise<PinVerdict>;
  /** Pins `hkey` for the server, replacing one that was there. */
  pin(account: string, serverId: string, hkey: string): Promise<void>;
  forget(account: string, serverId: string): Promise<void>;
  /** Forgets every server of the account. */
  forgetAccount(account: string): Promise<void>;
  /** Forgets the account's pins for servers that are not in `serverIds` any more. */
  keepOnly(account: string, serverIds: readonly string[]): Promise<void>;
}

/** A pin store over `storage`; reads and writes run one after the other so none is lost. */
export function createPinStore(storage: PinStorage): PinStore {
  let queue: Promise<unknown> = Promise.resolve();
  const run = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = queue.then(fn, fn);
    queue = next.catch(() => undefined);
    return next;
  };
  const load = async () => parse(await storage.read().catch(() => null));
  const save = (pins: Pins) => storage.write(JSON.stringify(pins)).catch(() => undefined);

  return {
    pinned: (account, serverId) => run(async () => (await load())[account]?.[serverId] ?? null),
    check: (account, serverId, hkey) =>
      run(async (): Promise<PinVerdict> => {
        const pinned = (await load())[account]?.[serverId];
        if (pinned === undefined) return { status: 'first' };
        return pinned === hkey ? { status: 'same' } : { status: 'changed', pinned };
      }),
    pin: (account, serverId, hkey) =>
      run(async () => {
        const pins = await load();
        pins[account] = { ...pins[account], [serverId]: hkey };
        await save(pins);
      }),
    forget: (account, serverId) =>
      run(async () => {
        const pins = await load();
        const mine = pins[account];
        if (!mine || !(serverId in mine)) return;
        delete mine[serverId];
        if (!Object.keys(mine).length) delete pins[account];
        await save(pins);
      }),
    forgetAccount: (account) =>
      run(async () => {
        const pins = await load();
        if (!(account in pins)) return;
        delete pins[account];
        await save(pins);
      }),
    keepOnly: (account, serverIds) =>
      run(async () => {
        const pins = await load();
        const mine = pins[account];
        if (!mine) return;
        const keep = new Set(serverIds);
        const left = Object.fromEntries(Object.entries(mine).filter(([id]) => keep.has(id)));
        if (Object.keys(left).length === Object.keys(mine).length) return;
        if (Object.keys(left).length) pins[account] = left;
        else delete pins[account];
        await save(pins);
      }),
  };
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/**
 * A key as people can compare it: the first 40 bits of the SHA-256 of its bytes in base32, in 8 groups
 * of 4 characters (`ABCD-EFGH-…`). `sha256` is WebCrypto's unless the runtime has none.
 */
export async function keyFingerprint(
  hkey: string,
  sha256: (data: Uint8Array<ArrayBuffer>) => Promise<Uint8Array> = async (d) =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', d)),
): Promise<string> {
  const digest = await sha256(fromB64url(hkey));
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of digest) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5 && out.length < 32) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
    if (out.length >= 32) break;
  }
  return out.match(/.{4}/g)!.join('-');
}

export interface PinDeps {
  store: PinStore;
  /** SHA-256, for a runtime without WebCrypto's. */
  sha256?: (data: Uint8Array<ArrayBuffer>) => Promise<Uint8Array>;
}

/**
 * Opens a server only with the key it was first seen with: throws `PinChangedError` before `open` runs
 * when the key differs from the pin, and pins the key once `open` succeeded (the proof of the server
 * matched it), so a key that never proved itself is not remembered.
 */
export async function openPinned<T>(
  d: PinDeps,
  account: string,
  server: { id: string; publicKey: string },
  open: () => Promise<T>,
): Promise<T> {
  const verdict = await d.store.check(account, server.id, server.publicKey);
  if (verdict.status === 'changed')
    throw new PinChangedError(
      server.id,
      verdict.pinned,
      server.publicKey,
      await keyFingerprint(verdict.pinned, d.sha256),
      await keyFingerprint(server.publicKey, d.sha256),
    );
  const opened = await open();
  if (verdict.status === 'first') await d.store.pin(account, server.id, server.publicKey);
  return opened;
}
