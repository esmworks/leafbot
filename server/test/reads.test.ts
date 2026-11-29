import type { BotSummary, Thread } from '@leafbot/shared';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema } from '../src/db';
import { testServer, type Person, type TestServer } from './helpers';

describe('okundu işaretleri', () => {
  let t: TestServer;
  let ayse: Person;
  beforeAll(async () => {
    t = await testServer({ onUserComputer: false });
    ayse = await t.person('ayse');
  });
  afterAll(() => t.dispose());

  const summaryOf = async (botId: string) =>
    (await t.api<BotSummary[]>('GET', '/api/summaries')).body.find((s) => s.botId === botId)!;
  const unread = (s: BotSummary) => !!s.repliedAt && s.repliedAt > (s.readAt ?? '');

  it('ilk listede her şeyi okunmuş sayar, sonra gelen yanıtı okunmamış gösterir', async () => {
    const bot = await t.bot({ name: 'Okur' });
    const thread = (await t.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
    await t.send(thread.id, 'ilk');
    await t.services.turns.idle();
    const first = await summaryOf(bot.id);
    expect(first.repliedAt).not.toBeNull();
    expect(unread(first)).toBe(false);

    await t.send(thread.id, 'ikinci');
    await t.services.turns.idle();
    expect(unread(await summaryOf(bot.id))).toBe(true);
  });

  it('bir cihazda okunan her yerde okunmuştur; okunmadı işareti de öyle', async () => {
    const bot = await t.bot({ name: 'Ortak okur' });
    const thread = (await t.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
    await t.send(thread.id, 'merhaba');
    await t.services.turns.idle();
    // A bot made after the first list has no mark: its reply waits to be read.
    const before = await summaryOf(bot.id);
    expect(unread(before)).toBe(true);

    expect(
      (await t.api('POST', '/api/reads', { marks: [{ botId: bot.id, at: before.repliedAt }] })).status,
    ).toBe(200);
    expect(unread(await summaryOf(bot.id))).toBe(false);

    // An older mark from a device that saw less does not undo it.
    await t.api('POST', '/api/reads', { marks: [{ botId: bot.id, at: '2020-01-01T00:00:00.000Z' }] });
    expect((await summaryOf(bot.id)).readAt).toBe(before.repliedAt);

    await t.api('POST', '/api/reads', { marks: [{ botId: bot.id, at: null }] });
    expect(unread(await summaryOf(bot.id))).toBe(true);
  });

  it('herkesin işareti kendinedir; erişemediği botu işaretleyemez', async () => {
    const bot = await t.bot({ name: 'Paylaşılan' });
    await t.api('PUT', `/api/bots/${bot.id}/access`, { everyone: 'chat', people: {} });
    const own = (await t.api<Thread>('GET', `/api/bots/${bot.id}/main-thread`)).body;
    await t.send(own.id, 'sahibin sorusu');
    await t.services.turns.idle();
    const mine = await summaryOf(bot.id);
    await t.api('POST', '/api/reads', { marks: [{ botId: bot.id, at: mine.repliedAt }] });
    expect(unread(await summaryOf(bot.id))).toBe(false);

    const hidden = await t.bot({ name: 'Gizli okur' });
    expect(
      (
        await ayse.api('POST', '/api/reads', {
          marks: [{ botId: hidden.id, at: '2026-01-01T00:00:00.000Z' }],
        })
      ).status,
    ).toBe(200);
    const rows = await t.services.ctx.db
      .select()
      .from(schema.botReads)
      .where(and(eq(schema.botReads.userId, 'ayse'), eq(schema.botReads.botId, hidden.id)));
    expect(rows).toEqual([]);
  });
});
