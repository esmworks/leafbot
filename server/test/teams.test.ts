import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { createServer as httpServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inflateRawSync } from 'node:zlib';
import type { Approval, Bot, Message, Routine, TeamsLink, TeamsStatus } from '@leafbot/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { schema } from '../src/db';
import { placeOf } from '../src/services/memory';
import { TEAMS_PATH } from '../src/channels/teams';
import {
  TeamsAuth,
  teamsMentioned,
  teamsParts,
  teamsText,
  type TeamsActivity,
} from '../src/channels/teams-api';
import { testServer, waitFor, type Person, type TestServer } from './helpers';

const APP_ID = '11111111-2222-4333-8444-555555555555';
const TENANT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const OTHER_TENANT = 'ffffffff-bbbb-4ccc-8ddd-eeeeeeeeeeee';
// Put together here so no secret-shaped text sits in the source.
const SECRET = ['test', 'client', 'secret', '42'].join('-');
const ISSUER = 'https://api.botframework.com';

const keyPair = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const NAMES: Record<string, string> = { '29:ayse': 'Ayşe S.', '29:mert': 'Mert Kaya' };
/** The bot's mention, as Teams writes it in a group. */
const BOT_AT = { type: 'mention', text: '<at>Leaf</at>', mentioned: { id: '28:bot', name: 'Leaf' } };

/** Microsoft's sign-in service, the Bot Framework's keys and a Bot Connector, enough for one bot. */
async function fakeMicrosoft(signing: { publicKey: KeyObject }, endorsements: string[] | null = ['msteams']) {
  const posts: { conversation: string; auth: string | undefined; body: Record<string, unknown> }[] = [];
  let keyReads = 0;
  /** Who is in each conversation or team, as the Bot Connector lists them. */
  const members = new Map<string, { id: string; name: string }[]>();
  const memberReads: string[] = [];
  const read = async (req: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString();
  };
  const server: Server = httpServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://x');
      const send = (status: number, x: unknown) =>
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(x));
      if (url.pathname === '/openid') return send(200, { jwks_uri: `${base}/keys` });
      if (url.pathname === '/keys') {
        keyReads++;
        const jwk = signing.publicKey.export({ format: 'jwk' });
        return send(200, {
          keys: [{ ...jwk, kid: 'k1', use: 'sig', ...(endorsements && { endorsements }) }],
        });
      }
      if (url.pathname === `/${TENANT}/oauth2/v2.0/token`) {
        const form = new URLSearchParams(await read(req));
        if (form.get('client_secret') !== SECRET || form.get('client_id') !== APP_ID)
          return send(401, { error: 'invalid_client' });
        expect(form.get('scope')).toBe('https://api.botframework.com/.default');
        return send(200, { access_token: 'connector-token', expires_in: 3600 });
      }
      const list = /^\/svc\/v3\/conversations\/([^/]+)\/members$/.exec(url.pathname);
      if (list && req.method === 'GET') {
        const id = decodeURIComponent(list[1]!);
        memberReads.push(id);
        return members.has(id) ? send(200, members.get(id)) : send(404, {});
      }
      const m = /^\/svc\/v3\/conversations\/([^/]+)\/activities$/.exec(url.pathname);
      if (m && req.method === 'POST') {
        posts.push({
          conversation: decodeURIComponent(m[1]!),
          auth: req.headers.authorization,
          body: JSON.parse(await read(req)) as Record<string, unknown>,
        });
        return send(201, { id: String(posts.length) });
      }
      send(404, {});
    })();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base,
    serviceUrl: `${base}/svc/`,
    posts,
    members,
    memberReads,
    keyReads: () => keyReads,
    texts: (conversation: string) =>
      posts.filter((p) => p.conversation === conversation && p.body.type === 'message'),
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

/** The files of an archive, read through its central directory. */
function unzip(buf: Buffer): Record<string, Buffer> {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let at = buf.readUInt32LE(end + 16);
  const out: Record<string, Buffer> = {};
  for (let i = buf.readUInt16LE(end + 10); i > 0; i--) {
    const method = buf.readUInt16LE(at + 10);
    const size = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString('utf8');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const body = buf.subarray(start, start + size);
    out[name] = method === 8 ? inflateRawSync(body) : Buffer.from(body);
    at += 46 + nameLen + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return out;
}

const enc = (x: unknown) => Buffer.from(JSON.stringify(x)).toString('base64url');

/** A token the way the Bot Framework signs one; `claims` and `head` change what a test needs. */
function token(
  privateKey: KeyObject,
  serviceUrl: string,
  claims: Record<string, unknown> = {},
  head: Record<string, unknown> = {},
) {
  const now = Math.floor(Date.now() / 1000);
  const h = enc({ alg: 'RS256', typ: 'JWT', kid: 'k1', ...head });
  const p = enc({
    iss: ISSUER,
    aud: APP_ID,
    serviceurl: serviceUrl,
    nbf: now - 10,
    exp: now + 3600,
    ...claims,
  });
  const sig = sign('RSA-SHA256', Buffer.from(`${h}.${p}`), privateKey).toString('base64url');
  return `Bearer ${h}.${p}.${sig}`;
}

describe('Teams sign-in check', () => {
  let ms: Awaited<ReturnType<typeof fakeMicrosoft>>;
  afterEach(() => ms?.close());

  it('believes only a token the Bot Framework signed for this bot and this service', async () => {
    const keys = keyPair();
    ms = await fakeMicrosoft(keys);
    const auth = new TeamsAuth(`${ms.base}/openid`);
    const activity: TeamsActivity = { channelId: 'msteams', serviceUrl: ms.serviceUrl };
    const good = token(keys.privateKey, ms.serviceUrl);
    expect(await auth.check(good, activity, APP_ID)).toBe(true);
    // Read once and kept.
    expect(await auth.check(good, activity, APP_ID)).toBe(true);
    expect(ms.keyReads()).toBe(1);

    const now = Math.floor(Date.now() / 1000);
    const refused = [
      undefined,
      'Bearer not.a.token',
      token(keys.privateKey, ms.serviceUrl, { aud: '99999999-2222-4333-8444-555555555555' }),
      token(keys.privateKey, ms.serviceUrl, { iss: 'https://sts.windows.net/x/' }),
      token(keys.privateKey, ms.serviceUrl, { exp: now - 3600 }),
      token(keys.privateKey, ms.serviceUrl, { nbf: now + 3600 }),
      token(keys.privateKey, 'https://evil.example.com/'),
      token(keys.privateKey, ms.serviceUrl, {}, { alg: 'none' }),
      token(keys.privateKey, ms.serviceUrl, {}, { kid: 'unknown' }),
      // Signed with a key the Bot Framework does not list.
      token(keyPair().privateKey, ms.serviceUrl),
    ];
    for (const header of refused) expect(await auth.check(header, activity, APP_ID)).toBe(false);
    // The token names one service; a message naming another is not believed.
    expect(await auth.check(good, { ...activity, serviceUrl: 'https://evil.example.com/' }, APP_ID)).toBe(
      false,
    );
    // A key endorsed for Teams does not sign for another channel.
    expect(await auth.check(good, { ...activity, channelId: 'webchat' }, APP_ID)).toBe(false);
  });

  it('refuses a key that is not endorsed for Teams, and does not ask again on each token while away', async () => {
    const keys = keyPair();
    ms = await fakeMicrosoft(keys, null);
    const auth = new TeamsAuth(`${ms.base}/openid`);
    const activity: TeamsActivity = { channelId: 'msteams', serviceUrl: ms.serviceUrl };
    expect(await auth.check(token(keys.privateKey, ms.serviceUrl), activity, APP_ID)).toBe(false);
    await ms.close();
    ms = await fakeMicrosoft(keys);
    // The keys' address is gone: one try, then made-up tokens do not make the server ask again.
    const away = new TeamsAuth('http://127.0.0.1:9/openid');
    for (let i = 0; i < 3; i++)
      expect(
        await away.check(token(keys.privateKey, ms.serviceUrl, {}, { kid: `k${i + 2}` }), activity, APP_ID),
      ).toBe(false);
    let asked = 0;
    const counting = new TeamsAuth(`${ms.base}/openid`, (async (...args: Parameters<typeof fetch>) => {
      asked++;
      return fetch(...args);
    }) as typeof fetch);
    for (let i = 0; i < 3; i++)
      await counting.check(token(keys.privateKey, ms.serviceUrl, {}, { kid: `x${i}` }), activity, APP_ID);
    // The description and the keys, read once.
    expect(asked).toBe(2);
  });

  it('tries a failed read of the keys again after a short wait, not on every request', async () => {
    const keys = keyPair();
    ms = await fakeMicrosoft(keys);
    let clock = Date.now();
    let tries = 0;
    let down = true;
    const auth = new TeamsAuth(
      `${ms.base}/openid`,
      (async (...args: Parameters<typeof fetch>) => {
        tries++;
        if (down) throw new TypeError('fetch failed');
        return fetch(...args);
      }) as typeof fetch,
      () => clock,
    );
    const activity: TeamsActivity = { channelId: 'msteams', serviceUrl: ms.serviceUrl };
    const good = token(keys.privateKey, ms.serviceUrl);
    expect(await auth.check(good, activity, APP_ID)).toBe(false);
    clock += 10_000;
    expect(await auth.check(good, activity, APP_ID)).toBe(false);
    expect(tries).toBe(1);
    // Microsoft is back: half a minute later Teams is answered again, not five minutes later.
    down = false;
    clock += 21_000;
    expect(await auth.check(good, activity, APP_ID)).toBe(true);
  });

  it('reads Teams text as plain words and splits long replies', () => {
    expect(teamsText('<at>Leaf</at> merhaba&nbsp;<b>dünya</b> &amp; &lt;siz&gt;')).toBe(
      'merhaba dünya & <siz>',
    );
    expect(teamsText('<p>bir</p><p>iki</p>')).toBe('bir\niki');
    expect(teamsText('a<b && c>d')).toBe('a<b && c>d');
    // In a group the bot's own mention goes and another stays as a name, also when the mention's
    // text is not the message's tag.
    const bot = { type: 'mention', text: '<at>Leaf</at>', mentioned: { id: '28:bot', name: 'Leaf' } };
    const ayse = { type: 'mention', text: '<at>@Ayşe S.</at>', mentioned: { id: '29:a', name: 'Ayşe S.' } };
    expect(teamsText('<at>Leaf</at> <at>Ayşe S.</at> selamla', '28:bot', [bot, ayse])).toBe(
      '@Ayşe S. selamla',
    );
    expect(teamsText('<at>Leaf</at> <at>Mert</at> ara', '28:bot', [bot])).toBe('@Mert ara');
    const long = `${'a'.repeat(15_000)}\n${'b'.repeat(15_000)}`;
    const parts = teamsParts(long);
    expect(parts).toHaveLength(2);
    expect(parts.join('\n')).toBe(long);
  });
});

describe('Teams mentions in a reply', () => {
  const ibo = { id: '29:i', name: 'İbrahim Öz' };
  const ali = { id: '29:a', name: 'Ali' };
  const at = (p: { id: string; name: string }) => ({
    type: 'mention',
    text: `<at>${p.name}</at>`,
    mentioned: p,
  });

  it('mentions a name written with @, the longest first, and not in a mail address or code', () => {
    const r = teamsMentioned('@İbrahim Öz ve @Ali: ali@örnek.com yaz, `@Ali` kalsın', [ali, ibo]);
    expect(r.text).toBe('<at>İbrahim Öz</at> ve <at>Ali</at>: ali@örnek.com yaz, `@Ali` kalsın');
    expect(r.entities).toEqual([at(ibo), at(ali)]);
    // Someone not in the chat stays plain.
    expect(teamsMentioned('@Veli bak', [ali]).text).toBe('@Veli bak');
  });

  it('mentions whoever asked once, on its own line before a heading or a list', () => {
    expect(teamsMentioned('Tamam.', [], ali).text).toBe('<at>Ali</at> Tamam.');
    expect(teamsMentioned('Tamam, @Ali.', [], ali).text).toBe('Tamam, <at>Ali</at>.');
    expect(teamsMentioned('## Özet\n- bir', [], ali).text).toBe('<at>Ali</at>\n\n## Özet\n- bir');
    expect(teamsMentioned('<b>', [], { id: '29:x', name: 'A<B' })).toEqual({
      text: '<at>A&lt;B</at> <b>',
      entities: [{ type: 'mention', text: '<at>A&lt;B</at>', mentioned: { id: '29:x', name: 'A<B' } }],
    });
  });
});

describe('Teams channel', () => {
  let t: TestServer;
  let ms: Awaited<ReturnType<typeof fakeMicrosoft>>;
  let keys: ReturnType<typeof keyPair>;
  let ayse: Person;
  let n = 0;
  afterEach(async () => {
    await t?.dispose();
    await ms?.close();
  });

  const setUp = async (publicUrl: string | null = null) => {
    keys = keyPair();
    ms = await fakeMicrosoft(keys);
    t = await testServer({ teamsLogin: ms.base, teamsOpenId: `${ms.base}/openid`, publicUrl });
    ayse = await t.person('ayse');
    const bot = await t.bot({ name: 'Ortak' });
    await t.api<Bot>('PUT', `/api/bots/${bot.id}/access`, { everyone: 'chat', people: {} });
    const body = { appId: APP_ID, tenantId: TENANT, secret: SECRET, botId: bot.id };
    expect((await ayse.api('PUT', '/api/teams', body)).status).toBe(403);
    expect((await t.api('PUT', '/api/teams', { ...body, secret: 'wrong' })).status).toBe(400);
    const r = await t.api<TeamsStatus>('PUT', '/api/teams', body);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ connected: true, appId: APP_ID, tenantId: TENANT, botId: bot.id });
    return bot;
  };

  /** A message as Teams delivers it, signed unless `auth` says otherwise. */
  const deliver = async (
    from: string,
    text: string,
    opts: {
      auth?: string | null;
      tenant?: string;
      type?: string;
      value?: unknown;
      id?: string;
      /** The group chat or channel thread it is written in. */
      conversation?: string;
      team?: string;
      /** How Teams names the channel. */
      channelName?: string;
      entities?: TeamsActivity['entities'];
    } = {},
  ) => {
    const activity = {
      type: 'message',
      id: opts.id ?? `m${++n}`,
      channelId: 'msteams',
      serviceUrl: ms.serviceUrl,
      from: { id: from, name: NAMES[from] ?? from },
      recipient: { id: '28:bot', name: 'Leaf' },
      conversation: {
        id: opts.conversation ?? `a:${from}`,
        conversationType: opts.type ?? 'personal',
        tenantId: opts.tenant ?? TENANT,
      },
      text,
      ...(opts.value !== undefined && { value: opts.value }),
      ...(opts.entities && { entities: opts.entities }),
      ...(opts.team && {
        channelData: {
          team: { id: opts.team },
          ...(opts.channelName && { channel: { name: opts.channelName } }),
        },
      }),
    };
    const headers: Record<string, string> = { host: 'localhost', 'content-type': 'application/json' };
    const auth = opts.auth === undefined ? token(keys.privateKey, ms.serviceUrl) : opts.auth;
    if (auth) headers.authorization = auth;
    const res = await t.app.inject({ method: 'POST', url: TEAMS_PATH, headers, payload: activity });
    await t.services.teams.idle();
    return res.statusCode;
  };
  const said = (from: string, has: string) =>
    waitFor(async () => ms.texts(`a:${from}`).find((p) => String(p.body.text ?? '').includes(has)));

  it('needs a public HTTPS address to show the endpoint', async () => {
    await setUp('https://leaf.example.com');
    const s = (await t.api<TeamsStatus>('GET', '/api/teams')).body;
    expect(s.endpoint).toBe(`https://leaf.example.com${TEAMS_PATH}`);
  });

  it('shows the relay entry when the server has no public address of its own', async () => {
    await setUp();
    t.services.teams.setIngressUrl('https://signal.example.com/v1/in/host_aaaaaaaa');
    expect((await t.api<TeamsStatus>('GET', '/api/teams')).body.endpoint).toBe(
      `https://signal.example.com/v1/in/host_aaaaaaaa${TEAMS_PATH}`,
    );
    t.services.teams.setIngressUrl(null);
    expect((await t.api<TeamsStatus>('GET', '/api/teams')).body.endpoint).toBeNull();
  });

  it('reads only signed requests; a linked person talks to the bot and hears its reply', async () => {
    const bot = await setUp();
    expect((await t.api<TeamsStatus>('GET', '/api/teams')).body.endpoint).toBeNull();
    // Unsigned or badly signed: refused before anything is read.
    expect(await deliver('29:ayse', 'merhaba', { auth: null })).toBe(401);
    expect(await deliver('29:ayse', 'merhaba', { auth: token(keyPair().privateKey, ms.serviceUrl) })).toBe(
      403,
    );
    expect(ms.posts).toHaveLength(0);

    // Someone not linked is told how to link, and nothing runs.
    expect(await deliver('29:ayse', 'merhaba')).toBe(200);
    await said('29:ayse', 'link KOD');
    expect(t.engine.requests).toHaveLength(0);

    // A wrong code links no one; the person's own code does.
    await deliver('29:ayse', 'link ABCDEFGH23');
    await said('29:ayse', 'geçersiz');
    const { code } = (await ayse.api<TeamsLink>('POST', '/api/teams/me/code')).body;
    expect(code).toMatch(/^[A-Z2-9]{10}$/);
    await deliver('29:ayse', `<at>Leaf</at> link ${code}`);
    await said('29:ayse', 'Bağlandın, Ayşe S.');
    expect((await ayse.api<TeamsLink>('GET', '/api/teams/me')).body).toMatchObject({
      linked: { name: 'Ayşe S.' },
      code: null,
    });
    expect((await t.api<TeamsStatus>('GET', '/api/teams')).body.people).toEqual([
      expect.objectContaining({ teamsName: 'Ayşe S.' }),
    ]);

    // Now a message is the person's own, in their conversation with the bot; the reply goes back.
    await deliver('29:ayse', 'Teams’ten selam');
    await t.services.turns.idle();
    const thread = await t.services.threads.main(bot.id, ayse.id);
    const msgs = (await ayse.api<Message[]>('GET', `/api/threads/${thread.id}/messages`)).body;
    const mine = msgs.find((m) => m.role === 'user');
    expect(mine).toMatchObject({ text: 'Teams’ten selam', props: { via: 'teams' } });
    const reply = await waitFor(async () =>
      ms.texts('a:29:ayse').find((p) => p.body.textFormat === 'markdown'),
    );
    expect(reply.auth).toBe('Bearer connector-token');
    // The Bot Connector is told who the message is from, who it is for and where it goes.
    expect(reply.body).toMatchObject({
      from: { id: `28:${APP_ID}` },
      recipient: { id: '29:ayse' },
      conversation: { id: 'a:29:ayse' },
    });
    expect(msgs.some((m) => m.role === 'assistant' && m.text === reply.body.text)).toBe(true);
  });

  it('answers only its own directory, and only in a personal chat', async () => {
    await setUp();
    const { code } = (await ayse.api<TeamsLink>('POST', '/api/teams/me/code')).body;
    await deliver('29:ayse', `link ${code}`, { tenant: OTHER_TENANT });
    expect(ms.posts).toHaveLength(0);
    expect((await ayse.api<TeamsLink>('GET', '/api/teams/me')).body.linked).toBeNull();
    // In a group, a message that does not mention the bot is not for it.
    await deliver('29:ayse', 'selam', { type: 'groupChat', conversation: '19:grup@thread.v2' });
    expect(ms.posts).toHaveLength(0);
    expect(t.engine.requests).toHaveLength(0);
  });

  it('sends a step card with buttons, and a press answers it as the person', async () => {
    await setUp();
    const { code } = (await ayse.api<TeamsLink>('POST', '/api/teams/me/code')).body;
    await deliver('29:ayse', `link ${code}`);
    await said('29:ayse', 'Bağlandın');
    const call = { questions: [{ question: 'Hangi şehir?', options: ['İstanbul', 'Ankara'] }] };
    await deliver('29:ayse', `[araç:ask_user ${JSON.stringify(call)}]`);
    const card = await waitFor(async () =>
      ms.texts('a:29:ayse').find((p) => Array.isArray(p.body.attachments)),
    );
    const content = (card.body.attachments as { content: { actions: { data: { choice: string } }[] } }[])[0]!
      .content;
    expect(content.actions).toHaveLength(2);
    const pending = (await ayse.api<Approval[]>('GET', '/api/approvals?status=pending')).body;
    expect(pending).toHaveLength(1);
    // Someone who is not linked cannot press it.
    await deliver('29:mert', '', { value: { choice: content.actions[0]!.data.choice } });
    await said('29:mert', 'link KOD');
    await deliver('29:ayse', '', { value: { choice: content.actions[0]!.data.choice } });
    await said('29:ayse', '✓ İstanbul');
    expect((await ayse.api<Approval>('GET', `/api/approvals/${pending[0]!.id}`)).body.answer).toBe(
      'İstanbul',
    );
    await t.services.turns.idle();
  });

  it('a question with more choices than Teams shows as buttons comes as a list', async () => {
    await setUp();
    const { code } = (await ayse.api<TeamsLink>('POST', '/api/teams/me/code')).body;
    await deliver('29:ayse', `link ${code}`);
    await said('29:ayse', 'Bağlandın');
    const options = ['Adana', 'Bursa', 'Çorum', 'Denizli', 'Edirne', 'Fethiye', 'Giresun', 'Hatay'];
    const call = { questions: [{ question: 'Hangi şehir?', options }] };
    await deliver('29:ayse', `[araç:ask_user ${JSON.stringify(call)}]`);
    const card = await waitFor(async () =>
      ms.texts('a:29:ayse').find((p) => Array.isArray(p.body.attachments)),
    );
    const content = (
      card.body.attachments as {
        content: { body: { type: string; id?: string; choices?: { value: string }[] }[]; actions: unknown[] };
      }[]
    )[0]!.content;
    const list = content.body.find((b) => b.type === 'Input.ChoiceSet')!;
    expect(list.id).toBe('choice');
    expect(list.choices).toHaveLength(8);
    expect(content.actions).toHaveLength(1);
    // What Teams sends back for the list is the chosen value under the list's id.
    await deliver('29:ayse', '', { value: { choice: list.choices![7]!.value } });
    await said('29:ayse', '✓ Hatay');
    await t.services.turns.idle();
  });

  it('unlinking stops the person being read, and disconnecting stops the address', async () => {
    await setUp();
    const { code } = (await ayse.api<TeamsLink>('POST', '/api/teams/me/code')).body;
    await deliver('29:ayse', `link ${code}`);
    await said('29:ayse', 'Bağlandın');
    // Teams delivers a message again when it heard no answer in time: it is read once.
    await deliver('29:ayse', 'iki kez', { id: 'same' });
    await deliver('29:ayse', 'iki kez', { id: 'same' });
    await t.services.turns.idle();
    expect(t.engine.requests).toHaveLength(1);
    await ayse.api('DELETE', '/api/teams/me');
    await deliver('29:ayse', 'selam');
    await said('29:ayse', 'link KOD');
    expect(t.engine.requests).toHaveLength(1);
    await t.api('DELETE', '/api/teams');
    expect((await t.api<TeamsStatus>('GET', '/api/teams')).body.connected).toBe(false);
    expect(await deliver('29:ayse', 'selam')).toBe(404);
  });

  const linkAyse = async () => {
    const { code } = (await ayse.api<TeamsLink>('POST', '/api/teams/me/code')).body;
    await deliver('29:ayse', `link ${code}`);
    await said('29:ayse', 'Bağlandın');
  };
  const inGroup = (conv: string, has: string) =>
    waitFor(async () => ms.texts(conv).find((p) => String(p.body.text ?? '').includes(has)));

  it('answers a mention in a group chat, a guest too, and tells a guest once what linking adds', async () => {
    const bot = await setUp();
    const conv = '19:grup@thread.v2';
    const group = { type: 'groupChat', conversation: conv, entities: [BOT_AT] };
    await deliver('29:mert', '<at>Leaf</at> raporu özetle', group);
    await t.services.turns.idle();
    const note = await inGroup(conv, 'bağlı değil');
    // A group message names no one person it is for.
    expect(note.body).not.toHaveProperty('recipient');
    const reply = await waitFor(async () => ms.texts(conv).find((p) => p.body.textFormat === 'markdown'));
    // The reply tells whoever asked.
    expect(String(reply.body.text)).toMatch(/^<at>Mert Kaya<\/at> /);
    expect(reply.body.entities).toEqual([
      { type: 'mention', text: '<at>Mert Kaya</at>', mentioned: { id: '29:mert', name: 'Mert Kaya' } },
    ]);
    const bound = await t.services.ctx.db.select().from(schema.teamsThreads);
    expect(bound).toEqual([expect.objectContaining({ conversationId: conv, botId: bot.id })]);
    const msgs = await t.messages(bound[0]!.threadId);
    expect(msgs.find((m) => m.role === 'user')).toMatchObject({
      text: 'raporu özetle',
      props: { via: 'teams', teams: { author: '29:mert', name: 'Mert Kaya' } },
    });
    expect(t.engine.requests[0]!.systemPrompt).toContain('## Teams');
    // Someone with no link only talks with the bot.
    expect((await t.services.ctx.db.query.turns.findFirst())?.guest).toBe(true);

    // The next mention goes on in the same conversation, without the note again.
    await deliver('29:mert', '<at>Leaf</at> bir de tabloyu', group);
    await t.services.turns.idle();
    await waitFor(async () =>
      ms.texts(conv).filter((p) => p.body.textFormat === 'markdown').length === 2 ? true : undefined,
    );
    expect(ms.texts(conv).filter((p) => String(p.body.text ?? '').includes('bağlı değil'))).toHaveLength(1);
    expect(await t.services.ctx.db.select().from(schema.teamsThreads)).toHaveLength(1);
    expect(t.engine.requests).toHaveLength(2);
  });

  it('a linked person writes as themselves in a channel thread, and the reply mentions whom it names', async () => {
    await setUp();
    await linkAyse();
    const conv = '19:kanal@thread.tacv2;messageid=1700000000000';
    const team = '19:ekip@thread.tacv2';
    ms.members.set('19:kanal@thread.tacv2', [
      { id: '29:ayse', name: 'Ayşe S.' },
      { id: '29:mert', name: 'Mert Kaya' },
    ]);
    const mert = {
      type: 'mention',
      text: '<at>Mert Kaya</at>',
      mentioned: { id: '29:mert', name: 'Mert Kaya' },
    };
    await deliver('29:ayse', '<at>Leaf</at> <at>Mert Kaya</at> için not al', {
      type: 'channel',
      conversation: conv,
      team,
      entities: [BOT_AT, mert],
    });
    await t.services.turns.idle();
    const reply = await waitFor(async () => ms.texts(conv).find((p) => p.body.textFormat === 'markdown'));
    // The words keep whom they name, and the reply mentions them and whoever asked.
    expect(String(reply.body.text)).toContain('<at>Mert Kaya</at> için not al');
    expect(String(reply.body.text)).toMatch(/^<at>Ayşe S\.<\/at> /);
    expect(reply.body.entities).toEqual(
      expect.arrayContaining([
        mert,
        { type: 'mention', text: '<at>Ayşe S.</at>', mentioned: { id: '29:ayse', name: 'Ayşe S.' } },
      ]),
    );
    // Who is in a channel is asked of the channel, which may have fewer people than its team.
    expect(ms.memberReads).toEqual(['19:kanal@thread.tacv2']);
    expect(ms.texts(conv).some((p) => String(p.body.text ?? '').includes('bağlı değil'))).toBe(false);
    const turn = await t.services.ctx.db.query.turns.findFirst();
    expect(turn).toMatchObject({ guest: false, userId: ayse.id });
    // Every thread of the channel is one place for the notes about it.
    expect(await placeOf(t.services.ctx, { id: turn!.threadId, kind: 'team' })).toBe(
      'teams:19:kanal@thread.tacv2',
    );
  });

  it('in a group, a private bot does not answer, and a link code or a card press needs a personal chat', async () => {
    const shared = await setUp();
    const conv = '19:grup@thread.v2';
    const group = { type: 'groupChat', conversation: conv, entities: [BOT_AT] };
    // A code written in the group is read by all there: it links no one after.
    const { code } = (await ayse.api<TeamsLink>('POST', '/api/teams/me/code')).body;
    await deliver('29:ayse', `<at>Leaf</at> link ${code}`, group);
    await inGroup(conv, 'artık geçmiyor');
    await deliver('29:mert', `link ${code}`);
    await said('29:mert', 'geçersiz');
    expect((await ayse.api<TeamsLink>('GET', '/api/teams/me')).body.linked).toBeNull();
    await deliver('29:mert', '', { type: 'groupChat', conversation: conv, value: { choice: 'a:x:y' } });

    const mine = await t.bot({ name: 'Benim' });
    await t.api('PATCH', '/api/teams', { botId: mine.id });
    await deliver('29:ayse', '<at>Leaf</at> selam', { ...group, conversation: '19:baska@thread.v2' });
    await inGroup('19:baska@thread.v2', 'kimseyle paylaşılmamış');
    expect(t.engine.requests).toHaveLength(0);
    expect(await t.services.ctx.db.select().from(schema.teamsThreads)).toHaveLength(0);
    await t.api('PATCH', '/api/teams', { botId: shared.id });
  });

  it('does not answer someone linked whose account may no longer sign in, not even as a guest', async () => {
    await setUp();
    await linkAyse();
    await t.api('PATCH', `/api/people/${ayse.id}`, { disabled: true });
    const conv = '19:grup@thread.v2';
    await deliver('29:ayse', '<at>Leaf</at> selam', {
      type: 'groupChat',
      conversation: conv,
      entities: [BOT_AT],
    });
    await t.services.turns.idle();
    expect(ms.texts(conv)).toHaveLength(0);
    expect(t.engine.requests).toHaveLength(0);
  });

  describe('a routine that follows a channel or group chat', () => {
    const chan = '19:kanal@thread.tacv2';
    const team = '19:ekip@thread.tacv2';
    const root = '1700000000001';
    const ayseM = { id: '29:ayse', name: 'Ayşe S.' };
    const mertM = { id: '29:mert', name: 'Mert Kaya' };
    const FOLLOW = { name: 'Alarm', prompt: 'Alarmı incele', schedule: { type: 'unscheduled' } };

    const setUpFollow = async () => {
      const bot = await setUp();
      await t.api('PUT', `/api/bots/${bot.id}/access`, { everyone: 'chat', people: { ayse: 'edit' } });
      await t.services.ctx.db
        .update(schema.bots)
        .set({ permissionMode: 'auto' })
        .where(eq(schema.bots.id, bot.id));
      await linkAyse();
      ms.members.set(chan, [ayseM, mertM]);
      // The team has more people than the channel: only the channel's own count.
      ms.members.set(team, [ayseM, mertM, { id: '29:zeki', name: 'Zeki' }]);
      return bot;
    };
    /** A new post in the channel (its own thread's root is itself), or a reply under `root`. */
    const post = (
      from: string,
      text: string,
      o: { id?: string; reply?: boolean; mention?: boolean } = {},
    ) => {
      const id = o.id ?? `${root}${++n}`;
      return deliver(from, o.mention ? `<at>Leaf</at> ${text}` : text, {
        type: 'channel',
        team,
        channelName: 'Alarmlar',
        id: o.reply ? id : root,
        conversation: `${chan};messageid=${o.reply ? root : id}`,
        ...(o.mention && { entities: [BOT_AT] }),
        ...(!o.reply && { id }),
      });
    };
    const runsOf = async (botId: string) => {
      const [r] = await t.services.routines.list(botId);
      return r ? (await t.services.routines.runs(r.id, 20)).length : 0;
    };

    it("starts on each new post, not on thread replies, the bot's own words or a message the filter leaves out", async () => {
      const bot = await setUpFollow();
      // Asked for where the person mentions the bot: the place is known from there.
      await post(
        '29:ayse',
        `[araç:routine_create ${JSON.stringify({ ...FOLLOW, teams_follow: true, teams_filter: 'text~=down' })}]`,
        { mention: true, id: root },
      );
      await t.services.turns.idle();
      const [r] = await t.services.routines.list(bot.id);
      expect(r).toMatchObject({
        name: 'Alarm',
        teamsTrigger: chan,
        teamsTriggerName: 'Alarmlar',
        teamsFilter: 'text~=down',
        createdByUserId: ayse.id,
      });
      const before = await runsOf(bot.id);

      await post('29:mert', 'günaydın');
      await post('29:mert', 'api down mı?', { reply: true });
      await post('28:bot', 'rapor: api down');
      await t.services.turns.idle();
      expect(await runsOf(bot.id)).toBe(before);

      await post('29:mert', 'api down', { id: '1700000000099' });
      await t.services.turns.idle();
      expect(await runsOf(bot.id)).toBe(before + 1);
      const asked = t.engine.requests.at(-1)!;
      expect(asked.prompt).toContain('Mert Kaya');
      expect(asked.prompt).toContain('api down');
      const [run] = await t.services.routines.runs(r!.id, 1);
      const [row] = await t.services.ctx.db
        .select({ trigger: schema.routineRuns.trigger })
        .from(schema.routineRuns)
        .where(eq(schema.routineRuns.id, run!.id));
      expect(row!.trigger).toBe('forward');
      // Delivered again, it runs the routine once.
      await post('29:mert', 'api down', { id: '1700000000099' });
      await t.services.turns.idle();
      expect(await runsOf(bot.id)).toBe(before + 1);

      // The person has left the team: what is said there no longer reaches their routine.
      ms.members.set(chan, [mertM]);
      (t.services.teams as unknown as { people: Map<string, unknown> }).people.clear();
      await post('29:mert', 'api down again', { id: '1700000000100' });
      await t.services.turns.idle();
      expect(await runsOf(bot.id)).toBe(before + 1);
      ms.members.set(chan, [ayseM, mertM]);

      // Someone who may no longer sign in does not run it either.
      await t.services.ctx.db
        .update(schema.users)
        .set({ disabledAt: new Date() })
        .where(eq(schema.users.id, ayse.id));
      await post('29:mert', 'api down third', { id: '1700000000101' });
      await t.services.turns.idle();
      expect(await runsOf(bot.id)).toBe(before + 1);
      await t.services.ctx.db
        .update(schema.users)
        .set({ disabledAt: null })
        .where(eq(schema.users.id, ayse.id));

      // Stopping from the routine page ends it, and its place is forgotten.
      const stopped = await ayse.api<Routine>('PATCH', `/api/routines/${r!.id}`, { teamsTrigger: null });
      expect(stopped.status).toBe(200);
      expect(stopped.body).toMatchObject({ teamsTrigger: null, teamsTriggerName: '' });
      await post('29:mert', 'api down fourth', { id: '1700000000102' });
      await t.services.turns.idle();
      expect(await runsOf(bot.id)).toBe(before + 1);
    });

    it('follows a group chat on every message, and refuses a place nobody asked from or a guest', async () => {
      const bot = await setUpFollow();
      const conv = '19:grup@thread.v2';
      ms.members.set(conv, [ayseM, mertM]);
      const group = { type: 'groupChat', conversation: conv };
      // A person with no link cannot ask for it: the routine would work as whoever connected Teams.
      await deliver(
        '29:mert',
        `<at>Leaf</at> [araç:routine_create ${JSON.stringify({ ...FOLLOW, teams_follow: true })}]`,
        {
          ...group,
          entities: [BOT_AT],
        },
      );
      await t.services.turns.idle();
      expect(await t.services.routines.list(bot.id)).toHaveLength(0);

      // Through the API a place the bot was never mentioned in is refused, whoever asks.
      const refused = await ayse.api('POST', '/api/routines', {
        ...FOLLOW,
        botId: bot.id,
        teamsTrigger: '19:yabanci@thread.v2',
      });
      expect(refused.status).toBe(400);

      await deliver(
        '29:ayse',
        `<at>Leaf</at> [araç:routine_create ${JSON.stringify({ ...FOLLOW, teams_follow: true })}]`,
        {
          ...group,
          entities: [BOT_AT],
        },
      );
      await t.services.turns.idle();
      const [r] = await t.services.routines.list(bot.id);
      expect(r).toMatchObject({ teamsTrigger: conv });
      const before = await runsOf(bot.id);
      await deliver('29:mert', 'bakar mısınız', group);
      await t.services.turns.idle();
      expect(await runsOf(bot.id)).toBe(before + 1);
      expect(t.engine.requests.at(-1)!.prompt).toContain('bakar mısınız');
      // Another chat is not this one.
      await deliver('29:mert', 'başka yerde', { type: 'groupChat', conversation: '19:baska@thread.v2' });
      await t.services.turns.idle();
      expect(await runsOf(bot.id)).toBe(before + 1);
    });
  });

  it('gives the Teams app to upload, with the registration and both icons', async () => {
    await setUp();
    expect((await ayse.api('GET', '/api/teams/package')).status).toBe(403);
    const res = await t.app.inject({
      method: 'GET',
      url: '/api/teams/package',
      headers: { host: 'localhost', authorization: `Bearer ${t.accessKey}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/zip');
    const files = unzip(res.rawPayload);
    expect(Object.keys(files).sort()).toEqual(['color.png', 'manifest.json', 'outline.png']);
    const manifest = JSON.parse(files['manifest.json']!.toString()) as {
      id: string;
      version: string;
      bots: { botId: string; scopes: string[] }[];
      webApplicationInfo: { id: string };
      authorization: { permissions: { resourceSpecific: { name: string; type: string }[] } };
    };
    // Without these Teams sends the bot only the messages that mention it, and no routine could
    // start on the others; the version is above the first one so an uploaded app can be updated.
    expect(manifest.version).not.toBe('1.0.0');
    expect(manifest.webApplicationInfo.id).toBe(APP_ID);
    expect(manifest.authorization.permissions.resourceSpecific).toEqual([
      { name: 'ChannelMessage.Read.Group', type: 'Application' },
      { name: 'ChatMessage.Read.Chat', type: 'Application' },
    ]);
    expect(manifest.id).toBe(APP_ID);
    expect(manifest.bots).toEqual([
      expect.objectContaining({ botId: APP_ID, scopes: ['personal', 'team', 'groupChat'] }),
    ]);
  });
});
