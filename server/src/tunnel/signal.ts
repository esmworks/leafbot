import {
  INGRESS_RESPONSE_BODY_MAX_BYTES,
  SignalClose,
  SignalOutbound,
  type IceCandidate,
  type IceServer,
  type SignalInbound,
} from '@leafbot/shared/signal';
import type { z } from 'zod';
import { WebSocket } from 'ws';
import type { TunnelGateway, TunnelPeer } from './gateway';
import { localCandidate, localOnlySdp } from './lan';

/** A browser's ICE candidate as it travels through the relay; null means it has no more. */
export type Candidate = z.infer<typeof IceCandidate>;

/**
 * A WebRTC connection on the server's side, whatever library makes it. The browser offers; the
 * server answers.
 */
export interface RtcConnection extends TunnelPeer {
  /** Takes the browser's offer (the first, or one restarting ICE) and returns the answer. */
  answer(offerSdp: string): Promise<string>;
  addCandidate(candidate: Candidate): void;
  /** Candidates found on this side, to send to the browser; null once there are no more. */
  onCandidate(cb: (candidate: Candidate) => void): void;
  /** DTLS is up: the fingerprints can be read and channels arrive. */
  onConnected(cb: () => void): void;
}

/** A call from the internet the relay passed on (`ingress-request`), and what to answer it with. */
export type IngressCall = Extract<SignalOutbound, { type: 'ingress-request' }>;
export interface IngressAnswer {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export type RtcFactory = (opts: { iceServers: IceServer[] }) => RtcConnection;

export interface SignalOptions {
  /** The relay's signalling address, `wss://…/v1/signal`. */
  url: string;
  /** A fresh `host` ticket from the account service, proving to the relay which server this is. */
  hostTicket(): Promise<string>;
  rtc: RtcFactory;
  gateway: TunnelGateway;
  /**
   * Access changed at the account service (the relay passes its event on): connections the event
   * names must end. Without one the event is ignored.
   */
  onAuthEvent?(ev: {
    epoch: number;
    userId?: string | undefined;
    sessionId?: string | undefined;
    at?: number | undefined;
  }): void;
  /**
   * Answers calls from the internet that the relay passes on (webhooks, mail, Teams). Without one the
   * server says nothing of it in its hello, and the relay sends none.
   */
  onIngress?(call: IngressCall): Promise<IngressAnswer>;
  /** The relay's public address for those calls changed: set when it is told, null when the socket is gone. */
  onIngressUrl?(url: string | null): void;
  /** Connections being set up or open at once; more are refused until some close. */
  maxConnections?: number;
  /**
   * Where the server says it turned a connection away for want of a place (`console.warn` by
   * default). The browser shows only that the server is busy, so this line is what tells the person
   * running the server why nobody could connect.
   */
  warn?(line: string): void;
  /** Unix seconds. */
  now?: () => number;
  /**
   * "Only this network": asked as each connection starts. While it is on, a connection gets no STUN
   * or TURN servers and uses only host candidates on local addresses, so nothing it carries leaves the
   * local network, not even through the relay's TURN server.
   */
  lanOnly?(): boolean;
  /**
   * Whether the WebRTC library restarts ICE on a connection that is up. Without it, `ice-restart` is
   * ignored and an offer under a new id is always a new connection, never one taken over by the
   * certificate it names.
   */
  iceRestart?: boolean;
  /** How long a connection may take to reach DTLS in "only this network", in ms; for tests. */
  lanSetupMs?: number;
  /** Opens the WebSocket; tests pass their own. */
  connect?(url: string): WebSocket;
}

const MIN_RETRY_MS = 1_000;
const MAX_RETRY_MS = 60_000;
/** A connection that does not reach DTLS in this long is given up. */
const SETUP_TIMEOUT_MS = 30_000;
/**
 * In "only this network" a connection that does not reach DTLS in this long is given up with the
 * reason, as the usual cause is a device on another network, which no candidate pair can fix. Short
 * enough that the device is told before its own ICE gives up.
 */
const LAN_SETUP_TIMEOUT_MS = 10_000;
const MAX_CONNECTIONS = 32;
/** The server says it turned connections away at most this often. */
const FULL_WARNING_MS = 60_000;
/** A fresh ticket goes to the relay once this share of its window has passed. */
const REFRESH_AT = 0.6;

/** Closes after which the resume token is of no use and the next hello needs a fresh ticket. */
const FRESH_TICKET = new Set<number>([
  SignalClose.ticketInvalid,
  SignalClose.ticketReplayed,
  SignalClose.revoked,
  SignalClose.timeout,
]);

/** One browser's connection: set up (`setup` set) or open and the gateway's. */
interface Peer {
  rtc: RtcConnection;
  setup: NodeJS.Timeout | null;
  /** The relay's id for the browser; changes when it comes back with a new ticket to restart ICE. */
  cid: string;
  /** The DTLS fingerprint the browser's first offer named, which a restart's offer must name too. */
  fingerprint: string | null;
  /** Taken in "only this network", whatever the setting is later. */
  lan: boolean;
}

const offerFingerprint = (sdp: string) => /^a=fingerprint:(\S+ [0-9A-Fa-f:]+)\s*$/m.exec(sdp)?.[1] ?? null;

/**
 * Keeps the server reachable through the relay: one outgoing WebSocket, opened again with growing
 * pauses when it drops, over which browsers' offers arrive and answers go back. Once a browser's
 * connection is up it belongs to the gateway; the relay sees nothing of it but the setup.
 */
export class SignalClient {
  private ws: WebSocket | null = null;
  private retry = MIN_RETRY_MS;
  private timer: NodeJS.Timeout | null = null;
  private refreshTimer: NodeJS.Timeout | null = null;
  /** Ids that said `ice-restart` and are about to offer: only these may take over an open connection. */
  private restartIntent = new Map<string, NodeJS.Timeout>();
  private stopped = true;
  /** The relay answered `hello` with `welcome` on the open socket, so browsers can reach this server. */
  private welcomed = false;
  private resume: string | null = null;
  private iceServers: IceServer[] = [];
  private ingress: string | null = null;
  private peers = new Map<string, Peer>();
  /** When the server last said it turned a connection away (ms), so a browser retrying does not fill the log. */
  private warnedFullAt = Number.NEGATIVE_INFINITY;

  constructor(private opts: SignalOptions) {}

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    void this.open();
  }

  stop() {
    this.stopped = true;
    for (const t of [this.timer, this.refreshTimer]) if (t) clearTimeout(t);
    this.timer = this.refreshTimer = null;
    this.ws?.terminate();
    this.ws = null;
    this.welcomed = false;
    this.setIngress(null);
    for (const cid of [...this.peers.keys()]) this.drop(cid);
    for (const t of this.restartIntent.values()) clearTimeout(t);
    this.restartIntent.clear();
  }

  private get maxConnections() {
    return this.opts.maxConnections ?? MAX_CONNECTIONS;
  }

  /** Whether the relay accepted this server on the socket that is open now. */
  get connected() {
    return this.welcomed;
  }

  /** Where services on the internet can reach this server through the relay; null when it did not say. */
  get ingressUrl() {
    return this.ingress;
  }

  private setIngress(url: string | null) {
    if (this.ingress === url) return;
    this.ingress = url;
    this.opts.onIngressUrl?.(url);
  }

  /** Connections being set up or open. */
  get size() {
    return this.peers.size;
  }

  private now() {
    return this.opts.now?.() ?? Math.floor(Date.now() / 1000);
  }

  private async open() {
    if (this.stopped) return;
    // A brief drop continues with the resume token; otherwise a fresh ticket proves who this is.
    let hello: SignalInbound;
    const ingress = this.opts.onIngress ? { ingress: true } : {};
    if (this.resume) hello = { type: 'hello', role: 'host', resume: this.resume, ...ingress };
    else {
      try {
        hello = { type: 'hello', role: 'host', ticket: await this.opts.hostTicket(), ...ingress };
      } catch {
        return this.later();
      }
    }
    if (this.stopped) return;
    const ws =
      this.opts.connect?.(this.opts.url) ?? new WebSocket(this.opts.url, { perMessageDeflate: false });
    this.ws = ws;
    ws.on('open', () => this.send(hello));
    ws.on('message', (data: Buffer, isBinary) => {
      if (isBinary) return;
      let msg: SignalOutbound;
      try {
        msg = SignalOutbound.parse(JSON.parse(data.toString('utf8')));
      } catch {
        return;
      }
      void this.handle(msg);
    });
    const lost = (code?: number) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.welcomed = false;
      this.setIngress(null);
      if (this.refreshTimer) clearTimeout(this.refreshTimer);
      this.refreshTimer = null;
      if (code === undefined || FRESH_TICKET.has(code)) this.resume = null;
      // Another socket of this server took over: stay away longer rather than take it back.
      if (code === SignalClose.replaced) this.retry = MAX_RETRY_MS;
      // Open browser connections do not need the relay any more and stay; only setups are lost.
      for (const [cid, p] of this.peers) if (p.setup) this.drop(cid);
      this.later();
    };
    ws.on('close', (code: number) => lost(code));
    ws.on('error', () => lost());
  }

  private later() {
    if (this.stopped || this.timer) return;
    const wait = this.retry * (0.5 + Math.random());
    this.retry = Math.min(this.retry * 2, MAX_RETRY_MS);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.open();
    }, wait);
  }

  private send(msg: SignalInbound) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  /** Sends a fresh ticket before the relay's window for this socket ends. */
  private scheduleRefresh(until: number) {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    const ms = Math.max(1_000, (until - this.now()) * 1000 * REFRESH_AT);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      this.opts.hostTicket().then(
        (ticket) => this.send({ type: 'refresh', ticket }),
        // Without a fresh ticket the relay closes the socket at the window's end and it opens again.
        () => this.scheduleRefresh(this.now() + 10),
      );
    }, ms);
  }

  private async handle(msg: SignalOutbound) {
    switch (msg.type) {
      case 'welcome':
        this.welcomed = true;
        this.retry = MIN_RETRY_MS;
        this.resume = msg.resumeToken;
        this.iceServers = msg.iceServers;
        this.setIngress(this.opts.onIngress ? (msg.ingressUrl ?? null) : null);
        this.scheduleRefresh(msg.resumeExpiresAt);
        return;
      case 'ingress-request':
        if (this.opts.onIngress) void this.answerIngress(msg, this.opts.onIngress);
        return;
      case 'resume-token':
        this.resume = msg.resumeToken;
        this.scheduleRefresh(msg.expiresAt);
        return;
      case 'ice-servers':
        this.iceServers = msg.iceServers;
        return;
      case 'auth-event':
        this.opts.onAuthEvent?.({
          epoch: msg.epoch,
          userId: msg.userId,
          sessionId: msg.sessionId,
          at: msg.at,
        });
        return;
      case 'offer': {
        const cid = msg.connectionId;
        if (!cid) return;
        const restart = this.takeRestart(cid);
        let p =
          this.peers.get(cid) ??
          (restart ? this.restarting(cid, msg.sdp) : null) ??
          this.connectPeer(cid, msg.sdp);
        if (!p) {
          this.warnFull();
          return this.send({ type: 'bye', connectionId: cid, reason: 'busy' });
        }
        const sdp = p.lan ? localOnlySdp(msg.sdp) : msg.sdp;
        try {
          const answer = await p.rtc.answer(sdp);
          if (this.peers.get(p.cid) !== p) return;
          this.send({ type: 'answer', connectionId: p.cid, sdp: p.lan ? localOnlySdp(answer) : answer });
        } catch {
          p = this.peers.get(cid) ?? p;
          // A connection that is up stays as it is when its restart is refused (the library cannot restart
          // ICE with new credentials); the browser is told and opens a new one.
          if (p.setup) this.drop(p.cid);
          else this.send({ type: 'bye', connectionId: p.cid, reason: 'no-restart' });
        }
        return;
      }
      case 'ice-candidate': {
        const p = msg.connectionId ? this.peers.get(msg.connectionId) : undefined;
        if (!p) return;
        // The end of candidates (null) passes; anything else outside the local network does not.
        if (p.lan && msg.candidate && !localCandidate(msg.candidate.candidate)) return;
        p.rtc.addCandidate(msg.candidate);
        return;
      }
      case 'bye':
        // Before DTLS the browser gave up; after it, the connection is the gateway's to close.
        if (msg.connectionId && this.peers.get(msg.connectionId)?.setup) this.drop(msg.connectionId, false);
        return;
      // The browser's signalling socket coming and going does not touch its WebRTC connection;
      // an ICE restart arrives as a new offer.
      case 'ice-restart': {
        // What follows from this id is a restart of a connection that is up, not a new one: a browser that
        // opens a new connection with the same certificate must not be taken for one.
        if (!this.opts.iceRestart || !msg.connectionId) return;
        const cid = msg.connectionId;
        // No more waiting at once than there may be connections; any further one is ignored.
        if (!this.restartIntent.has(cid) && this.restartIntent.size >= this.maxConnections) return;
        clearTimeout(this.restartIntent.get(cid));
        this.restartIntent.set(
          cid,
          setTimeout(() => this.restartIntent.delete(cid), 30_000),
        );
        return;
      }
      case 'peer-joined':
      case 'peer-left':
      case 'host-online':
      case 'host-offline':
      case 'answer':
      case 'error':
        return;
    }
  }

  private async answerIngress(call: IngressCall, answer: (call: IngressCall) => Promise<IngressAnswer>) {
    let out: IngressAnswer;
    try {
      out = await answer(call);
    } catch {
      out = { status: 500, headers: {}, body: '{"error":"server"}' };
    }
    // The relay refuses a longer body outright, which would leave the caller waiting. A cut one would
    // reach it as broken JSON, so the status goes with a short word of its own instead.
    if (Buffer.byteLength(out.body) > INGRESS_RESPONSE_BODY_MAX_BYTES) {
      out = {
        status: out.status,
        headers: { 'content-type': 'application/json' },
        body: '{"error":"response-too-large"}',
      };
    }
    this.send({
      type: 'ingress-response',
      requestId: call.requestId,
      status: out.status,
      headers: out.headers,
      body: out.body,
    });
  }

  private takeRestart(cid: string): boolean {
    const t = this.restartIntent.get(cid);
    if (!t) return false;
    clearTimeout(t);
    this.restartIntent.delete(cid);
    return true;
  }

  /**
   * An offer under an id nobody is known by, from a browser whose connection is up and which came back
   * with a new ticket (its resume token ran out) to restart ICE: it names the DTLS certificate that
   * connection was made with. The connection moves to the new id.
   */
  private restarting(cid: string, sdp: string): Peer | null {
    const fp = offerFingerprint(sdp);
    if (!fp) return null;
    for (const [old, p] of this.peers) {
      if (p.setup || p.fingerprint !== fp) continue;
      this.peers.delete(old);
      p.cid = cid;
      this.peers.set(cid, p);
      return p;
    }
    return null;
  }

  /** Says, at most once a minute, that every place for a connection is taken. */
  private warnFull() {
    const now = Date.now();
    if (now - this.warnedFullAt < FULL_WARNING_MS) return;
    this.warnedFullAt = now;
    (this.opts.warn ?? console.warn)(
      `tunnel: turned a connection away, all ${this.maxConnections} connections are in use`,
    );
  }

  private connectPeer(cid: string, sdp: string): Peer | null {
    if (this.peers.size >= this.maxConnections) return null;
    const lan = this.opts.lanOnly?.() ?? false;
    const rtc = this.opts.rtc({ iceServers: lan ? [] : this.iceServers });
    const setup = setTimeout(
      () => this.drop(p.cid, true, lan ? 'lan-only' : undefined),
      lan ? (this.opts.lanSetupMs ?? LAN_SETUP_TIMEOUT_MS) : SETUP_TIMEOUT_MS,
    );
    const p: Peer = { rtc, setup, cid, fingerprint: offerFingerprint(sdp), lan };
    this.peers.set(cid, p);
    rtc.onCandidate((candidate) => {
      if (lan && candidate && !localCandidate(candidate.candidate)) return;
      this.send({ type: 'ice-candidate', connectionId: p.cid, candidate });
    });
    rtc.onConnected(() => {
      if (this.peers.get(p.cid) !== p || !p.setup) return;
      clearTimeout(p.setup);
      p.setup = null;
      this.opts.gateway.accept(rtc);
    });
    rtc.onClose(() => {
      if (this.peers.get(p.cid) !== p) return;
      if (p.setup) clearTimeout(p.setup);
      this.peers.delete(p.cid);
    });
    return p;
  }

  private drop(cid: string, tell = true, reason?: string) {
    const p = this.peers.get(cid);
    if (!p) return;
    if (p.setup) clearTimeout(p.setup);
    this.peers.delete(cid);
    p.rtc.close();
    if (tell) this.send({ type: 'bye', connectionId: cid, ...(reason ? { reason } : {}) });
  }
}
