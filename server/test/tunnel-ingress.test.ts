import type { AddressInfo } from 'node:net';
import type { EmailSettings, Routine, RoutineRun } from '@leafbot/shared';
import { SIGNAL_PATH, SignalInbound, SignalOutbound } from '@leafbot/shared/signal';
import type { InjectOptions } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { isLocalRequest, PROXY_HEADER } from '../src/auth';
import type { TunnelGateway } from '../src/tunnel/gateway';
import { INGRESS_SOURCE, ingressHandler } from '../src/tunnel/ingress';
import { SignalClient, type IngressCall } from '../src/tunnel/signal';
import { testServer, type TestServer } from './helpers';

const call = (over: Partial<IngressCall> & { text?: string } = {}): IngressCall => {
  const { text, ...rest } = over;
  return {
    type: 'ingress-request',
    requestId: 'request-0123456789',
    method: 'POST',
    path: '/api/hooks/routines/a/b',
    headers: {},
    body: Buffer.from(text ?? '').toString('base64'),
    ...rest,
  };
};

describe('calls the relay passes on to the server', () => {
  let t: TestServer;
  beforeEach(async () => {
    t = await testServer();
  });
  afterEach(async () => {
    await t.dispose();
  });

  /** The app as the handler sees it, recording what it was asked. */
  const spied = () => {
    const seen: InjectOptions[] = [];
    const handler = ingressHandler({
      inject: ((opts: InjectOptions) => {
        seen.push(opts);
        return t.app.inject(opts);
      }) as never,
    });
    return { seen, handler };
  };

  const routineHook = async () => {
    const bot = await t.bot();
    const r = (
      await t.api<Routine>('POST', '/api/routines', {
        botId: bot.id,
        name: 'Hooked',
        prompt: 'Do it.',
        schedule: { type: 'daily', time: '09:00' },
      })
    ).body;
    const hooked = (await t.api<Routine>('POST', `/api/routines/${r.id}/webhook`)).body;
    return { r, token: hooked.webhookToken! };
  };

  it('runs a routine through its webhook address, answering as the route does', async () => {
    const { r, token } = await routineHook();
    const answer = await ingressHandler(t.app)(
      call({
        path: `/api/hooks/routines/${r.id}/${token}`,
        headers: { 'content-type': 'application/json', 'x-github-delivery': 'one' },
        text: '{"hello":"world"}',
      }),
    );
    expect(answer.status).toBe(202);
    expect(JSON.parse(answer.body)).toMatchObject({ ok: true });
    expect(answer.headers['content-type']).toContain('application/json');
    await t.services.turns.idle();
    expect((await t.api<RoutineRun[]>('GET', `/api/routines/${r.id}/runs`)).body).toHaveLength(1);

    const wrong = await ingressHandler(t.app)(
      call({ path: `/api/hooks/routines/${r.id}/not-the-token`, text: '{}' }),
    );
    expect(wrong.status).toBe(404);
  });

  it('takes mail only with the mail secret, which the route checks as for a direct call', async () => {
    await t.api('PATCH', '/api/settings', { emailDomain: 'bots.example.com' });
    const { body } = await t.api<EmailSettings>('POST', '/api/email/secret');
    const path = '/api/email/inbound?to=nobody%40bots.example.com';
    const headers = { 'content-type': 'message/rfc822' };
    const handler = ingressHandler(t.app);
    expect((await handler(call({ path, headers, text: 'Subject: x\r\n\r\nhi' }))).status).toBe(401);
    const ok = await handler(
      call({
        path,
        headers: { ...headers, authorization: `Bearer ${body.secret}` },
        text: 'Subject: x\r\n\r\nhi',
      }),
    );
    expect(ok.status).toBe(200);
  });

  it('never touches the app for a path that is not allow-listed', async () => {
    const { seen, handler } = spied();
    for (const path of [
      '/api/health',
      '/api/bots',
      '/api/info',
      '/api/session',
      '/api/access',
      '/api/hooks/routines',
      '/api/hooks/routines/a',
      '/api/hooks/routines/a/b/c',
      '/api/hooks/routines/../../bots',
      '/api/hooks/routines/%2e%2e/x',
      '/api/hooks/grok-move/key',
      '/api/hooks/teams/x',
      '/api/email/inbound/x',
      '/api/email/inbound?to=a;b',
      '/%61pi/bots',
      '/',
      '',
    ]) {
      const answer = await handler(call({ path }));
      expect(answer.status, path).toBe(404);
    }
    expect((await handler(call({ method: 'GET' as 'POST' }))).status).toBe(404);
    expect(seen).toHaveLength(0);
  });

  it('refuses a body over the limit for its kind without running the route', async () => {
    const { seen, handler } = spied();
    const big = Buffer.alloc(1024 * 1024 + 1, 97).toString();
    expect((await handler(call({ text: big }))).status).toBe(413);
    expect((await handler(call({ path: '/api/hooks/teams', text: big }))).status).toBe(413);
    expect(seen).toHaveLength(0);
  });

  it('does not let the caller or the relay make the request look like this computer', async () => {
    const { seen, handler } = spied();
    await handler(
      call({
        headers: {
          'content-type': 'application/json',
          [PROXY_HEADER]: 'guess',
          'x-forwarded-for': '127.0.0.1',
          'x-real-ip': '127.0.0.1',
          host: 'evil.example',
          cookie: 'leafbot_session=stolen',
          authorization: 'Bearer the-access-key',
          origin: 'http://localhost',
        },
      }),
    );
    expect(seen).toHaveLength(1);
    const sent = seen[0]!;
    const headers = sent.headers as Record<string, string>;
    // Only what the route reads is passed on, and what makes the address count is written last.
    expect(Object.keys(headers).sort()).toEqual(['content-type', 'host', 'x-forwarded-for']);
    expect(headers['host']).toBe('localhost');
    expect(sent.remoteAddress).toBe(INGRESS_SOURCE);
    // The same request injected with the defaults is seen from loopback, which the access key and
    // the desktop app's own way in trust; this one is not, whatever proxy secret the server holds.
    expect(isLocalRequest({}, '127.0.0.1', { proxySecret: 'guess' })).toBe(true);
    expect(isLocalRequest(headers, sent.remoteAddress!, { proxySecret: 'guess' })).toBe(false);
    expect(isLocalRequest(headers, sent.remoteAddress!, { proxySecret: null })).toBe(false);
  });

  it('is told apart from a browser: no session and no key reach a route that needs them', async () => {
    // The handler answers only open routes, so a signed-in route stays unreachable even by its own path.
    const answer = await ingressHandler(t.app)(
      call({
        path: '/api/bots',
        headers: { authorization: `Bearer ${t.accessKey}`, cookie: 'leafbot_session=x' },
      }),
    );
    expect(answer.status).toBe(404);
  });
});

describe('the server on the relay socket', () => {
  let wss: WebSocketServer | undefined;
  let client: SignalClient | undefined;
  afterEach(async () => {
    client?.stop();
    for (const ws of wss?.clients ?? []) ws.terminate();
    await new Promise<void>((resolve) => (wss ? wss.close(() => resolve()) : resolve()));
    wss = undefined;
  });

  /** A relay that welcomes the server, then hands it calls and records what it sent back. */
  async function relay(welcomeExtra: object) {
    wss = new WebSocketServer({ host: '127.0.0.1', port: 0, path: SIGNAL_PATH });
    await new Promise<void>((resolve) => wss!.once('listening', () => resolve()));
    const hellos: SignalInbound[] = [];
    const answers: Extract<SignalInbound, { type: 'ingress-response' }>[] = [];
    const waiting: (() => void)[] = [];
    let socket: WebSocket | undefined;
    wss.on('connection', (ws) => {
      socket = ws;
      ws.on('message', (data) => {
        const msg = SignalInbound.parse(JSON.parse(data.toString()));
        if (msg.type === 'hello') {
          hellos.push(msg);
          ws.send(
            JSON.stringify(
              SignalOutbound.parse({
                type: 'welcome',
                role: 'host',
                resumeToken: 'resume',
                resumeExpiresAt: Math.floor(Date.now() / 1000) + 600,
                iceServers: [],
                iceServersExpireAt: Math.floor(Date.now() / 1000) + 3600,
                ...welcomeExtra,
              }),
            ),
          );
        }
        if (msg.type === 'ingress-response') {
          answers.push(msg);
          for (const w of waiting.splice(0)) w();
        }
      });
    });
    const { port } = wss.address() as AddressInfo;
    return {
      url: `ws://127.0.0.1:${port}${SIGNAL_PATH}`,
      hellos,
      answers,
      send: (msg: unknown) => socket!.send(JSON.stringify(SignalOutbound.parse(msg))),
      answered: () =>
        new Promise<void>((resolve) => {
          if (answers.length) resolve();
          else waiting.push(resolve);
        }),
    };
  }

  const connect = async (url: string, opts: Partial<ConstructorParameters<typeof SignalClient>[0]> = {}) => {
    client = new SignalClient({
      url,
      hostTicket: async () => 'ticket',
      rtc: () => {
        throw new Error('no connections in this test');
      },
      gateway: {} as TunnelGateway,
      ...opts,
    });
    client.start();
    for (let i = 0; i < 100 && !client.connected; i++) await new Promise((r) => setTimeout(r, 20));
    expect(client.connected).toBe(true);
    return client;
  };

  it('says it answers calls, learns where they arrive, and answers them', async () => {
    const r = await relay({ ingressUrl: 'https://signal.test/v1/in/host_aaaaaaaa' });
    const urls: (string | null)[] = [];
    const received: IngressCall[] = [];
    const c = await connect(r.url, {
      onIngress: async (call) => {
        received.push(call);
        return { status: 202, headers: { 'content-type': 'application/json' }, body: '{"ok":true}' };
      },
      onIngressUrl: (u) => urls.push(u),
    });
    expect(r.hellos[0]).toMatchObject({ type: 'hello', role: 'host', ingress: true });
    expect(c.ingressUrl).toBe('https://signal.test/v1/in/host_aaaaaaaa');
    expect(urls).toEqual(['https://signal.test/v1/in/host_aaaaaaaa']);

    r.send({
      type: 'ingress-request',
      requestId: 'request-0123456789',
      method: 'POST',
      path: '/api/hooks/teams',
      headers: { authorization: 'Bearer jwt' },
      body: Buffer.from('{}').toString('base64'),
    });
    await r.answered();
    expect(received[0]?.path).toBe('/api/hooks/teams');
    expect(r.answers[0]).toEqual({
      type: 'ingress-response',
      requestId: 'request-0123456789',
      status: 202,
      headers: { 'content-type': 'application/json' },
      body: '{"ok":true}',
    });

    c.stop();
    expect(urls.at(-1)).toBeNull();
    expect(c.ingressUrl).toBeNull();
  });

  it('answers 500 when the handler fails, and a short word for a body too long for the relay', async () => {
    const r = await relay({ ingressUrl: 'https://signal.test/v1/in/host_aaaaaaaa' });
    let fail = true;
    await connect(r.url, {
      onIngress: async () => {
        if (fail) throw new Error('boom');
        return { status: 200, headers: {}, body: 'é'.repeat(20_000) };
      },
    });
    const send = (id: string) =>
      r.send({
        type: 'ingress-request',
        requestId: id,
        method: 'POST',
        path: '/api/hooks/teams',
        headers: {},
        body: '',
      });
    send('request-0000000001');
    await r.answered();
    expect(r.answers[0]).toMatchObject({ status: 500 });
    fail = false;
    r.answers.length = 0;
    send('request-0000000002');
    await r.answered();
    expect(r.answers[0]?.status).toBe(200);
    // Not cut partway, which a caller would read as broken JSON.
    expect(JSON.parse(r.answers[0]!.body)).toEqual({ error: 'response-too-large' });
    expect(r.answers[0]!.headers).toEqual({ 'content-type': 'application/json' });
  });

  it('keeps quiet about calls without a handler, and ignores an address it did not ask for', async () => {
    const r = await relay({ ingressUrl: 'https://signal.test/v1/in/host_aaaaaaaa' });
    const c = await connect(r.url);
    expect(r.hellos[0]).not.toHaveProperty('ingress');
    expect(c.ingressUrl).toBeNull();
  });
});
