import {
  createDecipheriv,
  createHash,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  verify,
} from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HostPush, HostPushResult } from '@leafbot/shared/account';
import { schema } from '../src/db';
import type { ApnsRequest, ApnsResponse } from '../src/services/apns';
import { pushBatches } from '../src/services/push';
import { OWNER_ID } from '../src/users';
import { KEY, testServer, waitFor, type TestServer } from './helpers';

const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const P8 = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const APNS = { teamId: 'TEAM123456', keyId: 'KEY1234567', bundleId: 'com.leafbot.app', key: P8 };
const TOKEN = 'ab'.repeat(32);
/** How the account service knows an iPhone: the SHA-256 of its token. */
const PHONE_ID = createHash('sha256').update(TOKEN).digest('hex');

/** Opens a sealed notice as the phone does: version byte, 12-byte nonce, ciphertext, 16-byte tag. */
function openNotice(key: Buffer, sealed: string): unknown {
  const raw = Buffer.from(sealed, 'base64url');
  expect(raw[0]).toBe(1);
  const d = createDecipheriv('aes-256-gcm', key, raw.subarray(1, 13));
  d.setAAD(raw.subarray(0, 1));
  d.setAuthTag(raw.subarray(raw.length - 16));
  return JSON.parse(Buffer.concat([d.update(raw.subarray(13, raw.length - 16)), d.final()]).toString('utf8'));
}

describe('telefon bildirimleri', () => {
  let t: TestServer;
  let sent: ApnsRequest[];
  let answer: (req: ApnsRequest) => ApnsResponse;
  beforeEach(async () => {
    t = await testServer();
    sent = [];
    answer = () => ({ status: 200 });
    t.services.push.transport = async (req) => {
      sent.push(req);
      return answer(req);
    };
  });
  afterEach(() => t.dispose());

  const device = (body: Partial<Record<string, unknown>> = {}) =>
    t.api('PUT', '/api/push/device', { token: TOKEN, platform: 'ios', locale: 'tr', level: 'all', ...body });
  const notice = async (
    kind: 'reply' | 'needsYou' | 'error',
    botId: string,
    text = 'Bitti',
    via?: string,
  ) => {
    await t.services.push.notice({ kind, botId, threadId: 'th1', text, ...(via && { via }) });
  };

  it('Apple anahtarını şifreli saklar, yalnızca kimlikleri gösterir', async () => {
    expect((await t.api('GET', '/api/push/apns')).body).toMatchObject({ configured: false });
    expect((await t.api('PUT', '/api/push/apns', { ...APNS, key: `${'x'.repeat(120)}` })).status).toBe(400);
    const r = await t.api('PUT', '/api/push/apns', APNS);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      configured: true,
      teamId: APNS.teamId,
      keyId: APNS.keyId,
      bundleId: APNS.bundleId,
      account: false,
    });
    const rows = await t.db.db.select().from(schema.kv);
    const secret = P8.split('\n')[2]!;
    expect(JSON.stringify(rows)).not.toContain(secret);
    expect(JSON.stringify((await t.api('GET', '/api/push/apns')).body)).not.toContain(secret);
    expect((await t.api('DELETE', '/api/push/apns')).body).toMatchObject({ configured: false });
  });

  it('bot yanıtını imzalı bir istekle kayıtlı iPhone’a gönderir', async () => {
    await t.api('PUT', '/api/push/apns', APNS);
    const bot = await t.bot({ name: 'Yazıcı' });
    expect((await device()).status).toBe(200);
    await notice('reply', bot.id, 'Rapor hazır');
    expect(sent).toHaveLength(1);
    const req = sent[0]!;
    expect(req.token).toBe(TOKEN);
    expect(req.sandbox).toBe(false);
    expect(req.headers).toMatchObject({
      'apns-topic': 'com.leafbot.app',
      'apns-push-type': 'alert',
      'apns-collapse-id': 'reply:th1',
    });
    expect(JSON.parse(req.body)).toEqual({
      aps: { alert: { title: 'Yazıcı', body: 'Rapor hazır' }, sound: 'default', 'thread-id': 'th1' },
      kind: 'reply',
      botId: bot.id,
      threadId: 'th1',
    });
    // The token Apple checks: ES256 over header and claims, signed with the saved key.
    const [h, c, s] = req.headers.authorization!.replace('bearer ', '').split('.');
    expect(JSON.parse(Buffer.from(h!, 'base64url').toString())).toEqual({ alg: 'ES256', kid: APNS.keyId });
    expect(JSON.parse(Buffer.from(c!, 'base64url').toString())).toMatchObject({ iss: APNS.teamId });
    const ok = verify(
      'sha256',
      Buffer.from(`${h}.${c}`),
      { key: createPublicKey(privateKey), dsaEncoding: 'ieee-p1363' },
      Buffer.from(s!, 'base64url'),
    );
    expect(ok).toBe(true);
  });

  it('simgedeki sayıyı telefonun okunmamış botlarından sayar', async () => {
    await t.api('PUT', '/api/push/apns', APNS);
    const a = await t.bot({ name: 'A' });
    const b = await t.bot({ name: 'B' });
    const c = await t.bot({ name: 'C' });
    const badges = () => sent.map((r) => (JSON.parse(r.body) as { aps: { badge?: number } }).aps.badge);
    // An app that keeps no number is sent none.
    await device();
    await notice('reply', a.id);
    expect(badges()).toEqual([undefined]);
    // The phone says one bot is unread; a second reply from it is the same bot, a new bot adds one.
    await device({ unread: [a.id] });
    await notice('reply', a.id);
    await notice('reply', b.id);
    expect(badges()).toEqual([undefined, 1, 2]);
    // An update without the list keeps the count; the phone's own list replaces it.
    await device({ level: 'all' });
    await Promise.all([notice('reply', c.id), notice('needsYou', c.id)]);
    expect(badges().slice(3)).toEqual([3, 3]);
    await device({ unread: [] });
    await notice('reply', b.id);
    expect(badges().at(-1)).toBe(1);
    // Read on another device of the person: the next number no longer counts it.
    await t.services.push.readElsewhere(OWNER_ID, [b.id]);
    await notice('reply', c.id);
    expect(badges().at(-1)).toBe(1);
    // The test notification leaves the icon alone.
    await t.services.push.test(TOKEN, OWNER_ID);
    expect(badges().at(-1)).toBeUndefined();
  });

  it('telefonun seçimlerine uyar: yalnızca istekler, susturulan botlar, dil', async () => {
    await t.api('PUT', '/api/push/apns', APNS);
    const a = await t.bot({ name: 'A' });
    const b = await t.bot({ name: 'B' });
    await device({ level: 'needsYou', locale: 'en', mutes: { [b.id]: null } });
    await notice('reply', a.id);
    await notice('needsYou', b.id);
    expect(sent).toHaveLength(0);
    await notice('needsYou', a.id);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]!.body).aps.alert.title).toBe('A needs you');
    await device({ level: 'off' });
    await notice('needsYou', a.id);
    expect(sent).toHaveLength(1);
  });

  it('kişinin başka cihazda susturduğu bot telefonuna gitmez; sesi açılınca ya da süresi dolunca gider', async () => {
    await t.api('PUT', '/api/push/apns', APNS);
    const bot = await t.bot({ name: 'Sessiz' });
    // A phone that leaves the mutes to the server sends none of its own.
    await device({ mutes: {} });
    expect((await t.api('PUT', `/api/mutes/${bot.id}`, { until: null })).status).toBe(200);
    await notice('needsYou', bot.id);
    await notice('error', bot.id);
    expect(sent).toHaveLength(0);

    expect((await t.api('DELETE', `/api/mutes/${bot.id}`)).status).toBe(200);
    await notice('reply', bot.id);
    expect(sent).toHaveLength(1);

    await t.api('PUT', `/api/mutes/${bot.id}`, { until: new Date(Date.now() + 3_600_000).toISOString() });
    await notice('reply', bot.id);
    expect(sent).toHaveLength(1);
    await t.api('PUT', `/api/mutes/${bot.id}`, { until: new Date(Date.now() - 1000).toISOString() });
    await notice('reply', bot.id);
    expect(sent).toHaveLength(2);
  });

  it('yalnız yanıtları susturulan botun kartı ve hatası telefona gider, yanıtı gitmez', async () => {
    await t.api('PUT', '/api/push/apns', APNS);
    const bot = await t.bot({ name: 'Kartçı' });
    await device({ mutes: {} });
    await t.api('PUT', `/api/mutes/${bot.id}`, { until: null, keepCards: true });
    await notice('reply', bot.id);
    expect(sent).toHaveLength(0);
    await notice('needsYou', bot.id);
    await notice('error', bot.id);
    expect(sent).toHaveLength(2);
  });

  it('susturulan botun kartı müdürünün adıyla gider; müdür de susturulduysa gitmez', async () => {
    await t.api('PUT', '/api/push/apns', APNS);
    const manager = await t.bot({ name: 'Paşa', isManager: true });
    const bot = await t.bot({ name: 'Depo', managerId: manager.id });
    await device({ mutes: {}, locale: 'tr' });
    await t.api('PUT', `/api/mutes/${bot.id}`, { until: null });
    await notice('reply', bot.id, 'Rapor', manager.id);
    await notice('error', bot.id, 'Hata', manager.id);
    expect(sent).toHaveLength(0);
    await notice('needsYou', bot.id, 'Mail gönderilsin mi?', manager.id);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]!.body).aps.alert.title).toBe('Paşa · Depo seni bekliyor');

    // A bot not muted says its own name, as before.
    await t.api('DELETE', `/api/mutes/${bot.id}`);
    await notice('needsYou', bot.id, 'Mail gönderilsin mi?', manager.id);
    expect(JSON.parse(sent[1]!.body).aps.alert.title).toBe('Depo seni bekliyor');

    await t.api('PUT', `/api/mutes/${bot.id}`, { until: null });
    await t.api('PUT', `/api/mutes/${manager.id}`, { until: null });
    await notice('needsYou', bot.id, 'Mail gönderilsin mi?', manager.id);
    expect(sent).toHaveLength(2);
  });

  it('müdürüne erişemeyen kişiye susturduğu botun kartı müdür üzerinden gitmez', async () => {
    await t.api('PUT', '/api/push/apns', APNS);
    const manager = await t.bot({ name: 'Paşa', isManager: true });
    const bot = await t.bot({ name: 'Depo', managerId: manager.id });
    await device({ mutes: {} });
    await t.api('PUT', `/api/mutes/${bot.id}`, { until: null });
    // Those who reach the manager are named by the caller; the owner is not among them here.
    await t.services.push.notice(
      { kind: 'needsYou', botId: bot.id, threadId: 'th1', text: 'Mail?', via: manager.id },
      undefined,
      new Set(['someone-else']),
    );
    expect(sent).toHaveLength(0);
    await t.services.push.notice(
      { kind: 'needsYou', botId: bot.id, threadId: 'th1', text: 'Mail?', via: manager.id },
      undefined,
      new Set([OWNER_ID]),
    );
    expect(sent).toHaveLength(1);
  });

  it('Xcode’dan kurulan uygulamanın test servisini kullandığını öğrenir', async () => {
    await t.api('PUT', '/api/push/apns', APNS);
    const bot = await t.bot();
    await device();
    answer = (req) => (req.sandbox ? { status: 200 } : { status: 400, reason: 'BadDeviceToken' });
    await notice('reply', bot.id);
    expect(sent.map((r) => r.sandbox)).toEqual([false, true]);
    await notice('reply', bot.id);
    expect(sent.map((r) => r.sandbox)).toEqual([false, true, true]);
  });

  it('uygulaması silinen telefonu bırakır', async () => {
    await t.api('PUT', '/api/push/apns', APNS);
    const bot = await t.bot();
    await device();
    answer = () => ({ status: 410, reason: 'Unregistered' });
    await notice('reply', bot.id);
    expect(await t.db.db.select().from(schema.pushDevices)).toHaveLength(0);
  });

  it('oturumu kapanan telefona bir şey göndermez', async () => {
    await t.api('PUT', '/api/push/apns', APNS);
    const bot = await t.bot();
    const inject = (opts: { method: string; url: string; cookie?: string; payload?: object }) =>
      t.app.inject({
        method: opts.method as 'POST',
        url: opts.url,
        headers: {
          host: 'localhost',
          origin: 'http://localhost',
          ...(opts.cookie && { cookie: opts.cookie }),
        },
        ...(opts.payload && { payload: opts.payload }),
      });
    const signIn = await inject({ method: 'POST', url: '/api/access', payload: { key: KEY } });
    const cookie = String(signIn.headers['set-cookie']).split(';')[0]!;
    const put = await inject({
      method: 'PUT',
      url: '/api/push/device',
      cookie,
      payload: { token: TOKEN, platform: 'ios', locale: 'tr', level: 'all' },
    });
    expect(put.statusCode).toBe(200);
    await notice('reply', bot.id);
    expect(sent).toHaveLength(1);
    await inject({ method: 'POST', url: '/api/logout', cookie });
    await notice('reply', bot.id);
    expect(sent).toHaveLength(1);
    expect(await t.db.db.select().from(schema.pushDevices)).toHaveLength(0);
  });

  it('telefonla giren kişiye turu bitince ve onay beklerken bildirim gider', async () => {
    await t.api('PUT', '/api/push/apns', APNS);
    const ayse = await t.person('ayse');
    const bot = await t.bot({ name: 'Katip' });
    await t.api('PUT', `/api/bots/${bot.id}/access`, { everyone: 'chat', people: {} });
    const other = 'cd'.repeat(32);
    // The owner's phone, signed in with the access key, and Ayşe's phone, signed in with her account.
    expect((await device()).status).toBe(200);
    expect(
      (
        await ayse.api('PUT', '/api/push/device', {
          token: other,
          platform: 'ios',
          locale: 'en',
          level: 'all',
        })
      ).status,
    ).toBe(200);
    const thread = (await ayse.api<{ id: string }>('GET', `/api/bots/${bot.id}/main-thread`)).body;
    let n = 0;
    const send = async (text: string) => {
      const clientId = `c-phone-${String(++n).padStart(4, '0')}`;
      const r = await ayse.api('POST', `/api/threads/${thread.id}/messages`, { clientId, text });
      expect(r.status).toBeLessThan(300);
    };

    await send('merhaba');
    await t.services.turns.idle();
    await waitFor(async () => sent.length > 0);
    expect(sent.map((r) => r.token)).toEqual([other]);
    expect(JSON.parse(sent[0]!.body)).toMatchObject({ kind: 'reply', botId: bot.id, threadId: thread.id });

    await send('[izin:Write {"file_path":"/tmp/x"}]');
    await waitFor(async () => sent.some((r) => JSON.parse(r.body).kind === 'needsYou'));
    const card = JSON.parse(sent.find((r) => JSON.parse(r.body).kind === 'needsYou')!.body);
    expect(card.aps.alert.title).toBe('Katip needs you');
    expect(sent.every((r) => r.token === other)).toBe(true);
    await ayse.api('POST', `/api/threads/${thread.id}/stop`);
    await t.services.turns.idle();
  });

  it('deneme bildirimi anahtar yoksa bunu söyler', async () => {
    await device();
    expect((await t.api('POST', '/api/push/test', { token: TOKEN })).status).toBe(409);
    await t.api('PUT', '/api/push/apns', APNS);
    expect((await t.api('POST', '/api/push/test', { token: TOKEN })).status).toBe(200);
    expect(JSON.parse(sent[0]!.body).aps.alert.body).toBe('Bildirimler bu telefonda çalışıyor.');
    expect((await t.api('POST', '/api/push/test', { token: 'cd'.repeat(32) })).status).toBe(404);
  });

  it('başkasının telefonu, jetonu bilen biri tarafından silinemez, denenemez, devralınamaz', async () => {
    await t.api('PUT', '/api/push/apns', APNS);
    const ayse = await t.person('ayse');
    const hers = 'cd'.repeat(32);
    const body = (token: string) => ({ token, platform: 'ios', locale: 'tr', level: 'all' });
    expect((await device()).status).toBe(200);
    expect((await ayse.api('PUT', '/api/push/device', body(hers))).status).toBe(200);
    const rows = async () =>
      Object.fromEntries(
        (await t.db.db.select().from(schema.pushDevices)).map((d) => [d.token, d.sessionId]),
      );
    const before = await rows();

    // Ayşe with the owner's token, and the owner with Ayşe's.
    expect((await ayse.api('PUT', '/api/push/device', body(TOKEN))).status).toBe(409);
    expect((await ayse.api('POST', '/api/push/test', { token: TOKEN })).status).toBe(404);
    expect((await ayse.api('DELETE', `/api/push/device/${TOKEN}`)).status).toBe(200);
    expect((await t.api('PUT', '/api/push/device', body(hers))).status).toBe(409);
    expect((await t.api('POST', '/api/push/test', { token: hers })).status).toBe(404);
    expect((await t.api('DELETE', `/api/push/device/${hers}`)).status).toBe(200);
    expect(sent).toHaveLength(0);
    expect(await rows()).toEqual(before);

    // Each still tests their own phone.
    expect((await ayse.api('POST', '/api/push/test', { token: hers })).status).toBe(200);
    expect(sent.map((r) => r.token)).toEqual([hers]);

    // Once she signs out on it, the phone is free for whoever signs in next.
    await ayse.api('POST', '/api/logout');
    expect((await t.api('PUT', '/api/push/device', body(hers))).status).toBe(200);
    expect((await rows())[hers]).toBeNull();
    // And a person lets their own phone go.
    expect((await t.api('DELETE', `/api/push/device/${hers}`)).status).toBe(200);
    expect((await rows())[hers]).toBeUndefined();
  });

  describe('hesap servisi üzerinden', () => {
    const ACCOUNT_USER = 'account-user-1';
    let asked: HostPush[];
    let reply: HostPushResult | null;
    beforeEach(async () => {
      asked = [];
      reply = { configured: true, sent: { [ACCOUNT_USER]: 1 } };
      t.services.push.account = {
        push: async (input) => {
          asked.push(input);
          return reply;
        },
        pushConfigured: async () => reply?.configured ?? null,
      };
      await t.db.db.insert(schema.accountLinks).values({ accountUserId: ACCOUNT_USER, userId: OWNER_ID });
    });

    it('hesapla giren kişiye bildirimi hesap servisiyle gönderir', async () => {
      const bot = await t.bot({ name: 'Yazıcı' });
      await device();
      await t.services.push.notice({ kind: 'needsYou', botId: bot.id, threadId: bot.id, text: 'Onay ver' });
      expect(asked).toEqual([
        { users: [ACCOUNT_USER], devices: [PHONE_ID], kind: 'needsYou', botId: bot.id, threadId: bot.id },
      ]);
      expect(sent).toHaveLength(0);
    });

    it('anahtar veren telefona botun adını ve sözlerini yalnız onun açabileceği biçimde mühürler', async () => {
      const bot = await t.bot({ name: 'Paşa' });
      const key = randomBytes(32);
      await device({ sealKey: key.toString('base64url') });
      await t.services.push.notice({
        kind: 'needsYou',
        botId: bot.id,
        threadId: bot.id,
        text: 'Termin maili hazır',
      });
      const sealed = asked[0]!.sealed![PHONE_ID]!;
      expect(sealed).not.toContain('Termin');
      expect(openNotice(key, sealed)).toEqual({ t: 'Paşa seni bekliyor', b: 'Termin maili hazır' });
      // Kept sealed with the vault key, not as the phone sent it.
      const [row] = await t.db.db.select().from(schema.pushDevices);
      expect(row!.sealKey).not.toContain(key.toString('base64url'));

      // An app that sends no key cannot open one: the next notice carries none.
      await device();
      await t.services.push.notice({ kind: 'reply', botId: bot.id, threadId: bot.id, text: 'Bitti' });
      expect(asked[1]!.sealed).toBeUndefined();
    });

    it('hesap servisine yalnızca bu bildirimi isteyen telefonları söyler', async () => {
      const bot = await t.bot();
      const android = 'ef'.repeat(32);
      await device({ level: 'off' });
      await device({ token: android, platform: 'android' });
      await t.services.push.notice({ kind: 'reply', botId: bot.id, threadId: bot.id, text: 'Bitti' });
      // The iPhone turned its notices off here: the service is not asked to wake it.
      expect(asked).toHaveLength(1);
      expect(asked[0]!.devices).toEqual([android]);
    });

    it('sahibin Apple anahtarı varsa iPhone’a bugünkü gibi kendi yoluyla gider, hesap servisine sorulmaz', async () => {
      await t.api('PUT', '/api/push/apns', APNS);
      const bot = await t.bot({ name: 'Yazıcı' });
      await device();
      await t.services.push.notice({ kind: 'needsYou', botId: bot.id, threadId: bot.id, text: 'Onay ver' });
      expect(asked).toEqual([]);
      expect(sent).toHaveLength(1);
    });

    it('Android telefonu da olan kişi hesap servisiyle bildirilir, iPhone’una ikincisi gitmez', async () => {
      await t.api('PUT', '/api/push/apns', APNS);
      const bot = await t.bot();
      await device();
      await device({ token: 'ef'.repeat(32), platform: 'android' });
      await t.services.push.notice({ kind: 'reply', botId: bot.id, threadId: bot.id, text: 'Bitti' });
      expect(asked).toHaveLength(1);
      expect(sent).toHaveLength(0);
    });

    it('bot yazısını hesap servisine hiç göndermez', async () => {
      const bot = await t.bot({ name: 'Yazıcı' });
      await device();
      await t.services.push.notice({ kind: 'reply', botId: bot.id, threadId: bot.id, text: 'GİZLİ-METİN' });
      expect(JSON.stringify(asked)).not.toContain('GİZLİ-METİN');
      expect(JSON.stringify(asked)).not.toContain('Yazıcı');
    });

    it('Android telefonu yalnızca hesap servisi üzerinden bildirir', async () => {
      const bot = await t.bot();
      await device({ token: 'ef'.repeat(32), platform: 'android' });
      await t.services.push.notice({ kind: 'reply', botId: bot.id, threadId: bot.id, text: 'Bitti' });
      expect(asked).toHaveLength(1);
      expect(sent).toHaveLength(0);
    });

    it('hesap servisi anahtarım yok derse sahibin Apple anahtarına döner ve bir süre sormaz', async () => {
      reply = { configured: false, sent: {} };
      await t.api('PUT', '/api/push/apns', APNS);
      const bot = await t.bot();
      await device();
      await device({ token: 'ef'.repeat(32), platform: 'android' });
      await t.services.push.notice({ kind: 'reply', botId: bot.id, threadId: bot.id, text: 'Bitti' });
      expect(asked).toHaveLength(1);
      expect(sent).toHaveLength(1);
      await t.services.push.notice({ kind: 'reply', botId: bot.id, threadId: bot.id, text: 'Yine' });
      expect(asked).toHaveLength(1);
      expect(sent).toHaveLength(2);
    });

    it('hesap servisi cevap vermezse ve telefona ulaşamazsa kendi yoluna döner', async () => {
      reply = null;
      await t.api('PUT', '/api/push/apns', APNS);
      const bot = await t.bot();
      await device();
      await device({ token: 'ef'.repeat(32), platform: 'android' });
      await t.services.push.notice({ kind: 'reply', botId: bot.id, threadId: bot.id, text: 'Bitti' });
      expect(sent).toHaveLength(1);

      // Reached no phone of the person: their iPhone is still notified here.
      t.services.push['accountPausedUntil'] = 0;
      reply = { configured: true, sent: {} };
      await t.services.push.notice({ kind: 'reply', botId: bot.id, threadId: bot.id, text: 'Yine' });
      expect(sent).toHaveLength(2);
    });

    it('hesabı olmayan kişiye hesap servisini hiç sormaz', async () => {
      await t.db.db.delete(schema.accountLinks);
      await t.api('PUT', '/api/push/apns', APNS);
      const bot = await t.bot();
      await device();
      await t.services.push.notice({ kind: 'reply', botId: bot.id, threadId: bot.id, text: 'Bitti' });
      expect(asked).toEqual([]);
      expect(sent).toHaveLength(1);
    });

    it('deneme bildirimi hesap servisinden gider; Android’de başka yol yoktur', async () => {
      await device();
      await device({ token: 'cd'.repeat(32) });
      expect((await t.api('POST', '/api/push/test', { token: TOKEN })).status).toBe(200);
      // Only the phone being tried, not every phone of the person.
      expect(asked[0]).toMatchObject({ kind: 'test', devices: [PHONE_ID] });
      expect(sent).toHaveLength(0);

      reply = { configured: false, sent: {} };
      t.services.push['accountPausedUntil'] = 0;
      await device({ token: 'ef'.repeat(32), platform: 'android' });
      expect((await t.api('POST', '/api/push/test', { token: 'ef'.repeat(32) })).status).toBe(409);
    });

    it('sahibin Apple anahtarı varsa iPhone denemesi o anahtarla gider, gerçek bildirimler gibi', async () => {
      await t.api('PUT', '/api/push/apns', APNS);
      await device();
      expect((await t.api('POST', '/api/push/test', { token: TOKEN })).status).toBe(200);
      expect(asked).toEqual([]);
      expect(sent).toHaveLength(1);

      // A broken key shows in the test, not only later when real notices stop arriving.
      answer = () => ({ status: 403, reason: 'InvalidProviderToken' });
      expect((await t.api('POST', '/api/push/test', { token: TOKEN })).status).toBe(502);
      expect(asked).toEqual([]);
    });

    it('ayarlar sayfasına hesap servisinin anahtarı olup olmadığını söyler', async () => {
      const status = await t.services.push.apnsStatus();
      expect(status).toMatchObject({ configured: false, account: true });
    });
  });
});

describe('hesap servisine giden istekler', () => {
  it('kişileri ve telefonlarını sınırlar içinde böler, bir kişinin telefonlarını ayırmaz', () => {
    const phones = new Map<string, Set<string>>();
    for (let i = 0; i < 60; i++) phones.set(`user-${i}`, new Set([`a${i}`, `b${i}`]));
    phones.set('many', new Set(Array.from({ length: 450 }, (_, i) => `m${i}`)));
    const batches = pushBatches(phones);
    expect(batches.every((b) => b.users.length <= 50 && b.devices.length <= 500)).toBe(true);
    expect(batches.flatMap((b) => b.users)).toHaveLength(61);
    const withMany = batches.find((b) => b.users.includes('many'))!;
    expect(withMany.devices.filter((d) => d.startsWith('m'))).toHaveLength(450);
  });

  it('mühürlü bildirimleri hesap servisinin alacağı büyüklükte paketlere böler', () => {
    const phones = new Map<string, Set<string>>();
    for (let i = 0; i < 30; i++) phones.set(`user-${i}`, new Set(['a'.repeat(63) + (i % 10)]));
    const batches = pushBatches(phones, () => 1000);
    expect(batches.length).toBeGreaterThan(2);
    expect(batches.flatMap((b) => b.users)).toHaveLength(30);
    expect(batches.every((b) => b.users.length * (1000 + 64 * 2 + 30) < 12 * 1024)).toBe(true);
  });
});
