import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PageApp, Thread } from '@leafbot/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AUTH, testServer, type TestServer } from './helpers';

/** An icon as a bot draws one for an app it saves. */
const ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0f766e"/><path d="M20 34l8 8 16-18" stroke="#fff" stroke-width="6" fill="none"/></svg>';

describe('sayfayı uygulama olarak kaydetme', () => {
  let t: TestServer;
  beforeEach(async () => {
    t = await testServer();
  });
  afterEach(async () => {
    await t.dispose();
  });

  /** A page in the bot's main conversation folder, by its library path. */
  const page = async () => {
    const bot = await t.bot();
    const thread = (await t.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
    const dir = join(t.dataDir, 'workspaces', 'bots', bot.id, 'threads', thread.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'takip.html'), '<h1>Harcama takibi</h1>');
    writeFileSync(join(dir, 'notlar.txt'), 'düz metin');
    return { bot, thread, dir, path: `bots/${bot.id}/threads/${thread.id}/takip.html` };
  };
  const open = (url: string) => t.app.inject({ method: 'GET', url, headers: { host: 'localhost', ...AUTH } });

  it('kaydedilen sayfa sohbet dışında, yalıtılmış ve güncel haliyle açılır', async () => {
    const { bot, thread, dir, path } = await page();
    const saved = await t.api<PageApp>('POST', `/api/bots/${bot.id}/library/app`, {
      path,
      name: 'Harcamalar',
      threadId: thread.id,
    });
    expect(saved.status).toBe(200);
    // The id goes into leafbot://app/<id> links and launcher files.
    expect(saved.body.id).toMatch(/^[\w-]{8,64}$/);
    expect(saved.body.threadId).toBe(thread.id);
    // Saving the same page again gives the same app.
    const again = await t.api<PageApp>('POST', `/api/bots/${bot.id}/library/app`, { path, name: 'x' });
    expect(again.body.id).toBe(saved.body.id);
    const found = await t.api<{ app: PageApp | null }>(
      'GET',
      `/api/bots/${bot.id}/library/app?path=${encodeURIComponent(path)}`,
    );
    expect(found.body.app?.id).toBe(saved.body.id);

    const res = await open(`/api/page-apps/${saved.body.id}/page`);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('<h1>Harcama takibi</h1>');
    expect(res.body).toContain('<title>Harcamalar</title>');
    const policy = String(res.headers['content-security-policy']);
    expect(policy).toMatch(/^sandbox allow-scripts allow-forms;/);
    expect(policy).not.toContain('allow-same-origin');
    expect(policy).toContain("connect-src 'none'");

    // The app is the page as the bot last wrote it.
    writeFileSync(join(dir, 'takip.html'), '<h1>Yeni</h1>');
    expect((await open(`/api/page-apps/${saved.body.id}/page`)).body).toContain('<h1>Yeni</h1>');

    const renamed = await t.api<PageApp>('PATCH', `/api/page-apps/${saved.body.id}`, { name: 'Bütçe' });
    expect(renamed.body.name).toBe('Bütçe');
    expect((await t.api<PageApp[]>('GET', '/api/page-apps')).body.map((a) => a.name)).toEqual(['Bütçe']);

    expect(
      (await t.api<{ available: boolean }>('GET', `/api/page-apps/${saved.body.id}`)).body.available,
    ).toBe(true);
    // A page deleted since it was saved: the app says it is gone.
    rmSync(join(dir, 'takip.html'));
    expect((await open(`/api/page-apps/${saved.body.id}/page`)).statusCode).toBe(404);
    expect(
      (await t.api<{ available: boolean }>('GET', `/api/page-apps/${saved.body.id}`)).body.available,
    ).toBe(false);

    expect((await t.api('DELETE', `/api/page-apps/${saved.body.id}`)).status).toBe(200);
    expect((await t.api<PageApp[]>('GET', '/api/page-apps')).body).toEqual([]);
  });

  it('yalnızca HTML sayfası kaydedilir, bot klasörü dışından hiçbir şey kaydedilmez', async () => {
    const { bot, path } = await page();
    const txt = await t.api('POST', `/api/bots/${bot.id}/library/app`, {
      path: path.replace('takip.html', 'notlar.txt'),
      name: 'N',
    });
    expect(txt.status).toBe(400);
    const outside = await t.api('POST', `/api/bots/${bot.id}/library/app`, {
      path: '../../etc/passwd',
      name: 'E',
    });
    expect(outside.status).toBeGreaterThanOrEqual(400);
  });

  it('herkes kendi uygulamalarını görür; başkasınınkini açamaz, değiştiremez, silemez', async () => {
    const { bot, path } = await page();
    const { body: mine } = await t.api<PageApp>('POST', `/api/bots/${bot.id}/library/app`, {
      path,
      name: 'Benim',
    });
    const other = await t.person('ayse');
    expect((await other.api<PageApp[]>('GET', '/api/page-apps')).body).toEqual([]);
    expect((await other.api('GET', `/api/page-apps/${mine.id}`)).status).toBe(404);
    expect((await other.api('GET', `/api/page-apps/${mine.id}/page`)).status).toBe(404);
    expect((await other.api('PATCH', `/api/page-apps/${mine.id}`, { name: 'Onun' })).status).toBe(404);
    await other.api('DELETE', `/api/page-apps/${mine.id}`);
    expect((await t.api<PageApp[]>('GET', '/api/page-apps')).body.map((a) => a.name)).toEqual(['Benim']);
    // A page in a conversation that is not theirs does not become their app either.
    const theirs = await other.api('POST', `/api/bots/${bot.id}/library/app`, { path, name: 'Al' });
    expect(theirs.status).toBeGreaterThanOrEqual(400);
  });

  it('bot gösterdiği sayfayı kişinin uygulamalarına kendisi kaydeder, kartın düğmesi de bunu bilir', async () => {
    const { bot, thread } = await page();
    const seen: unknown[] = [];
    t.services.ctx.bus.on('refresh', (e) => seen.push(e));
    const tool = async (text: string) => {
      await t.send(thread.id, text);
      await t.services.turns.idle();
      return (await t.messages(thread.id)).at(-1)!.text;
    };
    await tool('[araç:show_page {"path":"takip.html"}]');
    const card = (await t.messages(thread.id)).find((m) => m.props.page)!;
    const cardPath = (card.props.page as { path: string }).path;

    expect(
      await tool(`[araç:app_save ${JSON.stringify({ path: 'takip.html', name: 'Harcamalar', icon: ICON })}]`),
    ).toContain('“Harcamalar” kişinin uygulamalarına kaydedildi');
    const apps = (await t.api<PageApp[]>('GET', '/api/page-apps')).body;
    expect(apps).toMatchObject([{ name: 'Harcamalar', botId: bot.id, path: cardPath, threadId: thread.id }]);
    // The card in the conversation shows it saved, as if the person had pressed its button.
    const found = await t.api<{ app: PageApp | null }>(
      'GET',
      `/api/bots/${bot.id}/library/app?path=${encodeURIComponent(cardPath)}`,
    );
    expect(found.body.app?.id).toBe(apps[0]!.id);
    // The person's open windows hear of it and read their apps again.
    expect(seen).toContainEqual(expect.objectContaining({ scope: 'pageApps' }));

    expect(
      await tool(`[araç:app_save ${JSON.stringify({ path: 'takip.html', name: 'Başka', icon: ICON })}]`),
    ).toContain('“Harcamalar” zaten kişinin uygulamaları arasında');
    expect((await t.api<PageApp[]>('GET', '/api/page-apps')).body).toHaveLength(1);
    // Saving it again with another icon gives the app that icon, and says so.
    const other = ICON.replace('#0f766e', '#1d4ed8');
    expect(await tool(`[araç:app_save ${JSON.stringify({ path: 'takip.html', icon: other })}]`)).toContain(
      'yeni ikonunu aldı',
    );
    expect((await t.api<PageApp[]>('GET', '/api/page-apps')).body).toMatchObject([{ icon: other }]);
    expect(await tool(`[araç:app_save ${JSON.stringify({ path: 'notlar.txt', icon: ICON })}]`)).toContain(
      'Yalnızca .html ya da .jsx dosyası gösterilebilir',
    );
  });

  it('proje klasöründeki sayfa tek bir kopya olarak kaydedilir, yeniden kaydetmek kopyayı günceller', async () => {
    const project = mkdtempSync(join(tmpdir(), 'leafbot-proje-'));
    try {
      writeFileSync(join(project, 'pano.html'), '<h1>İlk</h1>');
      const bot = await t.bot({ projectDir: project });
      const thread = (await t.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
      const save = async () => {
        await t.send(thread.id, `[araç:app_save ${JSON.stringify({ path: 'pano.html', icon: ICON })}]`);
        await t.services.turns.idle();
        return (await t.messages(thread.id)).at(-1)!.text;
      };
      expect(await save()).toContain('“pano” kişinin uygulamalarına kaydedildi');
      const [app] = (await t.api<PageApp[]>('GET', '/api/page-apps')).body;
      expect(app!.path).toMatch(
        new RegExp(`^bots/${bot.id}/threads/${thread.id}/apps/[0-9a-f]{12}/pano\\.html$`),
      );
      expect((await open(`/api/page-apps/${app!.id}/page`)).body).toContain('<h1>İlk</h1>');

      writeFileSync(join(project, 'pano.html'), '<h1>Sonra</h1>');
      expect(await save()).toContain('zaten kişinin uygulamaları arasında');
      expect((await t.api<PageApp[]>('GET', '/api/page-apps')).body).toHaveLength(1);
      expect((await open(`/api/page-apps/${app!.id}/page`)).body).toContain('<h1>Sonra</h1>');
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });

  it('kişinin başka botu, başka bir botun yaptığı uygulamayı bulur, açar ve verisi kalarak düzeltir', async () => {
    const { bot: maker, thread, dir, path } = await page();
    const { body: app } = await t.api<PageApp>('POST', `/api/bots/${maker.id}/library/app`, {
      path,
      name: 'Kutup Filosu',
      threadId: thread.id,
    });
    // The person's score, kept by the page.
    const set = await t.api('POST', `/api/bots/${maker.id}/library/page-call`, {
      path,
      method: 'state.set',
      params: { key: 'skor', value: { best: 4200 } },
    });
    expect(set.status).toBe(200);

    const fixer = await t.bot({ name: 'Uygulama Geliştirici' });
    const home = (await t.api<Thread>('GET', `/api/bots/${fixer.id}/main-thread`)).body;
    const tool = async (text: string) => {
      await t.send(home.id, text);
      await t.services.turns.idle();
      return (await t.messages(home.id)).at(-1)!.text;
    };

    const listed = await tool('[araç:apps_list {}]');
    expect(listed).toContain(`${app.id} — Kutup Filosu, ${maker.name}, takip.html`);

    const opened = await tool('[araç:app_open {"app":"kutup filosu"}]');
    expect(opened).toContain(`“Kutup Filosu” (${maker.name} yaptı) açıldı`);
    expect(opened).toContain('skor');
    const copy = join(
      t.dataDir,
      'workspaces',
      'bots',
      fixer.id,
      'threads',
      home.id,
      'app-edits',
      app.id,
      'takip.html',
    );
    expect(opened).toContain(copy);
    expect(readFileSync(copy, 'utf8')).toBe('<h1>Harcama takibi</h1>');
    expect(await tool('[araç:app_data {"app":"Kutup Filosu","key":"skor"}]')).toContain('4200');

    // Written back only over the page it took: a change made since sends it to open again.
    writeFileSync(join(dir, 'takip.html'), '<h1>Başkası değiştirdi</h1>');
    writeFileSync(copy, '<h1>Skor tablosu</h1>');
    expect(await tool(`[araç:app_update {"app":"${app.id}","path":${JSON.stringify(copy)}}]`)).toContain(
      'sen açtıktan sonra değişti',
    );
    expect(readFileSync(join(dir, 'takip.html'), 'utf8')).toBe('<h1>Başkası değiştirdi</h1>');

    await tool('[araç:app_open {"app":"Kutup Filosu"}]');
    writeFileSync(copy, '<h1>Skor tablosu</h1>');
    expect(await tool(`[araç:app_update {"app":"${app.id}","path":${JSON.stringify(copy)}}]`)).toContain(
      '“Kutup Filosu” güncellendi',
    );
    // In place: the same app, its file, and the person's score with it.
    expect((await open(`/api/page-apps/${app.id}/page`)).body).toContain('<h1>Skor tablosu</h1>');
    expect((await t.api<PageApp[]>('GET', '/api/page-apps')).body).toMatchObject([
      { id: app.id, botId: maker.id },
    ]);
    const get = await t.api<{ result: unknown }>('POST', `/api/bots/${maker.id}/library/page-call`, {
      path,
      method: 'state.get',
      params: { key: 'skor' },
    });
    expect(get.body.result).toEqual({ best: 4200 });
    // The page as it was is kept beside the copy.
    const kept = readdirSync(join(copy, '..')).filter((f) => f.startsWith('before-'));
    expect(kept.map((f) => readFileSync(join(copy, '..', f), 'utf8'))).toEqual([
      '<h1>Başkası değiştirdi</h1>',
    ]);

    // Only a page of the app's own kind, and only from the bot's own folders.
    writeFileSync(join(copy, '..', 'x.jsx'), 'export default () => null');
    expect(
      await tool(`[araç:app_update {"app":"${app.id}","path":${JSON.stringify(join(copy, '..', 'x.jsx'))}}]`),
    ).toContain('aynı türde olmalı');
    expect(
      await tool(`[araç:app_update {"app":"${app.id}","path":${JSON.stringify(join(dir, 'takip.html'))}}]`),
    ).toContain('dışında');
  });

  it('başkasının botunu düzenleyemeyen kişi, onun yaptığı uygulamayı başka botla değiştiremez', async () => {
    const maker = await t.bot();
    await t.api('PUT', `/api/bots/${maker.id}/access`, { everyone: 'chat', people: {} });
    const ayse = await t.person('ayse');
    const thread = (await ayse.api<Thread>('GET', `/api/bots/${maker.id}/main-thread`)).body;
    const dir = join(t.dataDir, 'workspaces', 'bots', maker.id, 'threads', thread.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'oyun.html'), '<h1>Oyun</h1>');
    const saved = await ayse.api<PageApp>('POST', `/api/bots/${maker.id}/library/app`, {
      path: `bots/${maker.id}/threads/${thread.id}/oyun.html`,
      name: 'Oyun',
    });
    expect(saved.status).toBe(200);

    // A bot she may change, and one she may only talk with.
    const hers = await t.bot({ name: 'Ayşenin botu' });
    await t.api('PUT', `/api/bots/${hers.id}/access`, { everyone: 'none', people: { ayse: 'edit' } });
    const talk = await t.bot({ name: 'Sohbet botu' });
    await t.api('PUT', `/api/bots/${talk.id}/access`, { everyone: 'chat', people: {} });
    const say = async (botId: string, text: string) => {
      const th = (await ayse.api<Thread>('GET', `/api/bots/${botId}/main-thread`)).body;
      await ayse.api('POST', `/api/threads/${th.id}/messages`, { clientId: `c-${Math.random()}`, text });
      await t.services.turns.idle();
      return (await ayse.api<{ text: string }[]>('GET', `/api/threads/${th.id}/messages`)).body.at(-1)!.text;
    };
    expect(await say(hers.id, '[araç:apps_list {}]')).toContain('Oyun');
    expect(await say(hers.id, '[araç:app_open {"app":"Oyun"}]')).toContain('kişi o botu düzenleyemiyor');
    expect(await say(talk.id, '[araç:app_open {"app":"Oyun"}]')).toContain('Kişi bu botu düzenleyemiyor');
    expect(readFileSync(join(dir, 'oyun.html'), 'utf8')).toBe('<h1>Oyun</h1>');
  });

  it('oturum olmadan uygulamalar açılmaz', async () => {
    const { bot, path } = await page();
    const { body } = await t.api<PageApp>('POST', `/api/bots/${bot.id}/library/app`, { path, name: 'A' });
    for (const url of ['/api/page-apps', `/api/page-apps/${body.id}/page`]) {
      const res = await t.app.inject({ method: 'GET', url, headers: { host: 'localhost' } });
      expect(res.statusCode).toBe(401);
    }
  });
});
