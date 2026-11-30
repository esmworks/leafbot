import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ask, ASK_EXIT, SERVER_URL_FILE, serverOrigin } from '../src/cli/ask';
import { loadConfig, type Config } from '../src/config';
import { KEY, testServer, type TestServer } from './helpers';

describe('leafbot ask', () => {
  let t: TestServer;
  let config: Config;
  let dataDir: string;
  beforeAll(async () => {
    t = await testServer();
    dataDir = mkdtempSync(join(tmpdir(), 'leafbot-ask-'));
    config = { ...loadConfig({}, { dataDir, memoryDb: true, databaseUrl: null }), accessKey: KEY };
    writeFileSync(join(dataDir, SERVER_URL_FILE), 'http://127.0.0.1:4555\n');
  });
  afterAll(async () => {
    await t.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  });

  /** The running server, reached on its own computer as the command reaches it. */
  const server = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const res = await t.app.inject({
      method: (init?.method ?? 'GET') as 'POST',
      url: url.pathname + url.search,
      headers: { host: url.host, ...(init?.headers as Record<string, string>) },
      ...(init?.body !== undefined && { payload: String(init.body) }),
    });
    return new Response(res.body, {
      status: res.statusCode,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  const run = async (args: string[], fetcher: typeof fetch = server) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await ask({
      config,
      locale: 'en',
      args,
      out: (s) => out.push(s),
      err: (s) => err.push(s),
      fetcher,
      stdin: async () => 'from stdin',
    });
    return { code, out, err };
  };

  it('finds the server at the address it wrote, unless LEAFBOT_URL names another', () => {
    expect(serverOrigin(config, {})).toBe('http://127.0.0.1:4555');
    expect(serverOrigin(config, { LEAFBOT_URL: 'http://localhost:9/' })).toBe('http://localhost:9');
  });

  it('waits for the reply of a bot picked by name, and prints it as JSON when asked', async () => {
    const bot = await t.bot({ name: 'Raporcu' });
    let r = await run(['--bot', 'raporcu', '--wait', 'merhaba']);
    expect(r).toMatchObject({ code: ASK_EXIT.done, err: [] });
    expect(r.out.join('')).toContain('merhaba');

    r = await run(['--bot', bot.id, '--wait', '--json', '--file', '-']);
    expect(r.code).toBe(ASK_EXIT.done);
    const json = JSON.parse(r.out[0]!) as { botId: string; status: string; reply: string };
    expect(json).toMatchObject({ botId: bot.id, status: 'completed' });
    expect(json.reply).toContain('from stdin');
  });

  it('without --wait prints the turn and returns at once', async () => {
    await t.bot({ name: 'Hızlı' });
    const r = await run(['--bot', 'Hızlı', 'selam']);
    expect(r.code).toBe(ASK_EXIT.done);
    expect(r.out[0]).toMatch(/\S+/);
    await t.services.turns.idle();
  });

  it('tells a failed turn, a missing or doubled bot, wrong arguments and an unreachable server apart', async () => {
    await t.bot({ name: 'Bozuk' });
    expect((await run(['--bot', 'Bozuk', '--wait', '[hata]'])).code).toBe(ASK_EXIT.failed);
    expect((await run(['--bot', 'Yok', 'x'])).code).toBe(ASK_EXIT.usage);
    await t.bot({ name: 'İkiz' });
    await t.bot({ name: 'İkiz' });
    const twin = await run(['--bot', 'İkiz', 'x']);
    expect(twin.code).toBe(ASK_EXIT.usage);
    expect(twin.err[0]).toContain('id');
    expect((await run(['merhaba'])).code).toBe(ASK_EXIT.usage);
    expect((await run(['--bot', 'Bozuk', '--timeout', 'x', 'y'])).code).toBe(ASK_EXIT.usage);
    const down = (async () => {
      throw new Error('ECONNREFUSED');
    }) as typeof fetch;
    expect((await run(['--bot', 'Bozuk', 'x'], down)).code).toBe(ASK_EXIT.unreachable);
  });

  it('stops waiting at the timeout and says the bot goes on', async () => {
    await t.bot({ name: 'Yavaş' });
    let clock = 0;
    const out: string[] = [];
    const err: string[] = [];
    const code = await ask({
      config,
      locale: 'en',
      args: ['--bot', 'Yavaş', '--wait', '--timeout', '1', '[bekle:3000] uzun iş'],
      out: (s) => out.push(s),
      err: (s) => err.push(s),
      fetcher: server,
      now: () => (clock += 600),
    });
    expect(code).toBe(ASK_EXIT.timeout);
    expect(err.join(' ')).toContain('goes on');
    await t.services.turns.idle();
  });
});
