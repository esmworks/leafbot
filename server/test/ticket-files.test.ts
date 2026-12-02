import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Thread, Ticket } from '@leafbot/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { desc, eq } from 'drizzle-orm';
import { schema } from '../src/db';
import { AUTH, testServer, type Person, type TestServer } from './helpers';

describe('görev etiketleri ve dosyaları', () => {
  let t: TestServer;
  let ayse: Person;
  beforeEach(async () => {
    t = await testServer();
    ayse = await t.person('ayse');
  });
  afterEach(() => t.dispose());

  const get = async (id: string) =>
    (await t.api<Ticket[]>('GET', '/api/tickets')).body.find((k) => k.id === id)!;
  const upload = (who: 'owner' | Person, id: string, name: string, content: string) =>
    t.app.inject({
      method: 'POST',
      url: `/api/tickets/${id}/files?name=${encodeURIComponent(name)}`,
      headers: {
        host: 'localhost',
        'content-type': 'application/octet-stream',
        ...(who === 'owner' ? AUTH : { cookie: who.cookie, origin: 'http://localhost' }),
      },
      payload: Buffer.from(content),
    });
  const download = async (id: string, fileId: string) => {
    const res = await t.app.inject({
      method: 'GET',
      url: `/api/tickets/${id}/files/${fileId}`,
      headers: { ...AUTH, host: 'localhost' },
    });
    return { status: res.statusCode, body: res.body };
  };
  const botFolder = (botId: string, ...rest: string[]) =>
    join(t.dataDir, 'workspaces', 'bots', botId, ...rest);
  const put = (dir: string, name: string, text: string) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), text);
  };

  it('etiketler kaydedilir, aynı etiket büyük küçük harf farkıyla tekrarlanmaz, boş liste hepsini kaldırır', async () => {
    const made = (
      await t.api<Ticket>('POST', '/api/tickets', {
        title: 'Etiketli',
        labels: ['acil', ' ACIL ', 'müşteri'],
      })
    ).body;
    expect(made.labels).toEqual(['acil', 'müşteri']);
    await t.api('PATCH', `/api/tickets/${made.id}`, { labels: ['finans', 'FINANS', 'q4'] });
    expect((await get(made.id)).labels).toEqual(['finans', 'q4']);
    expect((await t.api('PATCH', `/api/tickets/${made.id}`, { labels: ['x'.repeat(41)] })).status).toBe(400);
    await t.api('PATCH', `/api/tickets/${made.id}`, { labels: [] });
    expect((await get(made.id)).labels).toEqual([]);
  });

  it('bot etiketi araçla koyar ve etikete göre listeler; ürettiği dosyayı göreve ekler', async () => {
    const bot = await t.bot({ name: 'Yazar' });
    const thread = (await t.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
    const k = (await t.api<Ticket>('POST', '/api/tickets', { title: 'Rapor' })).body;
    await t.send(
      thread.id,
      `[araç:ticket_update ${JSON.stringify({ ticket: k.number, labels: ['rapor', 'kasım'] })}]`,
    );
    await t.services.turns.idle();
    expect((await get(k.id)).labels).toEqual(['rapor', 'kasım']);

    put(botFolder(bot.id, 'files'), 'ozet.txt', 'özet metni');
    const abs = join(realpathSync(t.dataDir), 'workspaces', 'bots', bot.id, 'files', 'ozet.txt');
    await t.send(thread.id, `[araç:ticket_attach_file ${JSON.stringify({ ticket: k.number, path: abs })}]`);
    await t.services.turns.idle();
    const files = (await get(k.id)).files!;
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ name: 'ozet.txt', fromBot: true, addedBy: `bot:${bot.id}` });
    const dl = await download(k.id, files[0]!.id);
    expect(dl.status).toBe(200);
    expect(dl.body).toBe('özet metni');

    // A path outside the bot's folders is refused and nothing is attached.
    await t.send(
      thread.id,
      `[araç:ticket_attach_file ${JSON.stringify({ ticket: k.number, path: '/etc/hosts' })}]`,
    );
    await t.services.turns.idle();
    expect((await get(k.id)).files).toHaveLength(1);
  });

  it('botun sildiği görev geri alınınca dosyalarıyla döner; botun açtığı göreve dosya eklenmişse geri alma onu silmez', async () => {
    const bot = await t.bot({ name: 'Temizlikçi', permissionMode: 'auto' });
    const thread = (await t.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
    const k = (await t.api<Ticket>('POST', '/api/tickets', { title: 'Teslim' })).body;
    expect((await upload('owner', k.id, 'teslim.txt', 'büyük dosya')).statusCode).toBe(200);
    put(botFolder(bot.id, 'files'), 'ek.txt', 'botun eki');
    const abs = join(realpathSync(t.dataDir), 'workspaces', 'bots', bot.id, 'files', 'ek.txt');
    await t.send(thread.id, `[araç:ticket_attach_file ${JSON.stringify({ ticket: k.number, path: abs })}]`);
    await t.services.turns.idle();
    await t.services.tickets.update(k.id, { status: 'done' });
    await t.send(thread.id, `[araç:ticket_delete ${JSON.stringify({ tickets: [k.number] })}]`);
    await t.services.turns.idle();
    expect(await t.services.tickets.find(k.id)).toBeNull();
    const lastTurn = async () =>
      (
        await t.services.ctx.db
          .select()
          .from(schema.turns)
          .where(eq(schema.turns.threadId, thread.id))
          .orderBy(desc(schema.turns.createdAt))
          .limit(1)
      )[0]!.id;
    const undone = await t.api<{ items: { outcome: string }[] }>(
      'POST',
      `/api/turns/${await lastTurn()}/undo`,
    );
    expect(undone.body.items[0]!.outcome).toBe('restored');
    const back = (await get(k.id)).files!;
    expect(back.map((f) => f.name).sort()).toEqual(['ek.txt', 'teslim.txt']);
    for (const f of back) expect((await download(k.id, f.id)).status).toBe(200);

    // A ticket the bot opened, with a file put on it since: taking that turn back leaves it.
    await t.send(thread.id, `[araç:ticket_create ${JSON.stringify({ title: 'Yeni iş' })}]`);
    await t.services.turns.idle();
    const made = (await t.services.tickets.list()).find((x) => x.title === 'Yeni iş')!;
    expect((await upload('owner', made.id, 'taslak.txt', 'taslak')).statusCode).toBe(200);
    const again = await t.api<{ items: { outcome: string }[] }>(
      'POST',
      `/api/turns/${await lastTurn()}/undo`,
    );
    expect(again.body.items[0]!.outcome).toBe('later');
    expect((await get(made.id)).files).toHaveLength(1);
  });

  it('botun sildiği görevin yüklemeleri geri alınabildiği sürece kalır, sonra silinir', async () => {
    const bot = await t.bot({ name: 'Süpürgeci', permissionMode: 'auto' });
    const thread = (await t.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
    const k = (await t.api<Ticket>('POST', '/api/tickets', { title: 'Eski' })).body;
    expect((await upload('owner', k.id, 'eski.txt', 'veri')).statusCode).toBe(200);
    await t.services.tickets.update(k.id, { status: 'done' });
    await t.send(thread.id, `[araç:ticket_delete ${JSON.stringify({ tickets: [k.number] })}]`);
    await t.services.turns.idle();
    const folder = join(t.dataDir, 'workspaces', 'tickets', k.id);
    expect(existsSync(folder)).toBe(true);
    expect(await t.services.tickets.pruneUploads()).toBe(0);
    expect(existsSync(folder)).toBe(true);
    // A month later the turn can no longer be taken back: what it left goes.
    await t.services.changes.prune(new Date(Date.now() + 31 * 86_400_000));
    expect(await t.services.tickets.pruneUploads()).toBe(1);
    expect(existsSync(folder)).toBe(false);
  });

  it('yüklenen dosya görevde listelenir, açılır, kaldırılır', async () => {
    const k = (await t.api<Ticket>('POST', '/api/tickets', { title: 'Dosyalı' })).body;
    const up = await upload('owner', k.id, 'not.txt', 'merhaba');
    expect(up.statusCode).toBe(200);
    const file = (up.json() as Ticket).files![0]!;
    expect(file).toMatchObject({ name: 'not.txt', size: 7, fromBot: false });
    const dl = await download(k.id, file.id);
    expect(dl.body).toBe('merhaba');
    expect((await download(k.id, 'yok')).status).toBe(404);
    const gone = await t.api<Ticket>('DELETE', `/api/tickets/${k.id}/files/${file.id}`);
    expect(gone.body.files).toEqual([]);
    expect((await download(k.id, file.id)).status).toBe(404);
  });

  it('üye: görevi görürse dosyasını açar, değiştiremezse etiket ve dosya koyamaz; göremediği görevin dosyasını açamaz', async () => {
    const open = await t.bot({ name: 'Herkese' });
    await t.api('PUT', `/api/bots/${open.id}/access`, { everyone: 'chat', people: {} });
    const hidden = await t.bot({ name: 'Gizli' });
    t.services.access.forget();
    const seen = (await t.api<Ticket>('POST', '/api/tickets', { title: 'Görünen', assigneeBotId: open.id }))
      .body;
    const secret = (
      await t.api<Ticket>('POST', '/api/tickets', { title: 'Gizli iş', assigneeBotId: hidden.id })
    ).body;
    await t.services.turns.idle();
    const f1 = ((await upload('owner', seen.id, 'a.txt', 'açık')).json() as Ticket).files![0]!;
    const f2 = ((await upload('owner', secret.id, 'b.txt', 'gizli')).json() as Ticket).files![0]!;

    // Sees the ticket: opens its file.
    const dl = await ayse.api<string>('GET', `/api/tickets/${seen.id}/files/${f1.id}`);
    expect(dl.status).toBe(200);
    expect(dl.body).toBe('açık');
    // Does not see the other: no file, as no ticket.
    expect((await ayse.api('GET', `/api/tickets/${secret.id}/files/${f2.id}`)).status).toBe(404);
    // Chat level does not change the ticket: no label, no file added or taken off.
    expect((await ayse.api('PATCH', `/api/tickets/${seen.id}`, { labels: ['x'] })).status).toBe(403);
    expect((await upload(ayse, seen.id, 'c.txt', 'yeni')).statusCode).toBe(403);
    expect((await ayse.api('DELETE', `/api/tickets/${seen.id}/files/${f1.id}`)).status).toBe(403);
    expect(
      (await ayse.api('POST', `/api/tickets/${seen.id}/files/library`, { botId: open.id, path: 'x' })).status,
    ).toBe(403);
    expect((await get(seen.id)).labels).toEqual([]);
    expect((await get(seen.id)).files).toHaveLength(1);
  });

  it('üye kendi görevine yalnız açabildiği kütüphane dosyasını ekler', async () => {
    const bot = await t.bot({ name: 'Ortak' });
    await t.api('PUT', `/api/bots/${bot.id}/access`, { everyone: 'chat', people: {} });
    t.services.access.forget();
    const mine = (await ayse.api<Ticket>('POST', '/api/tickets', { title: 'Benim', assigneeBotId: bot.id }))
      .body;
    await t.services.turns.idle();
    const own = (await ayse.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
    put(botFolder(bot.id, 'threads', own.id), 'benim.txt', 'benimki');
    put(botFolder(bot.id, 'files'), 'sahibin.txt', 'sahibin');

    // She opened the ticket, so she may change it.
    expect((await ayse.api('PATCH', `/api/tickets/${mine.id}`, { labels: ['kişisel'] })).status).toBe(200);
    const ok = await ayse.api<Ticket>('POST', `/api/tickets/${mine.id}/files/library`, {
      botId: bot.id,
      path: `bots/${bot.id}/threads/${own.id}/benim.txt`,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.files).toHaveLength(1);
    // A file she cannot open in the library cannot be put on a card either.
    const no = await ayse.api('POST', `/api/tickets/${mine.id}/files/library`, {
      botId: bot.id,
      path: `bots/${bot.id}/files/sahibin.txt`,
    });
    expect(no.status).toBe(403);
    expect(
      (await ayse.api<Ticket[]>('GET', '/api/tickets')).body.find((k) => k.id === mine.id)!.files,
    ).toHaveLength(1);
  });
});
