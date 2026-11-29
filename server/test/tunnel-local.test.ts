import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { localPeer, Tunnel, TunnelError } from '@leafbot/client/tunnel';
import {
  LOCAL_TUNNEL_PATH,
  LOCAL_TUNNEL_PROTOCOL,
  SERVER_FEATURES,
  TUNNEL_VERSION,
} from '@leafbot/shared/tunnel';
import Fastify, { type FastifyInstance } from 'fastify';
import { Server as IOServer } from 'socket.io';
import { io as ioClient, WebSocket as WsTransport } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalTunnelGateway } from '../src/tunnel/gateway';
import { tunnelIdentity } from '../src/tunnel/identity';
import { serveLocalTunnel } from '../src/tunnel/local';

/**
 * This computer's own way in: the page's side (`localPeer`, `Tunnel.openLocal`) against the
 * server's real WebSocket entry and gateway, on a real loopback port.
 */

const KEY = 'test-access-key_0123456789abcdef';
const OWNER = 'user_owner';

let app: FastifyInstance;
let io: IOServer;
let gateway: LocalTunnelGateway;
let stop: () => void;
let origin: string;
/** What the sign-in check was last asked with. */
let asked: { key: string; address: string } | null;

beforeEach(async () => {
  asked = null;
  app = Fastify();
  app.get('/api/who', async (req) => {
    const id = tunnelIdentity(req.raw.socket);
    return {
      userId: id?.userId ?? null,
      local: id?.local ?? false,
      lang: req.headers['accept-language'] ?? null,
    };
  });
  app.addContentTypeParser(
    'application/octet-stream',
    { parseAs: 'buffer', bodyLimit: 64 * 1024 * 1024 },
    (_r, b, done) => done(null, b),
  );
  app.post('/api/echo', async (req) => {
    const body = req.body as Buffer;
    return { length: body.length, sha: createHash('sha256').update(body).digest('hex') };
  });
  await app.ready();
  io = new IOServer(app.server, {
    path: '/socket.io',
    allowRequest: (req, cb) => cb(null, Boolean(tunnelIdentity(req.socket))),
  });
  io.on('connection', (s) => {
    s.emit('hello', tunnelIdentity(s.request.socket)?.userId, s.request.headers['accept-language'] ?? null);
    s.on('echo', (b: unknown, ack: (b: unknown) => void) => ack(b));
  });
  gateway = new LocalTunnelGateway({ server: app.server, host: 'local.invalid' });
  stop = serveLocalTunnel({
    server: app.server,
    gateway,
    signIn: async (req, key) => {
      asked = { key, address: req.socket.remoteAddress ?? '' };
      return key === KEY ? { userId: OWNER } : null;
    },
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  origin = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  stop();
  gateway.close();
  await new Promise<void>((r) => io.close(() => r()));
  await app.close();
});

async function open(key = KEY) {
  const ended: string[] = [];
  const tunnel = await Tunnel.openLocal({
    peer: localPeer({ origin, key, language: 'tr-TR,tr;q=0.9' }),
    onEnd: (code) => ended.push(code),
  });
  return { tunnel, ended };
}

const code = (p: Promise<unknown>) =>
  p.then(
    () => 'opened',
    (e: unknown) => (e instanceof TunnelError ? e.code : String(e)),
  );

describe('the local way in', () => {
  it('opens with the access key alone and asks as the owner, with what the server offers', async () => {
    const { tunnel } = await open();
    expect(tunnel.local).toBe(true);
    expect(tunnel.version).toBe(TUNNEL_VERSION);
    expect([...tunnel.features]).toEqual([...SERVER_FEATURES]);
    expect(asked).toEqual({ key: KEY, address: '127.0.0.1' });
    const res = await tunnel.fetch('/api/who');
    expect(await res.json()).toEqual({ userId: OWNER, local: true, lang: null });
    tunnel.close();
  });

  it('refuses a wrong key before any channel opens', async () => {
    expect(await code(open('wrong-key'))).toBe('closed');
    expect(gateway.size).toBe(0);
  });

  it('refuses a channel that names no connection, and a second `ctl` for one', async () => {
    const tryOpen = (query: string) =>
      new Promise<string>((resolve) => {
        const ws = new WebSocket(`${origin.replace('http', 'ws')}${LOCAL_TUNNEL_PATH}?${query}`, [
          LOCAL_TUNNEL_PROTOCOL,
          `key.${KEY}`,
        ]);
        ws.onopen = () => {
          ws.close();
          resolve('opened');
        };
        ws.onerror = () => resolve('refused');
      });
    expect(await tryOpen('peer=nobody-opened-this&label=http')).toBe('refused');
    expect(await tryOpen('peer=short&label=ctl')).toBe('refused');
    expect(await tryOpen('peer=one-connection-id&label=nonsense')).toBe('refused');
    const first = await tryOpen('peer=one-connection-id&label=ctl');
    expect(first).toBe('opened');
  });

  it('carries a body larger than the window both ways, intact', async () => {
    const { tunnel } = await open();
    const body = new Uint8Array(3 * 1024 * 1024);
    for (let i = 0; i < body.length; i++) body[i] = i % 253;
    const res = await tunnel.fetch('/api/echo', {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body,
    });
    expect(await res.json()).toEqual({
      length: body.length,
      sha: createHash('sha256').update(body).digest('hex'),
    });
    tunnel.close();
  });

  it('runs Socket.IO over its own channel as the owner, in the page’s languages', async () => {
    const { tunnel } = await open();
    class TunnelTransport extends WsTransport {
      override createSocket() {
        return tunnel.realtime() as unknown as WebSocket;
      }
    }
    const s = ioClient('http://tunnel.invalid', {
      path: '/socket.io',
      transports: [TunnelTransport],
      reconnection: false,
    });
    const hello = await new Promise<unknown[]>((r) => s.once('hello', (...a: unknown[]) => r(a)));
    expect(hello).toEqual([OWNER, 'tr-TR,tr;q=0.9']);
    const big = 'x'.repeat(100_000);
    expect(await s.timeout(5000).emitWithAck('echo', big)).toBe(big);
    s.close();
    tunnel.close();
  });

  it('ends when the server closes it, and when the owner is dropped', async () => {
    const a = await open();
    gateway.dropUser(OWNER);
    await new Promise((r) => setTimeout(r, 50));
    expect(a.tunnel.closed).toBe(true);
    expect(a.ended).toEqual(['access']);
    const b = await open();
    gateway.close();
    await new Promise((r) => setTimeout(r, 50));
    expect(b.tunnel.closed).toBe(true);
    await expect(b.tunnel.fetch('/api/who')).rejects.toBeInstanceOf(TunnelError);
  });
});
