import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { CHANNEL, ed25519ThumbprintInput, proofMessage, type CtlToClient } from '@leafbot/shared/tunnel';
import type { SignalOutbound } from '@leafbot/shared/signal';
import { eq, like } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { schema } from '../src/db';
import { AccountHost } from '../src/tunnel/host';
import type { Candidate, RtcConnection } from '../src/tunnel/signal';
import { CLIENT_FP, FakePeer, SERVER_FP, type End } from './tunnel-fakes';
import { testServer, waitFor, type TestServer } from './helpers';

const ISSUER = 'https://accounts.example';
const CODE = 'ABCDE-FGHJK-LMNPQ-RSTUV';
const issuerKey = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const jwk = { ...issuerKey.publicKey.export({ format: 'jwk' }), kid: 'k1' };

/** A WebRTC connection that is a `FakePeer` with the setup half the relay's side drives. */
class FakeRtc extends FakePeer implements RtcConnection {
  private connectedCb: (() => void) | null = null;
  async answer(offer: string) {
    return `answer-to:${offer}`;
  }
  addCandidate(_c: Candidate) {}
  onCandidate(_cb: (c: Candidate) => void) {}
  onConnected(cb: () => void) {
    this.connectedCb = cb;
  }
  connect() {
    this.connectedCb?.();
  }
}

function device() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const x = publicKey.export({ format: 'jwk' }).x!;
  return { privateKey, x, jkt: createHash('sha256').update(ed25519ThumbprintInput(x)).digest('base64url') };
}

describe('the server and the relay’s access events', () => {
  let t: TestServer;
  const stops: (() => unknown)[] = [];
  beforeAll(async () => {
    t = await testServer();
    await t.app.ready();
  });
  afterAll(async () => {
    await t.dispose();
  });
  beforeEach(async () => {
    // Each test links a server of its own, with its own counter.
    const { db } = t.services.ctx;
    await db.delete(schema.kv).where(like(schema.kv.key, 'tunnel-epoch:%'));
    await db.delete(schema.kv).where(eq(schema.kv.key, 'account-host'));
  });
  afterEach(async () => {
    for (const s of stops.splice(0).reverse()) await s();
  });

  let tickets = 0;
  /** A ticket the account service would sign for `acct_alice123` on this server. */
  const clientTicket = (hostId: string, hkey: string, jkt: string, claims: Record<string, unknown> = {}) => {
    const now = Math.floor(Date.now() / 1000);
    const h = Buffer.from(JSON.stringify({ alg: 'ES256', kid: 'k1' })).toString('base64url');
    const p = Buffer.from(
      JSON.stringify({
        iss: ISSUER,
        aud: hostId,
        sub: 'acct_alice123',
        kind: 'client',
        sid: 'sess_alice123',
        jti: `jti_${String(++tickets).padStart(8, '0')}_${randomBytes(4).toString('hex')}`,
        iat: now,
        exp: now + 60,
        role: 'member',
        mid: 'mem_alice123',
        epoch: 1,
        cnf: { jkt },
        hkey,
        ...claims,
      }),
    ).toString('base64url');
    const sig = sign('sha256', Buffer.from(`${h}.${p}`), {
      key: issuerKey.privateKey,
      dsaEncoding: 'ieee-p1363',
    });
    return `${h}.${p}.${sig.toString('base64url')}`;
  };

  /** The account service and the relay, as far as a server meets them. */
  async function world() {
    const claimed: { publicKey?: string } = {};
    const account = { epoch: 1 };
    const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const json = (status: number, body: unknown) =>
        new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
      if (url === `${ISSUER}/v1/host/claim`) {
        const b = JSON.parse(String(init?.body)) as { hostId: string; publicKey: string };
        claimed.publicKey = b.publicKey;
        return json(201, { hostId: b.hostId, machineToken: 'mt_secret', credentialId: 'cred_1' });
      }
      if (url === `${ISSUER}/v1/host/ticket`)
        return json(200, { ticket: `host-ticket-${++tickets}`, expiresAt: 0, epoch: account.epoch });
      if (url === `${ISSUER}/.well-known/jwks.json`) return json(200, { keys: [jwk] });
      return json(404, { error: 'not_found' });
    }) as typeof fetch;

    const relay = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise((r) => relay.once('listening', r));
    stops.push(() => new Promise<void>((r) => relay.close(() => r())));
    const sockets: WebSocket[] = [];
    stops.push(() => sockets.forEach((ws) => ws.terminate()));
    const hellos: Record<string, unknown>[] = [];
    let holdWelcome = false;
    const welcome = (ws: WebSocket) =>
      ws.send(
        JSON.stringify({
          type: 'welcome',
          role: 'host',
          resumeToken: 'res_1',
          resumeExpiresAt: Math.floor(Date.now() / 1000) + 600,
          iceServers: [],
          iceServersExpireAt: Math.floor(Date.now() / 1000) + 3600,
        } satisfies SignalOutbound),
      );
    relay.on('connection', (ws) => {
      sockets.push(ws);
      ws.on('message', (m) => {
        const msg = JSON.parse(String(m)) as Record<string, unknown>;
        if (msg.type !== 'hello') return;
        hellos.push(msg);
        if (!holdWelcome) welcome(ws);
      });
    });
    const rtcs: FakeRtc[] = [];
    const host = () =>
      new AccountHost({
        db: t.services.ctx.db,
        vault: t.services.vault,
        server: t.app.server,
        config: {
          issuer: ISSUER,
          relayUrl: `ws://127.0.0.1:${(relay.address() as AddressInfo).port}/v1/signal`,
          webHost: 'www.leafbot.app',
        },
        rtc: () => {
          const rtc = new FakeRtc();
          rtcs.push(rtc);
          return rtc;
        },
        fetcher,
      });
    return {
      claimed,
      account,
      host,
      rtcs,
      sockets,
      hellos,
      hold: (v: boolean) => (holdWelcome = v),
      welcome,
      say: (m: SignalOutbound) => sockets.at(-1)!.send(JSON.stringify(m)),
    };
  }

  /** Opens a connection like a browser does and proves it with a fresh ticket; resolves with its channel. */
  async function signIn(
    w: Awaited<ReturnType<typeof world>>,
    hostId: string,
    claims: Record<string, unknown> = {},
  ) {
    const before = w.rtcs.length;
    w.say({ type: 'offer', connectionId: `conn_00000000000${before + 1}`, sdp: 'OFFER' });
    await waitFor(async () => w.rtcs.length > before);
    const rtc = w.rtcs[before]!;
    rtc.connect();
    const ctl = rtc.open(CHANNEL.ctl);
    const read = new Promise<CtlToClient>((r) => ctl.onMessage((m) => r(JSON.parse(m as string))));
    const challenge = await read;
    if (challenge.t !== 'challenge') throw new Error('expected a challenge');
    const d = device();
    const ticket = clientTicket(hostId, w.claimed.publicKey!, d.jkt, claims);
    const said: CtlToClient[] = [];
    const answered = new Promise<CtlToClient>((r) =>
      ctl.onMessage((m) => {
        const msg = JSON.parse(m as string) as CtlToClient;
        said.push(msg);
        if (msg.t === 'ok' || msg.t === 'denied') r(msg);
      }),
    );
    ctl.send(
      JSON.stringify({
        t: 'auth',
        ticket,
        key: d.x,
        sig: sign(
          null,
          proofMessage({
            ticket,
            clientFingerprint: CLIENT_FP,
            serverFingerprint: SERVER_FP,
            nonce: challenge.nonce,
          }),
          d.privateKey,
        ).toString('base64url'),
        cnonce: randomBytes(16).toString('base64url'),
      }),
    );
    return { rtc, ctl: ctl as End, ticket, said, answer: await answered };
  }

  it('says it is connecting until the relay accepts it, and connected after', async () => {
    const w = await world();
    w.hold(true);
    const h = w.host();
    stops.push(() => h.stop());
    await h.link(CODE, 'Office');
    expect(await h.state()).toMatchObject({ linked: true, running: false, connecting: true });
    await waitFor(async () => w.sockets.length > 0 && w.hellos.length > 0);
    w.welcome(w.sockets[0]!);
    await waitFor(async () => (await h.state()).running);
    expect(await h.state()).toMatchObject({ running: true, connecting: false });
    // The relay going away puts it back to connecting while the server keeps trying.
    w.hold(true);
    w.sockets[0]!.terminate();
    await waitFor(async () => !(await h.state()).running);
    expect(await h.state()).toMatchObject({ running: false, connecting: true });
  });

  it('ends an open connection when the relay passes on that its person lost access', async () => {
    const w = await world();
    const h = w.host();
    stops.push(() => h.stop());
    const { hostId } = await h.link(CODE, 'Office');
    await waitFor(async () => (await h.state()).running);
    const a = await signIn(w, hostId!);
    expect(a.answer).toMatchObject({ t: 'ok' });
    const b = await signIn(w, hostId!, {
      sub: 'acct_bobby12345',
      sid: 'sess_bobby12345',
      mid: 'mem_bobby123',
    });
    expect(b.answer).toMatchObject({ t: 'ok' });

    // Someone else's change leaves Alice connected.
    w.say({ type: 'auth-event', epoch: 2, userId: 'acct_bobby12345' });
    await waitFor(async () => b.rtc.closed);
    expect(b.said).toContainEqual({ t: 'denied', code: 'revoked' });
    expect(a.rtc.closed).toBe(false);

    w.say({ type: 'auth-event', epoch: 3, userId: 'acct_alice123' });
    await waitFor(async () => a.rtc.closed);
    expect(a.said).toContainEqual({ t: 'denied', code: 'revoked' });
  });

  it('keeps a person’s newer connection when an event from before it is told again', async () => {
    const w = await world();
    const h = w.host();
    stops.push(() => h.stop());
    const { hostId } = await h.link(CODE, 'Office');
    await waitFor(async () => (await h.state()).running);
    const now = Math.floor(Date.now() / 1000);
    const a = await signIn(w, hostId!, { iat: now, exp: now + 60, epoch: 3 });
    // The change was in the past, from before this connection's ticket.
    w.say({ type: 'auth-event', epoch: 2, userId: 'acct_alice123', at: now - 30 });
    await new Promise((r) => setTimeout(r, 100));
    expect(a.rtc.closed).toBe(false);
    // A change after the ticket was signed ends it.
    w.say({ type: 'auth-event', epoch: 4, userId: 'acct_alice123', at: now + 5 });
    await waitFor(async () => a.rtc.closed);
  });

  it('keeps used tickets and taken-away access across a restart', async () => {
    const w = await world();
    const first = w.host();
    const { hostId } = await first.link(CODE, 'Office');
    await waitFor(async () => (await first.state()).running);
    const a = await signIn(w, hostId!, { epoch: 5 });
    expect(a.answer).toMatchObject({ t: 'ok' });
    w.say({ type: 'auth-event', epoch: 5, userId: 'acct_someone12345' });
    await waitFor(async () => {
      const [row] = await t.services.ctx.db
        .select()
        .from(schema.kv)
        .where(eq(schema.kv.key, `tunnel-epoch:${hostId}`));
      return (row?.value as { epoch?: number } | undefined)?.epoch === 5;
    });
    first.stop();

    // A new process over the same database.
    const second = w.host();
    stops.push(() => second.stop());
    await second.start();
    await waitFor(async () => w.hellos.length === 2);
    await waitFor(async () => (await second.state()).running);
    // The ticket Alice used before the restart cannot be used again.
    expect(await signInWithTicket(w, a.ticket)).toMatchObject({ t: 'denied', code: 'ticket' });
    // Tickets signed before the change that was applied stay refused; later ones work.
    expect((await signIn(w, hostId!, { epoch: 4 })).answer).toMatchObject({ t: 'denied', code: 'revoked' });
    expect((await signIn(w, hostId!, { epoch: 5 })).answer).toMatchObject({ t: 'ok' });
  });

  it('lets people in again when the account lists the server anew after a removal', async () => {
    const w = await world();
    const h = w.host();
    stops.push(() => h.stop());
    const { hostId } = await h.link(CODE, 'Office');
    await waitFor(async () => (await h.state()).running);
    w.say({ type: 'auth-event', epoch: 7 });
    const kept = async () => {
      const [row] = await t.services.ctx.db
        .select()
        .from(schema.kv)
        .where(eq(schema.kv.key, `tunnel-epoch:${hostId}`));
      return (row?.value as { epoch?: number } | undefined)?.epoch;
    };
    await waitFor(async () => (await kept()) === 7);

    // The owner removed it in the account and linked it again: the account's counter is back at 0.
    await h.unlink();
    expect(await kept()).toBeUndefined();
    w.account.epoch = 0;
    await h.link(CODE, 'Office');
    await waitFor(async () => (await h.state()).running);
    expect((await signIn(w, hostId!, { epoch: 0 })).answer).toMatchObject({ t: 'ok' });
  });

  /** Proves a connection with a ticket that is already made, for the replay check. */
  async function signInWithTicket(w: Awaited<ReturnType<typeof world>>, ticket: string) {
    const before = w.rtcs.length;
    w.say({ type: 'offer', connectionId: `conn_9999999999${before}`, sdp: 'OFFER' });
    await waitFor(async () => w.rtcs.length > before);
    const rtc = w.rtcs[before]!;
    rtc.connect();
    const ctl = rtc.open(CHANNEL.ctl);
    const read = new Promise<CtlToClient>((r) => ctl.onMessage((m) => r(JSON.parse(m as string))));
    const challenge = await read;
    if (challenge.t !== 'challenge') throw new Error('expected a challenge');
    const answered = new Promise<CtlToClient>((r) =>
      ctl.onMessage((m) => {
        const msg = JSON.parse(m as string) as CtlToClient;
        if (msg.t === 'ok' || msg.t === 'denied') r(msg);
      }),
    );
    // The proof is not valid for this ticket's device key, but the replay is refused before that.
    const d = device();
    ctl.send(
      JSON.stringify({
        t: 'auth',
        ticket,
        key: d.x,
        sig: 'A'.repeat(86),
        cnonce: randomBytes(16).toString('base64url'),
      }),
    );
    return answered;
  }

  it('ends connections that predate an access change it missed while the relay was out of reach', async () => {
    const w = await world();
    const h = w.host();
    stops.push(() => h.stop());
    const { hostId } = await h.link(CODE, 'Office');
    await waitFor(async () => (await h.state()).running);
    const a = await signIn(w, hostId!);
    expect(a.answer).toMatchObject({ t: 'ok' });
    // The account moved on while no event reached this server; its next ticket for itself says so.
    w.account.epoch = 6;
    w.hold(false);
    w.sockets[0]!.close(4403, 'revoked');
    await waitFor(async () => a.rtc.closed);
    // Closed with no reason, so the person's page comes back with a fresh ticket.
    expect(a.said.some((m) => m.t === 'denied')).toBe(false);
  });
});
