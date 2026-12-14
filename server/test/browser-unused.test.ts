import type { Thread } from '@leafbot/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserManager, UNUSED_FOR_MEMORY_MS } from '../src/browser/manager';
import { MemoryGate } from '../src/runtime/memory';
import { testServer, waitFor, type TestServer } from './helpers';

const GB = 1024 ** 3;

describe('bellek yetmeyince kullanılmayan tarayıcılar', () => {
  it('yalnız bir süredir kimsenin kullanmadığı, izlemediği ve turu sürmeyen botların tarayıcıları kapanır', async () => {
    const m = new BrowserManager({
      executable: '/Applications/Tarayici',
      profileDir: (id) => `/veri/browsers/${id}`,
      sandbox: true,
      max: 5,
      idleMs: 15 * 60_000,
    });
    const now = 10 * UNUSED_FOR_MEMORY_MS;
    const live = (botId: string, over: Record<string, unknown> = {}) => ({
      botId,
      busy: 0,
      userControl: false,
      saving: new Map(),
      call: null,
      lastUsed: now - UNUSED_FOR_MEMORY_MS,
      ...over,
    });
    const browsers = (m as unknown as { live: Map<string, unknown> }).live;
    for (const l of [
      live('bos'),
      live('az-once', { lastUsed: now - 1_000 }),
      live('adimda', { busy: 1 }),
      live('kiside', { userControl: true }),
      live('indiriyor', { saving: new Map([[Promise.resolve(), { name: 'dosya', seq: 1 }]]) }),
      live('turda'),
      live('izleniyor'),
    ])
      browsers.set(l.botId, l);
    (m as unknown as { watchers: Map<string, Set<string>> }).watchers.set('izleniyor', new Set(['kisi']));
    const closed: string[] = [];
    vi.spyOn(m, 'close').mockImplementation(async (botId: string) => {
      closed.push(botId);
    });

    expect(await m.closeUnused(new Set(['turda']), now)).toBe(1);
    expect(closed).toEqual(['bos']);
  });
});

describe('bellek için bekleyen tur', () => {
  let t: TestServer;
  afterEach(async () => t?.dispose());

  it('kullanılmayan tarayıcıları kapattırır; turu süren ve turu bekleyen botlarınkini tutar', async () => {
    t = await testServer({ maxConcurrentTurns: 3 });
    t.services.turns.gate = new MemoryGate({
      turnBytes: 600 * 1024 * 1024,
      read: () => ({ limitBytes: 8 * GB, availableBytes: 0 }),
    });
    const asked: string[][] = [];
    vi.spyOn(t.services.ctx.browser, 'closeUnused').mockImplementation(async (working) => {
      asked.push([...working]);
      return 0;
    });
    const bot = await t.bot();
    const other = await t.bot();
    const a = (await t.api<Thread>('POST', `/api/bots/${bot.id}/threads`, {})).body;
    const b = (await t.api<Thread>('POST', `/api/bots/${other.id}/threads`, {})).body;

    await t.send(a.id, '[bekle:300] first');
    await waitFor(async () => t.services.turns.isRunning(a.id));
    expect(asked).toEqual([]);
    await t.send(b.id, 'second');
    await waitFor(async () => t.services.turns.heldForMemory().has(b.id));
    // The running bot and the bot whose turn waits keep theirs.
    expect(asked[0]!.sort()).toEqual([bot.id, other.id].sort());
    await t.services.turns.idle();
  });
});
