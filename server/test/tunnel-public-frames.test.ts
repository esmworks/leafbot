import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DESKTOP_PAGE_ORIGIN, FRAME_KEY_PATH, keyedFrameUrl, type Thread } from '@leafbot/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { connectInProcess } from '../src/tunnel/identity';
import { OWNER_ID } from '../src/users';
import { testServer, type TestServer } from './helpers';

const PUBLIC = 'https://asistan.example.com';

let t: TestServer | null = null;
afterEach(async () => {
  await t?.close();
  t = null;
});

/** One request as it comes through the account's tunnel: a connection inside the process, tagged as this person's. */
async function overAccountTunnel(server: TestServer, path: string, body: unknown, local = false) {
  const sock = connectInProcess(server.app.server, {
    userId: OWNER_ID,
    accountUserId: local ? '' : 'acc_1',
    sessionId: local ? '' : 'sid_1',
    connection: 'conn_1',
    ...(local && { local: true as const }),
  });
  const text = JSON.stringify(body);
  sock.write(
    `POST ${path} HTTP/1.1\r\nHost: www.leafbot.app\r\nContent-Type: application/json\r\n` +
      `Content-Length: ${Buffer.byteLength(text)}\r\nConnection: close\r\n\r\n${text}`,
  );
  const chunks: Buffer[] = [];
  for await (const c of sock) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  const status = Number(/^HTTP\/1\.1 (\d+)/.exec(raw)?.[1]);
  const json = raw.slice(raw.indexOf('\r\n\r\n') + 4);
  return {
    status,
    body: JSON.parse(json.includes('{') ? json.slice(json.indexOf('{'), json.lastIndexOf('}') + 1) : '{}'),
  };
}

/** A page in a bot's main conversation, and the frame address that shows it. */
async function page(server: TestServer) {
  const bot = await server.bot();
  const thread = (await server.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
  const dir = join(server.dataDir, 'workspaces', 'bots', bot.id, 'threads', thread.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'pano.html'), '<h1>Pano</h1>');
  const lib = `bots/${bot.id}/threads/${thread.id}/pano.html`;
  return `/api/bots/${bot.id}/library/page?path=${encodeURIComponent(lib)}&theme=dark`;
}

describe('başka bilgisayardaki masaüstü uygulamasının ve web sitesinin çerçeveleri', () => {
  it('hesabın tünelinden istenen anahtar sayfayı genel adresten bir kez açar', async () => {
    t = await testServer({ host: '127.0.0.1', port: 0, publicUrl: PUBLIC });
    const origin = (await t.listen()).replace('0.0.0.0', '127.0.0.1');
    const path = await page(t);
    const res = await overAccountTunnel(t, FRAME_KEY_PATH, { path });
    expect(res.status).toBe(200);
    expect(res.body.base).toBe(PUBLIC);
    // The public address reaches this same server; here it is reached directly.
    const url = `${origin}${keyedFrameUrl(path, res.body.key as string)}`;
    const frame = await fetch(url);
    expect(frame.status).toBe(200);
    expect(await frame.text()).toContain('<h1>Pano</h1>');
    const policy = frame.headers.get('content-security-policy') ?? '';
    expect(policy).toMatch(/^sandbox allow-scripts allow-forms;/);
    // The desktop app's page and the website's page may frame it, and no other.
    expect(policy).toMatch(
      new RegExp(`frame-ancestors 'self' ${DESKTOP_PAGE_ORIGIN} https://www\\.leafbot\\.app$`),
    );
    expect((await fetch(url)).status).toBe(401);

    // A key asked for on this computer's own way in is the desktop app's alone.
    const local = (await overAccountTunnel(t, FRAME_KEY_PATH, { path }, true)).body.key as string;
    const own = await fetch(`${origin}${keyedFrameUrl(path, local)}`);
    expect(own.status).toBe(200);
    expect(own.headers.get('content-security-policy')).toMatch(
      new RegExp(`frame-ancestors 'self' ${DESKTOP_PAGE_ORIGIN}$`),
    );
  });

  it('genel adrese internetten gelen istekte genel anahtar bir kez açar, bu bilgisayarın anahtarı hiç açmaz', async () => {
    t = await testServer({ publicUrl: PUBLIC });
    await t.app.ready();
    const path = await page(t);
    /** The frame's load as it reaches the server from the internet, through the hosting proxy. */
    const load = (key: string) =>
      t!.app.inject({
        method: 'GET',
        url: keyedFrameUrl(path, key),
        remoteAddress: '203.0.113.7',
        headers: { host: 'asistan.example.com' },
      });
    const pub = (await overAccountTunnel(t, FRAME_KEY_PATH, { path })).body.key as string;
    expect((await load(pub)).statusCode).toBe(200);
    expect((await load(pub)).statusCode).toBe(401);
    const local = (await overAccountTunnel(t, FRAME_KEY_PATH, { path }, true)).body.key as string;
    expect(local).toBeTruthy();
    expect((await load(local)).statusCode).toBe(401);
  });

  it('genel adresi olmayan ya da HTTPS olmayan sunucu anahtar vermez', async () => {
    for (const publicUrl of [null, 'http://asistan.example.com']) {
      t = await testServer({ publicUrl });
      await t.app.ready();
      expect((await overAccountTunnel(t, FRAME_KEY_PATH, { path: '/api/session' })).status).toBe(403);
      await t.close();
      t = null;
    }
  });
});
