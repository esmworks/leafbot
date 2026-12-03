import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Connection, PageApp, Thread } from '@leafbot/shared';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { schema } from '../src/db';
import { AUTH, testServer, type TestServer } from './helpers';

/** An issue tracker with a tool that lists issues and one that opens an issue. */
async function trackerApp() {
  const opened: string[] = [];
  const http: Server = createHttpServer(async (req, res) => {
    const s = new McpServer({ name: 'tracker', version: '1.0.0' });
    s.registerTool(
      'list_issues',
      {
        description: 'Lists open issues',
        inputSchema: { repo: z.string() },
        annotations: { readOnlyHint: true },
      },
      async ({ repo }) => ({ content: [{ type: 'text', text: `${repo}: #1 Giriş hatası` }] }),
    );
    s.registerTool(
      'open_issue',
      { description: 'Opens an issue', inputSchema: { title: z.string() } },
      async ({ title }) => {
        opened.push(title);
        return { content: [{ type: 'text', text: `opened ${title}` }] };
      },
    );
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => {
      void transport.close();
      void s.close();
    });
    await s.connect(transport);
    await transport.handleRequest(req, res);
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  return {
    opened,
    url: `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`,
    close: () => new Promise<void>((r) => http.close(() => r())),
  };
}

describe('sayfanın kendi verisi, tablolar ve bağlı uygulamalar', () => {
  let t: TestServer;
  beforeEach(async () => {
    t = await testServer();
  });
  afterEach(async () => {
    await t.dispose();
  });

  /** A page in the bot's main conversation folder, by its library path. */
  const page = async (text = '<h1>Uygulama</h1>', name = 'uygulama.html') => {
    const bot = await t.bot();
    const thread = (await t.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
    const dir = join(t.dataDir, 'workspaces', 'bots', bot.id, 'threads', thread.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), text);
    return { bot, thread, dir, path: `bots/${bot.id}/threads/${thread.id}/${name}` };
  };
  const call = <T>(botId: string, path: string, method: string, params: object = {}, confirmed?: boolean) =>
    t.api<{ result: T; error?: string }>('POST', `/api/bots/${botId}/library/page-call`, {
      path,
      method,
      params,
      ...(confirmed !== undefined && { confirmed }),
    });

  it('sayfa kendi verisini kişi başına saklar; kaydedilen uygulama o veriyle başlar, sonra kendi verisini tutar', async () => {
    const { bot, path } = await page();
    expect((await call(bot.id, path, 'state.get', { key: 'harcamalar' })).body.result).toBeNull();
    await call(bot.id, path, 'state.set', { key: 'harcamalar', value: [{ ad: 'Market', tutar: 120 }] });
    await call(bot.id, path, 'state.set', { key: 'ay', value: 'Kasım' });
    expect((await call(bot.id, path, 'state.get', { key: 'harcamalar' })).body.result).toEqual([
      { ad: 'Market', tutar: 120 },
    ]);
    expect((await call(bot.id, path, 'state.keys')).body.result).toEqual(['ay', 'harcamalar']);

    // The same page saved as an app starts with what the page kept so far.
    const { body: app } = await t.api<PageApp>('POST', `/api/bots/${bot.id}/library/app`, {
      path,
      name: 'H',
    });
    const viaApp = await t.api<{ result: unknown }>('POST', `/api/page-apps/${app.id}/call`, {
      method: 'state.get',
      params: { key: 'ay' },
    });
    expect(viaApp.body.result).toBe('Kasım');

    // Removing a key.
    await call(bot.id, path, 'state.set', { key: 'ay' });
    expect((await call(bot.id, path, 'state.keys')).body.result).toEqual(['harcamalar']);
    // From then on the app keeps its own: the page's change leaves it as it was.
    const appKeys = await t.api<{ result: unknown }>('POST', `/api/page-apps/${app.id}/call`, {
      method: 'state.keys',
    });
    expect(appKeys.body.result).toEqual(['ay', 'harcamalar']);

    // Too large a value is refused.
    const big = await call(bot.id, path, 'state.set', { key: 'büyük', value: 'x'.repeat(300 * 1024) });
    expect(big.status).toBe(413);

    // Another person, even one let into the bot, has their own data and nothing of this one's.
    await t.api('PATCH', `/api/bots/${bot.id}`, { access: { everyone: 'chat', people: {} } });
    const other = await t.person('ayse');
    const theirs = await other.api<{ result: unknown }>('POST', `/api/bots/${bot.id}/library/page-call`, {
      path,
      method: 'state.get',
      params: { key: 'harcamalar' },
    });
    // The owner's conversation is not theirs, so they cannot reach its page at all.
    expect([403, 404]).toContain(theirs.status);
    expect((await other.api('POST', `/api/page-apps/${app.id}/call`, { method: 'state.keys' })).status).toBe(
      404,
    );
  });

  it('sayfa botun tablolarını okur; satır eklemek botu düzenleme izni ister', async () => {
    const { bot, path } = await page();
    await t.services.tables.define(bot.id, 'Harcamalar', [
      { name: 'Ad', type: 'text' },
      { name: 'Tutar', type: 'number' },
    ]);
    const listed = await call<{ name: string; write: boolean }[]>(bot.id, path, 'data.tables');
    expect(listed.body.result).toMatchObject([{ name: 'Harcamalar', write: true }]);
    const added = await call<{ id: string; Ad: string }[]>(bot.id, path, 'data.add', {
      table: 'harcamalar',
      rows: [{ Ad: 'Market', Tutar: 120 }],
    });
    expect(added.status).toBe(200);
    const rows = await call<{ id: string; Ad: string; Tutar: number }[]>(bot.id, path, 'data.rows', {
      table: 'Harcamalar',
    });
    expect(rows.body.result).toMatchObject([{ Ad: 'Market', Tutar: 120 }]);
    const id = rows.body.result[0]!.id;
    await call(bot.id, path, 'data.update', { table: 'Harcamalar', id, values: { Tutar: 150 } });
    expect(
      (await call<{ Tutar: number }[]>(bot.id, path, 'data.rows', { table: 'Harcamalar' })).body.result[0]!
        .Tutar,
    ).toBe(150);
    // A value that does not fit its column stops the write.
    expect(
      (await call(bot.id, path, 'data.add', { table: 'Harcamalar', rows: [{ Tutar: 'çok' }] })).status,
    ).toBe(400);
    expect((await call(bot.id, path, 'data.rows', { table: 'Yok' })).status).toBe(404);
    await call(bot.id, path, 'data.remove', { table: 'Harcamalar', ids: [id] });
    expect((await call<unknown[]>(bot.id, path, 'data.rows', { table: 'Harcamalar' })).body.result).toEqual(
      [],
    );
    expect((await call(bot.id, path, 'nope')).status).toBe(400);
  });

  it('sayfa kendi tablolarını kurar, ilişkili satır yazar, süzüp sıralayarak okur', async () => {
    const { bot, path } = await page();
    const made = await call<{ name: string; columns: { name: string; type: string; table?: string }[] }>(
      bot.id,
      path,
      'data.define',
      { table: 'Müşteriler', columns: [{ name: 'Ad' }, { name: 'Şehir' }] },
    );
    expect(made.status).toBe(200);
    // A relation names its table as written there; one to a table the bot lacks is refused.
    const deals = await call<{ columns: { name: string; type: string; table?: string }[] }>(
      bot.id,
      path,
      'data.define',
      {
        table: 'Teklifler',
        columns: [
          { name: 'Konu' },
          { name: 'Tutar', type: 'number' },
          { name: 'Müşteri', type: 'link', table: 'müşteriler' },
          { name: 'Notlar', type: 'longtext' },
        ],
      },
    );
    expect(deals.body.result.columns).toContainEqual({ name: 'Müşteri', type: 'link', table: 'Müşteriler' });
    const missing = await call(bot.id, path, 'data.define', {
      table: 'Görüşmeler',
      columns: [{ name: 'Kişi', type: 'link', table: 'Kişiler' }],
    });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toContain('Kişiler');

    const people = await call<{ id: string }[]>(bot.id, path, 'data.add', {
      table: 'Müşteriler',
      rows: [
        { Ad: 'Ayşe', Şehir: 'İzmir' },
        { Ad: 'Can', Şehir: 'Ankara' },
      ],
    });
    const [ayse, can] = people.body.result.map((r) => r.id);
    const notes = `# Görüşme\n\n- [ ] Fiyatı gönder\n- [x] Ara\n\n${'uzun '.repeat(1000)}`;
    await call(bot.id, path, 'data.add', {
      table: 'Teklifler',
      rows: [
        { Konu: 'Web sitesi', Tutar: 40000, Müşteri: ayse, Notlar: notes },
        { Konu: 'Logo', Tutar: 8000, Müşteri: can },
        { Konu: 'Bakım', Tutar: 12000, Müşteri: ayse },
      ],
    });
    // A relation to a row that is not in its table stops the write.
    const bad = await call(bot.id, path, 'data.add', {
      table: 'Teklifler',
      rows: [{ Konu: 'Hayalet', Müşteri: 'yok-boyle-bir-satir' }],
    });
    expect(bad.status).toBe(400);

    type Page = {
      rows: { id: string; Konu: string; Notlar?: string }[];
      total: number;
      titles: Record<string, Record<string, string>>;
    };
    const q = await call<Page>(bot.id, path, 'data.query', {
      table: 'Teklifler',
      where: { Müşteri: ayse },
      sort: 'Tutar',
      desc: true,
      limit: 1,
    });
    expect(q.body.result.total).toBe(2);
    expect(q.body.result.rows.map((r) => r.Konu)).toEqual(['Web sitesi']);
    expect(q.body.result.rows[0]!.Notlar).toBe(notes.trimEnd());
    expect(q.body.result.titles).toEqual({ Müşteri: { [ayse!]: 'Ayşe' } });
    const searched = await call<Page>(bot.id, path, 'data.query', { table: 'Teklifler', search: 'logo' });
    expect(searched.body.result.rows.map((r) => r.Konu)).toEqual(['Logo']);
    const one = await call<{ Konu: string } | null>(bot.id, path, 'data.row', {
      table: 'Teklifler',
      id: q.body.result.rows[0]!.id,
    });
    expect(one.body.result?.Konu).toBe('Web sitesi');
    expect((await call(bot.id, path, 'data.row', { table: 'Teklifler', id: 'yok' })).body.result).toBeNull();
    const listed = await call<{ name: string; columns: { type: string; table?: string }[] }[]>(
      bot.id,
      path,
      'data.tables',
    );
    expect(listed.body.result.find((x) => x.name === 'Teklifler')?.columns).toContainEqual({
      name: 'Müşteri',
      type: 'link',
      table: 'Müşteriler',
    });
  });

  it('botu yalnız kullanan kişi için hazır tabloyu isteyen uygulama açılır, ama tablo kuramaz', async () => {
    const bot = await t.bot();
    await t.services.tables.define(bot.id, 'Notlar', [
      { name: 'Başlık', type: 'text' },
      { name: 'İçerik', type: 'longtext' },
    ]);
    await t.api('PUT', `/api/bots/${bot.id}/access`, { everyone: 'chat', people: {} });
    const ayse = await t.person('ayse');
    const thread = (await ayse.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
    const dir = join(t.dataDir, 'workspaces', 'bots', bot.id, 'threads', thread.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'notlar.html'), '<h1>Notlar</h1>');
    const path = `bots/${bot.id}/threads/${thread.id}/notlar.html`;
    const as = <T>(method: string, params: object) =>
      ayse.api<{ result: T; error?: string }>('POST', `/api/bots/${bot.id}/library/page-call`, {
        path,
        method,
        params,
      });
    const same = await as<{ write: boolean }>('data.define', {
      table: 'notlar',
      columns: [{ name: 'Başlık' }, { name: 'İçerik', type: 'longtext' }],
      view: { kind: 'list', group: null },
    });
    expect(same.status).toBe(200);
    expect(same.body.result.write).toBe(false);
    expect((await t.services.tables.find(bot.id, 'Notlar')).found?.view.kind).toBe('grid');
    expect((await as('data.define', { table: 'Notlar', columns: [{ name: 'Etiket' }] })).status).toBe(403);
    expect((await as('data.define', { table: 'Yeni', columns: [{ name: 'Ad' }] })).status).toBe(403);
    expect((await as<{ total: number }>('data.query', { table: 'Notlar' })).body.result.total).toBe(0);
    expect((await as('data.add', { table: 'Notlar', rows: [{ Başlık: 'x' }] })).status).toBe(403);
  });

  it('sayfa yalnızca söylediği araçları çağırır; değiştiren bir işlem kişinin onayını ister', async () => {
    const tracker = await trackerApp();
    try {
      const conn = (
        await t.api<Connection>('POST', '/api/connections', { name: 'Takip', url: tracker.url, auth: 'none' })
      ).body;
      const list = `mcp__${conn.slug}__list_issues`;
      const open = `mcp__${conn.slug}__open_issue`;
      const { bot, path } = await page(
        `<meta name="leafbot:connectors" content="${list} ${open}"><h1>Hatalar</h1>`,
      );
      const tools = await call<{ name: string; read: boolean; available: boolean; app: string }[]>(
        bot.id,
        path,
        'connectors.list',
      );
      expect(tools.body.result).toMatchObject([
        { name: list, read: true, available: true, app: 'Takip' },
        { name: open, read: false, available: true },
      ]);
      const read = await call<{ text: string; isError: boolean }>(bot.id, path, 'connectors.call', {
        tool: list,
        args: { repo: 'leafbot' },
      });
      expect(read.body.result).toEqual({ isError: false, text: 'leafbot: #1 Giriş hatası' });

      // A call that changes something waits for the person's yes in the app.
      const asked = await call(bot.id, path, 'connectors.call', { tool: open, args: { title: 'Yeni' } });
      expect(asked.status).toBe(409);
      expect(tracker.opened).toEqual([]);
      const yes = await call<{ text: string }>(
        bot.id,
        path,
        'connectors.call',
        { tool: open, args: { title: 'Yeni' } },
        true,
      );
      expect(yes.body.result.text).toBe('opened Yeni');
      expect(tracker.opened).toEqual(['Yeni']);

      // A tool the page did not name is refused, whatever it is.
      const { bot: other, path: plain } = await page('<h1>Başka</h1>');
      expect(
        (await call(other.id, plain, 'connectors.call', { tool: list, args: { repo: 'x' } })).status,
      ).toBe(403);
      expect((await call(other.id, plain, 'connectors.list')).body.result).toEqual([]);
    } finally {
      await tracker.close();
    }
  });

  it('sayfa bota kişi onaylayınca yazar; başkasının sohbetine yazamaz', async () => {
    const { bot, thread, path } = await page();
    const tell = (text: unknown, extra: object = {}) =>
      t.api<{ result: { threadId: string; messageId: string } }>(
        'POST',
        `/api/bots/${bot.id}/library/page-call`,
        {
          path,
          method: 'bot.tell',
          params: { text },
          ...extra,
        },
      );

    // Without the person's yes in the app, nothing goes.
    expect((await tell('Pınar Soğutma 400.000 ödedi')).status).toBe(403);
    expect((await tell('', { confirmed: true })).status).toBe(400);
    expect((await t.messages(thread.id)).filter((m) => m.role === 'user')).toHaveLength(0);

    const sent = await tell('Pınar Soğutma 400.000 ödedi', { confirmed: true, threadId: thread.id });
    expect(sent.status).toBe(200);
    expect(sent.body.result.threadId).toBe(thread.id);
    await t.services.turns.idle();
    const message = (await t.messages(thread.id)).find((m) => m.id === sent.body.result.messageId)!;
    expect(message).toMatchObject({ role: 'user', text: 'Pınar Soğutma 400.000 ödedi' });
    expect(message.props.fromPage).toEqual({ name: 'uygulama.html', path });
    // The bot reads the words and where they came from.
    const prompt = t.engine.requests.at(-1)!.prompt;
    expect(prompt).toContain('Pınar Soğutma 400.000 ödedi');
    expect(prompt).toContain('“uygulama.html” sayfasından');

    // A conversation of another bot is not where this page's words go: they go to this bot's own.
    const other = await t.bot({ name: 'Başka' });
    const theirs = (await t.api<Thread>('GET', `/api/bots/${other.id}/main-thread`)).body;
    const moved = await tell('ikinci', { confirmed: true, threadId: theirs.id });
    expect(moved.body.result.threadId).toBe(thread.id);
    await t.services.turns.idle();
    expect((await t.messages(theirs.id)).some((m) => m.text === 'ikinci')).toBe(false);

    // A saved app writes to the conversation it was saved from, by its own name.
    const { body: app } = await t.api<PageApp>('POST', `/api/bots/${bot.id}/library/app`, {
      path,
      name: 'Tahsilat',
      threadId: thread.id,
    });
    const viaApp = await t.api<{ result: { threadId: string; messageId: string } }>(
      'POST',
      `/api/page-apps/${app.id}/call`,
      { method: 'bot.tell', params: { text: 'üçüncü' }, confirmed: true, threadId: theirs.id },
    );
    expect(viaApp.body.result.threadId).toBe(thread.id);
    await t.services.turns.idle();
    const fromApp = (await t.messages(thread.id)).find((m) => m.id === viaApp.body.result.messageId)!;
    expect((fromApp.props.fromPage as { name: string }).name).toBe('Tahsilat');
  });

  it('bot kişinin sayfada sakladığı veriyi page_data ile okur, başkasınınkini değil', async () => {
    const { bot, thread, path } = await page();
    const tool = async (text: string) => {
      await t.send(thread.id, text);
      await t.services.turns.idle();
      return (await t.messages(thread.id)).at(-1)!.text;
    };
    expect(await tool('[araç:page_data {}]')).toContain('sakladığı bir veri yok');

    await call(bot.id, path, 'state.set', { key: 'odemeler', value: [{ musteri: 'Pınar', tutar: 400000 }] });
    await call(bot.id, path, 'state.set', { key: 'ay', value: 'Aralık' });
    // Someone else's data in the same page stays theirs.
    const ayse = await t.person('ayse');
    await t.services.ctx.db.insert(schema.pageState).values({
      userId: ayse.id,
      botId: bot.id,
      path,
      key: 'gizli',
      value: 'Ayşe’nin notu',
      size: 20,
    });

    const list = await tool('[araç:page_data {}]');
    expect(list).toContain(path);
    expect(list).toContain('2 anahtar');
    // By its path in the folder, as the bot knows it.
    const all = await tool('[araç:page_data {"path":"uygulama.html"}]');
    expect(all).toContain('Pınar');
    expect(all).toContain('Aralık');
    expect(all).not.toContain('Ayşe');
    expect(await tool('[araç:page_data {"path":"uygulama.html","key":"ay"}]')).toContain(
      'page_data: "Aralık"',
    );
    expect(await tool('[araç:page_data {"path":"uygulama.html","key":"yok"}]')).toContain('anahtarı yok');
    expect(await tool('[araç:page_data {"path":"baska.html"}]')).toContain('tek bir sayfa bulunamadı');
  });

  it('JSX sayfası tema, yardımcı ve kitle birlikte sunulur; kit dosyaları oturumsuz açılır', async () => {
    const { bot, path } = await page(
      `import { useState } from 'react';\nimport { Wallet } from 'lucide-react';\nexport default function App() {\n  const [n] = useState(1);\n  return <div className="p-6"><Wallet />{n}</div>;\n}\n`,
      'uygulama.jsx',
    );
    const res = await t.app.inject({
      method: 'GET',
      url: `/api/bots/${bot.id}/library/page?path=${encodeURIComponent(path)}&theme=dark`,
      headers: { host: 'localhost', ...AUTH },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('dataset.theme="dark"');
    expect(res.body).toContain('window.leafbot=');
    const kit = [...res.body.matchAll(/src="(\/page-kit\/[^"]+)"/g)].map((m) => m[1]!);
    expect(kit.map((u) => u.split('/').pop())).toEqual(['tailwind.js', 'react.js', 'lucide.js']);
    // The JSX became plain script.
    expect(res.body).not.toContain('<Wallet />');
    expect(String(res.headers['content-security-policy'])).toContain("script-src 'unsafe-inline' 'self'");
    const lib = await t.app.inject({ method: 'GET', url: kit[1]!, headers: { host: 'localhost' } });
    expect(lib.statusCode).toBe(200);
    expect(lib.headers['cache-control']).toContain('immutable');
    expect(
      (await t.app.inject({ method: 'GET', url: '/page-kit/eski/react.js', headers: { host: 'localhost' } }))
        .statusCode,
    ).toBe(404);

    // A page that imports something outside the kit says so instead of running.
    const { bot: b2, path: p2 } = await page(
      `import x from 'left-pad';\nexport default () => x;`,
      'kotu.jsx',
    );
    const bad = await t.app.inject({
      method: 'GET',
      url: `/api/bots/${b2.id}/library/page?path=${encodeURIComponent(p2)}`,
      headers: { host: 'localhost', ...AUTH },
    });
    expect(bad.body).toContain('left-pad');
    expect(bad.body).toContain('Bu sayfa başlatılamadı.');
  }, 60_000);

  it('3B sayfa three, Fiber ve drei’yi ihtiyaç sırasıyla yükler; eklentilerin farklı yazımları da tanınır', async () => {
    const { bot, path } = await page(
      [
        `import { Canvas } from '@react-three/fiber';`,
        `import { OrbitControls } from '@react-three/drei';`,
        `import { motion } from 'framer-motion';`,
        `import { SimplexNoise } from 'three/examples/jsm/math/SimplexNoise.js';`,
        `import * as d3 from 'd3';`,
        `export default function App() {`,
        `  return <motion.div><Canvas><OrbitControls /></Canvas></motion.div>;`,
        `}`,
      ].join('\n'),
      'sahne.jsx',
    );
    const show = (p: string, b: string) =>
      t.app.inject({
        method: 'GET',
        url: `/api/bots/${b}/library/page?path=${encodeURIComponent(p)}`,
        headers: { host: 'localhost', ...AUTH },
      });
    const res = await show(path, bot.id);
    // It runs instead of showing why it cannot.
    expect(res.body).toContain('<div id="root"></div>');
    const kit = [...res.body.matchAll(/src="(\/page-kit\/[^"]+)"/g)].map((m) => m[1]!.split('/').pop());
    // three and Fiber come before what is built on them, once each.
    expect(kit).toEqual([
      'tailwind.js',
      'react.js',
      'three.js',
      'r3f.js',
      'drei.js',
      'motion.js',
      'three-addons.js',
      'd3.js',
    ]);

    // An add-on that would fetch files is not in the kit, and the page says which modules are.
    const { bot: b2, path: p2 } = await page(
      `import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';\nexport default () => null;`,
      'yukle.jsx',
    );
    const bad = await show(p2, b2.id);
    expect(bad.body).toContain('Bu sayfa başlatılamadı.');
    expect(bad.body).not.toContain('<div id="root">');
    expect(bad.body).toContain('@react-three/fiber');
  }, 120_000);
});
