import { BUFFER_LOW, CHANNEL } from '@leafbot/shared/tunnel';
import {
  SIGNAL_MAX_MESSAGE_BYTES,
  SignalClose,
  SignalOutbound,
  type IceServer,
  type SignalInbound,
} from '@leafbot/shared/signal';
import type { Channel, Peer } from './channel';
import { IceRecovery, type IceState, type RestartOptions } from './restart';

/** Why a connection to a server could not be set up. */
export type ConnectFailure =
  | 'offline'
  | 'relay'
  | 'ticket'
  | 'revoked'
  | 'busy'
  | 'failed'
  | 'timeout'
  /** The server takes connections from its own network only, and this device is not on it. */
  | 'lan-only';

export class ConnectError extends Error {
  /**
   * `detail`: the step that failed and what the WebRTC stack said, when it said something. Not for
   * deciding anything; it lets a screen show what went wrong on a device nobody can debug.
   */
  constructor(
    readonly code: ConnectFailure,
    readonly detail?: string,
  ) {
    super(detail ? `${code}: ${detail}` : code);
  }
}

/** What an error says, short enough to show on a screen. */
function said(err: unknown): string {
  const text = err instanceof Error ? err.message || err.name : String(err);
  return text.slice(0, 200);
}

/**
 * A candidate from the server as every WebRTC stack takes it. The server's (libdatachannel) come as
 * SDP lines, `a=candidate:…`, with the media section named only by `sdpMid`; the standard form is
 * `candidate:…`, and some stacks also want the section's index. The tunnel has one media section.
 */
export function remoteCandidate(c: {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}): RTCIceCandidateInit {
  return {
    candidate: c.candidate.trim().replace(/^a=/, ''),
    sdpMid: c.sdpMid ?? '0',
    sdpMLineIndex: c.sdpMLineIndex ?? 0,
    ...(c.usernameFragment ? { usernameFragment: c.usernameFragment } : {}),
  };
}

/** The DTLS fingerprint an SDP names (`a=fingerprint:sha-256 AB:...`). */
export function sdpFingerprint(sdp: string | undefined): string {
  const m = /^a=fingerprint:(\S+ [0-9A-Fa-f:]+)\s*$/m.exec(sdp ?? '');
  if (!m) throw new ConnectError('failed');
  return m[1]!;
}

/**
 * One `RTCDataChannel` as a `Channel`; resolves once it is open. The server speaks first on some
 * channels (Socket.IO's open packet on `rt`), and the browser may hand over that message before
 * the channel's `open` event, so before anyone listens: messages are kept until the first listener
 * comes. Lost, Socket.IO would wait out its 20-second timeout before trying again.
 */
export function dataChannel(dc: RTCDataChannel): Promise<Channel> {
  dc.binaryType = 'arraybuffer';
  dc.bufferedAmountLowThreshold = BUFFER_LOW;
  const early: (string | Uint8Array)[] = [];
  let listeners: ((m: string | Uint8Array) => void)[] | null = null;
  dc.addEventListener('message', (e: MessageEvent<string | ArrayBuffer>) => {
    const m = typeof e.data === 'string' ? e.data : new Uint8Array(e.data);
    if (!listeners) early.push(m);
    else for (const cb of listeners) cb(m);
  });
  const ch: Channel = {
    label: dc.label,
    get bufferedAmount() {
      return dc.bufferedAmount;
    },
    send: (d) => {
      if (typeof d === 'string') dc.send(d);
      else dc.send(d as Uint8Array<ArrayBuffer>);
    },
    close: () => dc.close(),
    onMessage: (cb) => {
      if (listeners) return void listeners.push(cb);
      listeners = [cb];
      for (const m of early.splice(0)) cb(m);
    },
    onClose: (cb) => dc.addEventListener('close', () => cb()),
    onDrain: (cb) => dc.addEventListener('bufferedamountlow', () => cb()),
  };
  if (dc.readyState === 'open') return Promise.resolve(ch);
  return new Promise<Channel>((resolve, reject) => {
    dc.addEventListener('open', () => resolve(ch), { once: true });
    dc.addEventListener('close', () => reject(new ConnectError('failed')), { once: true });
  });
}

function closeFailure(code: number): ConnectFailure {
  switch (code) {
    case SignalClose.hostOffline:
      return 'offline';
    case SignalClose.ticketInvalid:
    case SignalClose.ticketReplayed:
      return 'ticket';
    case SignalClose.revoked:
      return 'revoked';
    case SignalClose.busy:
    case SignalClose.rateLimited:
      return 'busy';
    default:
      return 'relay';
  }
}

export interface ConnectOptions {
  /** The relay's signalling address, `wss://…/v1/signal`. */
  relayUrl: string;
  /** A fresh client ticket for the server, for the relay's `hello`. */
  ticket(): Promise<string>;
  /**
   * A fresh client ticket for restarting ICE on a connection that is up, when the relay's resume
   * token ran out; `ticket` by default. Apart from `ticket` so a caller that asks for tickets ahead
   * for its opening is not made to waste one.
   */
  restartTicket?(): Promise<string>;
  /**
   * Tells when the device's network changed (so a restart need not wait for ICE to notice); returns
   * how to stop listening. The browser's `online` and connection events by default, none where the
   * runtime has neither.
   */
  networkChanges?(onChange: () => void): () => void;
  /** Tuning of the restarts after a connection drops; for tests. */
  restart?: Pick<RestartOptions, 'maxRestarts' | 'graceMs' | 'windowMs' | 'settleMs'>;
  /** How long setting up may take, in ms. */
  timeoutMs?: number;
  /**
   * The WebRTC and WebSocket implementations; the globals by default. A runtime without them as
   * globals (Node, React Native before its globals are registered) passes its own.
   */
  rtc?: {
    RTCPeerConnection: typeof RTCPeerConnection;
    WebSocket: typeof WebSocket;
  };
}

/**
 * Sets up a WebRTC connection to a server through the relay: a `hello` with a ticket, the offer,
 * the answer and ICE candidates. The relay sees only this setup; once DTLS is up its socket closes
 * and app data flows between the browser and the server alone.
 */
export async function connectPeer(opts: ConnectOptions): Promise<Peer> {
  const ticket = await opts.ticket();
  const Rtc = opts.rtc?.RTCPeerConnection ?? globalThis.RTCPeerConnection;
  const Ws = opts.rtc?.WebSocket ?? globalThis.WebSocket;
  const ws = new Ws(opts.relayUrl);
  let pc: RTCPeerConnection | null = null;
  const timeoutMs = opts.timeoutMs ?? 40_000;
  // What a restart needs from this setup: the relay's resume token, valid until `expiresAt`.
  const recover: Recover = {
    Ws,
    relayUrl: opts.relayUrl,
    ticket: opts.restartTicket ?? opts.ticket,
    resume: null,
    networkChanges: opts.networkChanges ?? browserNetworkChanges,
    tuning: opts.restart,
  };

  try {
    return await new Promise<Peer>((resolve, reject) => {
      let settled = false;
      const fail = (code: ConnectFailure, detail?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new ConnectError(code, detail));
      };
      const timer = setTimeout(() => fail('timeout'), timeoutMs);
      const send = (msg: SignalInbound) => {
        if (ws.readyState === Ws.OPEN) ws.send(JSON.stringify(msg));
      };
      let ctl: RTCDataChannel | null = null;
      let offerSdp: string | null = null;
      const pendingCandidates: RTCIceCandidateInit[] = [];
      // Everything this side found, sent again with the offer when the server comes back.
      const ownCandidates: SignalInbound[] = [];

      const start = async (iceServers: IceServer[]) => {
        pc = new Rtc({ iceServers });
        const conn = pc;
        // The first channel must exist before the offer, or the offer carries no data section.
        ctl = conn.createDataChannel(CHANNEL.ctl, { ordered: true });
        conn.addEventListener('icecandidate', (e) => {
          const c = e.candidate;
          const msg: SignalInbound = {
            type: 'ice-candidate',
            candidate: c
              ? {
                  candidate: c.candidate,
                  sdpMid: c.sdpMid,
                  sdpMLineIndex: c.sdpMLineIndex,
                  usernameFragment: c.usernameFragment,
                }
              : null,
          };
          ownCandidates.push(msg);
          send(msg);
        });
        conn.addEventListener('connectionstatechange', () => {
          if (conn.connectionState === 'failed') fail('failed', `ice: ${conn.iceConnectionState}`);
        });
        const offer = await conn.createOffer();
        await conn.setLocalDescription(offer);
        offerSdp = conn.localDescription?.sdp ?? offer.sdp ?? null;
        if (!offerSdp) return fail('failed', 'offer: empty');
        send({ type: 'offer', sdp: offerSdp });
        const ctlChannel = ctl;
        dataChannel(ctlChannel).then(
          (first) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(peerOf(conn, first, recover));
          },
          () => fail('failed', 'channel: closed before it opened'),
        );
      };

      ws.addEventListener('open', () => {
        send({ type: 'hello', role: 'client', ticket });
      });
      ws.addEventListener('close', (e) => fail(closeFailure(e.code)));
      ws.addEventListener('error', () => fail('relay'));
      ws.addEventListener('message', (e: MessageEvent<unknown>) => {
        if (typeof e.data !== 'string' || e.data.length > SIGNAL_MAX_MESSAGE_BYTES) return;
        let msg: SignalOutbound;
        try {
          msg = SignalOutbound.parse(JSON.parse(e.data));
        } catch {
          return;
        }
        switch (msg.type) {
          case 'welcome':
            recover.resume = { token: msg.resumeToken, expiresAt: msg.resumeExpiresAt };
            if (!pc) void start(msg.iceServers).catch((e: unknown) => fail('failed', `start: ${said(e)}`));
            return;
          case 'host-online':
            // The relay dropped the offer and the candidates while the server was away (restarting, or
            // gone without the relay noticing yet); both go again. Without the candidates the server
            // knows no address of this browser, cannot let it through its TURN allocation, and the
            // connection fails only when ICE gives up.
            if (!offerSdp) return;
            send({ type: 'offer', sdp: offerSdp });
            for (const c of ownCandidates) send(c);
            return;
          case 'error':
            if (msg.code === 'host-offline') return; // The relay waits for it, up to its own limit.
            return fail('relay');
          case 'answer': {
            if (!pc) return;
            const conn = pc;
            void conn.setRemoteDescription({ type: 'answer', sdp: msg.sdp }).then(
              () => {
                // One candidate this phone or browser cannot use leaves the others to try.
                for (const c of pendingCandidates.splice(0)) void conn.addIceCandidate(c).catch(() => {});
              },
              (e: unknown) => fail('failed', `answer: ${said(e)}`),
            );
            return;
          }
          case 'ice-candidate': {
            if (!pc || !msg.candidate) return;
            const c = remoteCandidate(msg.candidate);
            if (pc.remoteDescription) void pc.addIceCandidate(c).catch(() => {});
            else pendingCandidates.push(c);
            return;
          }
          case 'ice-servers':
            pc?.setConfiguration({ iceServers: msg.iceServers });
            return;
          case 'bye':
            return fail(msg.reason === 'lan-only' ? 'lan-only' : 'busy');
          default:
            return;
        }
      });
    });
  } catch (err) {
    (pc as RTCPeerConnection | null)?.close();
    throw err;
  } finally {
    // The relay is only for the setup; a live connection does not need it.
    ws.close();
  }
}

/** What a restart of ICE needs of the setup that made the connection. */
interface Recover {
  Ws: typeof WebSocket;
  relayUrl: string;
  ticket(): Promise<string>;
  /** The relay's latest resume token for this connection, and when it stops working (Unix seconds). */
  resume: { token: string; expiresAt: number } | null;
  networkChanges(onChange: () => void): () => void;
  tuning: ConnectOptions['restart'];
}

/** The browser's own reports of the network changing: coming back online, and the connection type moving. */
export function browserNetworkChanges(onChange: () => void): () => void {
  const g = globalThis as {
    addEventListener?: (type: string, cb: () => void) => void;
    removeEventListener?: (type: string, cb: () => void) => void;
    navigator?: { connection?: EventTarget };
  };
  if (typeof g.addEventListener !== 'function' || typeof g.removeEventListener !== 'function')
    return () => {};
  const connection = g.navigator?.connection;
  g.addEventListener('online', onChange);
  connection?.addEventListener?.('change', onChange);
  return () => {
    g.removeEventListener?.('online', onChange);
    connection?.removeEventListener?.('change', onChange);
  };
}

const ufrag = (sdp: string | undefined) => /^a=ice-ufrag:(\S+)/m.exec(sdp ?? '')?.[1];

type Welcome = Extract<SignalOutbound, { type: 'welcome' }>;

/**
 * A relay socket for a connection that is already up: the resume token while it still works, so the
 * relay keeps this connection's id, and a fresh ticket otherwise or when the token is refused.
 */
async function reopenRelay(r: Recover, signal: AbortSignal): Promise<{ ws: WebSocket; welcome: Welcome }> {
  const resumable = r.resume !== null && r.resume.expiresAt - 5 > Date.now() / 1000;
  const once = (hello: () => Promise<SignalInbound>) =>
    new Promise<{ ws: WebSocket; welcome: Welcome }>((resolve, reject) => {
      const ws = new r.Ws(r.relayUrl);
      let done = false;
      const onAbort = () => end(new ConnectError('timeout'));
      const end = (err: ConnectError) => {
        if (done) return;
        done = true;
        signal.removeEventListener('abort', onAbort);
        ws.close();
        reject(err);
      };
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort);
      ws.addEventListener('open', () => {
        hello().then(
          (m) => ws.send(JSON.stringify(m)),
          (e: unknown) => end(e instanceof ConnectError ? e : new ConnectError('ticket', said(e))),
        );
      });
      ws.addEventListener('close', (e) => end(new ConnectError(closeFailure(e.code))));
      ws.addEventListener('error', () => end(new ConnectError('relay')));
      ws.addEventListener('message', (e: MessageEvent<unknown>) => {
        if (done || typeof e.data !== 'string' || e.data.length > SIGNAL_MAX_MESSAGE_BYTES) return;
        try {
          const msg = SignalOutbound.parse(JSON.parse(e.data));
          if (msg.type !== 'welcome') return;
          done = true;
          signal.removeEventListener('abort', onAbort);
          resolve({ ws, welcome: msg });
        } catch {
          // Not for this; the next message may be.
        }
      });
    });
  const withTicket = () =>
    once(async () => ({ type: 'hello', role: 'client', ticket: await r.ticket() }) as const);
  if (!resumable) return withTicket();
  try {
    return await once(() => Promise.resolve({ type: 'hello', role: 'client', resume: r.resume!.token }));
  } catch (err) {
    // A token the relay no longer takes (used before, or the relay restarted): a ticket still works.
    if (err instanceof ConnectError && err.code === 'ticket') return withTicket();
    throw err;
  }
}

/**
 * One ICE restart on a connection that is up: a relay socket again, `ice-restart` and an offer with
 * new ICE credentials, the answer, and the candidates both ways, until ICE connects. The same
 * connection carries on, so its channels and what is in flight on them stay. It rejects when the
 * stack cannot restart ICE, the server refuses or answers with another certificate, or the relay is
 * out of reach; `signal` aborts it when the window ends.
 */
async function restartIce(pc: RTCPeerConnection, r: Recover, signal: AbortSignal, pinned: string) {
  const before = ufrag(pc.localDescription?.sdp);
  const offer = await pc.createOffer({ iceRestart: true });
  // A stack that cannot restart (Node's polyfill) hands back the offer it made first.
  if (!offer.sdp || ufrag(offer.sdp) === before) throw new ConnectError('failed', 'restart: not supported');
  const { ws, welcome } = await reopenRelay(r, signal);
  r.resume = { token: welcome.resumeToken, expiresAt: welcome.resumeExpiresAt };
  const cleanup: (() => void)[] = [];
  try {
    try {
      // The TURN credentials from setup may have run out by now.
      pc.setConfiguration({ ...pc.getConfiguration(), iceServers: welcome.iceServers });
    } catch {
      // This stack keeps the servers it has.
    }
    const send = (msg: SignalInbound) => {
      if (ws.readyState === r.Ws.OPEN) ws.send(JSON.stringify(msg));
    };
    await new Promise<void>((resolve, reject) => {
      let answered = false;
      const pending: RTCIceCandidateInit[] = [];
      const on = (t: EventTarget, type: string, cb: (e: never) => void) => {
        t.addEventListener(type, cb as EventListener);
        cleanup.push(() => t.removeEventListener(type, cb as EventListener));
      };
      const settle = () => {
        const s = pc.iceConnectionState;
        if (answered && (s === 'connected' || s === 'completed')) resolve();
      };
      const fail = (err: unknown) =>
        reject(err instanceof ConnectError ? err : new ConnectError('failed', said(err)));
      on(pc, 'icecandidate', (e: RTCPeerConnectionIceEvent) => {
        const c = e.candidate;
        send({
          type: 'ice-candidate',
          candidate: c
            ? {
                candidate: c.candidate,
                sdpMid: c.sdpMid,
                sdpMLineIndex: c.sdpMLineIndex,
                usernameFragment: c.usernameFragment,
              }
            : null,
        });
      });
      on(pc, 'iceconnectionstatechange', settle);
      on(ws, 'close', (e: CloseEvent) => fail(new ConnectError(closeFailure(e.code))));
      on(ws, 'error', () => fail(new ConnectError('relay')));
      const onAbort = () => fail(new ConnectError('timeout'));
      signal.addEventListener('abort', onAbort);
      cleanup.push(() => signal.removeEventListener('abort', onAbort));
      on(ws, 'message', (e: MessageEvent<unknown>) => {
        if (typeof e.data !== 'string' || e.data.length > SIGNAL_MAX_MESSAGE_BYTES) return;
        let msg: SignalOutbound;
        try {
          msg = SignalOutbound.parse(JSON.parse(e.data));
        } catch {
          return;
        }
        switch (msg.type) {
          case 'answer':
            if (answered) return;
            void (async () => {
              // The other end must be the one this connection was made with.
              if (sdpFingerprint(msg.sdp) !== pinned)
                throw new ConnectError('failed', 'restart: answered with another certificate');
              await pc.setRemoteDescription({ type: 'answer', sdp: msg.sdp });
              answered = true;
              for (const c of pending.splice(0)) void pc.addIceCandidate(c).catch(() => {});
              settle();
            })().catch(fail);
            return;
          case 'ice-candidate': {
            if (!msg.candidate) return;
            const c = remoteCandidate(msg.candidate);
            if (answered) void pc.addIceCandidate(c).catch(() => {});
            else pending.push(c);
            return;
          }
          case 'ice-servers':
            try {
              pc.setConfiguration({ ...pc.getConfiguration(), iceServers: msg.iceServers });
            } catch {
              // Kept as they were.
            }
            return;
          case 'bye':
            return fail(
              new ConnectError(
                msg.reason === 'lan-only' ? 'lan-only' : 'failed',
                `restart: ${msg.reason ?? 'refused'}`,
              ),
            );
          case 'error':
            return fail(
              new ConnectError(msg.code === 'host-offline' ? 'offline' : 'failed', `restart: ${msg.code}`),
            );
          default:
            return;
        }
      });
      pc.setLocalDescription(offer).then(() => {
        send({ type: 'ice-restart' });
        send({ type: 'offer', sdp: pc.localDescription?.sdp ?? offer.sdp! });
      }, fail);
    });
  } finally {
    for (const c of cleanup) c();
    ws.close();
  }
}

function peerOf(pc: RTCPeerConnection, ctl: Channel, recover?: Recover): Peer {
  let first: Channel | null = ctl;
  const closers: (() => void)[] = [];
  let closed = false;
  const localFingerprint = sdpFingerprint(pc.localDescription?.sdp);
  const remoteFingerprint = sdpFingerprint(pc.remoteDescription?.sdp);
  // A connection whose path dropped gets restarts before it is given up (see `IceRecovery`), once the
  // server has said it can (`allowRestart`). Until then, and with any server that never says so, a
  // dropped path ends the connection only when ICE fails, as it always did.
  let allowed = false;
  const recovery = recover
    ? new IceRecovery({
        attempt: (signal) => restartIce(pc, recover, signal, remoteFingerprint),
        giveUp: () => close(),
        ...recover.tuning,
      })
    : null;
  let stopListening: (() => void) | undefined;
  const close = () => {
    if (closed) return;
    closed = true;
    recovery?.stop();
    stopListening?.();
    pc.close();
    for (const cb of closers) cb();
  };
  pc.addEventListener('iceconnectionstatechange', () => {
    if (allowed) recovery?.state(pc.iceConnectionState as IceState);
  });
  pc.addEventListener('connectionstatechange', () => {
    if (pc.connectionState === 'closed') return close();
    if (pc.connectionState !== 'failed') return;
    // A path that failed is for the recovery to try again; anything else (DTLS) is final.
    const ice = pc.iceConnectionState;
    if (!allowed || (ice !== 'failed' && ice !== 'disconnected')) close();
  });
  return {
    localFingerprint,
    remoteFingerprint,
    get recovering() {
      return recovery?.recovering ?? false;
    },
    allowRestart: () => {
      if (!recovery || allowed || closed) return;
      allowed = true;
      stopListening = recover?.networkChanges(() => recovery.networkChanged());
      // A path that dropped before the server was heard from is picked up now.
      const ice = pc.iceConnectionState;
      if (ice === 'disconnected' || ice === 'failed') recovery.state(ice as IceState);
    },
    open: (label) => {
      if (label === CHANNEL.ctl && first) {
        const ch = first;
        first = null;
        return Promise.resolve(ch);
      }
      if (closed) return Promise.reject(new ConnectError('failed'));
      return dataChannel(pc.createDataChannel(label, { ordered: true }));
    },
    onClose: (cb) => closers.push(cb),
    close,
  };
}
