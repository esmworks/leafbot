import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  BUFFER_LOW,
  CHANNEL,
  LOCAL_TUNNEL_PASS_PREFIX,
  LOCAL_TUNNEL_PATH,
  LOCAL_TUNNEL_PROTOCOL,
} from '@leafbot/shared/tunnel';
import { WebSocketServer, type WebSocket } from 'ws';
import type { LocalTunnelGateway, TunnelChannel, TunnelPeer } from './gateway';

/** A connection's id as the page makes it: random, URL-safe, long enough not to be guessed. */
const PEER_ID = /^[A-Za-z0-9_-]{16,64}$/;
const LABELS = new Set<string>(Object.values(CHANNEL));
/** Connections open at once; the desktop app holds one, and a few more while it reconnects. */
const MAX_PEERS = 16;
/** How long a pass may wait before it opens its connection. */
const PASS_TTL_MS = 60_000;
/** Passes waiting at once; the desktop app asks for one each time its page connects. */
const MAX_PASSES = 32;
/** The address the page reached this server at, which is what links made for it must name. */
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/i;

/**
 * Passes onto the local way in, which the desktop app asks for with the access key and hands its
 * page instead of the key. A pass opens one connection, within `PASS_TTL_MS`.
 */
export class LocalPasses {
  private passes = new Map<string, { userId: string; until: number }>();

  constructor(private now: () => number = Date.now) {}

  issue(userId: string): string {
    const now = this.now();
    for (const [p, e] of this.passes) if (e.until <= now) this.passes.delete(p);
    // The oldest go first; a page that asked that many times has long since used or lost them.
    while (this.passes.size >= MAX_PASSES) this.passes.delete(this.passes.keys().next().value!);
    const pass = randomBytes(24).toString('base64url');
    this.passes.set(pass, { userId, until: now + PASS_TTL_MS });
    return pass;
  }

  /** Who the pass is for, once; null when it is unknown, used or too old. */
  take(pass: string): string | null {
    const e = this.passes.get(pass);
    this.passes.delete(pass);
    return e && e.until > this.now() ? e.userId : null;
  }
}

export interface LocalTunnelOptions {
  server: Server;
  gateway: LocalTunnelGateway;
  passes: LocalPasses;
  /** Whether the request comes from this computer; nothing else may use this way in. */
  isLocal(req: IncomingMessage): boolean;
}

/**
 * This computer's own way into its server (`LOCAL_TUNNEL_PATH`): the desktop app's page opens each
 * tunnel channel as a WebSocket on loopback with a pass, and the gateway serves it as it serves a
 * browser over WebRTC. Returns a function that stops it.
 */
export function serveLocalTunnel(opts: LocalTunnelOptions): () => void {
  const wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: 1024 * 1024,
    handleProtocols: (protocols) => (protocols.has(LOCAL_TUNNEL_PROTOCOL) ? LOCAL_TUNNEL_PROTOCOL : false),
  });
  const peers = new Map<string, LocalPeer>();

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? '/', 'http://local');
    if (url.pathname !== LOCAL_TUNNEL_PATH) return;
    const refuse = (status: number) => {
      socket.end(`HTTP/1.1 ${status} ${status === 401 ? 'Unauthorized' : 'Bad Request'}\r\n\r\n`);
    };
    const id = url.searchParams.get('peer') ?? '';
    const label = url.searchParams.get('label') ?? '';
    const pass = passOf(req.headers['sec-websocket-protocol']);
    if (!PEER_ID.test(id) || !LABELS.has(label) || !pass) return refuse(400);
    if (!opts.isLocal(req)) return refuse(401);
    if (label !== CHANNEL.ctl) {
      // The other channels join a connection `ctl` opened, with the pass that opened it.
      const peer = peers.get(id);
      if (!peer || !peer.opensWith(pass)) return refuse(401);
      return wss.handleUpgrade(req, socket, head, (ws) => {
        const ch = wsChannel(ws, label);
        if (peers.get(id) === peer) peer.add(ch);
        else ch.close();
      });
    }
    if (peers.has(id) || peers.size >= MAX_PEERS) return refuse(400);
    const userId = opts.passes.take(pass);
    if (!userId) return refuse(401);
    wss.handleUpgrade(req, socket, head, (ws) => {
      const ch = wsChannel(ws, label);
      const p = new LocalPeer(userId, pass, () => peers.delete(id));
      peers.set(id, p);
      const lang = url.searchParams.get('lang');
      const host = req.headers.host;
      opts.gateway.accept(p, userId, {
        language: lang && lang.length <= 200 ? lang : undefined,
        host: host && LOOPBACK_HOST.test(host) ? host : undefined,
      });
      p.add(ch);
      // The connection lasts as long as its `ctl`.
      ch.onClose(() => p.close());
    });
  };

  opts.server.on('upgrade', onUpgrade);
  return () => {
    opts.server.off('upgrade', onUpgrade);
    for (const p of [...peers.values()]) p.close();
    wss.close();
  };
}

/** The pass from the protocols the page offered (`pass.<pass>`), or null. */
function passOf(header: string | undefined): string | null {
  for (const p of (header ?? '').split(',')) {
    const v = p.trim();
    if (v.startsWith(LOCAL_TUNNEL_PASS_PREFIX) && v.length > LOCAL_TUNNEL_PASS_PREFIX.length)
      return v.slice(LOCAL_TUNNEL_PASS_PREFIX.length);
  }
  return null;
}

/** One connection's channels, as the gateway takes a WebRTC connection. */
class LocalPeer implements TunnelPeer {
  // No DTLS here: loopback and the pass stand for it, and a local session reads neither.
  readonly localFingerprint = '';
  readonly remoteFingerprint = '';
  private channelCbs: ((ch: TunnelChannel) => void)[] = [];
  private closeCbs: (() => void)[] = [];
  private channels = new Set<TunnelChannel>();
  private over = false;

  constructor(
    readonly userId: string,
    private pass: string,
    private onGone: () => void,
  ) {}

  /** Whether `pass` is the one this connection was opened with. */
  opensWith(pass: string): boolean {
    const a = Buffer.from(pass);
    const b = Buffer.from(this.pass);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  add(ch: TunnelChannel) {
    if (this.over) return ch.close();
    this.channels.add(ch);
    ch.onClose(() => this.channels.delete(ch));
    for (const cb of this.channelCbs) cb(ch);
  }

  onChannel(cb: (ch: TunnelChannel) => void) {
    this.channelCbs.push(cb);
  }

  onClose(cb: () => void) {
    this.closeCbs.push(cb);
  }

  close() {
    if (this.over) return;
    this.over = true;
    this.onGone();
    for (const ch of [...this.channels]) ch.close();
    for (const cb of this.closeCbs.splice(0)) cb();
  }
}

/** A WebSocket as a tunnel channel: one WebSocket message is one channel message. */
function wsChannel(ws: WebSocket, label: string): TunnelChannel {
  const drains: (() => void)[] = [];
  return {
    label,
    get bufferedAmount() {
      return ws.bufferedAmount;
    },
    send(data) {
      if (ws.readyState !== ws.OPEN) return;
      ws.send(data, { binary: typeof data !== 'string' }, () => {
        if (ws.bufferedAmount < BUFFER_LOW) for (const cb of drains) cb();
      });
    },
    close() {
      ws.close();
    },
    onMessage(cb) {
      ws.on('message', (data: Buffer, isBinary) =>
        // A copy: `ws` may hand out a slice of a pooled buffer that it reuses.
        cb(isBinary ? new Uint8Array(data) : data.toString('utf8')),
      );
    },
    onClose(cb) {
      ws.on('close', () => cb());
    },
    onDrain(cb) {
      drains.push(cb);
    },
  };
}
