import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { localPeer, Tunnel, TunnelError } from '@leafbot/client/tunnel';
import { DESKTOP_PAGE_ORIGIN, FRAME_KEY_PATH, keyedFrameUrl, type Thread } from '@leafbot/shared';
import { LOCAL_TUNNEL_PASS_PATH } from '@leafbot/shared/tunnel';
import { io as ioClient, WebSocket as WsTransport } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth';
import { OWNER_ID } from '../src/users';
import { AUTH, testServer, type TestServer } from './helpers';

/**
 * This computer's own way in on the real server: the desktop app asks for a pass with the access
 * key, and its page opens the tunnel with the pass alone.
 */
describe('bu bilgisayarın yerel girişi', () => {
  let t: TestServer;
  let origin: string;
  beforeAll(async () => {
    t = await testServer({ host: '127.0.0.1', port: 0 });
    origin = (await t.listen()).replace('0.0.0.0', '127.0.0.1');
  });
  afterAll(() => t.dispose());

  it('erişim anahtarı bilet alır; bilet tüneli bir kez, sahip olarak açar', async () => {
    const r = await t.api<{ pass: string }>('POST', LOCAL_TUNNEL_PASS_PATH);
    expect(r.status).toBe(200);
    const tunnel = await Tunnel.openLocal({ peer: localPeer({ origin, pass: r.body.pass }) });
    const res = await tunnel.fetch('/api/session');
    expect(await res.json()).toMatchObject({ authenticated: true, user: { role: 'owner' } });
    // A pass opens one connection; the next one needs a new pass.
    await expect(Tunnel.openLocal({ peer: localPeer({ origin, pass: r.body.pass }) })).rejects.toBeInstanceOf(
      TunnelError,
    );
    tunnel.close();
  });

  it('anahtarla değil oturumla gelen kişi, sahibi bile olsa, bilet alamaz', async () => {
    const admin = await t.person('yonetici', 'admin');
    expect((await admin.api('POST', LOCAL_TUNNEL_PASS_PATH)).status).toBe(403);
    // The owner signed in with a session: the route is theirs, but a pass needs the key itself.
    const res = await t.app.inject({
      method: 'POST',
      url: LOCAL_TUNNEL_PASS_PATH,
      headers: {
        host: 'localhost',
        origin: 'http://localhost',
        cookie: `${SESSION_COOKIE}=${await t.auth.createSession(OWNER_ID)}`,
      },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: expect.any(String) });
  });

  it('Socket.IO bu girişte sahibin adıyla, sayfanın adresiyle bağlanır', async () => {
    const { pass } = (await t.api<{ pass: string }>('POST', LOCAL_TUNNEL_PASS_PATH)).body;
    const tunnel = await Tunnel.openLocal({ peer: localPeer({ origin, pass }) });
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
    await new Promise<void>((resolve, reject) => {
      s.once('connect', () => resolve());
      s.once('connect_error', (e) => reject(e));
    });
    s.close();
    tunnel.close();
  });

  describe('masaüstü sayfasının çerçeve anahtarı', () => {
    const open = async () => {
      const { pass } = (await t.api<{ pass: string }>('POST', LOCAL_TUNNEL_PASS_PATH)).body;
      return Tunnel.openLocal({ peer: localPeer({ origin, pass }) });
    };
    const keyFor = async (tunnel: Tunnel, path: string) => {
      const res = await tunnel.fetch(FRAME_KEY_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path }),
      });
      expect(res.status).toBe(200);
      return ((await res.json()) as { key: string }).key;
    };
    /** A page in the bot's main conversation, and the frame address that shows it. */
    const page = async (file = 'grafik.html') => {
      const bot = await t.bot();
      const thread = (await t.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
      const dir = join(t.dataDir, 'workspaces', 'bots', bot.id, 'threads', thread.id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, file), '<h1>Satışlar</h1>');
      const lib = `bots/${bot.id}/threads/${thread.id}/${file}`;
      return `/api/bots/${bot.id}/library/page?path=${encodeURIComponent(lib)}&h=300&theme=dark`;
    };

    it('anahtar sayfayı loopback adresinden bir kez açar ve masaüstü sayfasının çerçevelemesine izin verir', async () => {
      const tunnel = await open();
      const path = await page();
      const url = `${origin}${keyedFrameUrl(path, await keyFor(tunnel, path))}`;
      const res = await fetch(url);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain('<h1>Satışlar</h1>');
      const policy = res.headers.get('content-security-policy') ?? '';
      expect(policy).toMatch(/^sandbox allow-scripts allow-forms;/);
      expect(policy).toContain(`frame-ancestors 'self' ${DESKTOP_PAGE_ORIGIN}`);
      // Used up: the same address again is refused.
      expect((await fetch(url)).status).toBe(401);
      tunnel.close();
    });

    it('adı tarayıcının ayrıca kaçırdığı karakter taşıyan sayfa da açılır', async () => {
      // A browser sends ' in a query as %27, which encodeURIComponent leaves alone.
      const tunnel = await open();
      const path = await page("ayşe'nin rapor (son).html");
      const res = await fetch(`${origin}${keyedFrameUrl(path, await keyFor(tunnel, path))}`);
      expect(res.status).toBe(200);
      tunnel.close();
    });

    it('anahtar yalnız istendiği adresi açar, yanlış denemede de harcanır', async () => {
      const tunnel = await open();
      const path = await page();
      const key = await keyFor(tunnel, path);
      expect((await fetch(`${origin}${keyedFrameUrl(path.replace('h=300', 'h=900'), key)}`)).status).toBe(
        401,
      );
      expect((await fetch(`${origin}${keyedFrameUrl(path, key)}`)).status).toBe(401);
      // A key on a route that is not a frame opens nothing either.
      const other = await keyFor(tunnel, '/api/bots');
      expect((await fetch(`${origin}${keyedFrameUrl('/api/bots', other)}`)).status).toBe(401);
      // There the parameter means nothing: the access key still signs in as usual.
      const signedIn = await fetch(`${origin}${keyedFrameUrl('/api/bots', 'x')}`, { headers: AUTH });
      expect(signedIn.status).toBe(200);
      tunnel.close();
    });

    it('anahtarsız sayfa yalnız sunucunun kendisince çerçevelenir', async () => {
      const path = await page();
      const plain = await t.app.inject({ method: 'GET', url: path, headers: { host: 'localhost', ...AUTH } });
      expect(plain.statusCode).toBe(200);
      expect(String(plain.headers['content-security-policy'])).toMatch(/frame-ancestors 'self'$/);
    });

    it('anahtar yalnız yerel girişten istenir', async () => {
      // The access key itself, straight to the server, is not the desktop app's page.
      expect((await t.api('POST', FRAME_KEY_PATH, { path: '/api/session' })).status).toBe(403);
    });
  });
});
