import type { BotSummary, RefreshScope } from '@leafbot/shared';
import { io as connect } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testServer, type Person, type TestServer } from './helpers';

describe('sessize alınan botlar', () => {
  let t: TestServer;
  let ayse: Person;
  beforeAll(async () => {
    t = await testServer({ onUserComputer: false });
    ayse = await t.person('ayse');
  });
  afterAll(() => t.dispose());

  const muteOf = async (botId: string, as: Pick<TestServer, 'api'> = t) =>
    (await as.api<BotSummary[]>('GET', '/api/summaries')).body.find((s) => s.botId === botId)?.mute;

  it('bot listesi kişinin sessize aldığı botu her cihazına gösterir', async () => {
    const bot = await t.bot({ name: 'Susan' });
    expect(await muteOf(bot.id)).toBeNull();

    await t.api('PUT', `/api/mutes/${bot.id}`, { until: null });
    expect(await muteOf(bot.id)).toEqual({ until: null });

    const until = new Date(Date.now() + 3_600_000).toISOString();
    await t.api('PUT', `/api/mutes/${bot.id}`, { until });
    expect(await muteOf(bot.id)).toEqual({ until });

    await t.api('DELETE', `/api/mutes/${bot.id}`);
    expect(await muteOf(bot.id)).toBeNull();
  });

  it('yalnız yanıtları susturmak ayrı gösterilir; tam sessizle yer değiştirir', async () => {
    const bot = await t.bot({ name: 'Kartçı' });
    const of = async () =>
      (await t.api<BotSummary[]>('GET', '/api/summaries')).body.find((s) => s.botId === bot.id);
    expect((await of())?.quiet).toBeNull();

    await t.api('PUT', `/api/mutes/${bot.id}`, { until: null, keepCards: true });
    // Kept apart from `mute`, so an app that knows only `mute` still shows the bot's cards.
    expect(await of()).toMatchObject({ mute: null, quiet: { until: null } });

    await t.api('PUT', `/api/mutes/${bot.id}`, { until: null });
    expect(await of()).toMatchObject({ mute: { until: null }, quiet: null });

    await t.api('PUT', `/api/mutes/${bot.id}`, { until: null, keepCards: true });
    await t.api('DELETE', `/api/mutes/${bot.id}`);
    expect(await of()).toMatchObject({ mute: null, quiet: null });
  });

  it('süresi dolan sessizlik sayılmaz', async () => {
    const bot = await t.bot({ name: 'Uyanan' });
    await t.api('PUT', `/api/mutes/${bot.id}`, { until: new Date(Date.now() - 1000).toISOString() });
    expect(await muteOf(bot.id)).toBeNull();
  });

  it('herkesin sessizi kendinedir; erişemediği botu sessize alamaz', async () => {
    const shared = await t.bot({ name: 'Ortak' });
    await t.api('PUT', `/api/bots/${shared.id}/access`, { everyone: 'chat', people: {} });
    await t.api('PUT', `/api/mutes/${shared.id}`, { until: null });
    expect(await muteOf(shared.id, ayse)).toBeNull();

    const hidden = await t.bot({ name: 'Gizli' });
    expect((await ayse.api('PUT', `/api/mutes/${hidden.id}`, { until: null })).status).toBe(403);
  });

  it('yalnızca o kişinin cihazlarına listeyi yeniden almalarını söyler', async () => {
    const mert = await t.person('mert');
    const bot = await t.bot({ name: 'Haber' });
    await t.api('PUT', `/api/bots/${bot.id}/access`, { everyone: 'chat', people: {} });
    const url = await t.listen();
    const socketOf = async (p: Person) => {
      const socket = connect(url, {
        transports: ['websocket'],
        reconnection: false,
        extraHeaders: { cookie: p.cookie, origin: url },
      });
      await new Promise((resolve, reject) => {
        socket.on('hello', resolve);
        socket.on('connect_error', reject);
      });
      const got: RefreshScope[] = [];
      socket.on('refresh', (e: RefreshScope) => got.push(e));
      return { socket, got };
    };
    const a = await socketOf(ayse);
    const m = await socketOf(mert);
    try {
      await ayse.api('PUT', `/api/mutes/${bot.id}`, { until: null });
      await expect.poll(() => a.got, { timeout: 3000 }).toContainEqual({ scope: 'mutes', userId: 'ayse' });
      await new Promise((r) => setTimeout(r, 100));
      expect(m.got.some((e) => e.scope === 'mutes')).toBe(false);
    } finally {
      a.socket.close();
      m.socket.close();
    }
  });
});
