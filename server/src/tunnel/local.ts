import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  BUFFER_LOW,
  CHANNEL,
  LOCAL_TUNNEL_KEY_PREFIX,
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

export interface LocalTunnelOptions {
  server: Server;
  gateway: LocalTunnelGateway;
  /**
   * Who the request comes from when it is from this computer and carries the access key; null
   * otherwise. The same check every other request with the key goes through.
   */
  signIn(req: IncomingMessage, key: string): Promise<{ userId: string } | null>;
}

/**
 * This computer's own way into its server (`LOCAL_TUNNEL_PATH`): the desktop app's page opens each
 * tunnel channel as a WebSocket on loopback with the access key, and the gateway serves it as it
 * serves a browser over WebRTC. Returns a function that stops it.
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
    const key = keyOf(req.headers['sec-websocket-protocol']);
    if (!PEER_ID.test(id) || !LABELS.has(label) || !key) return refuse(400);
    void opts
      .signIn(req, key)
      .then((who) => {
        if (!who) return refuse(401);
        const peer = peers.get(id);
        // A connection starts with `ctl`; the other channels join it, and only as the same person.
        if (label === CHANNEL.ctl ? peer || peers.size >= MAX_PEERS : !peer || peer.userId !== who.userId)
          return refuse(400);
        wss.handleUpgrade(req, socket, head, (ws) => {
          const ch = wsChannel(ws, label);
          if (label !== CHANNEL.ctl) {
            const joined = peers.get(id);
            if (joined) joined.add(ch);
            else ch.close();
            return;
          }
          const p = new LocalPeer(who.userId, () => peers.delete(id));
          peers.set(id, p);
          const lang = url.searchParams.get('lang');
          opts.gateway.accept(p, who.userId, lang && lang.length <= 200 ? lang : undefined);
          p.add(ch);
          // The connection lasts as long as its `ctl`.
          ch.onClose(() => p.close());
        });
      })
      .catch(() => refuse(401));
  };

  opts.server.on('upgrade', onUpgrade);
  return () => {
    opts.server.off('upgrade', onUpgrade);
    for (const p of [...peers.values()]) p.close();
    wss.close();
  };
}

/** The access key from the protocols the page offered (`key.<key>`), or null. */
function keyOf(header: string | undefined): string | null {
  for (const p of (header ?? '').split(',')) {
    const v = p.trim();
    if (v.startsWith(LOCAL_TUNNEL_KEY_PREFIX) && v.length > LOCAL_TUNNEL_KEY_PREFIX.length)
      return v.slice(LOCAL_TUNNEL_KEY_PREFIX.length);
  }
  return null;
}

/** One connection's channels, as the gateway takes a WebRTC connection. */
class LocalPeer implements TunnelPeer {
  // No DTLS here: loopback and the access key stand for it, and a local session reads neither.
  readonly localFingerprint = '';
  readonly remoteFingerprint = '';
  private channelCbs: ((ch: TunnelChannel) => void)[] = [];
  private closeCbs: (() => void)[] = [];
  private channels = new Set<TunnelChannel>();
  private over = false;

  constructor(
    readonly userId: string,
    private onGone: () => void,
  ) {}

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
