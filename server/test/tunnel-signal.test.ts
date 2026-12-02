import type { AddressInfo } from 'node:net';
import { SignalClose, type SignalInbound, type SignalOutbound } from '@leafbot/shared/signal';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import type { TunnelChannel, TunnelGateway } from '../src/tunnel/gateway';
import { SignalClient, type Candidate, type RtcConnection, type SignalOptions } from '../src/tunnel/signal';

const CID1 = 'conn_000000000001';
const CID2 = 'conn_000000000002';
const CID3 = 'conn_000000000003';
const NOW = 1_800_000_000;

/** The relay's side, as the server sees it. */
async function relay() {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.once('listening', r));
  const got: SignalInbound[] = [];
  const sockets: WebSocket[] = [];
  wss.on('connection', (ws) => {
    sockets.push(ws);
    ws.on('message', (m: Buffer) => got.push(JSON.parse(m.toString()) as SignalInbound));
  });
  return {
    url: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/v1/signal`,
    got,
    sockets,
    say: (m: SignalOutbound) => sockets.at(-1)!.send(JSON.stringify(m)),
    welcome: (resumeToken = 'res_1', resumeExpiresAt = NOW + 600) =>
      sockets.at(-1)!.send(
        JSON.stringify({
          type: 'welcome',
          role: 'host',
          resumeToken,
          resumeExpiresAt,
          iceServers: [{ urls: ['turn:turn.example'] }],
          iceServersExpireAt: NOW + 3600,
        } satisfies SignalOutbound),
      ),
    close: () => new Promise<void>((r) => wss.close(() => r())),
  };
}

class FakeRtc implements RtcConnection {
  localFingerprint = 'sha-256 AA';
  remoteFingerprint = 'sha-256 BB';
  closed = false;
  /** Refuses offers after the first, as libdatachannel does one that changes the ICE credentials. */
  refuseRestart = false;
  candidates: Candidate[] = [];
  offers: string[] = [];
  private cbs = {
    candidate: [] as ((c: Candidate) => void)[],
    connected: [] as (() => void)[],
    close: [] as (() => void)[],
  };
  constructor(readonly iceServers: unknown) {}
  async answer(offer: string) {
    if (this.refuseRestart && this.offers.length > 0) throw new Error('Invalid ICE settings from remote SDP');
    this.offers.push(offer);
    return answerWith ?? `answer-to:${offer}`;
  }
  addCandidate(c: Candidate) {
    this.candidates.push(c);
  }
  onCandidate(cb: (c: Candidate) => void) {
    this.cbs.candidate.push(cb);
  }
  onConnected(cb: () => void) {
    this.cbs.connected.push(cb);
  }
  onChannel(_cb: (ch: TunnelChannel) => void) {}
  onClose(cb: () => void) {
    this.cbs.close.push(cb);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    for (const cb of this.cbs.close) cb();
  }
  emitCandidate(c: string) {
    for (const cb of this.cbs.candidate) cb({ candidate: c, sdpMid: '0' });
  }
  connect() {
    for (const cb of this.cbs.connected) cb();
  }
}

/** What the next answers say, when a test needs them to carry something. */
let answerWith: string | null = null;

const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
};

let cleanup: (() => unknown)[] = [];
afterEach(async () => {
  answerWith = null;
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

function setup(r: Awaited<ReturnType<typeof relay>>, now = () => NOW, extra: Partial<SignalOptions> = {}) {
  const rtcs: FakeRtc[] = [];
  const accepted: unknown[] = [];
  const tickets = { n: 0 };
  const gateway = { accept: (p: unknown) => accepted.push(p) } as unknown as TunnelGateway;
  const client = new SignalClient({
    url: r.url,
    hostTicket: async () => `host-ticket-${++tickets.n}`,
    rtc: ({ iceServers }) => {
      const rtc = new FakeRtc(iceServers);
      rtcs.push(rtc);
      return rtc;
    },
    gateway,
    maxConnections: 2,
    now,
    ...extra,
  });
  cleanup.push(() => client.stop());
  client.start();
  return { client, rtcs, accepted, tickets };
}

const hellos = (got: SignalInbound[]) => got.filter((m) => m.type === 'hello');

describe('SignalClient', () => {
  it('says hello as the host, answers an offer and hands the connection to the gateway', async () => {
    const r = await relay();
    cleanup.push(r.close);
    const { client, rtcs, accepted } = setup(r);
    await until(() => r.got.length > 0);
    expect(r.got[0]).toEqual({ type: 'hello', role: 'host', ticket: 'host-ticket-1' });
    r.welcome();
    r.say({ type: 'peer-joined', connectionId: CID1 });
    r.say({ type: 'offer', connectionId: CID1, sdp: 'OFFER' });
    await until(() => r.got.some((m) => m.type === 'answer'));
    expect(r.got).toContainEqual({ type: 'answer', connectionId: CID1, sdp: 'answer-to:OFFER' });
    // The TURN servers from the welcome are the ones the connection uses.
    expect(rtcs[0]!.iceServers).toEqual([{ urls: ['turn:turn.example'] }]);
    r.say({
      type: 'ice-candidate',
      connectionId: CID1,
      candidate: { candidate: 'candidate:1', sdpMid: '0' },
    });
    await until(() => rtcs[0]!.candidates.length === 1);
    rtcs[0]!.emitCandidate('candidate:2');
    await until(() => r.got.some((m) => m.type === 'ice-candidate'));
    expect(r.got).toContainEqual({
      type: 'ice-candidate',
      connectionId: CID1,
      candidate: { candidate: 'candidate:2', sdpMid: '0' },
    });
    rtcs[0]!.connect();
    expect(accepted).toEqual([rtcs[0]]);
    // An ICE restart is a new offer on the same connection.
    r.say({ type: 'offer', connectionId: CID1, sdp: 'RESTART' });
    await until(() => rtcs[0]!.offers.length === 2);
    expect(rtcs.length).toBe(1);
    expect(client.size).toBe(1);
  });

  it('says whether the relay accepted it, and hands access changes on', async () => {
    const r = await relay();
    cleanup.push(r.close);
    const events: unknown[] = [];
    const client = new SignalClient({
      url: r.url,
      hostTicket: async () => 'host-ticket-1',
      rtc: () => new FakeRtc([]),
      gateway: {} as unknown as TunnelGateway,
      onAuthEvent: (ev) => events.push(ev),
      now: () => NOW,
    });
    cleanup.push(() => client.stop());
    client.start();
    await until(() => r.got.length > 0);
    // The socket is open and said hello, but the relay has not taken the server yet.
    expect(client.connected).toBe(false);
    r.welcome();
    await until(() => client.connected);
    r.say({ type: 'auth-event', epoch: 5, userId: 'acct_alice123' });
    r.say({ type: 'auth-event', epoch: 6 });
    await until(() => events.length === 2);
    expect(events).toEqual([
      { epoch: 5, userId: 'acct_alice123', sessionId: undefined },
      { epoch: 6, userId: undefined, sessionId: undefined },
    ]);
    // A dropped socket is not connected any more.
    r.sockets.at(-1)!.terminate();
    await until(() => !client.connected);
  });

  it('ignores an access change when nothing listens for it', async () => {
    const r = await relay();
    cleanup.push(r.close);
    const { client } = setup(r);
    await until(() => r.got.length > 0);
    r.welcome();
    r.say({ type: 'auth-event', epoch: 5 });
    r.say({ type: 'peer-joined', connectionId: CID1 });
    await until(() => client.connected);
    expect(client.size).toBe(0);
  });

  it('refuses connections beyond the limit', async () => {
    const r = await relay();
    cleanup.push(r.close);
    setup(r);
    await until(() => r.got.length > 0);
    r.welcome();
    for (const cid of [CID1, CID2, CID3]) r.say({ type: 'offer', connectionId: cid, sdp: 'OFFER' });
    await until(() => r.got.some((m) => m.type === 'bye'));
    expect(r.got).toContainEqual({ type: 'bye', connectionId: CID3, reason: 'busy' });
  });

  it('says it turned a connection away once, not at every retry, and takes one again when a place frees', async () => {
    const r = await relay();
    cleanup.push(r.close);
    const warned: string[] = [];
    const { rtcs } = setup(r, () => NOW, { warn: (line) => warned.push(line) });
    await until(() => r.got.length > 0);
    r.welcome();
    for (const cid of [CID1, CID2, CID3, 'conn_000000000004']) {
      r.say({ type: 'offer', connectionId: cid, sdp: 'OFFER' });
    }
    await until(() => r.got.filter((m) => m.type === 'bye').length === 2);
    expect(warned).toEqual(['tunnel: turned a connection away, all 2 connections are in use']);
    // A connection that ends frees its place for the next browser.
    rtcs[0]!.close();
    r.say({ type: 'offer', connectionId: 'conn_000000000005', sdp: 'OFFER' });
    await until(() => rtcs.length === 3);
    await until(() => r.got.some((m) => m.type === 'answer' && m.connectionId === 'conn_000000000005'));
  });

  it('sends a fresh ticket before the relay’s window ends', async () => {
    const r = await relay();
    cleanup.push(r.close);
    setup(r);
    await until(() => r.got.length > 0);
    // A window that ends in two seconds: the refresh goes out after about a second.
    r.welcome('res_1', NOW + 2);
    await until(() => r.got.some((m) => m.type === 'refresh'), 4000);
    expect(r.got.find((m) => m.type === 'refresh')).toEqual({ type: 'refresh', ticket: 'host-ticket-2' });
  });

  it('resumes after a brief drop, keeping open connections', async () => {
    const r = await relay();
    cleanup.push(r.close);
    const { rtcs, client } = setup(r);
    await until(() => r.got.length > 0);
    r.welcome('res_1');
    r.say({ type: 'offer', connectionId: CID1, sdp: 'A' });
    r.say({ type: 'offer', connectionId: CID2, sdp: 'B' });
    await until(() => rtcs.length === 2);
    rtcs[0]!.connect();
    r.sockets.at(-1)!.terminate();
    await until(() => hellos(r.got).length === 2, 5000);
    expect(hellos(r.got).at(-1)).toEqual({ type: 'hello', role: 'host', resume: 'res_1' });
    // The open connection stays; the one still being set up is given up.
    expect(rtcs[0]!.closed).toBe(false);
    expect(rtcs[1]!.closed).toBe(true);
    expect(client.size).toBe(1);
  });

  it('needs a fresh ticket again when the relay refused the resume', async () => {
    const r = await relay();
    cleanup.push(r.close);
    setup(r);
    await until(() => r.got.length > 0);
    r.welcome('res_1');
    await until(() => r.sockets.length === 1);
    r.sockets.at(-1)!.close(SignalClose.ticketInvalid, 'ticket-invalid');
    await until(() => hellos(r.got).length === 2, 5000);
    expect(hellos(r.got).at(-1)).toEqual({ type: 'hello', role: 'host', ticket: 'host-ticket-2' });
  });
  describe('restarting ICE on a connection that is up', () => {
    const FP = 'sha-256 AB:CD';
    const offer = (ufrag: string) => `v=0\r\na=ice-ufrag:${ufrag}\r\na=fingerprint:${FP}\r\n`;

    it('takes no connection over while the library cannot restart ICE', async () => {
      const r = await relay();
      cleanup.push(r.close);
      const { rtcs, client } = setup(r);
      await until(() => r.got.length > 0);
      r.welcome();
      r.say({ type: 'offer', connectionId: CID1, sdp: offer('a') });
      await until(() => rtcs.length === 1);
      rtcs[0]!.connect();
      // Another browser naming the same certificate gets a connection of its own, not this one.
      r.say({ type: 'ice-restart', connectionId: CID2 });
      r.say({ type: 'offer', connectionId: CID2, sdp: offer('b') });
      await until(() => rtcs.length === 2);
      expect(rtcs[0]!.offers.length).toBe(1);
      expect(client['restartIntent'].size).toBe(0);
    });

    it('keeps no more restarts waiting than there may be connections', async () => {
      const r = await relay();
      cleanup.push(r.close);
      const { client } = setup(r, () => NOW, { iceRestart: true });
      await until(() => r.got.length > 0);
      r.welcome();
      for (let i = 0; i < 10; i++)
        r.say({ type: 'ice-restart', connectionId: `restart-id-${String(i).padStart(8, '0')}` });
      r.say({ type: 'ice-restart', connectionId: CID1 });
      await until(() => client['restartIntent'].size > 0);
      await new Promise((res) => setTimeout(res, 50));
      // maxConnections is 2 in these tests.
      expect(client['restartIntent'].size).toBe(2);
    });

    it('keeps the connection when it is refused, and tells the browser', async () => {
      const r = await relay();
      cleanup.push(r.close);
      const { rtcs, client } = setup(r, () => NOW, { iceRestart: true });
      await until(() => r.got.length > 0);
      r.welcome();
      r.say({ type: 'offer', connectionId: CID1, sdp: offer('a') });
      await until(() => rtcs.length === 1);
      rtcs[0]!.connect();
      rtcs[0]!.refuseRestart = true;
      r.say({ type: 'ice-restart', connectionId: CID1 });
      r.say({ type: 'offer', connectionId: CID1, sdp: offer('b') });
      await until(() => r.got.some((m) => m.type === 'bye'));
      expect(r.got).toContainEqual({ type: 'bye', connectionId: CID1, reason: 'no-restart' });
      expect(rtcs[0]!.closed).toBe(false);
      expect(client.size).toBe(1);
    });

    it('finds the connection again under a new id by the certificate it was made with', async () => {
      const r = await relay();
      cleanup.push(r.close);
      const { rtcs, client } = setup(r, () => NOW, { iceRestart: true });
      await until(() => r.got.length > 0);
      r.welcome();
      r.say({ type: 'offer', connectionId: CID1, sdp: offer('a') });
      await until(() => rtcs.length === 1);
      rtcs[0]!.connect();
      r.say({ type: 'ice-restart', connectionId: CID2 });
      r.say({ type: 'offer', connectionId: CID2, sdp: offer('b') });
      await until(() => r.got.filter((m) => m.type === 'answer').length === 2);
      expect(rtcs.length).toBe(1);
      expect(rtcs[0]!.offers.length).toBe(2);
      expect(r.got.at(-1)).toMatchObject({ type: 'answer', connectionId: CID2 });
      // What the connection finds now goes to the browser by its new id.
      rtcs[0]!.emitCandidate('candidate:9');
      await until(() => r.got.some((m) => m.type === 'ice-candidate'));
      expect(r.got.at(-1)).toMatchObject({ type: 'ice-candidate', connectionId: CID2 });
      expect(client.size).toBe(1);
    });

    it('opens a new connection for a browser that made one with the same certificate, without saying it restarts', async () => {
      const r = await relay();
      cleanup.push(r.close);
      const { rtcs, client } = setup(r, () => NOW, { iceRestart: true });
      await until(() => r.got.length > 0);
      r.welcome();
      r.say({ type: 'offer', connectionId: CID1, sdp: offer('a') });
      await until(() => rtcs.length === 1);
      rtcs[0]!.connect();
      // A full rebuild while the old connection is still open: the same certificate, a new id.
      r.say({ type: 'offer', connectionId: CID2, sdp: offer('b') });
      await until(() => rtcs.length === 2);
      expect(rtcs[0]!.offers.length).toBe(1);
      expect(rtcs[0]!.closed).toBe(false);
      expect(client.size).toBe(2);
    });

    it('does not hand a connection to an offer naming another certificate, or one still being set up', async () => {
      const r = await relay();
      cleanup.push(r.close);
      const { rtcs, client } = setup(r, () => NOW, { iceRestart: true });
      await until(() => r.got.length > 0);
      r.welcome();
      r.say({ type: 'offer', connectionId: CID1, sdp: offer('a') });
      await until(() => rtcs.length === 1);
      // Not up yet: a second offer with the same certificate is a new connection, restart or not.
      r.say({ type: 'ice-restart', connectionId: CID2 });
      r.say({ type: 'offer', connectionId: CID2, sdp: offer('b') });
      await until(() => rtcs.length === 2);
      rtcs[0]!.connect();
      r.say({ type: 'ice-restart', connectionId: CID3 });
      r.say({ type: 'offer', connectionId: CID3, sdp: 'v=0\r\na=fingerprint:sha-256 FF:FF\r\n' });
      await until(() => r.got.some((m) => m.type === 'bye'));
      expect(r.got).toContainEqual({ type: 'bye', connectionId: CID3, reason: 'busy' });
      expect(client.size).toBe(2);
    });
  });

  describe('only this network', () => {
    const OFFER =
      'v=0\r\na=candidate:1 1 udp 1 192.168.1.5 5000 typ host\r\na=candidate:2 1 udp 1 203.0.113.9 5000 typ srflx raddr 0.0.0.0 rport 0\r\na=mid:0\r\n';

    it('gives the connection no STUN or TURN servers and only local candidates', async () => {
      const r = await relay();
      cleanup.push(r.close);
      const { rtcs } = setup(r, () => NOW, { lanOnly: () => true });
      await until(() => r.got.length > 0);
      r.welcome();
      r.say({ type: 'offer', connectionId: CID1, sdp: OFFER });
      await until(() => r.got.some((m) => m.type === 'answer'));
      expect(rtcs[0]!.iceServers).toEqual([]);
      expect(rtcs[0]!.offers[0]).toContain('192.168.1.5');
      expect(rtcs[0]!.offers[0]).not.toContain('203.0.113.9');
      expect(rtcs[0]!.offers[0]).toContain('a=mid:0');

      for (const c of [
        'candidate:3 1 udp 1 203.0.113.9 5000 typ srflx',
        'candidate:4 1 udp 1 10.0.0.2 5000 typ relay',
        'candidate:5 1 udp 1 8.8.8.8 5000 typ host',
        'candidate:6 1 udp 1 fe80::1 5000 typ host',
      ])
        r.say({ type: 'ice-candidate', connectionId: CID1, candidate: { candidate: c, sdpMid: '0' } });
      r.say({ type: 'ice-candidate', connectionId: CID1, candidate: null });
      await until(() => rtcs[0]!.candidates.length === 2);
      expect(rtcs[0]!.candidates.map((c) => c?.candidate)).toEqual([
        'candidate:6 1 udp 1 fe80::1 5000 typ host',
        undefined,
      ]);

      // Found here: only local ones go to the browser.
      rtcs[0]!.emitCandidate('candidate:7 1 udp 1 198.51.100.4 5000 typ srflx');
      rtcs[0]!.emitCandidate('candidate:8 1 udp 1 192.168.1.9 5000 typ host');
      await until(() => r.got.some((m) => m.type === 'ice-candidate'));
      const sent = r.got.filter((m) => m.type === 'ice-candidate');
      expect(sent.length).toBe(1);
      expect(sent[0]).toMatchObject({ candidate: { candidate: expect.stringContaining('192.168.1.9') } });
    });

    it('answers with local candidates only', async () => {
      const r = await relay();
      cleanup.push(r.close);
      setup(r, () => NOW, { lanOnly: () => true });
      await until(() => r.got.length > 0);
      r.welcome();
      answerWith =
        'v=0\r\na=candidate:1 1 udp 1 192.168.1.9 5000 typ host\r\na=candidate:2 1 udp 1 198.51.100.4 5000 typ srflx\r\n';
      r.say({ type: 'offer', connectionId: CID1, sdp: OFFER });
      await until(() => r.got.some((m) => m.type === 'answer'));
      const sent = r.got.find((m) => m.type === 'answer');
      expect(sent).toMatchObject({ sdp: expect.stringContaining('192.168.1.9') });
      expect(JSON.stringify(sent)).not.toContain('198.51.100.4');
    });

    it('gives up a connection that does not come up, saying why, sooner than the usual wait', async () => {
      const r = await relay();
      cleanup.push(r.close);
      const { rtcs, client } = setup(r, () => NOW, { lanOnly: () => true, lanSetupMs: 50 });
      await until(() => r.got.length > 0);
      r.welcome();
      r.say({ type: 'offer', connectionId: CID1, sdp: OFFER });
      await until(() => r.got.some((m) => m.type === 'bye'));
      expect(r.got).toContainEqual({ type: 'bye', connectionId: CID1, reason: 'lan-only' });
      expect(rtcs[0]!.closed).toBe(true);
      expect(client.size).toBe(0);
    });

    it('uses the relay’s servers while the setting is off, and follows it for each new connection', async () => {
      const r = await relay();
      cleanup.push(r.close);
      let on = false;
      const { rtcs } = setup(r, () => NOW, { lanOnly: () => on });
      await until(() => r.got.length > 0);
      r.welcome();
      r.say({ type: 'offer', connectionId: CID1, sdp: OFFER });
      await until(() => rtcs.length === 1);
      on = true;
      r.say({ type: 'offer', connectionId: CID2, sdp: OFFER });
      await until(() => rtcs.length === 2);
      expect(rtcs[0]!.iceServers).toEqual([{ urls: ['turn:turn.example'] }]);
      expect(rtcs[1]!.iceServers).toEqual([]);
    });
  });
});
