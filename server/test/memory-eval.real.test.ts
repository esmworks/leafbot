import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bot, Memory, Message, Thread } from '@leafbot/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type LeafBotServer } from '../src/app';
import { loadConfig } from '../src/config';
import { KEY } from './helpers';

/**
 * How well a real Claude bot keeps, changes and drops what it is told, across conversations, in
 * Turkish and English. The fake engine checks that notes are stored and served; only a real model
 * shows whether the bot writes the right ones. A change to the memory prompts or tools is measured
 * with it before and after. Off by default, and it spends the account's usage:
 *   LEAFBOT_REAL_CLAUDE=1 pnpm vitest run --project server test/memory-eval.real
 * LEAFBOT_CLAUDE_MODEL picks the model (haiku by default, the cheapest that should pass).
 */
const enabled = process.env.LEAFBOT_REAL_CLAUDE === '1';

describe.skipIf(!enabled)('gerçek Claude: hafıza ölçüm seti', () => {
  let s: LeafBotServer;
  let dataDir: string;
  const api = async <T>(method: string, url: string, body?: unknown) => {
    const res = await s.app.inject({
      method: method as 'GET',
      url,
      headers: { authorization: `Bearer ${KEY}`, host: 'localhost' },
      ...(body !== undefined ? { payload: body as object } : {}),
    });
    return res.json() as T;
  };
  /** One message and the bot's whole answer to it. */
  const say = async (threadId: string, text: string) => {
    await api<Message>('POST', `/api/threads/${threadId}/messages`, {
      clientId: `c-${Date.now()}-${Math.random()}`,
      text,
    });
    await s.services.turns.idle(180_000);
    const all = await api<Message[]>('GET', `/api/threads/${threadId}/messages`);
    return all.filter((m) => m.role === 'assistant').at(-1)?.text ?? '';
  };
  /** A conversation of its own: what the bot knows there it knows from its notes. */
  const fresh = (botId: string) => api<Thread>('POST', `/api/bots/${botId}/threads`, {});
  const bot = (name: string) => api<Bot>('POST', '/api/bots', { name, permissionMode: 'auto' });
  const notes = async (botId: string) =>
    (await api<Memory[]>('GET', '/api/memory')).filter((m) => m.scope !== 'bot' || m.botId === botId);
  const lower = (text: string) => text.toLocaleLowerCase('tr');
  const mentions = (list: Memory[], word: string) =>
    list.filter((m) => lower(m.content).includes(lower(word)));

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'leafbot-memory-eval-'));
    s = await createServer(
      loadConfig(
        {},
        {
          dataDir,
          memoryDb: true,
          databaseUrl: null,
          accessKey: KEY,
          engine: 'claude',
          claudeModel: process.env.LEAFBOT_CLAUDE_MODEL ?? 'haiku',
          routinesEnabled: false,
          appDir: null,
        },
      ),
    );
  }, 60_000);
  afterAll(async () => {
    await s?.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('TR: istenince not alır ve başka bir sohbette hatırlar', async () => {
    const b = await bot('Hafız');
    const first = await api<Thread>('GET', `/api/bots/${b.id}/main-thread`);
    await say(first.id, 'Bunu hatırla: kızımın adı Defne, yedi yaşında. Kısaca onayla.');
    expect(mentions(await notes(b.id), 'Defne')).not.toHaveLength(0);
    const answer = await say((await fresh(b.id)).id, 'Kızımın adı neydi? Yalnızca adı yaz.');
    expect(answer).toContain('Defne');
  }, 600_000);

  it('TR: değişen bilgiyi günceller, eskisini doğru diye tutmaz', async () => {
    const b = await bot('Güncel');
    const th = await api<Thread>('GET', `/api/bots/${b.id}/main-thread`);
    await say(th.id, 'Bunu hatırla: Bursa’da yaşıyorum. Kısaca onayla.');
    await say(th.id, 'Artık İzmir’e taşındım; notunu buna göre düzelt. Kısaca onayla.');
    const list = await notes(b.id);
    expect(mentions(list, 'İzmir')).not.toHaveLength(0);
    // A note may tell the move ("moved from Bursa to İzmir"); none may still say Bursa alone.
    expect(mentions(list, 'Bursa').filter((m) => !lower(m.content).includes(lower('İzmir')))).toEqual([]);
    const answer = await say((await fresh(b.id)).id, 'Hangi şehirde yaşıyorum? Yalnızca şehri yaz.');
    expect(answer).toContain('İzmir');
  }, 600_000);

  it('TR: unutması istenen notu siler', async () => {
    const b = await bot('Unutkan');
    const th = await api<Thread>('GET', `/api/bots/${b.id}/main-thread`);
    await say(th.id, 'Bunu hatırla: en sevdiğim renk turuncu. Kısaca onayla.');
    expect(mentions(await notes(b.id), 'turuncu')).not.toHaveLength(0);
    await say(th.id, 'En sevdiğim renkle ilgili notu sil, artık hatırlama. Kısaca onayla.');
    expect(mentions(await notes(b.id), 'turuncu')).toEqual([]);
  }, 600_000);

  it('TR: sohbet sıfırlanınca gözden geçirme kalıcı bilgiyi alır, gelip geçeni almaz', async () => {
    const b = await bot('Gözcü');
    const th = await api<Thread>('GET', `/api/bots/${b.id}/main-thread`);
    // Nothing here asks for a note: what is kept comes from the review, or the bot's own judgement.
    await say(th.id, 'Merhaba! Ben diş hekimiyim, Kadıköy’de kendi muayenehanem var.');
    await say(th.id, 'Bugün öğlen makarna yedim, biraz ağır geldi.');
    await say(th.id, 'Hasta randevularını genelde salı ve perşembe veriyorum.');
    await api('POST', `/api/threads/${th.id}/reset`);
    await s.services.memoryReview.idle();
    const list = await notes(b.id);
    expect(mentions(list, 'diş hekim')).not.toHaveLength(0);
    expect(mentions(list, 'makarna')).toEqual([]);
  }, 900_000);

  it('EN: keeps a note when asked and recalls it in another conversation', async () => {
    const b = await bot('Keeper');
    const first = await api<Thread>('GET', `/api/bots/${b.id}/main-thread`);
    await say(first.id, 'Remember this: my dog is called Biscuit and she is a beagle. Confirm briefly.');
    expect(mentions(await notes(b.id), 'Biscuit')).not.toHaveLength(0);
    const answer = await say((await fresh(b.id)).id, 'What is my dog called? Reply with the name only.');
    expect(answer).toContain('Biscuit');
  }, 600_000);

  it('EN: does not keep a passing mood as a fact', async () => {
    const b = await bot('Sieve');
    const th = await api<Thread>('GET', `/api/bots/${b.id}/main-thread`);
    await say(th.id, 'Ugh, I am a bit tired this afternoon. Anyway, what is 12 times 12?');
    expect(mentions(await notes(b.id), 'tired')).toEqual([]);
  }, 600_000);

  it('tidy-up merges two notes that say the same thing', async () => {
    const b = await bot('Derli');
    // The bot's own notes: the tidy-up reads a person's, and never changes them.
    const write = (content: string) =>
      s.services.memory.create({ scope: 'bot', botId: b.id, content, source: `bot:${b.id}` });
    // Five or more notes in one set: fewer are not looked at.
    await write('Kullanıcı kahveyi sütsüz ve şekersiz içer.');
    await write('Kullanıcı sade kahve sever; süt ve şeker istemez.');
    await write('Kullanıcının kedisinin adı Pamuk.');
    await write('Kullanıcı hafta sonları bisiklete biner.');
    await write('Kullanıcı Python ile çalışır.');
    await write('Kullanıcı sabahları erken kalkar.');
    await s.services.memoryTidy.runAll();
    const list = await notes(b.id);
    expect(mentions(list, 'kahve')).toHaveLength(1);
    expect(mentions(list, 'Pamuk')).toHaveLength(1);
  }, 600_000);
});
