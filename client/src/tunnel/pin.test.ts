import { describe, expect, it, vi } from 'vitest';
import { toB64url } from './device';
import { createPinStore, keyFingerprint, openPinned, PinChangedError, type PinStorage } from './pin';

function memory(initial: string | null = null): PinStorage & { text: string | null } {
  const m = {
    text: initial,
    read: async () => m.text,
    write: async (t: string) => {
      m.text = t;
    },
  };
  return m;
}

const key = (n: number) => toB64url(new Uint8Array(32).fill(n));
const sha = async (d: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', d as BufferSource));

describe('the server key pins', () => {
  it('has nothing pinned for a server seen the first time', async () => {
    const store = createPinStore(memory());
    expect(await store.check('a1', 's1', key(1))).toEqual({ status: 'first' });
  });

  it('recognises the same key again, and keeps accounts and servers apart', async () => {
    const store = createPinStore(memory());
    await store.pin('a1', 's1', key(1));
    expect(await store.check('a1', 's1', key(1))).toEqual({ status: 'same' });
    expect(await store.pinned('a1', 's1')).toBe(key(1));
    expect(await store.pinned('a1', 's2')).toBeNull();
    expect(await store.check('a1', 's2', key(2))).toEqual({ status: 'first' });
    expect(await store.check('a2', 's1', key(2))).toEqual({ status: 'first' });
  });

  it('reports another key for a pinned server as changed', async () => {
    const store = createPinStore(memory());
    await store.pin('a1', 's1', key(1));
    expect(await store.check('a1', 's1', key(2))).toEqual({ status: 'changed', pinned: key(1) });
  });

  it('pins the new key when the person trusts it', async () => {
    const store = createPinStore(memory());
    await store.pin('a1', 's1', key(1));
    await store.pin('a1', 's1', key(2));
    expect(await store.check('a1', 's1', key(2))).toEqual({ status: 'same' });
  });

  it('forgets one server, one account, or the servers a list no longer has', async () => {
    const store = createPinStore(memory());
    await store.pin('a1', 's1', key(1));
    await store.pin('a1', 's2', key(2));
    await store.pin('a1', 's3', key(3));
    await store.pin('a2', 's1', key(4));
    await store.forget('a1', 's1');
    expect((await store.check('a1', 's1', key(9))).status).toBe('first');
    await store.keepOnly('a1', ['s2']);
    expect((await store.check('a1', 's3', key(9))).status).toBe('first');
    expect((await store.check('a1', 's2', key(2))).status).toBe('same');
    await store.forgetAccount('a1');
    expect((await store.check('a1', 's2', key(2))).status).toBe('first');
    expect((await store.check('a2', 's1', key(4))).status).toBe('same');
  });

  it('treats a lost or damaged store as nothing pinned, and a store that cannot write as no pin', async () => {
    expect(await createPinStore(memory('not json')).check('a1', 's1', key(1))).toEqual({ status: 'first' });
    expect(await createPinStore(memory('[1]')).check('a1', 's1', key(1))).toEqual({ status: 'first' });
    const broken: PinStorage = {
      read: () => Promise.reject(new Error('blocked')),
      write: () => Promise.reject(new Error('blocked')),
    };
    const store = createPinStore(broken);
    await expect(store.pin('a1', 's1', key(1))).resolves.toBeUndefined();
    expect(await store.check('a1', 's1', key(1))).toEqual({ status: 'first' });
  });

  it('loses no pin when several are made at once', async () => {
    const store = createPinStore(memory());
    await Promise.all([
      store.pin('a1', 's1', key(1)),
      store.pin('a1', 's2', key(2)),
      store.pin('a1', 's3', key(3)),
    ]);
    expect((await store.check('a1', 's2', key(2))).status).toBe('same');
    expect((await store.check('a1', 's3', key(3))).status).toBe('same');
  });
});

describe('a key as people compare it', () => {
  it('is 8 groups of 4 base32 characters, and differs between keys', async () => {
    const a = await keyFingerprint(key(1));
    expect(a).toMatch(/^([A-Z2-7]{4}-){7}[A-Z2-7]{4}$/);
    expect(await keyFingerprint(key(1))).toBe(a);
    expect(await keyFingerprint(key(2))).not.toBe(a);
  });

  it('uses the runtime digest it is given', async () => {
    const fp = await keyFingerprint(key(1), async () => new Uint8Array(32));
    expect(fp).toBe('AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA');
  });
});

describe('opening a server with its pinned key', () => {
  const server = { id: 's1', publicKey: key(1) };

  it('pins the key after the first open succeeded', async () => {
    const store = createPinStore(memory());
    const open = vi.fn(async () => 'tunnel');
    expect(await openPinned({ store, sha256: sha }, 'a1', server, open)).toBe('tunnel');
    expect(await store.check('a1', 's1', key(1))).toEqual({ status: 'same' });
  });

  it('does not pin a key whose open failed', async () => {
    const store = createPinStore(memory());
    await expect(
      openPinned({ store }, 'a1', server, () => Promise.reject(new Error('host-proof'))),
    ).rejects.toThrow('host-proof');
    expect((await store.check('a1', 's1', key(1))).status).toBe('first');
  });

  it('opens again with the same key', async () => {
    const store = createPinStore(memory());
    await store.pin('a1', 's1', key(1));
    const open = vi.fn(async () => 'tunnel');
    await openPinned({ store }, 'a1', server, open);
    expect(open).toHaveBeenCalledOnce();
  });

  it('refuses another key without opening, naming both fingerprints', async () => {
    const store = createPinStore(memory());
    await store.pin('a1', 's1', key(2));
    const open = vi.fn(async () => 'tunnel');
    const err = await openPinned({ store }, 'a1', server, open).catch((e: unknown) => e);
    expect(open).not.toHaveBeenCalled();
    expect(err).toBeInstanceOf(PinChangedError);
    const e = err as PinChangedError;
    expect([e.serverId, e.oldKey, e.newKey]).toEqual(['s1', key(2), key(1)]);
    expect(e.oldFingerprint).toBe(await keyFingerprint(key(2)));
    expect(e.newFingerprint).toBe(await keyFingerprint(key(1)));
    // Still refused until the person trusts the new key.
    await expect(openPinned({ store }, 'a1', server, open)).rejects.toBeInstanceOf(PinChangedError);
    await store.pin('a1', 's1', key(1));
    await expect(openPinned({ store }, 'a1', server, open)).resolves.toBe('tunnel');
  });
});
