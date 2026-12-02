import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { RefreshScope, SpeechPrefs, SpeechVoice, Thread } from '@leafbot/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppTool } from '../src/engine/types';
import { AUTH, testServer, type TestServer } from './helpers';

/** A speech server of the person's own (Kokoro-like): lists its voices, records the voice of each reading. */
function fakeSpeech(opts: { rejectVoice?: string } = {}) {
  const read: string[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (req.url === '/v1/audio/voices') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ voices: ['af_bella', 'am_adam', 'bm_george'] }));
      }
      if (req.url === '/v1/audio/speech') {
        const { voice } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { voice: string };
        read.push(voice);
        if (voice === opts.rejectVoice) {
          res.writeHead(404, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ error: { message: 'no such voice' } }));
        }
        res.writeHead(200, { 'content-type': 'audio/mpeg' });
        return res.end(Buffer.from('ID3-ses'));
      }
      res.writeHead(404).end();
    });
  });
  return {
    read,
    async start() {
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

describe('voices: a person, a bot, the server', () => {
  let t: TestServer;
  let svc: ReturnType<typeof fakeSpeech>;
  let base: string;
  beforeEach(async () => {
    t = await testServer();
    svc = fakeSpeech({ rejectVoice: 'gone_voice' });
    base = await svc.start();
    await t.api('PUT', '/api/ai-endpoints/tts', { baseUrl: base, model: 'kokoro', voice: 'af_bella' });
  });
  afterEach(async () => {
    await t.dispose();
    await svc.close();
  });

  const speak = (body: object) =>
    t.app.inject({
      method: 'POST',
      url: '/api/speech',
      headers: { ...AUTH, host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json' },
      payload: body,
    });

  it('lists the voices the service offers', async () => {
    const r = await t.api<{ voices: SpeechVoice[] }>('GET', '/api/speech/voices');
    expect(r.body.voices.map((v) => v.id)).toEqual(['af_bella', 'am_adam', 'bm_george']);
  });

  it('reads in the bot’s voice, else the person’s, else the server’s', async () => {
    const bot = await t.bot({ name: 'Anlatıcı' });
    await speak({ text: 'a' });
    expect(svc.read.at(-1)).toBe('af_bella');

    await t.api('PUT', '/api/speech/prefs', { voice: 'am_adam' });
    await speak({ text: 'b' });
    expect(svc.read.at(-1)).toBe('am_adam');
    await speak({ text: 'c', botId: bot.id });
    expect(svc.read.at(-1)).toBe('am_adam');

    const set = await t.api<{ voice: string }>('PATCH', `/api/bots/${bot.id}`, { voice: 'bm_george' });
    expect(set.body.voice).toBe('bm_george');
    await speak({ text: 'd', botId: bot.id });
    expect(svc.read.at(-1)).toBe('bm_george');
    // Another reply, of a bot without a voice, still takes the person's.
    await speak({ text: 'e' });
    expect(svc.read.at(-1)).toBe('am_adam');
  });

  it('falls back to the settings’ voice when the service does not know the chosen one', async () => {
    const bot = await t.bot();
    await t.api('PATCH', `/api/bots/${bot.id}`, { voice: 'gone_voice' });
    const r = await speak({ text: 'f', botId: bot.id });
    expect(r.statusCode).toBe(200);
    expect(svc.read.slice(-2)).toEqual(['gone_voice', 'af_bella']);
  });

  it('keeps the preferences per person and tells only that person’s devices', async () => {
    const seen: RefreshScope[] = [];
    t.services.ctx.bus.on('refresh', (e) => seen.push(e));
    await t.api('PUT', '/api/speech/prefs', { rate: 0.8, language: 'tr' });
    expect(seen).toContainEqual({ scope: 'speech', userId: 'owner' });
    const mine = await t.api<SpeechPrefs>('GET', '/api/speech/prefs');
    expect(mine.body).toEqual({ voice: null, rate: 0.8, language: 'tr' });
    const other = await t.person('ayse');
    expect((await other.api<SpeechPrefs>('GET', '/api/speech/prefs')).body).toEqual({
      voice: null,
      rate: null,
      language: null,
    });
    // Out of range or unknown languages are refused; null clears.
    expect((await t.api('PUT', '/api/speech/prefs', { rate: 5 })).status).toBe(400);
    expect((await t.api('PUT', '/api/speech/prefs', { language: 'xx' })).status).toBe(400);
    const cleared = await t.api<SpeechPrefs>('PUT', '/api/speech/prefs', { rate: null });
    expect(cleared.body).toEqual({ voice: null, rate: null, language: 'tr' });
  });

  describe('the bot tool', () => {
    /** The tools a bot has in a turn the person's own message started. */
    const tools = async () => {
      const bot = await t.bot({ name: 'Sesli' });
      const thread = (await t.api<Thread>('POST', `/api/bots/${bot.id}/threads`, {})).body;
      await t.send(thread.id, 'merhaba');
      await t.services.turns.idle();
      const list = t.engine.requests.at(-1)!.tools as AppTool[];
      const tool = (name: string) => list.find((x) => x.name === name)!;
      return { bot, tool };
    };

    it('changes the person’s own settings: slower by a factor, a voice by name, a language', async () => {
      const { tool } = await tools();
      const seen: RefreshScope[] = [];
      t.services.ctx.bus.on('refresh', (e) => seen.push(e));

      const slower = await tool('speech_set').handler({ speed_by: 0.8 });
      expect(String(slower)).toContain('0.8');
      expect((await t.api<SpeechPrefs>('GET', '/api/speech/prefs')).body.rate).toBe(0.8);
      // Again: from where it stands now.
      await tool('speech_set').handler({ speed_by: 0.5 });
      expect((await t.api<SpeechPrefs>('GET', '/api/speech/prefs')).body.rate).toBe(0.5);

      await tool('speech_set').handler({ voice: 'AM_ADAM', language: 'en' });
      expect((await t.api<SpeechPrefs>('GET', '/api/speech/prefs')).body).toEqual({
        voice: 'am_adam',
        rate: 0.5,
        language: 'en',
      });
      expect(seen.filter((e) => e.scope === 'speech').length).toBeGreaterThanOrEqual(3);

      // A voice the service does not have is refused with the list; the settings stay.
      const refused = String(await tool('speech_set').handler({ voice: 'deep_baritone' }));
      expect(refused).toContain('deep_baritone');
      expect(refused).toContain('bm_george');
      expect((await t.api<SpeechPrefs>('GET', '/api/speech/prefs')).body.voice).toBe('am_adam');

      await tool('speech_set').handler({ reset: true });
      expect((await t.api<SpeechPrefs>('GET', '/api/speech/prefs')).body).toEqual({
        voice: null,
        rate: null,
        language: null,
      });
      expect(String(await tool('speech_set').handler({}))).toMatch(/Nothing to change|Değiştirilecek/);
    });

    it('in work the person’s own message did not start, the settings stay as they are', async () => {
      const bot = await t.bot({ name: 'Rutin' });
      const thread = (await t.api<Thread>('POST', `/api/bots/${bot.id}/threads`, {})).body;
      await t.services.turns.enqueue({
        threadId: thread.id,
        botId: bot.id,
        source: 'routine',
        prompt: 'saat',
      });
      await t.services.turns.idle();
      const list = t.engine.requests.at(-1)!.tools as AppTool[];
      const set = list.find((x) => x.name === 'speech_set')!;
      expect(String(await set.handler({ speed_by: 0.5 }))).toMatch(/own message|kendi mesajıyla/);
      expect((await t.api<SpeechPrefs>('GET', '/api/speech/prefs')).body.rate).toBeNull();
    });

    it('lists the voices and says when the bot has a voice of its own', async () => {
      const { bot, tool } = await tools();
      const text = String(await tool('speech_voices').handler({}));
      expect(text).toContain('af_bella');
      expect(text).toContain('bm_george');
      expect(text).not.toContain('(bm_george)');
      await t.api('PATCH', `/api/bots/${bot.id}`, { voice: 'bm_george' });
      // The next turn's tools know the bot's voice.
      const thread = (await t.api<Thread[]>('GET', `/api/bots/${bot.id}/threads`)).body[0]!;
      await t.send(thread.id, 'bir daha');
      await t.services.turns.idle();
      const again = t.engine.requests.at(-1)!.tools as AppTool[];
      const said = String(await again.find((x) => x.name === 'speech_voices')!.handler({}));
      expect(said).toContain('(bm_george)');
    });
  });
});
