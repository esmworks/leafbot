import {
  createHash,
  createPublicKey,
  randomBytes,
  sign,
  timingSafeEqual,
  type Hash,
  type KeyObject,
} from 'node:crypto';
import {
  request,
  type ClientRequest,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
} from 'node:http';
import type { Duplex } from 'node:stream';
import { TICKET_REFRESH_S, type TicketClaims } from '@leafbot/shared/account';
import {
  ACK_STEP,
  BUFFER_HIGH,
  CHANNEL,
  CtlToServer,
  decodeAck,
  decodeFrame,
  droppedRequestHeader,
  DROPPED_RESPONSE_HEADERS,
  encodeAck,
  encodeFrame,
  encodeRt,
  hostProofMessage,
  ICE_RESTART_FEATURE,
  PUBLIC_FRAMES_FEATURE,
  WEBSITE_FRAMES_FEATURE,
  RtAssembler,
  FRAME,
  MAX_FRAME_PAYLOAD,
  MAX_RT_CHANNELS,
  MAX_STREAMS,
  RequestHead,
  RESET_INTEGRITY,
  SERVER_FEATURES,
  TUNNEL_VERSION,
  STREAM_WINDOW_LARGE as STREAM_WINDOW,
  type CtlToClient,
  type ResponseHead,
  type TunnelDenial,
} from '@leafbot/shared/tunnel';
import { WebSocket } from 'ws';
import { connectInProcess, type TunnelIdentity } from './identity';
import { checkProof, TunnelRefusal, type TicketChecker } from './ticket';

/** One data channel, whatever WebRTC library carries it. */
export interface TunnelChannel {
  readonly label: string;
  /** Bytes queued in the channel and not yet sent. */
  readonly bufferedAmount: number;
  send(data: string | Uint8Array): void;
  close(): void;
  onMessage(cb: (data: string | Uint8Array) => void): void;
  onClose(cb: () => void): void;
  /** Called when the queue has drained below `BUFFER_LOW`. */
  onDrain(cb: () => void): void;
}

/** One browser's WebRTC connection, once DTLS is up. */
export interface TunnelPeer {
  /** This server's DTLS certificate fingerprint. */
  readonly localFingerprint: string;
  /** The browser's DTLS certificate fingerprint. */
  readonly remoteFingerprint: string;
  onChannel(cb: (ch: TunnelChannel) => void): void;
  onClose(cb: () => void): void;
  close(): void;
}

/** What every tunnel connection is served with, whichever way it came in. */
export interface TunnelServing {
  /** The HTTP server the app (Fastify and Socket.IO) runs on; requests are handed to it in-process. */
  server: Server;
  /** The Host header tunnelled requests carry: the address the browser loaded the app from. */
  host: string;
  /** The parts of the app this server offers; all of `SERVER_FEATURES` unless told otherwise. */
  features?: readonly string[];
  /** Whether the WebRTC library restarts ICE on a connection that is up; said to clients as a feature. */
  iceRestart?: boolean;
  /** Whether frames load from the server's public address (`PUBLIC_FRAMES_FEATURE`); said to clients. */
  publicFrames?: boolean;
}

export interface GatewayOptions extends TunnelServing {
  checker: TicketChecker;
  /** The person on this server the ticket's account is linked to, or null when it has no access here. */
  resolve(claims: TicketClaims): Promise<{ userId: string } | null>;
  /**
   * This server's Ed25519 key. The account service holds its public half and names it in every
   * ticket (`hkey`); the server signs both fingerprints with it so the browser knows it reached
   * this server and not a relay posing as it.
   */
  hostKey: KeyObject;
  /** How long a proof holds before a fresh ticket is due, in seconds. */
  refreshS?: number;
}

/**
 * What a Socket.IO channel holds while its connection into the server opens, by bytes: a message
 * can be up to `MAX_RT_MESSAGE` long, so counting messages would let a page park gigabytes here.
 */
const MAX_EARLY_BYTES = 1024 * 1024;

const send = (ch: TunnelChannel, msg: CtlToClient) => ch.send(JSON.stringify(msg));
const nonce = () => randomBytes(24).toString('base64url');

/**
 * Serves browsers that reach this server over WebRTC. Each connection proves on `ctl` who it is;
 * its requests and Socket.IO connections then reach the app through sockets that exist only in
 * this process, tagged with that person, so the app needs no cookie and trusts no header for it.
 */
export class TunnelGateway {
  private sessions = new Set<TunnelSession>();

  constructor(private opts: GatewayOptions) {}

  get size() {
    return this.sessions.size;
  }

  /** Takes over a browser's connection. */
  accept(peer: TunnelPeer): void {
    const s = new TunnelSession(peer, this.opts, () => this.sessions.delete(s), null);
    this.sessions.add(s);
  }

  /**
   * The account service took access away: tickets signed before `epoch` stop working, and the
   * matching connections (one person's, one sign-in session's, or all) close now.
   */
  revoke(ev: {
    epoch: number;
    userId?: string | undefined;
    sessionId?: string | undefined;
    at?: number | undefined;
  }): void {
    this.opts.checker.raiseEpoch(ev.epoch);
    for (const s of [...this.sessions]) {
      const id = s.identity;
      if (!id) continue;
      if (ev.userId && id.accountUserId !== ev.userId) continue;
      if (ev.sessionId && id.sessionId !== ev.sessionId) continue;
      // An event told again after this server reconnected, from before a connection's last ticket:
      // the connection is newer than the change (the person was let back in since) and stays.
      if (ev.at !== undefined && s.signedAt !== null && s.epoch !== null) {
        const scoped = Boolean(ev.userId || ev.sessionId);
        const older = s.epoch < ev.epoch || s.signedAt < ev.at || (s.signedAt === ev.at && scoped);
        if (!older) continue;
      }
      s.end('revoked');
    }
  }

  /**
   * The account's current access counter, as the account service says it when this server gets a
   * ticket of its own. When it is ahead of what this server has seen, an event was missed (the
   * relay socket was down): tickets from before it stop working, and connections whose last ticket
   * is older end without a reason, so each page comes back at once with a fresh ticket. Whoever
   * lost access is refused by the account then, everyone else is back within a moment. A counter
   * this server already knows changes nothing, so a refreshed host ticket does not disturb anyone.
   */
  syncEpoch(epoch: number): void {
    if (epoch <= this.opts.checker.epoch) return;
    this.opts.checker.raiseEpoch(epoch);
    for (const s of [...this.sessions]) if (s.epoch !== null && s.epoch < epoch) s.end(null);
  }

  /**
   * A person changed on this server: their connections close. One cut off (removed, disabled, unlinked)
   * is told so and stays out; one who only got another role is not, so the page comes back at once
   * with a fresh ticket.
   */
  dropUser(userId: string, cutOff = true): void {
    for (const s of [...this.sessions]) if (s.identity?.userId === userId) s.end(cutOff ? 'access' : null);
  }

  close(): void {
    for (const s of [...this.sessions]) s.end('expired');
  }
}

/**
 * Serves this computer's own way in (`tunnel/local.ts`): connections the access key already proved
 * are the owner's, so they need no ticket, account or relay, and work on a server linked to none.
 */
export class LocalTunnelGateway {
  private sessions = new Set<TunnelSession>();

  constructor(private opts: TunnelServing) {}

  get size() {
    return this.sessions.size;
  }

  /**
   * Takes over a connection on behalf of `userId`, the person its pass was issued to, with the
   * page's languages for the Socket.IO connections opened in its name and the loopback address the
   * page reached this server at, which links made for it (a sign-in's way back) must name.
   */
  accept(peer: TunnelPeer, userId: string, page: { language?: string; host?: string } = {}): void {
    const s = new TunnelSession(peer, this.opts, () => this.sessions.delete(s), userId);
    s.language = page.language;
    s.host = page.host ?? this.opts.host;
    this.sessions.add(s);
  }

  /** A person changed on this server: their connections close, as on the account's way in. */
  dropUser(userId: string, cutOff = true): void {
    for (const s of [...this.sessions]) if (s.identity?.userId === userId) s.end(cutOff ? 'access' : null);
  }

  close(): void {
    for (const s of [...this.sessions]) s.end('expired');
  }
}

class TunnelSession {
  identity: TunnelIdentity | null = null;
  /** The access counter of the last ticket this connection proved itself with; null on the local way in. */
  epoch: number | null = null;
  /** When (Unix seconds) that ticket was signed. */
  signedAt: number | null = null;
  private readonly id = randomBytes(12).toString('base64url');
  private ctl: TunnelChannel | null = null;
  private nonce = nonce();
  private refresh: NodeJS.Timeout | null = null;
  /** Proofs are checked one at a time, in the order they came. */
  private checking: Promise<void> = Promise.resolve();
  private rt = 0;
  private http: HttpStreams | null = null;
  /** Everything opened for this connection, closed with it. */
  private owned = new Set<{ destroy(): void }>();
  private over = false;
  private readonly hostPublic: string;
  /** The page's Accept-Language, for the Socket.IO connections opened in its name. */
  language: string | undefined;
  /** The Host its requests carry. */
  host: string;

  constructor(
    private peer: TunnelPeer,
    private opts: TunnelServing & Partial<GatewayOptions>,
    private onEnd: () => void,
    /** On the local way in, the person the pass proved; null where a ticket must prove it. */
    private readonly local: string | null,
  ) {
    this.hostPublic = opts.hostKey ? (createPublicKey(opts.hostKey).export({ format: 'jwk' }).x ?? '') : '';
    this.host = opts.host;
    peer.onChannel((ch) => this.channel(ch));
    peer.onClose(() => this.end(null));
    if (local)
      this.identity = { userId: local, accountUserId: '', sessionId: '', connection: this.id, local: true };
    // A browser that does not prove who it is within a ticket's life is let go.
    else this.refresh = setTimeout(() => this.end('expired'), 60_000);
  }

  private channel(ch: TunnelChannel) {
    if (this.over) return ch.close();
    if (ch.label === CHANNEL.ctl && !this.ctl && this.local) {
      // Already proven: the page is told what this server offers, and nothing it sends is read.
      this.ctl = ch;
      ch.onClose(() => this.end(null));
      send(ch, { t: 'local', v: TUNNEL_VERSION, features: [...(this.opts.features ?? SERVER_FEATURES)] });
      return;
    }
    if (ch.label === CHANNEL.ctl && !this.ctl) {
      this.ctl = ch;
      ch.onMessage((m) => {
        this.checking = this.checking.then(() => this.auth(m));
      });
      ch.onClose(() => this.end(null));
      send(ch, { t: 'challenge', nonce: this.nonce });
      return;
    }
    // Nothing but `ctl` is served before the browser has proven who it is.
    const id = this.identity;
    if (!id) return ch.close();
    if (ch.label === CHANNEL.rt && this.rt < MAX_RT_CHANNELS) return this.realtime(ch);
    if (ch.label === CHANNEL.http && !this.http) {
      this.http = new HttpStreams(ch, this.host, () => this.connect());
      this.owned.add(this.http);
      return;
    }
    ch.close();
  }

  private async auth(raw: string | Uint8Array) {
    if (this.over || !this.ctl) return;
    const { checker, resolve, hostKey } = this.opts;
    try {
      if (!checker || !resolve || !hostKey) throw new TunnelRefusal('ticket');
      let msg: CtlToServer;
      try {
        msg = CtlToServer.parse(JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw)));
      } catch {
        throw new TunnelRefusal('ticket');
      }
      const claims = await checker.check(msg.ticket);
      checkProof({
        claims,
        ticket: msg.ticket,
        key: msg.key,
        sig: msg.sig,
        clientFingerprint: this.peer.remoteFingerprint,
        serverFingerprint: this.peer.localFingerprint,
        nonce: this.nonce,
      });
      // A fresh ticket keeps the connection going; it cannot turn it into someone else's.
      const was = this.identity;
      if (was && (was.accountUserId !== claims.sub || was.sessionId !== claims.sid))
        throw new TunnelRefusal('ticket');
      // A ticket naming another key would fail in the browser; say so here, where it is clear.
      if (claims.hkey !== this.hostPublic) throw new TunnelRefusal('ticket');
      const local = await resolve(claims);
      if (!local) throw new TunnelRefusal('access');
      if (was && was.userId !== local.userId) throw new TunnelRefusal('access');
      if (this.over) return;
      this.identity ??= {
        userId: local.userId,
        accountUserId: claims.sub,
        sessionId: claims.sid,
        connection: this.id,
      };
      this.epoch = claims.epoch;
      this.signedAt = claims.iat;
      if (msg.lang !== undefined) this.language = msg.lang;
      this.nonce = nonce();
      const refreshIn = this.opts.refreshS ?? TICKET_REFRESH_S;
      if (this.refresh) clearTimeout(this.refresh);
      this.refresh = setTimeout(() => this.end('expired'), refreshIn * 1000);
      const proof = hostProofMessage({
        clientFingerprint: this.peer.remoteFingerprint,
        serverFingerprint: this.peer.localFingerprint,
        cnonce: msg.cnonce,
      });
      send(this.ctl, {
        t: 'ok',
        refreshIn,
        sig: sign(null, proof, hostKey).toString('base64url'),
        v: TUNNEL_VERSION,
        features: [
          ...(this.opts.features ?? SERVER_FEATURES),
          ...(this.opts.iceRestart ? [ICE_RESTART_FEATURE] : []),
          ...(this.opts.publicFrames ? [PUBLIC_FRAMES_FEATURE, WEBSITE_FRAMES_FEATURE] : []),
        ],
      });
      send(this.ctl, { t: 'challenge', nonce: this.nonce });
    } catch (err) {
      this.end(err instanceof TunnelRefusal ? err.code : 'ticket');
    }
  }

  /** A new socket into the app, tagged with this connection's person. */
  private connect(): Duplex {
    const d = connectInProcess(this.opts.server, this.identity!);
    this.owned.add(d);
    d.once('close', () => this.owned.delete(d));
    return d;
  }

  /** One Socket.IO connection: each WebSocket message travels as one or more pieces (`encodeRt`). */
  private realtime(ch: TunnelChannel) {
    this.rt++;
    const ws = new WebSocket(`ws://${this.host}/socket.io/?EIO=4&transport=websocket`, {
      createConnection: (() => this.connect()) as never,
      perMessageDeflate: false,
      ...(this.language && { headers: { 'accept-language': this.language } }),
    });
    const handle = { destroy: () => ws.terminate() };
    this.owned.add(handle);
    const early: (string | Uint8Array)[] = [];
    let earlyBytes = 0;
    ws.on('open', () => {
      for (const m of early.splice(0)) ws.send(m);
      earlyBytes = 0;
    });
    ws.on('message', (data: Buffer, isBinary) => {
      const m = isBinary
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : data.toString('utf8');
      for (const piece of encodeRt(m)) ch.send(piece);
      if (ch.bufferedAmount >= BUFFER_HIGH) ws.pause();
    });
    ch.onDrain(() => ws.resume());
    const pieces = new RtAssembler();
    ch.onMessage((raw) => {
      let m: string | Uint8Array | null;
      try {
        if (typeof raw === 'string') throw new Error('text piece');
        m = pieces.push(raw);
      } catch {
        return ch.close();
      }
      if (m === null) return;
      if (ws.readyState === WebSocket.OPEN) ws.send(m);
      else if (ws.readyState === WebSocket.CONNECTING) {
        earlyBytes += typeof m === 'string' ? Buffer.byteLength(m) : m.byteLength;
        if (earlyBytes > MAX_EARLY_BYTES) return ch.close();
        early.push(m);
      } else ch.close();
    });
    let closed = false;
    const done = () => {
      if (closed) return;
      closed = true;
      this.owned.delete(handle);
      this.rt = Math.max(0, this.rt - 1);
      ws.terminate();
      ch.close();
    };
    ws.on('close', done);
    ws.on('error', done);
    ch.onClose(done);
  }

  /** Closes the connection and everything opened for it; `code` tells the browser why. */
  end(code: TunnelDenial | null) {
    if (this.over) return;
    this.over = true;
    if (this.refresh) clearTimeout(this.refresh);
    if (code && this.ctl) {
      try {
        send(this.ctl, { t: 'denied', code });
      } catch {
        // The channel is already gone.
      }
    }
    for (const o of [...this.owned]) o.destroy();
    this.owned.clear();
    this.peer.close();
    this.onEnd();
  }
}

interface Stream {
  req: ClientRequest;
  res: IncomingMessage | null;
  /** Response bytes sent and not yet reported used by the browser. */
  inflight: number;
  /** Request body bytes that arrived, and how many were reported written. */
  received: number;
  /** The body length the browser declared, or null when it sends until END; none for GET and HEAD. */
  declared: number | null;
  acked: number;
  written: number;
  /** Response bytes read from the app and not yet sent, held while the window is full. */
  queue: Buffer[];
  ended: boolean;
  done: boolean;
  /** Over the request bytes received, and the digest the browser sent for them. */
  hashIn: Hash;
  digestIn: Buffer | null;
  /** Over the response bytes read from the app; its digest goes just before END. */
  hashOut: Hash;
}

/** Requests over the `http` channel, each a numbered stream, each handed to the app as a real request. */
class HttpStreams {
  private streams = new Map<number, Stream>();
  private over = false;

  constructor(
    private ch: TunnelChannel,
    private host: string,
    private connect: () => Duplex,
  ) {
    ch.onMessage((m) => {
      if (typeof m !== 'string') this.frame(m);
    });
    ch.onDrain(() => {
      for (const [id, s] of this.streams) this.resume(id, s);
    });
    ch.onClose(() => this.destroy());
  }

  private out(type: (typeof FRAME)[keyof typeof FRAME], id: number, payload?: Uint8Array) {
    if (!this.over) this.ch.send(encodeFrame(type, id, payload));
  }

  private reset(id: number, reason?: number) {
    const s = this.streams.get(id);
    this.streams.delete(id);
    if (s) {
      s.done = true;
      s.req.destroy();
      s.res?.destroy();
    }
    this.out(FRAME.RESET, id, reason === undefined ? undefined : new Uint8Array([reason]));
  }

  private frame(data: Uint8Array) {
    const f = decodeFrame(data);
    if (!f) return;
    const s = this.streams.get(f.stream);
    switch (f.type) {
      case FRAME.REQUEST:
        if (s || this.streams.size >= MAX_STREAMS) return this.reset(f.stream);
        return this.open(f.stream, f.payload);
      case FRAME.DATA:
        if (!s) return;
        s.received += f.payload.byteLength;
        s.hashIn.update(f.payload);
        // More than the declared body would reach the app as the start of another request.
        if (s.declared !== null && s.received > s.declared) return this.reset(f.stream);
        // The browser may not send more than the window ahead of what was written.
        if (s.received - s.written > STREAM_WINDOW + MAX_FRAME_PAYLOAD) return this.reset(f.stream);
        s.req.write(Buffer.from(f.payload), () => {
          s.written += f.payload.byteLength;
          const used = s.written - s.acked;
          if (used >= ACK_STEP || s.req.writableLength === 0) {
            s.acked = s.written;
            if (!s.done) this.out(FRAME.ACK, f.stream, encodeAck(used));
          }
        });
        return;
      case FRAME.DIGEST:
        if (s && f.payload.byteLength === 32) s.digestIn = Buffer.from(f.payload);
        return;
      case FRAME.END:
        if (!s) return;
        // A body some byte of which changed on the way is never handed to the app as complete.
        if (s.digestIn) {
          const mine = s.hashIn.digest();
          if (!timingSafeEqual(mine, s.digestIn)) return this.reset(f.stream, RESET_INTEGRITY);
        }
        // A body shorter than declared would leave the app waiting for the rest.
        if (s.declared !== null && s.received !== s.declared) return this.reset(f.stream);
        s.req.end();
        return;
      case FRAME.RESET:
        if (!s) return;
        this.streams.delete(f.stream);
        s.done = true;
        s.req.destroy();
        s.res?.destroy();
        return;
      case FRAME.ACK: {
        const n = decodeAck(f.payload);
        if (!s || n === null) return;
        s.inflight = Math.max(0, s.inflight - n);
        this.resume(f.stream, s);
        return;
      }
    }
  }

  private open(id: number, payload: Uint8Array) {
    let head: RequestHead;
    try {
      head = RequestHead.parse(JSON.parse(new TextDecoder().decode(payload)));
    } catch {
      return this.reset(id);
    }
    const headers: OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(head.headers))
      if (!droppedRequestHeader(k)) headers[k.toLowerCase()] = v;
    headers.host = this.host;
    // A request that declares no length and names no type has no body (an older page's DELETE, say):
    // sent on as a chunked body with no type, the app would refuse it.
    const noBody = head.method === 'GET' || head.method === 'HEAD';
    const length = head.length ?? (noBody || !headers['content-type'] ? 0 : undefined);
    if (length === undefined) headers['transfer-encoding'] = 'chunked';
    else if (!noBody || head.length !== undefined) headers['content-length'] = String(length);
    let req: ClientRequest;
    try {
      // Node writes the request line and headers itself and refuses CR/LF in any of them, so
      // nothing the page sends can add a header the checks above removed.
      req = request({
        method: head.method,
        path: head.path,
        headers,
        createConnection: () => this.connect(),
      });
    } catch {
      return this.reset(id);
    }
    const s: Stream = {
      req,
      res: null,
      inflight: 0,
      received: 0,
      declared: length ?? null,
      acked: 0,
      written: 0,
      queue: [],
      ended: false,
      done: false,
      hashIn: createHash('sha256'),
      digestIn: null,
      hashOut: createHash('sha256'),
    };
    this.streams.set(id, s);
    req.on('error', () => {
      if (!s.done) this.reset(id);
    });
    req.on('response', (res) => {
      s.res = res;
      const headers: ResponseHead['headers'] = {};
      for (const [k, v] of Object.entries(res.headers)) {
        if (v === undefined || (DROPPED_RESPONSE_HEADERS as readonly string[]).includes(k)) continue;
        headers[k] = v;
      }
      let json = JSON.stringify({ status: res.statusCode ?? 502, headers } satisfies ResponseHead);
      if (new TextEncoder().encode(json).byteLength > MAX_FRAME_PAYLOAD) {
        json = JSON.stringify({ status: 502, headers: {} } satisfies ResponseHead);
      }
      this.out(FRAME.RESPONSE, id, new TextEncoder().encode(json));
      res.on('data', (chunk: Buffer) => {
        if (s.done) return;
        s.hashOut.update(chunk);
        s.queue.push(chunk);
        this.pump(id, s);
      });
      res.on('end', () => {
        s.ended = true;
        this.pump(id, s);
      });
      res.on('error', () => {
        if (!s.done) this.reset(id);
      });
    });
  }

  /**
   * Sends what the window allows, a frame at a time; the app's response is paused while anything
   * waits. The app may hand over megabytes in one chunk, so the window is kept here, not per chunk.
   */
  private pump(id: number, s: Stream) {
    while (!s.done && s.queue.length && s.inflight < STREAM_WINDOW && this.ch.bufferedAmount < BUFFER_HIGH) {
      const head = s.queue[0]!;
      const n = Math.min(head.length, MAX_FRAME_PAYLOAD, STREAM_WINDOW - s.inflight);
      this.out(FRAME.DATA, id, head.subarray(0, n));
      s.inflight += n;
      if (n === head.length) s.queue.shift();
      else s.queue[0] = head.subarray(n);
    }
    if (s.done) return;
    if (s.queue.length) return void s.res?.pause();
    if (s.ended) {
      s.done = true;
      this.streams.delete(id);
      this.out(FRAME.DIGEST, id, s.hashOut.digest());
      this.out(FRAME.END, id);
      return;
    }
    s.res?.resume();
  }

  private resume(id: number, s: Stream) {
    this.pump(id, s);
  }

  destroy() {
    if (this.over) return;
    this.over = true;
    for (const s of this.streams.values()) {
      s.done = true;
      s.req.destroy();
      s.res?.destroy();
    }
    this.streams.clear();
    this.ch.close();
  }
}
