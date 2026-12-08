import { PinChangedError } from '@leafbot/client/tunnel';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const open = vi.hoisted(() => vi.fn());
const connectPeer = vi.hoisted(() => vi.fn());
vi.mock('@leafbot/client/tunnel', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  Tunnel: { open },
}));
vi.mock('@leafbot/client/webrtc', () => ({ connectPeer }));
vi.mock('./device', () => ({ loadDevice: async () => ({ x: 'x', jkt: 'jkt', sign: async () => '' }) }));
vi.mock('./account', () => ({
  account: {
    pinScope: () => 'user-1',
    session: async () => undefined,
    ticket: async () => ({ ticket: 't', publicKey: 'ignored', expiresAt: 0 }),
  },
}));

import { openServer } from './connect';
import { pins } from './pins';

const key = (n: number) => btoa(String.fromCharCode(...new Uint8Array(32).fill(n)));
const entry = (n: number) => ({
  id: 's1',
  name: 'Home',
  role: 'owner' as const,
  publicKey: key(n),
  seenAt: 0,
});

describe('opening an account server with its pinned key', () => {
  beforeEach(() => {
    localStorage.clear();
    open.mockReset();
    connectPeer.mockReset();
    connectPeer.mockResolvedValue({});
    open.mockResolvedValue({ close: () => undefined });
  });

  it('pins the key at the first open and opens again with it', async () => {
    await openServer(entry(1), () => undefined);
    expect(await pins.check('user-1', 's1', key(1))).toEqual({ status: 'same' });
    await openServer(entry(1), () => undefined);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('refuses a ticket that brings another key, before any connection is made', async () => {
    await openServer(entry(1), () => undefined);
    connectPeer.mockClear();
    open.mockClear();
    const err = await openServer(entry(2), () => undefined).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PinChangedError);
    expect(connectPeer).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it('keeps the pin while the server is out of the account list, so a different key stays refused', async () => {
    await openServer(entry(1), () => undefined);
    // Nothing the account says forgets a pin: another server opens, then the first returns with another key.
    await openServer({ ...entry(3), id: 's2' }, () => undefined);
    const err = await openServer(entry(2), () => undefined).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PinChangedError);
  });

  it('opens with the new key once the person trusts it', async () => {
    await openServer(entry(1), () => undefined);
    await pins.pin('user-1', 's1', key(2));
    open.mockClear();
    await openServer(entry(2), () => undefined);
    expect(open).toHaveBeenCalledOnce();
  });

  it('does not pin a key whose tunnel never opened', async () => {
    open.mockRejectedValueOnce(new Error('host-proof'));
    await expect(openServer(entry(1), () => undefined)).rejects.toThrow('host-proof');
    expect((await pins.check('user-1', 's1', key(1))).status).toBe('first');
  });
});

describe('telling the new Leaf Bot server apart', () => {
  it('takes a UUIDv7 id for the new server and leaves this server’s UUIDv4 ids alone', async () => {
    const { isNewServer } = await import('./connect');
    expect(isNewServer('019b0a6e-3c4f-7a21-9d3e-5f60718293a4')).toBe(true);
    expect(isNewServer('019B0A6E-3C4F-7A21-9D3E-5F60718293A4')).toBe(true);
    expect(isNewServer('3f2b8c1e-9d4a-4e6b-8f1c-2a3b4c5d6e7f')).toBe(false);
    expect(isNewServer('this-computer')).toBe(false);
    expect(isNewServer('019b0a6e-3c4f-7a21-1d3e-5f60718293a4')).toBe(false);
  });
});
